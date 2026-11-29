#!/usr/bin/env bash
set -euo pipefail
[[ "$GITHUB_REPOSITORY" == DarrelX4739/Dexerion_Source ]]
workspace="$(mktemp -d "$RUNNER_TEMP/stable-predecessor.XXXXXXXX")"
trap 'rm -rf -- "$workspace"' EXIT
script=".github/updates/stable-predecessor.cjs"
latest="$workspace/latest.json"
gh api "repos/$GITHUB_REPOSITORY/releases/latest" > "$latest"
kind="$(node "$script" kind "$latest")"
signed_history=true
if [[ "$kind" == legacy ]]; then
  # Bootstrap is intentionally one-time even if somebody repoints Latest to
  # the legacy release. Do not mistake a failed release-history read for empty.
  gh api --paginate "repos/$GITHUB_REPOSITORY/releases?per_page=100" > "$workspace/history.json"
  jq -es 'any(.[][]; .id == 458563878 and .draft == false and .prerelease == false)' "$workspace/history.json" > /dev/null
  signed_history="$(jq -cs 'any(.[][]; .draft == false and .prerelease == false and (.tag_name | startswith("dexerion-build-")))' "$workspace/history.json")"
else
  tag="$(jq -er .tag_name "$latest")"
  gh release download "$tag" --repo "$GITHUB_REPOSITORY" --pattern dexerion-update.json --dir "$workspace"
fi
node "$script" check "$latest" "$1" "$workspace/dexerion-update.json" "$signed_history"
