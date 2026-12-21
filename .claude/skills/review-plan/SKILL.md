---
name: review-plan
description: Run the plan review loop on a plan file (fresh plan-reviewer subagents, at most 10 rounds, stop on a clean or minor-only round). Use after writing or changing a plan in .plans/ or in plan mode, before showing it to the user.
argument-hint: "[plan path]"
---

Run the plan review loop from `AGENTS.md` on the plan at `$ARGUMENTS` (if empty: the plan you wrote or changed most recently this session, under `.plans/` or plan mode's plan file).

Each round:

1. Launch a **new** `plan-reviewer` subagent (never resume an earlier one) and wait for its result; a background reviewer's round counts when it finishes. Its prompt's first line is exactly `Plan: <path>` with the plan's absolute path, followed by the user's request in their own words and anything the reviewer must not re-litigate (decisions the user already made). If `plan-reviewer` isn't available, use a read-only built-in subagent with the same first line and this brief:

   > Review the plan once with fresh eyes; don't edit anything. Check that it does what the user asked and only that, that each step is feasible against the repo, that tests/CI/docs are covered, and that risks and open questions are named. One line per finding: a tag, the place in the plan, what to change. Substantive tags: `[blocker]`, `[bug]`, `[gap]`, `[risk]`, `[scope]`. Minor tags: `[misalignment]` (wording disagreements fixed by editing text), `[docs]`. Out-of-scope ideas go under `Follow-ups`. End with exactly one line: `VERDICT: clean`, `VERDICT: minor` or `VERDICT: changes`.

2. Act on the verdict (the hook tells you the round number):
   - `VERDICT: changes`: fix every substantive finding in the plan. Where a fix concerns code the plan describes, name the test that will fail first. Then run the next round.
   - `VERDICT: minor`: fix the misalignment and docs findings (text only), then stop.
   - `VERDICT: clean`: stop.
   - After round 10, stop whatever the verdict: add what's unresolved to the plan's open questions.
3. Append one line to the plan's `## Review log`: `- Round N: <verdict> (<counts by tag>); <what changed>`.

When the loop ends, show the plan to the user for sign-off (plan mode's prompt does this; otherwise put the plan in your reply) and say how many rounds ran.

If a reviewer finding is wrong, don't argue with it in the plan: note why in the log line and move on. If the same finding comes back twice, the plan's wording is the problem; make the reason explicit in the plan.
