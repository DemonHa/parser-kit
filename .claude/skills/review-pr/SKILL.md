---
name: review-pr
description: Run the PR review loop for the current branch (fresh code-reviewer subagents until a round is clean or docs-only), then push, open the PR, get CI green and resolve review comments. Use when a change is ready to become a pull request.
argument-hint: "[the PR's purpose]"
---

The user's rule, verbatim:

> Before you open the PR try to do review loops using subagents until there are no more review findings then you can push it up and open the PR if the only finding from the last review was docs only just fix those up and no more review rounds. When you are done and the changes looks good open a PR and wait for the CI to turn green and validate + fix + resolve any review comments

Purpose of the PR: `$ARGUMENTS` (if empty, state it in one sentence from the plan or the commits before you start).

## Before opening the PR

Repeat, with no round cap:

1. Commit your work (conventional commit, **no attribution trailers**).
2. Launch a **new** `code-reviewer` subagent and wait for its result. Its prompt gives the PR's purpose and says to review `git diff main...HEAD` (or `origin/main...HEAD` after `git fetch origin main`).
3. Act on its verdict:
   - `VERDICT: changes` (in this loop that includes any `[misalignment]`): fix each finding. **Every code or behaviour fix comes with a test that failed before the fix**; run it to see it fail, then fix. Then run the next round.
   - `VERDICT: minor` (only `[docs]` findings): fix them; no more rounds.
   - `VERDICT: clean`: done.
4. Findings outside the PR's purpose don't go into the loop: collect them as Follow-ups for the PR body.

## Open the PR

1. Run `pnpm lint`, `pnpm types:check`, `pnpm build`, `pnpm test`, `bash scripts/verify-packages.sh`. Add a changeset if a published package changed for users.
2. Push the branch (never `main`) and open the PR against `main`. Title: a conventional-commit line. Body: summary, approach, how it's tested, Follow-ups. No "generated with" line and no session link.

## After opening

1. Wait for CI. Fix any failure with a new commit (never force-push an open PR) and push again. The advisory `sql-oracles` workflow's `mysql`, `sqlite` and `sqlserver` jobs and the advisory `prisma-oracle` workflow's `Prisma oracle` job are the exception for infrastructure failures (MySQL and SQL Server: an image pull, a server that won't start; SQLite and Prisma: an install or a WASM load failure): re-run the failed job once, and if it persists, name it in the PR body instead of looping. A real oracle failure is fixed like any other.
2. For each review comment: check whether it's right. Fix it (with a failing-first test for code), or reply with the reason it doesn't apply. Then resolve the thread.
3. Repeat until CI is green (apart from a persistent infrastructure failure of a `sql-oracles` or `prisma-oracle` job, named in the PR body; a skipped job is not a failure) and no comment is open. Never merge, and never publish.
