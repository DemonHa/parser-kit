#!/usr/bin/env node
// Plan review loop guard for Claude Code. Wired in .claude/settings.json for
// UserPromptSubmit, PreToolUse (ExitPlanMode, AskUserQuestion), PostToolUse
// (Write, Edit, Agent, Task, TaskStop), SubagentStop and Stop; one script, dispatched on
// the payload's hook_event_name. See the "Plan review loop" section of AGENTS.md.
//
// It counts review rounds from real `plan-reviewer` subagent calls (a
// foreground one at its PostToolUse, a background one at its SubagentStop),
// reading a foreground reviewer's report from its SubagentStop when the Agent
// result only says the report was handed back separately,
// reads each reviewer's final `VERDICT: clean|minor|changes` line, and:
//   - denies ExitPlanMode while the plan's loop is open;
//   - blocks Stop while a plan touched this turn is open and no review of it is
//     running (at most STALL_LIMIT times without the round count moving, then
//     it lets go and tells the user);
//   - ends a loop on `clean`, on `minor` (fix those, then stop) or at MAX_ROUNDS.
//
// A guard rail against forgetting, not a security boundary. It fails open: any
// error prints one line to stderr and exits 1, which Claude Code treats as
// non-blocking. Escape hatches: `#skip-plan-review` in a prompt (skips for the
// rest of that turn), PLAN_REVIEW=off, or `disableAllHooks: true`.
//
// The project is CLAUDE_PROJECT_DIR. In a git worktree that variable can name
// the main checkout, so the `.plans/` of the repository holding the payload's
// cwd (and that repository's `plansDirectory` setting) count as plan
// directories too; state stays under CLAUDE_PROJECT_DIR.
//
// Node >= 18, built-ins only.

import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const MAX_ROUNDS = 10;
export const STALL_LIMIT = 3;
export const SKIP_TAG = "#skip-plan-review";
export const REVIEWER = "plan-reviewer";
const VERDICT_LINE = /^VERDICT: (clean|minor|changes)$/;
const PLAN_LINE = /^Plan:\s*(\S.*?)\s*$/;
const NOT_THE_USER =
  /^(<task-notification>|<agent-message[\s>]|<cross-session-message[\s>]|Another Claude session sent a message:)/;
const QUOTED = /^([`'"])(.*)\1$/;
const LOG_HEADING = /^##\s+Review log\s*$/i;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const PRUNE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
/** A background review that hasn't reported back after this long is taken as lost. */
export const PENDING_STALE_MS = 60 * 60 * 1000;
const LOCK_WAIT_MS = 2000;
const LOCK_STALE_MS = 5000;

// ---------------------------------------------------------------- helpers

/** The plan's text without its `## Review log` section, hashed. Headings inside fenced blocks don't count. */
export function bodyHash(text) {
  const out = [];
  let inLog = false;
  let fence = null;
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    const f = FENCE.exec(line)?.[1];
    if (fence) {
      // A closing fence: the same character, at least as long, nothing after it.
      if (f && f[0] === fence[0] && f.length >= fence.length && !line.trim().slice(f.length)) fence = null;
      // An opening fence; a backtick one can't have a backtick after it (that line is inline code).
    } else if (f && !(f[0] === "`" && line.trim().slice(f.length).includes("`"))) fence = f;
    else if (LOG_HEADING.test(line)) inLog = true;
    else if (inLog && /^#{1,2}\s/.test(line)) inLog = false;
    if (!inLog) out.push(line.trimEnd());
  }
  return createHash("sha256").update(out.join("\n").trim()).digest("hex");
}

/** The last line of a reviewer reply that is exactly `VERDICT: …`, or null. */
export function parseVerdict(text) {
  let verdict = null;
  for (const line of text.split(/\r?\n/)) {
    const m = VERDICT_LINE.exec(line.trim());
    if (m) verdict = m[1];
  }
  return verdict;
}

function normalize(path, base) {
  const abs = resolve(base, path);
  try {
    return realpathSync(abs);
  } catch {
    try {
      return join(realpathSync(dirname(abs)), basename(abs));
    } catch {
      return abs;
    }
  }
}

/** The nearest directory at or above `dir` that holds a `.git` (a worktree's is a file), or null. */
function repoRoot(dir) {
  for (let d = dir; ; d = dirname(d)) {
    if (existsSync(join(d, ".git"))) return d;
    if (dirname(d) === d) return null;
  }
}

function isInside(file, dir) {
  const rel = relative(dir, file);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

function readJson(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, file);
}

function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function withLock(dir, fn) {
  const lock = join(dir, ".lock");
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      try {
        if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) rmSync(lock, { recursive: true, force: true });
      } catch {}
      if (Date.now() > deadline) throw new Error("plan-review: state lock busy");
      sleepMs(20);
    }
  }
  try {
    return fn();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

function textOf(response) {
  if (typeof response === "string") return response;
  if (!response || typeof response !== "object") return "";
  const content = response.content ?? response.result ?? response.output;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((c) => (typeof c === "string" ? c : (c?.text ?? ""))).join("\n");
  return "";
}

// ---------------------------------------------------------------- the hook

class PlanReview {
  constructor(input, env) {
    this.input = input;
    this.cwd = input.cwd || process.cwd();
    this.root = normalize(env.CLAUDE_PROJECT_DIR || this.cwd, process.cwd());
    this.stateDir = join(this.root, ".claude", "state", "plan-review");
    const sessionId = String(input.session_id || "unknown").replace(/[^A-Za-z0-9_-]/g, "_");
    this.sessionFile = join(this.stateDir, `${sessionId}.json`);
    this.reviewedFile = join(this.stateDir, "reviewed.json");
    this.planDirs = [join(homedir(), ".claude", "plans")];
    const roots = [this.root];
    // In a git worktree CLAUDE_PROJECT_DIR may name the main checkout: the cwd's repository has plans too.
    const tree = repoRoot(normalize(this.cwd, process.cwd()));
    if (tree && tree !== this.root) roots.push(tree);
    for (const root of roots) {
      this.planDirs.push(join(root, ".plans"));
      for (const name of ["settings.json", "settings.local.json"]) {
        const dir = readJson(join(root, ".claude", name), {})?.plansDirectory;
        if (typeof dir === "string" && dir) this.planDirs.push(resolve(root, dir.replace(/^~(?=$|[/\\])/, homedir())));
      }
    }
    this.planDirs = this.planDirs.map((d) => normalize(d, this.root));
  }

  run() {
    mkdirSync(this.stateDir, { recursive: true });
    return withLock(this.stateDir, () => {
      this.state = readJson(this.sessionFile, null) ?? { turn: 0, skipTurn: -1, plans: {} };
      this.reviewed = readJson(this.reviewedFile, {});
      this.dropLostReviews();
      const out = this.withNotes(this.dispatch());
      // Reviewed hashes of plans that are gone can't close anything again.
      for (const path of Object.keys(this.reviewed)) if (!existsSync(path)) delete this.reviewed[path];
      writeJsonAtomic(this.sessionFile, this.state);
      writeJsonAtomic(this.reviewedFile, this.reviewed);
      this.prune();
      return out;
    });
  }

  dispatch() {
    const { hook_event_name: event, tool_name: tool } = this.input;
    if (event === "UserPromptSubmit") return this.onPrompt();
    if (event === "PreToolUse" && tool === "ExitPlanMode") return this.onExitPlanMode();
    if (event === "PreToolUse" && tool === "AskUserQuestion") return this.bumpTurn(true);
    if (event === "PostToolUse" && (tool === "Write" || tool === "Edit")) return this.onEdit();
    if (event === "PostToolUse" && (tool === "Agent" || tool === "Task")) return this.onAgent();
    if (event === "PostToolUse" && tool === "TaskStop") return this.onTaskStop();
    if (event === "SubagentStop") return this.onSubagentStop();
    if (event === "Stop") return this.onStop();
    return null;
  }

  /** Hands over what background reviews reported, with the next output that reaches the agent. */
  withNotes(out) {
    if (!this.state.notes?.length) return out;
    const event = this.input.hook_event_name;
    const notes = this.state.notes.join("\n");
    const take = () => delete this.state.notes;
    if (event === "UserPromptSubmit" || event === "PostToolUse") {
      take();
      const previous = out?.hookSpecificOutput?.additionalContext;
      return context(event, previous ? `${notes}\n${previous}` : notes);
    }
    if (out?.decision === "block") {
      take();
      return { ...out, reason: `${notes}\n${out.reason}` };
    }
    const deny = out?.hookSpecificOutput;
    if (deny?.permissionDecision === "deny") {
      take();
      return {
        hookSpecificOutput: { ...deny, permissionDecisionReason: `${notes}\n${deny.permissionDecisionReason}` },
      };
    }
    return out;
  }

  get skipping() {
    return this.state.skipTurn === this.state.turn;
  }

  isPlanFile(path) {
    return path.endsWith(".md") && (this.planDirs.some((d) => isInside(path, d)) || path in this.state.plans);
  }

  hashOf(path) {
    try {
      return bodyHash(readFileSync(path, "utf8"));
    } catch {
      return null;
    }
  }

  /** The plan's state; a plan new to this session is closed if its text was reviewed before. */
  plan(path) {
    let p = this.state.plans[path];
    if (!p) {
      const hash = this.hashOf(path);
      const reviewed = hash !== null && this.reviewed[path] === hash;
      p = { status: reviewed ? "closed" : "open", round: 0, verdict: null, closedTurn: -1, hash, touchedTurn: -1 };
      this.state.plans[path] = p;
    }
    return p;
  }

  close(path, p, status) {
    p.status = status;
    p.closedTurn = this.state.turn;
    p.hash = this.hashOf(path);
    if (status === "skipped") {
      delete this.reviewed[path];
      // A review still running for a skipped plan must not reopen it when it finishes.
      for (const [id, q] of Object.entries(this.state.pending ?? {}))
        if (q.path === path) delete this.state.pending[id];
    } else if (p.hash) this.reviewed[path] = p.hash;
  }

  reopen(p) {
    Object.assign(p, { status: "open", round: 0, verdict: null, stalls: 0, blockedAtRound: null });
  }

  /**
   * Starts a new turn: the user has spoken. A question asked mid-turn
   * (`carry`) keeps open plans touched so far counting as touched, so Stop
   * still holds the turn to the loop.
   */
  bumpTurn(carry = false) {
    const previous = this.state.turn;
    this.state.turn += 1;
    for (const p of Object.values(this.state.plans)) {
      p.stalls = 0;
      p.blockedAtRound = null;
      if (carry && p.status === "open" && p.touchedTurn === previous) p.touchedTurn = this.state.turn;
    }
    if (carry) {
      for (const q of Object.values(this.state.pending ?? {})) if (q.turn === previous) q.turn = this.state.turn;
      if (this.state.skipTurn === previous) this.state.skipTurn = this.state.turn;
    }
    return null;
  }

  onPrompt() {
    const prompt = String(this.input.prompt ?? "");
    // Background-task notifications, subagent hand-backs and other sessions'
    // messages arrive as prompts; they are not the user, and a skip tag they
    // quote isn't the user's either.
    if (NOT_THE_USER.test(prompt.trimStart())) return null;
    this.bumpTurn();
    if (!prompt.includes(SKIP_TAG)) return null;
    this.state.skipTurn = this.state.turn;
    for (const [path, p] of Object.entries(this.state.plans)) if (p.status === "open") this.close(path, p, "skipped");
    return context("UserPromptSubmit", `Plan review is skipped for this turn (${SKIP_TAG}).`);
  }

  onEdit() {
    const file = this.input.tool_input?.file_path;
    if (typeof file !== "string") return null;
    const path = normalize(file, this.cwd);
    if (!this.isPlanFile(path)) return null;
    const p = this.plan(path);
    p.touchedTurn = this.state.turn;
    if (this.skipping) {
      this.close(path, p, "skipped");
      return null;
    }
    if (p.status !== "open") {
      const hash = this.hashOf(path);
      if (hash === p.hash) return null; // only the review log changed
      if (p.closedTurn === this.state.turn) {
        // Fixes made right after the verdict (the minor findings) become part of the reviewed text.
        p.hash = hash;
        if (p.status !== "skipped" && hash) this.reviewed[path] = hash;
        return null;
      }
      this.reopen(p);
    }
    if (Object.values(this.state.pending ?? {}).some((q) => q.path === path))
      return context(
        "PostToolUse",
        `Plan file changed while its review is still running: wait for its result, then review the current text in another round.`,
      );
    return context(
      "PostToolUse",
      `Plan file changed: ${path}. Before you finish, run review round ${p.round + 1} of ${MAX_ROUNDS}: launch a fresh \`${REVIEWER}\` subagent whose prompt starts with \`Plan: ${path}\` (see /review-plan).`,
    );
  }

  onAgent() {
    const ti = this.input.tool_input ?? {};
    const prompt = String(ti.prompt ?? "");
    const firstLine = prompt.trimStart().split(/\r?\n/, 1)[0] ?? "";
    // A `plan-reviewer`, or any subagent whose prompt opens with `Plan: <path>`.
    // Only the first line names the plan: later lines may quote the user's request.
    const named = PLAN_LINE.exec(firstLine);
    if (ti.subagent_type !== REVIEWER && !named) return null;
    let path = named ? normalize(named[1].replace(QUOTED, "$2"), this.cwd) : null;
    if (path && !(path in this.state.plans || this.isPlanFile(path)))
      return context(
        "PostToolUse",
        `This review round wasn't counted: ${path} isn't a plan file (plans live in .plans/ or plan mode's directory).`,
      );
    if (!path) {
      const open = Object.entries(this.state.plans).filter(([, p]) => p.status === "open");
      if (open.length !== 1)
        return context(
          "PostToolUse",
          "This review round wasn't counted: its prompt must start with `Plan: <path>` naming the plan file it reviewed.",
        );
      path = open[0][0];
    }
    const response = this.input.tool_response;
    const async = response?.isAsync === true || response?.status === "async_launched";
    let reply = textOf(response);
    let unseen = false;
    if (!async && parseVerdict(reply) === null) {
      // A foreground reviewer whose report came as a SubagentHandback: the result
      // only points at it. Its SubagentStop, which usually comes first, recorded
      // the report's verdict, or that it had none.
      const id = handbackId(response, reply);
      const stopped = id === null ? undefined : this.state.reports?.[id];
      if (stopped) {
        delete this.state.reports[id];
        if (stopped.verdict) reply = `VERDICT: ${stopped.verdict}`;
      } else if (isHandbackStub(reply)) {
        // Its SubagentStop was lost (it comes before this result): the verdict
        // is unknown, so the round counts as `changes`, as any missing verdict does.
        unseen = true;
      }
    }
    if (async) {
      // A background reviewer: the round counts at its SubagentStop.
      const id = response.agentId;
      if (typeof id !== "string" || !id)
        return context("PostToolUse", "This background review can't be tracked; run the reviewer in the foreground.");
      this.state.pending ??= {};
      this.state.pending[id] = { path, turn: this.state.turn, hash: this.hashOf(path), startedAt: Date.now() };
      this.plan(path).touchedTurn = this.state.turn;
      return context(
        "PostToolUse",
        "The plan review runs in the background; its round counts when it finishes. Wait for it before the next round or ExitPlanMode.",
      );
    }
    const missing = unseen
      ? " The reviewer's report wasn't seen (the result only points at a hand-back), so the round counts as `changes`."
      : undefined;
    return context("PostToolUse", this.countRound(path, reply, undefined, missing));
  }

  onSubagentStop() {
    const id = this.input.agent_id;
    const pending = this.state.pending?.[id];
    if (!pending) {
      // Maybe a foreground reviewer whose Agent result will only point at its
      // report: record the report's verdict (or null) until that result arrives.
      if (typeof id === "string" && id) {
        this.state.reports ??= {};
        this.state.reports[id] = {
          verdict: parseVerdict(String(this.input.last_assistant_message ?? "")),
          at: Date.now(),
        };
      }
      return null;
    }
    delete this.state.pending[id];
    this.state.notes ??= [];
    this.state.notes.push(this.countRound(pending.path, String(this.input.last_assistant_message ?? ""), pending.hash));
    return null;
  }

  /**
   * Counts one review round for the plan; returns what the agent should do next.
   * `reviewedHash` is the plan's text as the reviewer saw it (background reviews);
   * `missingNote` replaces the "no VERDICT line" note when the report itself wasn't seen.
   */
  countRound(path, reply, reviewedHash, missingNote) {
    const p = this.plan(path);
    if (p.status !== "open") this.reopen(p); // a voluntary extra review starts a new cycle
    const parsed = parseVerdict(reply);
    const verdict = parsed ?? "changes";
    p.round += 1;
    p.verdict = verdict;
    p.touchedTurn = this.state.turn;
    p.stalls = 0;
    p.blockedAtRound = null;
    const missing = parsed
      ? ""
      : (missingNote ?? " The reviewer gave no `VERDICT:` line, so the round counts as `changes`.");
    if (verdict !== "changes" && reviewedHash !== undefined && reviewedHash !== this.hashOf(path)) {
      if (p.round < MAX_ROUNDS)
        return `Plan review round ${p.round} of ${MAX_ROUNDS}: ${verdict}, but the plan changed while the review ran, so the loop stays open. Run round ${p.round + 1} on the current text.`;
      this.close(path, p, "capped");
      return `Plan review round ${p.round}: ${verdict} on an older version of the plan, and that was the last round (cap ${MAX_ROUNDS}). Tell the user the latest changes weren't reviewed.`;
    }
    if (verdict === "clean") {
      this.close(path, p, "closed");
      return `Plan review round ${p.round}: clean. The loop is done; don't run more rounds.`;
    }
    if (verdict === "minor") {
      this.close(path, p, "closed");
      return `Plan review round ${p.round}: only misalignment/docs findings. Fix those (text only), add the round to the plan's \`## Review log\`, then stop: no more rounds.`;
    }
    if (p.round >= MAX_ROUNDS) {
      this.close(path, p, "capped");
      return `Plan review round ${p.round}: changes, and that was the last round (cap ${MAX_ROUNDS}).${missing} Fix what you can, list the rest as open questions in the plan, and tell the user.`;
    }
    return `Plan review round ${p.round} of ${MAX_ROUNDS}: changes.${missing} Fix every substantive finding (a code fix comes with a test that fails first), log the round in the plan's \`## Review log\`, then run round ${p.round + 1} with a fresh \`${REVIEWER}\`.`;
  }

  onExitPlanMode() {
    const file = this.input.tool_input?.planFilePath;
    if (typeof file !== "string" || !file) return null;
    const path = normalize(file, this.cwd);
    const p = this.plan(path);
    if (this.skipping && p.status === "open") this.close(path, p, "skipped");
    if (p.status === "open") {
      p.touchedTurn = this.state.turn;
      const running = Object.values(this.state.pending ?? {}).some((q) => q.path === path);
      return {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: running
            ? `A review of this plan is still running (${p.round} of ${MAX_ROUNDS} rounds counted so far). Wait for its result, act on it, then call ExitPlanMode again.`
            : `The plan hasn't finished its review loop (${p.round} of ${MAX_ROUNDS} rounds run). Launch a fresh \`${REVIEWER}\` subagent with a prompt that starts with \`Plan: ${path}\`, fix its findings, and repeat until a round is clean or only has misalignment/docs findings. Then call ExitPlanMode again. The user can type ${SKIP_TAG} to skip.`,
        },
      };
    }
    // Whatever the user answers (approve, or reject with feedback) comes after this.
    return this.bumpTurn(true);
  }

  onStop() {
    const block = [];
    const release = [];
    for (const [path, p] of Object.entries(this.state.plans)) {
      if (p.status !== "open" || p.touchedTurn !== this.state.turn || this.skipping) continue;
      // A background review of this plan is still running: its result will wake the agent.
      if (Object.values(this.state.pending ?? {}).some((q) => q.path === path && q.turn === this.state.turn)) continue;
      if (p.blockedAtRound === p.round) p.stalls = (p.stalls ?? 0) + 1;
      else {
        p.stalls = 1;
        p.blockedAtRound = p.round;
      }
      if (p.stalls <= STALL_LIMIT) block.push([path, p]);
      else if (p.stalls === STALL_LIMIT + 1) release.push(path);
    }
    if (block.length) {
      const list = block.map(([path, p]) => `${path} (round ${p.round + 1} of ${MAX_ROUNDS} next)`).join("; ");
      return {
        decision: "block",
        reason: `A plan written or reviewed this turn hasn't finished its review loop: ${list}. Run the next round with a fresh \`${REVIEWER}\` subagent (prompt starting \`Plan: <path>\`), fix its findings, and repeat until a round is clean or only has misalignment/docs findings.`,
      };
    }
    if (release.length)
      return {
        systemMessage: `Plan review loop not finished for ${release.join(", ")}: no new review round after ${STALL_LIMIT} reminders, so the turn was allowed to end.`,
      };
    return null;
  }

  /** A background review stopped with TaskStop never reports back: stop waiting for it. */
  onTaskStop() {
    const id = this.input.tool_input?.task_id ?? this.input.tool_input?.shell_id;
    const pending = this.state.pending?.[id];
    if (!pending) return null;
    delete this.state.pending[id];
    return context(
      "PostToolUse",
      `The review of ${pending.path} was stopped, so its round won't count; run that round again on the current text.`,
    );
  }

  /** Forgets background reviews that never reported back (the agent died, or its SubagentStop was lost). */
  dropLostReviews() {
    const now = Date.now();
    // Reports kept for a foreground result that never came are dropped as well.
    for (const [id, r] of Object.entries(this.state.reports ?? {}))
      if (typeof r?.at !== "number" || now - r.at > PENDING_STALE_MS) delete this.state.reports[id];
    // A review reporting back right now is counted by its SubagentStop, however long it took.
    const reporting = this.input.hook_event_name === "SubagentStop" ? this.input.agent_id : undefined;
    for (const [id, q] of Object.entries(this.state.pending ?? {})) {
      if (id === reporting) continue;
      // Entries written before start times were recorded get one now.
      if (typeof q.startedAt !== "number") q.startedAt = now;
      else if (now - q.startedAt > PENDING_STALE_MS) {
        delete this.state.pending[id];
        this.state.notes ??= [];
        this.state.notes.push(
          `A background review of ${q.path} never reported back, so it no longer counts as running; run that round again.`,
        );
      }
    }
  }

  prune() {
    const now = Date.now();
    for (const name of readdirSync(this.stateDir)) {
      if (!name.endsWith(".json") || name === "reviewed.json") continue;
      const file = join(this.stateDir, name);
      try {
        if (now - statSync(file).mtimeMs > PRUNE_AFTER_MS) rmSync(file, { force: true });
      } catch {}
    }
  }
}

/**
 * The agent id a foreground Agent result names (its `agentId` field, or the
 * id in a handback stub's text), or null.
 */
function handbackId(response, text) {
  if (typeof response?.agentId === "string" && response.agentId) return response.agentId;
  if (!isHandbackStub(text)) return null;
  return /\bagentId:\s*([\w-]+)/.exec(text)?.[1] ?? /message from "([\w-]+)"/.exec(text)?.[1] ?? null;
}

/** Whether a foreground Agent result only says the report was handed back separately. */
const isHandbackStub = (text) => /SubagentHandback|report was delivered/i.test(text);

function context(hookEventName, additionalContext) {
  return { hookSpecificOutput: { hookEventName, additionalContext } };
}

/** Runs the hook on one payload; returns the JSON to print, or null. */
export function handle(input, env = process.env) {
  if (String(env.PLAN_REVIEW ?? "").toLowerCase() === "off") return null;
  if (!input || typeof input !== "object") return null;
  return new PlanReview(input, env).run();
}

function main() {
  try {
    const raw = readFileSync(0, "utf8");
    const out = handle(raw.trim() ? JSON.parse(raw) : null);
    if (out) process.stdout.write(`${JSON.stringify(out)}\n`);
  } catch (error) {
    process.stderr.write(`plan-review hook skipped: ${error?.message ?? error}\n`);
    process.exitCode = 1;
  }
}

function isEntryPoint() {
  try {
    // Node runs the module from its real path; argv[1] may go through a symlink.
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (process.argv[1] && isEntryPoint()) main();
