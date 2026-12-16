#!/usr/bin/env bash
#
# Lint and format-check only the files this branch changed (#1021).
#
#   npm run check:changed
#
# The lane fast check was `typecheck && <area> && _meta/` and contained neither
# lint nor prettier, so a branch could be green by every tool available to it and
# still turn a gate step red on `main`. That happened TEN times in the M30 round,
# across all five lanes, and not once was it carelessness: the tool was available
# the whole time and simply was not in the list, and the list is what people run.
#
# Scoped rather than repository-wide, because the cost is the whole argument:
#
#   eslint <this branch's files>     0.57 s      eslint .            45.8 s
#   prettier --check <the same>      0.41 s      prettier --check .  44.3 s
#
# Scoping is also the fair form. A lane must not be asked to fix lint it did not
# write.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

BASE="${1:-origin/main}"

# Two tools, two populations. eslint has no configuration for markdown, yaml or
# json, and a file it has no config for is a WARNING — which `--max-warnings=0`
# turns into a failure. Handing both tools the same list makes the check fail on
# a doc-only branch, which would teach every lane to skip it.
CODE=('*.ts' '*.tsx' '*.mjs' '*.js')
FMT=('*.ts' '*.tsx' '*.mjs' '*.js' '*.json' '*.md' '*.yml' '*.yaml')

# Four sources, because "what have I changed" is not one question. The first
# version of this script asked only the first, and reported a clean tree while
# every change sat uncommitted in the working directory — a check that examines
# nothing and says so in the language of success, which is the exact failure
# #1021 is about. It was caught by running it, not by reading it.
#
# `--diff-filter=d` drops deletions: a path that no longer exists is not a file
# either tool can open, and passing one is an error rather than a finding.
changed() {
  {
    git diff --name-only --diff-filter=d "$BASE...HEAD" -- "$@"   # committed on this branch
    git diff --name-only --diff-filter=d -- "$@"                  # unstaged
    git diff --name-only --diff-filter=d --cached -- "$@"         # staged
    git ls-files --others --exclude-standard -- "$@"              # new, not yet added
  } | sort -u
}

mapfile -t CODE_FILES < <(changed "${CODE[@]}")
mapfile -t FMT_FILES < <(changed "${FMT[@]}")

# 🔴 The empty case is the one that bites. `eslint` with no file arguments lints
# the ENTIRE tree — it does not no-op, it does the ninety-second thing, and it
# does it while looking like the fast check succeeded. An enumeration over a set
# that is empty by construction is a shape this repo has been caught by before;
# here it fails in the expensive direction rather than the silent one, which is
# only marginally better.
if [ ${#FMT_FILES[@]} -eq 0 ]; then
  echo "check:changed — no files changed against ${BASE}; nothing to check."
  exit 0
fi

echo "check:changed — ${#CODE_FILES[@]} to lint, ${#FMT_FILES[@]} to format-check (against ${BASE})"
[ ${#CODE_FILES[@]} -gt 0 ] && npx eslint --max-warnings=0 "${CODE_FILES[@]}"
npx prettier --check "${FMT_FILES[@]}"
echo "check:changed — clean"
