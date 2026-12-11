#!/usr/bin/env bash
# Progress heartbeat for a /next-task subagent, run under the Monitor tool.
# Every interval it prints the elapsed time, the agent's tool-call count and last tool (read
# from its own transcript, which moves for every role), and, if the worktree exists, its
# uncommitted file count and latest commit. The orchestrator turns each line into a one-line
# status for the user and stops this monitor when the agent hands back.
# Usage: heartbeat.sh <role> <agentId|latest> <worktree-path> [interval-seconds]
set -u
role="$1"; agent="$2"; wt="$3"; interval="${4:-120}"
start=$(date +%s)
transcript() {
  if [ "$agent" = latest ]; then
    ls -t "$HOME"/.claude/projects/*/*/subagents/agent-*.jsonl 2>/dev/null | head -1
  else
    ls "$HOME"/.claude/projects/*/*/subagents/agent-"$agent".jsonl 2>/dev/null | head -1
  fi
}
while true; do
  sleep "$interval"
  mins=$(( ($(date +%s) - start) / 60 ))
  line="$role ${mins}m:"
  t=$(transcript)
  if [ -n "$t" ]; then
    calls=$(grep -o '"tool_use","id":"[^"]*"' "$t" | sort -u | wc -l | tr -d ' ')
    last=$(grep -o '"tool_use","id":"[^"]*","name":"[^"]*"' "$t" | tail -1 | sed 's/.*"name":"//; s/"$//')
    line="$line $calls tool calls, last ${last:-none};"
  else
    line="$line no transcript found yet;"
  fi
  if [ -d "$wt" ]; then
    changed=$(git -C "$wt" status --porcelain 2>/dev/null | wc -l | tr -d ' ')
    head=$(git -C "$wt" log -1 --format='%h %s' 2>/dev/null)
    line="$line $changed uncommitted files; HEAD $head"
  else
    line="$line no worktree at $wt"
  fi
  echo "$line"
done
