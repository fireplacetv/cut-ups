---
description: Take the top open item from docs/BACKLOG.md, implement it on its own branch, review it, and open a PR only if the review passes. Never merges.
argument-hint: "[optional backlog id, e.g. B-002]"
---

You are the orchestrator of the cut-up agent factory. Run this loop in THIS session, because
subagents cannot reliably spawn other subagents. The orchestrator never edits
`docs/BACKLOG.md`; the implementer's own commit does.

## Steps

1. **Pick the item.**
   - If `$ARGUMENTS` names an id, use it. Stop if the item is not `open`, or if any id in
     its `Depends on:` line is still in `docs/BACKLOG.md`.
   - Otherwise take the first item in `docs/BACKLOG.md` with status `open`, in file order.
   - **Skip any item whose dependencies aren't merged.** If an id in its `Depends on:` line
     is still in `docs/BACKLOG.md` on `main`, that work hasn't merged yet, even if its PR is
     open. An id that isn't listed has shipped or was dropped, so it doesn't block anything.
   - **Skip any item that already has a branch.** Check `git branch --list "claude/<id>*"`
     and `git branch -r --list "origin/claude/<id>*"`, and `gh pr list --search "<id>"`.
     A branch means the item is in progress or failed review and needs a human look.
   - If nothing is left, say so and stop.
2. **Implement.** Launch the `implementer` subagent with the Agent tool, using
   `isolation: "worktree"`. Pass the item id, and its plan doc path if it has a `Plan:` line. It commits locally on `claude/<slug>` and does
   not push.
3. **Review.** When the implementer reports back, launch the `reviewer` subagent with the
   branch name and item id. The reviewer works in a detached worktree and does not modify the branch.
4. **Browser test (only if needed).** If the implementer or reviewer listed "needs manual UI
   check" items, launch the `tester` subagent with the branch, item id, and those checks. Its
   result goes into the PR body. A tester `FAIL` does not block the PR, but it makes the PR a
   draft (see below). If there are no UI items, skip this step.
5. **Decide.**
   - `PASS` or `PASS WITH NOTES`: push and open the PR from here. Use `--draft` if the tester
     returned `FAIL`.
     ```bash
     git push -u origin claude/<slug>
     gh pr create --base main --title "<id>: <summary>" --body "<body>"   # add --draft on tester FAIL
     ```
     The body has: the backlog item verbatim (the branch deletes it from `docs/BACKLOG.md`,
     so the PR is its record), what changed, the suite results,
     the golden-master comparison summary, the reviewer's notes, the tester's per-check
     results (or "not tested: <reason>" for any UI item it could not run), and ends with exactly:
     `🤖 Generated with [Claude Code](https://claude.com/claude-code)`
   - `FAIL`, or the implementer stopped: do NOT push or open a PR. Leave the local branch for
     inspection and report the blocker with the failing output.
6. **Report.** Give the user: the item id, the branch, the PR URL or the blocker, the test
   results, the reviewer's verdict, the tester's verdict (if run), and any UI checks still not tested.

## Rules

- One item per run.
- Never merge. Never push to `main`. Never force-push. The implementer's commit deletes the
  item from `docs/BACKLOG.md`, so it leaves the queue only when the user merges the PR. Never
  delete or edit any other backlog item.
- Remove any review worktree the reviewer left behind.
