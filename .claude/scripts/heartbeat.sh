#!/usr/bin/env bash
# Progress heartbeat for a /next-task subagent, run under the Monitor tool.
# Every interval it prints the elapsed time and what can be seen in the agent's worktree:
# uncommitted file count and the latest commit. The orchestrator turns each line into a
# one-line status for the user and stops this monitor when the agent hands back.
# Usage: heartbeat.sh <role> <worktree-path> [interval-seconds]
set -u
role="$1"; wt="$2"; interval="${3:-120}"
start=$(date +%s)
while true; do
  sleep "$interval"
  mins=$(( ($(date +%s) - start) / 60 ))
  if [ -d "$wt" ]; then
    changed=$(git -C "$wt" status --porcelain 2>/dev/null | wc -l | tr -d ' ')
    head=$(git -C "$wt" log -1 --format='%h %s' 2>/dev/null)
    echo "$role ${mins}m: $changed uncommitted files; HEAD $head"
  else
    echo "$role ${mins}m: running; no worktree at $wt yet"
  fi
done
