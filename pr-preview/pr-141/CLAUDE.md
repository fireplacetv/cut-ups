# Claude Code Notes

The project instructions for every coding agent, Claude Code included, are in `AGENTS.md`.
Claude Code loads this file and imports that one:

@AGENTS.md

**Edit project instructions in `AGENTS.md`, not in this file.** This file only holds notes
that apply to Claude Code.

## Claude Code specifics

- The reviewer and tester subagents (`.claude/agents/reviewer.md`, `.claude/agents/tester.md`)
  run on `model: sonnet`, a trial to cut cost. The implementer runs on the session's model.
- In a Claude Code cloud session (you have the `subscribe_pr_activity` tool), `/implement`
  watches the PR by subscribing to its activity instead of running `.claude/scripts/watch-pr.sh`.
