#!/usr/bin/env bash
# Effort report: the size estimates /backlog gave issues against what /implement's runs cost.
# Reads the "Effort: sizes=... tokens=... tool_uses=... minutes=... rounds=..." line that
# /implement writes into each PR body, from merged PRs only, and prints one row per PR, then
# the median tokens and minutes per size. A PR with several issues counts under its largest
# size. Uses the REST API only, so it works where gh's GraphQL calls are refused.
# Usage: effort-report.sh [owner/repo]
set -euo pipefail
shopt -s inherit_errexit  # a failed gh call inside $( ) stops the script, not just the loop
repo="${1:-fireplacetv/cut-ups}"

rows=$(
  for page in $(seq 1 20); do
    json=$(gh api "repos/$repo/pulls?state=closed&per_page=100&page=$page")
    jq -r '.[] | select(.merged_at != null)
      | ([(.body // "") | capture("(^|\n)Effort: (?<e>[^\r\n]*)")?][0].e) as $e
      | select($e != null)
      | "\(.number)\t\(.merged_at[0:10])\t\($e)"' <<<"$json"
    [ "$(jq length <<<"$json")" -lt 100 ] && break
  done
)

if [ -z "$rows" ]; then
  echo "No merged PR has an Effort: line yet."
  exit 0
fi

printf '%s\n' "$rows" | awk -F'\t' '
  function field(s, k,   m) { return match(s, k "=[^ ]*") ? substr(s, RSTART + length(k) + 1, RLENGTH - length(k) - 1) : "?" }
  function rank(z) { return z == "L" ? 3 : z == "M" ? 2 : z == "S" ? 1 : 0 }
  function median(list,   a, n, i, j, t) {
    n = split(list, a, " ")
    for (i = 2; i <= n; i++) for (j = i; j > 1 && a[j-1] + 0 > a[j] + 0; j--) { t = a[j]; a[j] = a[j-1]; a[j-1] = t }
    return n % 2 ? a[(n + 1) / 2] : (a[n/2] + a[n/2 + 1]) / 2
  }
  BEGIN { printf "%-6s %-10s %-14s %-5s %10s %8s %8s %6s\n", "PR", "merged", "sizes", "max", "tokens", "tools", "minutes", "rounds" }
  {
    e = $3; sizes = field(e, "sizes"); n = split(sizes, parts, ",")
    max = "?"
    for (i = 1; i <= n; i++) { z = parts[i]; sub(/.*:/, "", z); if (rank(z) > rank(max)) max = z }
    tok = field(e, "tokens"); min = field(e, "minutes")
    printf "#%-5s %-10s %-14s %-5s %10s %8s %8s %6s\n", $1, $2, sizes, max, tok, field(e, "tool_uses"), min, field(e, "rounds")
    if (tok ~ /^[0-9]+$/) { toks[max] = toks[max] " " tok; count[max]++ }
    if (min ~ /^[0-9]+$/) mins[max] = mins[max] " " min
  }
  END {
    print ""
    printf "%-5s %4s %14s %15s\n", "size", "PRs", "median tokens", "median minutes"
    split("S M L ?", order, " ")
    for (k = 1; k <= 4; k++) { z = order[k]; if (count[z]) printf "%-5s %4d %14d %15s\n", z, count[z], median(toks[z]), (mins[z] == "" ? "?" : median(mins[z])) }
  }'
