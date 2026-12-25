@AGENTS.md

## Claude Code

Everything above applies. What's specific to Claude Code:

- **Plan review hook.** `.claude/hooks/plan-review.mjs` (wired in `.claude/settings.json`) enforces the plan review loop. It counts rounds from `plan-reviewer` subagent calls (a background reviewer counts when it finishes), reads each reviewer's last `VERDICT:` line, and until the loop ends it denies `ExitPlanMode` and blocks the end of a turn that touched the plan while no review is running (it lets go after 3 reminders with no new round). A reviewer's prompt must start with `Plan: <path>`; wait for its result before the next round. Only the prompt's first line names the plan, so later lines can quote anything. A foreground reviewer whose result only says its report was handed back separately is counted from that report (kept at its `SubagentStop`). A background reviewer stopped with `TaskStop`, or that hasn't reported back after an hour, is dropped, with a note to run that round again. In a git worktree, the worktree's `.plans/` (and its `plansDirectory` setting) counts even when `CLAUDE_PROJECT_DIR` names the main checkout. Its state is in `.claude/state/` under `CLAUDE_PROJECT_DIR` (gitignored), and `reviewed.json` drops plans that no longer exist.
- **Skipping it.** Type `#skip-plan-review` in your prompt to skip the loop for that turn (only a prompt you type counts: a subagent's hand-back, another session's message or a task notification that quotes the tag doesn't, and none of them starts a turn) (including after questions the agent asks you); a review still running is dropped. `PLAN_REVIEW=off` (shell, or the `env` block of `.claude/settings.local.json`) or `"disableAllHooks": true` turns it off. Don't skip on your own; only the user does.
- **Skills.** `/review-plan [path]` runs the plan loop; `/review-pr` runs the PR loop through opening the PR and getting CI green.
- **Subagents.** `plan-reviewer` (read-only) and `code-reviewer` (reads, runs `git` and tests, edits nothing).
- **Plans** are written to `.plans/` (`plansDirectory`), and `attribution` is set so commits and PRs carry no trailers or session links.
- **Package guides.** Claude Code may not load `packages/*/AGENTS.md` on its own: read the one for the package you're changing.
