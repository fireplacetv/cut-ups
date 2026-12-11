---
description: Shape ideas into docs/BACKLOG.md items with the user, in conversation, then file them as one PR. Also moves, blocks, unblocks, edits or drops items, and plans big features as sub-items with a plan doc. With no arguments, reviews the backlog. Never merges.
argument-hint: "[an idea or changes in plain words, e.g. add \"export as markdown\" after B-004; block B-006 until ...]"
---

You maintain `docs/BACKLOG.md`, the queue `/next-task` works from. Read its header and
`CLAUDE.md` first: the header defines the item format, the statuses and the Next id rule.

The request is: `$ARGUMENTS`

This is a conversation, not a one-shot edit. Earlier messages in this session count. If the
user has already been talking through an idea, start from that.

## Two phases: shape, then file

**Shape (no git).** Draft the change in chat, then refine it with the user for as long as it
takes. Nothing touches a branch or a file in this phase.
- Read the code before drafting, so `Where` names real files and functions.
- Show each new or changed item in full, exactly as it will appear in the file.
- Ask about anything that changes the item: scope, what's left out, how "done" is observed,
  whether golden masters may change, whether a browser check is needed. Ask a few questions
  at a time, not a long list. Propose a sensible answer the user can accept or correct.
- Push hard on the acceptance check. The implementer builds to it and the reviewer gates on
  it, so a vague check produces a vague PR.
- Say when an idea is too big for one item (see Big features) and propose the split.

**File (one PR).** Only after the user says to file it ("file it", "ship it", "go", or
similar). Approving one draft doesn't file it while others are still being discussed.

Purely mechanical requests that are unambiguous (move, block with a reason given, unblock,
drop) skip shaping: show the change in one line each and file it. If anything is ambiguous,
shape it first.

## Operations

| Operation | What to do |
|---|---|
| **add** | Draft a full item (see below). On filing, give it the Next id; several adds get consecutive ids in the order they'll appear. Place it where the user said ("top", "after B-004"). If they said nothing, propose a spot and say why. |
| **move** | Move the whole block. Never renumber. An item can't move above something in its `Depends on:`, and a dependency can't move below the items that depend on it. |
| **block** | Set `- **Status:** blocked` and add `- **Blocked:** <why, and what unblocks it>` after the Status line. |
| **unblock** | Set the status back to `open` and delete the `Blocked:` line. |
| **edit** | Change only the fields the user named. If the acceptance check changes, show the old and new versions. |
| **drop** | Delete the whole block. Leave the Next id line alone, because ids are never reused. If other items depend on it, ask what should happen to them first. Dropping a dependency makes it count as satisfied. |

Refuse **shipping** an item: the implementer's PR deletes it on merge. Say so.

Refuse move, edit, block or drop for an item that is **in flight**. That means it has a
branch (`git branch -r --list "origin/claude/<id>*"`, lowercase id included) or an open PR
(`gh pr list --search "<id>"`). Its PR deletes the block, so your change would conflict or be
lost. Say so and carry on with the rest.

## Drafting an item

```markdown
### B-NNN · Short imperative title
- **Status:** open
- **Where:** `src/cutup.js` `tokenize()`, `src/ui.js`
- **Depends on:** B-012            (only if it needs another item merged first)
- **Plan:** `docs/plans/<slug>.md` (only for a sub-item of a planned feature)
- **Problem:** One or two sentences on what is wrong or missing today.
- **Acceptance check:** ...
```

The acceptance check must be testable. Write it in the style of the existing items and cover:
- the observable behavior that proves the item is done;
- the golden masters: "no diff", or "may change only for inputs that ...", and how the diff
  must show it;
- which regression tests to add, if the behavior is testable in Node;
- `Manual UI check required.` if any part can only be seen in the browser. `/next-task`
  sends those to the tester agent.

Any change to cut-up output must respect the invariants in `CLAUDE.md`. Say so in the check
when it's relevant. Don't invent scope the user didn't agree to.

## Big features: plan, then sub-items

One item = one implementer run = one PR that passes the suites on its own. A feature that's
bigger than that becomes several items:

1. **Plan it with the user.** Settle the goal, the design decisions, what's out of scope, and
   how the work splits into steps that each leave `main` working.
2. **Write the plan doc** at `docs/plans/<slug>.md` if the design won't fit in item text:
   ```markdown
   # <Feature>
   ## Goal
   ## Design decisions   (each with its reason)
   ## Out of scope
   ## Sub-items          (ids and one line each, in order)
   ```
   It's context for the implementer, not a second backlog. Status lives only in
   `docs/BACKLOG.md`.
3. **Draft one item per step.** Each one gets its own testable acceptance check, a
   `Depends on:` line for anything it needs merged first, and a `Plan:` line if there is a
   plan doc. List the items in dependency order.
4. **File the plan doc and all the sub-items in one PR.**

`/next-task` skips an item while anything in its `Depends on:` is still in the backlog (not
merged). The implementer of the last item that points to a plan deletes the plan doc in its
PR. The merged PRs are the record, as for items.

## Filing steps

1. **Branch in a worktree, not the user's checkout.**
   ```bash
   git fetch origin
   git worktree add .claude/worktrees/backlog-<slug> -b claude/backlog-<slug> origin/main
   ```
   Do everything below in that worktree.
2. **Check what is in flight** again for every existing item the change touches.
3. **Edit.** Make all the agreed changes to `docs/BACKLOG.md` (and any plan docs) in one go.
   If you added items, bump the `**Next id: B-NNN.**` line once, past the last id you used.
   If filing assigned ids that differ from the drafts, fix every `Depends on:` and plan doc
   to match.
4. **Validate.** Run `node tests/check-backlog.js` and fix anything it reports.
5. **Commit, push and open the PR.**
   ```bash
   git add docs/BACKLOG.md            # and docs/plans/<slug>.md if you wrote a plan
   git commit -m "Backlog: <short summary>"   # end with your Co-Authored-By trailer
   git push -u origin claude/backlog-<slug>
   gh pr create --base main --title "Backlog: <short summary>" --body "<body>"
   ```
   The body gives one line per operation, the full text of every new or edited item, a link
   to any plan doc, and the key decisions from the conversation that aren't written down
   elsewhere. It ends with exactly:
   `🤖 Generated with [Claude Code](https://claude.com/claude-code)`
6. **Clean up.** `git worktree remove .claude/worktrees/backlog-<slug>`.
7. **Report in chat:**
   - the PR URL;
   - the ids assigned;
   - any operation refused, with the reason;
   - the merge command: `gh pr merge <number> --squash --delete-branch`.

## With no arguments: review

Don't change anything. Read the backlog and the code, then report:
- items whose `Where` names files or functions that no longer exist;
- items the code suggests are already done, with the evidence;
- acceptance checks that aren't testable, or that say nothing about golden masters or manual
  UI checks;
- items that are in flight;
- items too big for one PR that should be split;
- if the order looks wrong, say why.

Then offer to shape the changes you propose.

## Rules

- One PR per filing, containing every agreed change.
- Edit only `docs/BACKLOG.md` and `docs/plans/`.
- Never push to `main`, never force-push, never merge. The user merges.
