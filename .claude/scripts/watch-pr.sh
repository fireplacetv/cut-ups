#!/usr/bin/env bash
# PR watcher for the /implement orchestrator, run under the Monitor tool.
# Prints one line per change (state, conflict, failed or passing checks, new reviews and
# comments) and exits once the PR is merged or closed. Check and conflict lines carry the head
# commit, so the same failure after a new push is reported again.
# Seen lines persist in the git dir, so re-arming after a Monitor timeout does not repeat them.
# Usage: watch-pr.sh <pr-number> [interval-seconds]
set -u
export LC_ALL=C  # sort and comm must agree on order, or seen lines repeat
pr="$1"; interval="${2:-60}"
state_file="$(git rev-parse --git-common-dir)/watch-pr-$pr.seen"
touch "$state_file"

query='
  "state: \(.state)",
  (.headRefOid[0:7]) as $sha
  | (if .mergeable == "CONFLICTING" then "conflict @\($sha): branch no longer merges cleanly with main" else empty end),
  (.statusCheckRollup[]?
     | select(((.conclusion // .state) // "") | test("FAILURE|ERROR|CANCELLED|TIMED_OUT|ACTION_REQUIRED|STARTUP_FAILURE"))
     | "check failed @\($sha): \(.name // .context)"),
  (if (.statusCheckRollup | length) > 0
      and all(.statusCheckRollup[]; ((.conclusion // .state) // "") | test("SUCCESS|NEUTRAL|SKIPPED"))
   then "checks passed @\($sha)" else empty end),
  (.reviews[]? | "review \(.id): \(.author.login) \(.state)" + (if (.body // "") == "" then "" else ": \(.body | gsub("\\s+"; " ") | .[0:200])" end)),
  (.comments[]? | "comment \(.id): \(.author.login): \(.body | gsub("\\s+"; " ") | .[0:200])")
'

fails=0
while true; do
  if cur=$(gh pr view "$pr" --json state,mergeable,headRefOid,reviews,comments,statusCheckRollup --jq "$query" 2>/dev/null); then
    cur=$(sort <<<"$cur")
    comm -13 <(sort "$state_file") <(echo "$cur")
    echo "$cur" | sort -u - "$state_file" -o "$state_file"
    if grep -qE '^state: (MERGED|CLOSED)$' <<<"$cur"; then
      rm -f "$state_file"
      exit 0
    fi
    fails=0
  else
    fails=$((fails + 1))
    [ "$fails" -eq 5 ] && echo "watch error: gh pr view $pr has failed 5 times in a row (auth or network?)"
  fi
  sleep "$interval"
done
