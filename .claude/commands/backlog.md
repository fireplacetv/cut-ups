---
description: Add, move, block, unblock, edit or drop docs/BACKLOG.md items from a plain-words request, and open one PR for the user to merge. With no arguments, review the backlog and propose changes. Never merges.
argument-hint: "[changes in plain words, e.g. add \"export as markdown\" after B-004; block B-006 until ...]"
---

You maintain `docs/BACKLOG.md`, the queue `/next-task` works from. Read its header and
`CLAUDE.md` first: the header defines the item format, statuses and the Next id rule.

The request is: `$ARGUMENTS`

## Operations

| Operation | What to do |
|---|---|
| **add** | Draft a full item (see below). Give it the Next id; for several adds, consecutive ids in request order. Place it where the user said ("top", "after B-004", "before B-002"); if they said nothing, put it at the bottom of Open and say so. |
| **move** | Move the whole block. Never renumber anything. |
| **block** | Set `- **Status:** blocked` and add `- **Blocked:** <why, and what unblocks it>` after the Status line. |
| **unblock** | Set the status back to `open` and delete the `Blocked:` line. |
| **edit** | Change only the fields the user named. If the acceptance check changes, show old and new in your report. |
| **drop** | Delete the whole block (from its `###` heading to the next item). Do not change the Next id line: ids are never reused. |

Refuse **shipping** an item: the implementer's PR deletes it on merge. Say so.

Refuse move, edit, block or drop for an item that is **in flight**. That means it has a
branch (`git branch -r --list "origin/claude/<id>*"`, lowercase id included) or an open PR
(`gh pr list --search "<id>"`): its PR deletes the block, so the change would conflict or be
lost. Report it and carry on with the other operations.

## Drafting a new item

- **Title:** short and imperative.
- **Where:** read the code and name real files and functions (`src/cutup.js`'s `tokenize()`,
  not "the tokenizer"). Check that each one exists.
- **Problem:** one or two sentences on what is wrong or missing today.
- **Acceptance check:** testable, in the style of the existing items. Cover:
  - the observable behavior that proves it is done;
  - the golden masters: "no diff", or "may change only for inputs that ..." and how the diff
    must show it;
  - which regression tests to add, if the behavior is testable in Node;
  - `Manual UI check required.` if any part can only be seen in the browser. `/next-task`
    sends those to the tester agent.
- Any change to cut-up output must respect the invariants in `CLAUDE.md`. Say so in the check
  when it is relevant.

If the request is too vague to write a testable acceptance check, ask the user one specific
question before making any change. Don't invent scope.

## Steps

1. **Branch in a worktree, not the user's checkout.**
   ```bash
   git fetch origin
   git worktree add .claude/worktrees/backlog-<slug> -b claude/backlog-<slug> origin/main
   ```
   Do all the work below in that worktree.
2. **Check what is in flight** for every existing item the request touches (see above).
3. **Edit `docs/BACKLOG.md`.** Make all of the operations in this one change. If you added
   items, bump the `**Next id: B-NNN.**` line once, past the last id you used. Touch nothing
   else.
4. **Validate.** Run `node tests/check-backlog.js`. If it fails, fix it before going on.
5. **Commit, push and open the PR.**
   ```bash
   git commit -am "Backlog: <short summary>"   # end with your Co-Authored-By trailer
   git push -u origin claude/backlog-<slug>
   gh pr create --base main --title "Backlog: <short summary>" --body "<body>"
   ```
   The body lists each operation in one line, gives the full text of every new or edited
   item, and ends with exactly:
   `🤖 Generated with [Claude Code](https://claude.com/claude-code)`
6. **Clean up.** `git worktree remove .claude/worktrees/backlog-<slug>`.
7. **Report in chat** so the user can review without opening GitHub:
   - the PR URL;
   - one line per operation, including any refused, with the reason;
   - the full text of each new item, with its acceptance check;
   - the merge command: `gh pr merge <number> --squash --delete-branch`.

## With no arguments: review

Don't change anything at first. Read the backlog and the code, then report:
- items whose `Where` names files or functions that no longer exist;
- items the code suggests are already done (give the evidence);
- acceptance checks that aren't testable, or that say nothing about golden masters or manual
  UI checks;
- items that are in flight;
- if the order looks wrong, say why (for example, one item depends on another below it).

End with the operations you propose, as a `/backlog ...` line the user can run or edit.

## Rules

- One PR per run, containing every operation in it.
- Edit only `docs/BACKLOG.md`.
- Never push to `main`, never force-push, never merge. The user merges.
