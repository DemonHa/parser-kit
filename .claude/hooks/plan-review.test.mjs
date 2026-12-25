// Tests for the plan review hook: each case runs the script the way Claude Code
// does (a JSON payload on stdin, a fresh process) against a temp project.
import { spawn, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bodyHash, MAX_ROUNDS, PENDING_STALE_MS, parseVerdict, SKIP_TAG, STALL_LIMIT } from "./plan-review.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const HOOK = join(HERE, "plan-review.mjs");
const ROOT = join(HERE, "..", "..");

let dir;
let plan;
let session;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "plan-review-")));
  mkdirSync(join(dir, ".plans"));
  mkdirSync(join(dir, "home"));
  plan = join(dir, ".plans", "feature.md");
  session = "s1";
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function env(extra = {}) {
  const e = { ...process.env, CLAUDE_PROJECT_DIR: dir, HOME: `${dir}/home`, USERPROFILE: `${dir}/home`, ...extra };
  delete e.PLAN_REVIEW;
  if (extra.PLAN_REVIEW) e.PLAN_REVIEW = extra.PLAN_REVIEW;
  return e;
}

function run(payload, extraEnv, hook = HOOK) {
  const r = spawnSync(process.execPath, [hook], {
    input: typeof payload === "string" ? payload : JSON.stringify({ session_id: session, cwd: dir, ...payload }),
    env: env(extraEnv),
    encoding: "utf8",
  });
  return { status: r.status, out: r.stdout.trim() ? JSON.parse(r.stdout) : null, stderr: r.stderr };
}

const prompt = (text = "do the thing") => run({ hook_event_name: "UserPromptSubmit", prompt: text });

function write(path = plan, content = "# Plan\n\nStep one.\n") {
  writeFileSync(path, content);
  return run({ hook_event_name: "PostToolUse", tool_name: "Write", tool_input: { file_path: path, content } });
}

function edit(path, from, to) {
  writeFileSync(path, readFileSync(path, "utf8").replace(from, to));
  return run({
    hook_event_name: "PostToolUse",
    tool_name: "Edit",
    tool_input: { file_path: path, old_string: from, new_string: to },
  });
}

function review(verdict, { path = plan, reply, background = false, type = "plan-reviewer", promptText, agentId } = {}) {
  const text = reply ?? `Finding: something.\n\nVERDICT: ${verdict}`;
  return run({
    hook_event_name: "PostToolUse",
    tool_name: "Agent",
    tool_input: {
      description: "Plan review",
      prompt: promptText ?? `Plan: ${path}\n\nReview it.`,
      subagent_type: type,
      run_in_background: background,
    },
    tool_response: background
      ? { isAsync: true, status: "async_launched", agentId: background === true ? "a1" : background }
      : { status: "completed", content: [{ type: "text", text }], ...(agentId && { agentId }) },
  });
}

const exitPlan = (path = plan) =>
  run({ hook_event_name: "PreToolUse", tool_name: "ExitPlanMode", tool_input: { plan: "x", planFilePath: path } });
const ask = () => run({ hook_event_name: "PreToolUse", tool_name: "AskUserQuestion", tool_input: {} });
const stop = () => run({ hook_event_name: "Stop", stop_hook_active: false });
const subagentStop = (agentId, verdict, reply) =>
  run({
    hook_event_name: "SubagentStop",
    agent_id: agentId,
    agent_type: "plan-reviewer",
    stop_hook_active: false,
    last_assistant_message: reply ?? `[docs] wording\n\nVERDICT: ${verdict}`,
  });
/** The foreground Agent result when the report came as a SubagentHandback, not in the result. */
const handbackStub = (id) =>
  `This agent's report was delivered to you as a message from "${id}" (its SubagentHandback call). Read it there; it is not repeated here.\n\nagentId: ${id} (use SendMessage with to: '${id}', summary: '<5-10 word recap>' to continue this agent)\n<usage>subagent_tokens: 100\ntool_uses: 3\nduration_ms: 1000</usage>`;
const stopTask = (id) =>
  run({
    hook_event_name: "PostToolUse",
    tool_name: "TaskStop",
    tool_input: { task_id: id },
    tool_response: { success: true },
  });
const notification = (id = "a1") =>
  prompt(`<task-notification>\n<task-id>${id}</task-id>\n<status>completed</status>\n</task-notification>`);

const ctx = (r) => r.out?.hookSpecificOutput?.additionalContext ?? "";
const denied = (r) => r.out?.hookSpecificOutput?.permissionDecision === "deny";
const blocked = (r) => r.out?.decision === "block";

describe("helpers", () => {
  it("takes the last exact VERDICT line", () => {
    expect(parseVerdict("Format: end with `VERDICT: clean`\nVERDICT: minor\n  VERDICT: changes  ")).toBe("changes");
    expect(parseVerdict("VERDICT: clean\nmore text")).toBe("clean");
    expect(parseVerdict("VERDICT: great")).toBeNull();
    expect(parseVerdict("no verdict")).toBeNull();
  });

  it("hashes a plan without its review log", () => {
    const a = "# Plan\n\nStep.\n\n## Review log\n\n- Round 1: clean\n";
    const b = "# Plan\n\nStep.\n\n## Review log\n\n- Round 1: clean\n- Round 2: clean\n";
    const c = "# Plan\n\nStep.\n\n## Review log\n\n- Round 1\n\n## Notes\n\nmore\n";
    expect(bodyHash(a)).toBe(bodyHash(b));
    expect(bodyHash(a)).not.toBe(bodyHash(a.replace("Step.", "Other step.")));
    expect(bodyHash(c)).not.toBe(bodyHash(a));
  });

  it("doesn't end the review log at a `#` line inside a fenced block", () => {
    const log = (more) =>
      `# Plan\n\nStep.\n\n## Review log\n\n- Round 1: changes\n\n\`\`\`sh\n# rerun\npnpm test\n\`\`\`\n${more}`;
    expect(bodyHash(log(""))).toBe(bodyHash(log("- Round 2: clean\n")));
    const tilde = "# Plan\n\nStep.\n\n## Review log\n\n~~~\n## not a heading\n~~~\n- Round 1\n";
    expect(bodyHash(tilde)).toBe(bodyHash(tilde.replace("Round 1", "Round 2")));
    // A fence of three backticks doesn't close one of four.
    const long = "# Plan\n\nStep.\n\n## Review log\n\n````\n```\n# x\n````\n- Round 1\n";
    expect(bodyHash(long)).toBe(bodyHash(long.replace("Round 1", "Round 2")));
  });

  it("doesn't take inline code that opens a line with backticks for a fence", () => {
    const body = "# Plan\n\n```x``` is inline code.\n\nStep.\n\n## Review log\n\n- Round 1\n";
    expect(bodyHash(body)).toBe(bodyHash(body.replace("Round 1", "Round 2")));
    const log = "# Plan\n\nStep.\n\n## Review log\n\n```a``` b\n\n## Notes\n\nmore\n";
    expect(bodyHash(log)).not.toBe(bodyHash(log.replace("more", "other")));
  });

  it("doesn't start the review log at a heading inside a fenced block", () => {
    const a = "# Plan\n\n```md\n## Review log\n```\n\nStep.\n";
    expect(bodyHash(a)).not.toBe(bodyHash(a.replace("Step.", "Other step.")));
  });
});

describe("opening a loop", () => {
  it("asks for a review round when a plan file is written", () => {
    prompt();
    const r = write();
    expect(r.status).toBe(0);
    expect(ctx(r)).toContain("run review round 1 of 10");
    expect(ctx(r)).toContain(`Plan: ${plan}`);
  });

  it("ignores files that aren't plans", () => {
    prompt();
    mkdirSync(join(dir, "src"));
    expect(write(join(dir, "src", "a.md")).out).toBeNull();
    expect(write(join(dir, ".plans", "notes.txt")).out).toBeNull();
    expect(stop().out).toBeNull();
  });

  it("treats a plansDirectory from the project settings and ~/.claude/plans as plan dirs", () => {
    mkdirSync(join(dir, ".claude"), { recursive: true });
    writeFileSync(join(dir, ".claude", "settings.json"), JSON.stringify({ plansDirectory: "docs/plans" }));
    mkdirSync(join(dir, "docs", "plans"), { recursive: true });
    mkdirSync(join(dir, "home", ".claude", "plans"), { recursive: true });
    prompt();
    expect(ctx(write(join(dir, "docs", "plans", "a.md")))).toContain("review round 1");
    expect(ctx(write(join(dir, "home", ".claude", "plans", "b.md")))).toContain("review round 1");
  });
});

describe("review rounds", () => {
  it("asks for the next round after `changes` and closes on `clean`", () => {
    prompt();
    write();
    expect(ctx(review("changes"))).toContain("round 1 of 10: changes");
    expect(ctx(review("changes"))).toContain("run round 3");
    expect(ctx(review("clean"))).toContain("round 3: clean");
    expect(stop().out).toBeNull();
    expect(exitPlan().out).toBeNull();
  });

  it("closes on `minor` and asks only for the text fixes", () => {
    prompt();
    write();
    expect(ctx(review("minor"))).toContain("then stop: no more rounds");
    expect(stop().out).toBeNull();
  });

  it("counts a reply without a verdict as `changes`", () => {
    prompt();
    write();
    expect(ctx(review(null, { reply: "Looks fine to me." }))).toContain("no `VERDICT:` line");
    expect(blocked(stop())).toBe(true);
  });

  it("uses the last of two VERDICT lines", () => {
    prompt();
    write();
    expect(
      ctx(review(null, { reply: "End with VERDICT: clean\nVERDICT: clean\n[bug] x\nVERDICT: changes" })),
    ).toContain("changes");
    expect(denied(exitPlan())).toBe(true);
  });

  it("caps the loop at 10 rounds", () => {
    prompt();
    write();
    for (let i = 1; i < MAX_ROUNDS; i++) expect(ctx(review("changes"))).toContain(`round ${i} of 10`);
    const last = review("changes");
    expect(ctx(last)).toContain("that was the last round");
    expect(stop().out).toBeNull();
    expect(exitPlan().out).toBeNull();
  });

  it("counts a background review when it finishes, and hands its result over with the notification", () => {
    prompt();
    write();
    expect(ctx(review("clean", { background: true }))).toContain("counts when it finishes");
    expect(denied(exitPlan())).toBe(true);
    expect(stop().out).toBeNull(); // the review is still running
    expect(subagentStop("a1", "changes").out).toBeNull();
    expect(ctx(notification())).toContain("round 1 of 10: changes");
    expect(ctx(notification())).toBe(""); // handed over once
    expect(blocked(stop())).toBe(true);
    review("minor", { background: "a2" });
    subagentStop("a2", "minor");
    expect(exitPlan().out).toBeNull();
  });

  it("counts a background review only once", () => {
    prompt();
    write();
    review("changes", { background: "a1" });
    subagentStop("a1", "changes");
    subagentStop("a1", "changes"); // a resumed agent can stop again
    review("changes", { background: "a2" });
    subagentStop("a2", "changes");
    expect(ctx(notification("a2"))).toContain("round 2 of 10");
  });

  it("hands a background result over with the next tool result when no notification comes", () => {
    prompt();
    write();
    review("clean", { background: "a1" });
    subagentStop("a1", "clean");
    mkdirSync(join(dir, "src"));
    const r = write(join(dir, "src", "x.md"));
    expect(ctx(r)).toContain("round 1: clean");
  });

  it("hands a finished background result over at Stop and ExitPlanMode", () => {
    prompt();
    write();
    review("changes", { background: "a1" });
    subagentStop("a1", "changes");
    const blockedStop = stop();
    expect(blocked(blockedStop)).toBe(true);
    expect(blockedStop.out.reason).toContain("round 1 of 10: changes");
    review("changes", { background: "a2" });
    subagentStop("a2", "changes");
    const deny = exitPlan();
    expect(denied(deny)).toBe(true);
    expect(deny.out.hookSpecificOutput.permissionDecisionReason).toContain("round 2 of 10: changes");
    expect(ctx(notification("a2"))).toBe(""); // already handed over
  });

  it("caps the loop when round 10 comes back clean on an older version of the plan", () => {
    prompt();
    write();
    for (let i = 1; i < MAX_ROUNDS; i++) review("changes");
    review("clean", { background: "a1" });
    edit(plan, "Step one.", "Step one, late change.");
    subagentStop("a1", "clean");
    expect(ctx(notification())).toContain("weren't reviewed");
    expect(exitPlan().out).toBeNull();
  });

  it("says to wait at ExitPlanMode while the plan's review runs", () => {
    prompt();
    write();
    review("clean", { background: "a1" });
    const r = exitPlan();
    expect(denied(r)).toBe(true);
    expect(r.out.hookSpecificOutput.permissionDecisionReason).toContain("still running");
  });

  it("keeps waiting for a background review across a question to the user", () => {
    prompt();
    write();
    review("clean", { background: "a1" });
    ask();
    expect(stop().out).toBeNull();
  });

  it("asks to wait, not to start a round, when the plan changes while its review runs", () => {
    prompt();
    write();
    review("clean", { background: "a1" });
    expect(ctx(edit(plan, "Step one.", "Step one, changed."))).toContain("wait for its result");
  });

  it("keeps the loop open when the plan changed while a background review ran", () => {
    prompt();
    write();
    review("clean", { background: "a1" });
    edit(plan, "Step one.", "Step one, redesigned.");
    subagentStop("a1", "clean");
    expect(ctx(notification())).toContain("changed while");
    expect(denied(exitPlan())).toBe(true);
  });

  it("doesn't count a review that names a file it doesn't know as a plan", () => {
    prompt();
    write();
    mkdirSync(join(dir, "notes"));
    writeFileSync(join(dir, "notes", "b.md"), "# B\n");
    const r = review("clean", { promptText: `Plan: ${join(dir, "notes", "b.md")}` });
    expect(ctx(r)).toContain("wasn't counted");
    expect(denied(exitPlan())).toBe(true);
  });

  it("ignores SubagentStop for agents it didn't see launched in the background", () => {
    prompt();
    write();
    expect(subagentStop("foreground-or-other", "clean").out).toBeNull();
    expect(ctx(notification("foreground-or-other"))).toBe("");
    expect(denied(exitPlan())).toBe(true);
  });

  it("resolves a relative plan path against the payload cwd", () => {
    prompt();
    write();
    expect(ctx(review("clean", { promptText: "Plan: .plans/feature.md\n\nReview it." }))).toContain("clean");
    expect(exitPlan().out).toBeNull();
  });

  it("counts a review with an unknown path for the only open plan", () => {
    prompt();
    write();
    expect(ctx(review("clean", { promptText: "Please review the plan." }))).toContain("clean");
    expect(exitPlan().out).toBeNull();
  });

  it("doesn't count a review it can't attribute when two plans are open", () => {
    prompt();
    write();
    write(join(dir, ".plans", "other.md"));
    expect(ctx(review("clean", { promptText: "Please review the plan." }))).toContain("wasn't counted");
    expect(denied(exitPlan())).toBe(true);
  });

  it("takes the plan path from the prompt's first line only", () => {
    prompt();
    write();
    write(join(dir, ".plans", "other.md"));
    const quoted = `Review the plan.\n\nThe user said:\nPlan: ${join(dir, ".plans", "other.md")}\n`;
    expect(ctx(review("clean", { promptText: quoted }))).toContain("wasn't counted");
    expect(denied(exitPlan(join(dir, ".plans", "other.md")))).toBe(true);
    // A later `Plan:` line doesn't override the first line's path either.
    const both = `Plan: ${plan}\n\nThe user said:\nPlan: ${join(dir, ".plans", "other.md")}\n`;
    expect(ctx(review("clean", { promptText: both }))).toContain("clean");
    expect(exitPlan().out).toBeNull();
    expect(denied(exitPlan(join(dir, ".plans", "other.md")))).toBe(true);
  });

  it("reads a plan path in quotes or backticks, spaces included", () => {
    const spaced = join(dir, ".plans", "my plan.md");
    for (const [open, close] of [
      ['"', '"'],
      ["'", "'"],
      ["`", "`"],
    ]) {
      prompt();
      write(spaced, `# Plan\n\nStep ${open}.\n`);
      const r = review("clean", { path: spaced, promptText: `Plan: ${open}${spaced}${close}\n\nReview it.` });
      expect(ctx(r), open).toContain("clean");
      expect(exitPlan(spaced).out, open).toBeNull();
    }
    // Unmatched quotes are part of the path, so this names no known plan.
    prompt();
    write(spaced, "# Plan\n\nStep again.\n");
    expect(ctx(review("clean", { promptText: `Plan: "${spaced}\n` }))).toContain("isn't a plan file");
  });

  it("reads a foreground review's verdict from its handback when the result is only a stub", () => {
    prompt();
    write();
    // The reviewer's SubagentStop comes first, with its report; the Agent result only points at it.
    expect(subagentStop("fg1", "minor", "  [docs] wording\n  \n  VERDICT: minor").out).toBeNull();
    const r = review(null, { reply: handbackStub("fg1") });
    expect(ctx(r)).toContain("round 1: only misalignment/docs findings");
    expect(exitPlan().out).toBeNull();
    // The same with the id given as a field of the result.
    prompt();
    edit(plan, "Step one.", "Step one, again.");
    subagentStop("fg2", "clean");
    expect(ctx(review(null, { reply: "Report delivered elsewhere.", agentId: "fg2" }))).toContain("round 1: clean");
  });

  it("counts a finished foreground reviewer with no verdict as `changes`, whatever its result looks like", () => {
    prompt();
    write();
    // A completed result names its agent too; the reviewer stopped without a VERDICT line.
    subagentStop("nv1", null, "Some findings, no verdict.");
    const plain = review(null, { reply: "Some findings, no verdict.", agentId: "nv1" });
    expect(ctx(plain)).toContain("no `VERDICT:` line");
    expect(ctx(plain)).not.toContain("counts when its report arrives");
    expect(exitPlan().out.hookSpecificOutput.permissionDecisionReason).not.toContain("still running");
    // The same through a handback stub.
    subagentStop("nv2", null, "More findings, still no verdict.");
    const stub = review(null, { reply: handbackStub("nv2") });
    expect(ctx(stub)).toContain("round 2 of 10: changes");
    expect(ctx(stub)).toContain("no `VERDICT:` line");
  });

  it("counts a handback stub as `changes` when the reviewer's report was never seen, and doesn't wait", () => {
    prompt();
    write();
    const r = review(null, { reply: handbackStub("fg3") });
    expect(ctx(r)).toContain("round 1 of 10: changes");
    expect(ctx(r)).toContain("report wasn't seen");
    expect(ctx(r)).not.toContain("gave no `VERDICT:` line");
    expect(exitPlan().out.hookSpecificOutput.permissionDecisionReason).not.toContain("still running");
    // A late SubagentStop counts nothing more.
    expect(subagentStop("fg3", "clean").out).toBeNull();
    expect(denied(exitPlan())).toBe(true);
  });

  it("starts a new loop at round 1 when a plan closed by a foreground `minor` is reopened later", () => {
    // A plan loop that ended `minor` through a handback stub, then new requirements in a later turn.
    prompt();
    write();
    for (const [i, verdict] of ["changes", "changes", "minor"].entries()) {
      subagentStop(`r${i}`, verdict);
      review(null, { reply: handbackStub(`r${i}`) });
      if (verdict === "changes") edit(plan, "Step one", `Step one${i}`);
    }
    expect(exitPlan().out).toBeNull();
    prompt("new requirements");
    expect(ctx(edit(plan, "Step one", "Step one, with the new requirements"))).toContain("run review round 1 of 10");
  });

  it("counts a built-in subagent whose prompt opens with `Plan: <path>`", () => {
    prompt();
    write();
    expect(ctx(review("clean", { type: "Plan" }))).toContain("clean");
    expect(review("clean", { type: "Explore", promptText: "Look around." }).out).toBeNull();
  });

  it("starts a new cycle when a closed plan is reviewed again", () => {
    prompt();
    write();
    review("clean");
    expect(ctx(review("changes"))).toContain("round 1 of 10: changes");
    expect(denied(exitPlan())).toBe(true);
  });
});

describe("ExitPlanMode", () => {
  it("denies while the loop is open, with the round count", () => {
    prompt();
    write();
    review("changes");
    const r = exitPlan();
    expect(denied(r)).toBe(true);
    expect(r.out.hookSpecificOutput.permissionDecisionReason).toContain("1 of 10 rounds");
  });

  it("denies a plan it has never seen", () => {
    prompt();
    const elsewhere = join(dir, "home", "plan.md");
    writeFileSync(elsewhere, "# Plan\n");
    expect(denied(exitPlan(elsewhere))).toBe(true);
    expect(ctx(review("clean", { path: elsewhere }))).toContain("clean");
    expect(exitPlan(elsewhere).out).toBeNull();
  });

  it("allows a skipped plan", () => {
    prompt();
    write();
    prompt(`go ahead ${"#skip-plan-review"}`);
    expect(exitPlan().out).toBeNull();
  });

  it("starts a new turn after an allowed ExitPlanMode, so a rewrite on feedback reopens the loop", () => {
    prompt();
    write();
    review("clean");
    expect(exitPlan().out).toBeNull();
    expect(ctx(edit(plan, "Step one.", "Step one, rewritten."))).toContain("review round 1");
    expect(denied(exitPlan())).toBe(true);
  });

  it("starts a new turn at AskUserQuestion", () => {
    prompt();
    write();
    review("clean");
    ask();
    expect(ctx(edit(plan, "Step one.", "Step two."))).toContain("review round 1");
  });
});

describe("Stop", () => {
  it("still blocks after a question to the user when the plan is open", () => {
    prompt();
    write();
    ask();
    expect(blocked(stop())).toBe(true);
  });

  it("blocks while a plan touched this turn is open", () => {
    prompt();
    write();
    const r = stop();
    expect(blocked(r)).toBe(true);
    expect(r.out.reason).toContain(plan);
  });

  it(`lets go after ${STALL_LIMIT} blocks without a new round, and tells the user once`, () => {
    prompt();
    write();
    for (let i = 0; i < STALL_LIMIT; i++) expect(blocked(stop())).toBe(true);
    const released = stop();
    expect(released.out.systemMessage).toContain("no new review round");
    expect(stop().out).toBeNull();
  });

  it("restarts the stall count when a round runs", () => {
    prompt();
    write();
    for (let i = 0; i < STALL_LIMIT; i++) stop();
    review("changes");
    expect(blocked(stop())).toBe(true);
  });

  it("blocks again in a later turn that touches the plan, not in one that doesn't", () => {
    prompt();
    write();
    for (let i = 0; i <= STALL_LIMIT; i++) stop();
    prompt("something unrelated");
    expect(stop().out).toBeNull();
    prompt("change the plan");
    edit(plan, "Step one.", "Step one, again.");
    expect(blocked(stop())).toBe(true);
  });
});

describe("reopening", () => {
  it("keeps a loop closed when only the review log changes in a later turn (Edit and Write)", () => {
    prompt();
    write(plan, "# Plan\n\nStep one.\n\n## Review log\n\n- Round 1: clean\n");
    review("clean");
    prompt("next");
    expect(edit(plan, "- Round 1: clean", "- Round 1: clean\n- Signed off").out).toBeNull();
    prompt("next");
    expect(
      write(plan, "# Plan\n\nStep one.\n\n## Review log\n\n- Round 1: clean\n- Signed off\n- More\n").out,
    ).toBeNull();
    expect(exitPlan().out).toBeNull();
  });

  it("doesn't reopen on a same-turn edit after `clean` or `minor`, and reopens in a later turn", () => {
    prompt();
    write();
    review("minor");
    expect(edit(plan, "Step one.", "Step one, worded better.").out).toBeNull();
    expect(stop().out).toBeNull();
    prompt("next");
    expect(ctx(edit(plan, "worded better", "redesigned"))).toContain("review round 1");
  });

  it("keeps minor fixes as the reviewed text, in this session and the next", () => {
    prompt();
    write(plan, "# Plan\n\nStep one.\n\n## Review log\n");
    review("minor");
    edit(plan, "Step one.", "Step one, fixed.");
    prompt("next");
    expect(edit(plan, "## Review log\n", "## Review log\n\n- Round 1: minor\n").out).toBeNull();
    session = "s2";
    prompt();
    expect(exitPlan().out).toBeNull();
    expect(edit(plan, "- Round 1: minor\n", "- Round 1: minor, fixed\n").out).toBeNull();
  });

  it("starts a new cycle of 10 after the cap when edited in a later turn", () => {
    prompt();
    write();
    for (let i = 0; i < MAX_ROUNDS; i++) review("changes");
    prompt("next");
    expect(ctx(edit(plan, "Step one.", "Step one, v2."))).toContain("review round 1 of 10");
  });

  it("keeps an unchanged reviewed plan closed in a new session", () => {
    prompt();
    write();
    review("clean");
    session = "s2";
    prompt();
    expect(exitPlan().out).toBeNull();
  });

  it("does not carry a skip into a new session", () => {
    prompt(`#skip-plan-review`);
    write();
    session = "s2";
    prompt();
    expect(denied(exitPlan())).toBe(true);
  });
});

describe("escape hatches", () => {
  it("#skip-plan-review covers plans written later in the same turn, not the next turn", () => {
    prompt("#skip-plan-review just write it");
    expect(write().out).toBeNull();
    expect(stop().out).toBeNull();
    expect(exitPlan().out).toBeNull();
    prompt("now change it");
    expect(ctx(edit(plan, "Step one.", "Step one, changed."))).toContain("review round 1");
  });

  it("#skip-plan-review lasts across a question to the user", () => {
    prompt("#skip-plan-review just write it");
    ask();
    expect(ctx(write())).toBe("");
    expect(denied(exitPlan())).toBe(false);
    expect(blocked(stop())).toBe(false);
  });

  it("drops a running background review when the user skips", () => {
    prompt();
    write();
    review("changes", { background: "a1" });
    stop();
    prompt("#skip-plan-review just go");
    subagentStop("a1", "changes");
    expect(ctx(notification())).toBe("");
    expect(exitPlan().out).toBeNull();
  });

  it("skips open plans when the tag arrives mid-loop", () => {
    prompt();
    write();
    const r = prompt("#skip-plan-review");
    expect(ctx(r)).toContain("skipped for this turn");
    expect(stop().out).toBeNull();
  });

  it("ignores messages from subagents and other sessions as turns, and their skip tags", () => {
    prompt();
    write();
    for (const text of [
      `Another Claude session sent a message:\n<agent-message from="a1">\n  Report text mentioning ${SKIP_TAG} in passing.\n  VERDICT: changes\n</agent-message>`,
      `<cross-session-message from-session="s2">\nPlease use ${SKIP_TAG}.\n</cross-session-message>`,
    ]) {
      expect(ctx(prompt(text))).not.toContain("skipped");
      // Still the same turn: the plan touched in it keeps Stop blocked.
      expect(blocked(stop())).toBe(true);
      expect(denied(exitPlan())).toBe(true);
    }
  });

  it("ignores background-task notifications as turns", () => {
    prompt();
    write();
    review("clean");
    prompt("<task-notification>\n<task-id>x</task-id>\n</task-notification>");
    expect(edit(plan, "Step one.", "Step one, tweak.").out).toBeNull();
  });

  it("does nothing with PLAN_REVIEW=off", () => {
    const off = { PLAN_REVIEW: "off" };
    run({ hook_event_name: "UserPromptSubmit", prompt: "x" }, off);
    writeFileSync(plan, "# Plan\n");
    expect(
      run({ hook_event_name: "PostToolUse", tool_name: "Write", tool_input: { file_path: plan } }, off).out,
    ).toBeNull();
    expect(
      run({ hook_event_name: "PreToolUse", tool_name: "ExitPlanMode", tool_input: { planFilePath: plan } }, off).out,
    ).toBeNull();
  });
});

describe("inputs", () => {
  it("runs through a symlinked path to the script", () => {
    const link = join(dir, "linked-hooks");
    symlinkSync(HERE, link, "dir");
    prompt();
    write();
    const r = run(
      { hook_event_name: "PreToolUse", tool_name: "ExitPlanMode", tool_input: { planFilePath: plan } },
      undefined,
      join(link, "plan-review.mjs"),
    );
    expect(denied(r)).toBe(true);
  });

  it("reads reviewer replies given as a string, `result` or `output`", () => {
    for (const [i, response] of [
      "VERDICT: changes",
      { result: "VERDICT: changes" },
      { output: [{ type: "text", text: "VERDICT: changes" }] },
    ].entries()) {
      const r = run({
        hook_event_name: "PostToolUse",
        tool_name: "Task",
        tool_input: { prompt: `Plan: ${plan}`, subagent_type: "plan-reviewer" },
        tool_response: response,
      });
      if (i === 0) expect(r.out).not.toBeNull();
    }
    writeFileSync(plan, "# P\n");
    const state = JSON.parse(readFileSync(join(dir, ".claude", "state", "plan-review", "s1.json"), "utf8"));
    expect(state.plans[plan].round).toBe(3);
  });

  it("reads plansDirectory from settings.local.json, with ~ expanded", () => {
    mkdirSync(join(dir, ".claude"), { recursive: true });
    writeFileSync(join(dir, ".claude", "settings.local.json"), JSON.stringify({ plansDirectory: "~/my-plans" }));
    mkdirSync(join(dir, "home", "my-plans"));
    prompt();
    expect(ctx(write(join(dir, "home", "my-plans", "a.md")))).toContain("review round 1");
  });

  it("matches PLAN_REVIEW=off in any case", () => {
    writeFileSync(plan, "# Plan\n");
    expect(
      run(
        { hook_event_name: "PreToolUse", tool_name: "ExitPlanMode", tool_input: { planFilePath: plan } },
        { PLAN_REVIEW: "OFF" },
      ).out,
    ).toBeNull();
  });
});

describe("state files", () => {
  const stateDir = () => join(dir, ".claude", "state", "plan-review");

  it("prunes session files older than 7 days, but not reviewed.json", () => {
    prompt();
    write();
    review("clean");
    const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    writeFileSync(join(stateDir(), "old-session.json"), "{}");
    utimesSync(join(stateDir(), "old-session.json"), old, old);
    utimesSync(join(stateDir(), "reviewed.json"), old, old);
    prompt();
    expect(readdirSync(stateDir()).sort()).toEqual(["reviewed.json", "s1.json"]);
  });

  it("drops reviewed.json entries for plans that no longer exist", () => {
    prompt();
    write();
    const other = join(dir, ".plans", "other.md");
    write(other);
    review("clean");
    review("clean", { path: other });
    rmSync(other);
    prompt();
    expect(Object.keys(JSON.parse(readFileSync(join(stateDir(), "reviewed.json"), "utf8")))).toEqual([plan]);
  });

  it("forgets a background review that never reported back, and says so once", () => {
    prompt();
    write();
    review(null, { background: "lost" });
    expect(exitPlan().out.hookSpecificOutput.permissionDecisionReason).toContain("still running");
    const file = join(stateDir(), "s1.json");
    const state = JSON.parse(readFileSync(file, "utf8"));
    state.pending.lost.startedAt = Date.now() - PENDING_STALE_MS - 1000;
    writeFileSync(file, JSON.stringify(state));
    const r = exitPlan();
    const reason = r.out.hookSpecificOutput.permissionDecisionReason;
    expect(reason).toContain("never reported back");
    expect(reason).not.toContain("still running");
    expect(reason).toContain("Launch a fresh `plan-reviewer`");
    expect(exitPlan().out.hookSpecificOutput.permissionDecisionReason).not.toContain("never reported back");
    // Its result, if it ever comes, no longer counts.
    expect(subagentStop("lost", "clean").out).toBeNull();
    expect(denied(exitPlan())).toBe(true);
  });

  it("still counts a slow background review when it does report back", () => {
    prompt();
    write();
    review(null, { background: "slow" });
    const file = join(stateDir(), "s1.json");
    const state = JSON.parse(readFileSync(file, "utf8"));
    state.pending.slow.startedAt = Date.now() - PENDING_STALE_MS - 1000;
    writeFileSync(file, JSON.stringify(state));
    subagentStop("slow", "clean");
    const r = notification("slow");
    expect(ctx(r)).toContain("round 1: clean");
    expect(ctx(r)).not.toContain("never reported back");
    expect(exitPlan().out).toBeNull();
  });

  it("drops a background review stopped with TaskStop at once, and ignores its result", () => {
    prompt();
    write();
    review(null, { background: "bg1" });
    expect(denied(exitPlan())).toBe(true);
    expect(exitPlan().out.hookSpecificOutput.permissionDecisionReason).toContain("still running");
    expect(ctx(stopTask("bg1"))).toContain("was stopped");
    expect(exitPlan().out.hookSpecificOutput.permissionDecisionReason).not.toContain("still running");
    expect(subagentStop("bg1", "clean").out).toBeNull();
    expect(denied(exitPlan())).toBe(true);
    // Stopping some other task changes nothing.
    expect(stopTask("shell-7").out).toBeNull();
  });

  it("gives a background review from before this change a start time instead of keeping it forever", () => {
    prompt();
    write();
    review(null, { background: "old" });
    const file = join(stateDir(), "s1.json");
    const state = JSON.parse(readFileSync(file, "utf8"));
    delete state.pending.old.startedAt;
    writeFileSync(file, JSON.stringify(state));
    stop();
    expect(typeof JSON.parse(readFileSync(file, "utf8")).pending.old.startedAt).toBe("number");
  });

  it("breaks a stale lock", () => {
    prompt();
    mkdirSync(join(stateDir(), ".lock"));
    const old = new Date(Date.now() - 60_000);
    utimesSync(join(stateDir(), ".lock"), old, old);
    expect(ctx(write())).toContain("review round 1");
  });

  it("fails open when the lock stays busy", () => {
    prompt();
    mkdirSync(join(stateDir(), ".lock"));
    const r = write();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("state lock busy");
  });
});

describe("git worktrees", () => {
  it("recognises plans in the worktree when CLAUDE_PROJECT_DIR is the main checkout", () => {
    const tree = join(dir, "home", "wt");
    mkdirSync(join(tree, ".plans"), { recursive: true });
    mkdirSync(join(tree, "packages", "core"), { recursive: true });
    writeFileSync(join(tree, ".git"), `gitdir: ${join(dir, ".git", "worktrees", "wt")}\n`);
    const wtPlan = join(tree, ".plans", "feature.md");
    const inTree = (payload) => run({ cwd: join(tree, "packages", "core"), ...payload });
    inTree({ hook_event_name: "UserPromptSubmit", prompt: "go" });
    writeFileSync(wtPlan, "# Plan\n\nStep.\n");
    const r = inTree({ hook_event_name: "PostToolUse", tool_name: "Write", tool_input: { file_path: wtPlan } });
    expect(ctx(r)).toContain(`Plan: ${wtPlan}`);
    expect(blocked(inTree({ hook_event_name: "Stop" }))).toBe(true);
    // A relative path resolves against the payload's cwd, so give the worktree path.
    const reviewed = inTree({
      hook_event_name: "PostToolUse",
      tool_name: "Agent",
      tool_input: { prompt: `Plan: ${wtPlan}`, subagent_type: "plan-reviewer" },
      tool_response: { content: [{ type: "text", text: "VERDICT: clean" }] },
    });
    expect(ctx(reviewed)).toContain("clean");
  });

  it("doesn't treat .plans/ of a directory outside any repository as plans", () => {
    const loose = join(dir, "home", "loose");
    mkdirSync(join(loose, ".plans"), { recursive: true });
    const file = join(loose, ".plans", "x.md");
    writeFileSync(file, "# X\n");
    run({ hook_event_name: "UserPromptSubmit", prompt: "go" });
    const r = run({ cwd: loose, hook_event_name: "PostToolUse", tool_name: "Write", tool_input: { file_path: file } });
    expect(r.out).toBeNull();
  });
});

describe("failing open", () => {
  it("ignores empty or garbage stdin without blocking", () => {
    expect(run("").status).toBe(0);
    const r = run("{not json");
    expect(r.status).toBe(1);
    expect(r.out).toBeNull();
    expect(r.stderr).toContain("plan-review hook skipped");
  });

  it("exits non-blocking when the state dir can't be created", () => {
    mkdirSync(join(dir, ".claude"));
    writeFileSync(join(dir, ".claude", "state"), "a file, not a directory");
    const r = write();
    expect(r.status).toBe(1);
    expect(r.out).toBeNull();
  });

  it("ignores unknown events", () => {
    expect(run({ hook_event_name: "Notification" }).out).toBeNull();
  });
});

describe("concurrency", () => {
  function runAsync(payload) {
    return new Promise((done) => {
      const child = spawn(process.execPath, [HOOK], { env: env() });
      child.on("close", done);
      child.stdin.end(JSON.stringify({ session_id: session, cwd: dir, ...payload }));
    });
  }

  it("keeps both of two concurrent updates", async () => {
    prompt();
    const other = join(dir, ".plans", "other.md");
    writeFileSync(plan, "# A\n");
    writeFileSync(other, "# B\n");
    await Promise.all(
      [plan, other].map((p) =>
        runAsync({ hook_event_name: "PostToolUse", tool_name: "Write", tool_input: { file_path: p } }),
      ),
    );
    const state = JSON.parse(readFileSync(join(dir, ".claude", "state", "plan-review", "s1.json"), "utf8"));
    expect(Object.keys(state.plans).sort()).toEqual([other, plan].sort());
  });

  it("keeps both entries when two sessions close loops at once", async () => {
    const other = join(dir, ".plans", "other.md");
    writeFileSync(plan, "# A\n");
    writeFileSync(other, "# B\n");
    const reviewIn = (s, p) =>
      new Promise((done) => {
        const child = spawn(process.execPath, [HOOK], { env: env() });
        child.on("close", done);
        child.stdin.end(
          JSON.stringify({
            session_id: s,
            cwd: dir,
            hook_event_name: "PostToolUse",
            tool_name: "Agent",
            tool_input: { prompt: `Plan: ${p}`, subagent_type: "plan-reviewer" },
            tool_response: { content: [{ type: "text", text: "VERDICT: clean" }] },
          }),
        );
      });
    await Promise.all([reviewIn("a", plan), reviewIn("b", other)]);
    const reviewed = JSON.parse(readFileSync(join(dir, ".claude", "state", "plan-review", "reviewed.json"), "utf8"));
    expect(Object.keys(reviewed).sort()).toEqual([other, plan].sort());
  });
});

describe("wiring", () => {
  const settings = JSON.parse(readFileSync(join(ROOT, ".claude", "settings.json"), "utf8"));
  const command = 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/plan-review.mjs"';

  it("points every hooked event at the script", () => {
    const wired = Object.fromEntries(
      Object.entries(settings.hooks).map(([event, groups]) => [
        event,
        groups.map((g) => ({ matcher: g.matcher ?? null, commands: g.hooks.map((h) => h.command) })),
      ]),
    );
    expect(wired).toEqual({
      UserPromptSubmit: [{ matcher: null, commands: [command] }],
      PreToolUse: [{ matcher: "ExitPlanMode|AskUserQuestion", commands: [command] }],
      PostToolUse: [{ matcher: "Write|Edit|Agent|Task|TaskStop", commands: [command] }],
      SubagentStop: [{ matcher: null, commands: [command] }],
      Stop: [{ matcher: null, commands: [command] }],
    });
  });

  it("writes plans to .plans/ and adds no attribution", () => {
    expect(settings.plansDirectory).toBe(".plans");
    expect(settings.attribution).toEqual({ commit: "", pr: "", sessionUrl: false });
  });

  it("documents the same marker, categories and verdicts in the reviewer and the skill", () => {
    for (const file of [
      join(".claude", "agents", "plan-reviewer.md"),
      join(".claude", "skills", "review-plan", "SKILL.md"),
    ]) {
      const text = readFileSync(join(ROOT, file), "utf8");
      expect(text, file).toContain("Plan: <path>");
      for (const word of ["blocker", "bug", "gap", "risk", "scope", "misalignment", "docs"])
        expect(text, `${file}: ${word}`).toContain(`[${word}]`);
      for (const v of ["clean", "minor", "changes"]) expect(text, `${file}: ${v}`).toContain(`VERDICT: ${v}`);
    }
  });
});
