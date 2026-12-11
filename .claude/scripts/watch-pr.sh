#!/usr/bin/env bash
# PR watcher for the /next-task orchestrator, run under the Monitor tool.
# Prints one line per change (state, conflict, failed or passing checks, new reviews and
# comments) and exits once the PR is merged or closed.
# Seen lines persist in the git dir, so re-arming after a Monitor timeout does not repeat them.
# Usage: watch-pr.sh <pr-number> [interval-seconds]
set -u
export LC_ALL=C  # sort and comm must agree on order, or seen lines repeat
pr="$1"; interval="${2:-60}"
state_file="$(git rev-parse --git-common-dir)/watch-pr-$pr.seen"
touch "$state_file"

query='
  "state: \(.state)",
  (if .mergeable == "CONFLICTING" then "conflict: branch no longer merges cleanly with main" else empty end),
  (.statusCheckRollup[]?
     | select(((.conclusion // .state) // "") | test("FAILURE|ERROR|CANCELLED|TIMED_OUT|ACTION_REQUIRED|STARTUP_FAILURE"))
     | "check failed: \(.name // .context)"),
  (if (.statusCheckRollup | length) > 0
      and all(.statusCheckRollup[]; ((.conclusion // .state) // "") | test("SUCCESS|NEUTRAL|SKIPPED"))
   then "checks: all passed" else empty end),
  (.reviews[]? | "review \(.id): \(.author.login) \(.state)" + (if (.body // "") == "" then "" else ": \(.body | gsub("\\s+"; " ") | .[0:200])" end)),
  (.comments[]? | "comment \(.id): \(.author.login): \(.body | gsub("\\s+"; " ") | .[0:200])")
'

while true; do
  if cur=$(gh pr view "$pr" --json state,mergeable,reviews,comments,statusCheckRollup --jq "$query" 2>/dev/null); then
    cur=$(sort <<<"$cur")
    comm -13 <(sort "$state_file") <(echo "$cur")
    echo "$cur" | sort -u - "$state_file" -o "$state_file"
    if grep -qE '^state: (MERGED|CLOSED)$' <<<"$cur"; then
      rm -f "$state_file"
      exit 0
    fi
  fi
  sleep "$interval"
done
