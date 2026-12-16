#!/usr/bin/env bash
#
# Tear down a parallel QA worktree (T30.7).
#
#   scripts/worktree/remove.sh <n> [--force]
#
# Refuses while the branch has commits that exist nowhere else — a worktree is
# cheap to recreate and a day of work is not. `--force` skips only that check;
# the destructive steps still ask.
#
# A worktree whose DIRECTORY is already gone is cleaned up too (#818). That is
# the state in which cleanup matters most: a directory deleted by hand, or by a
# bare `git worktree remove`, leaves its databases and Redis container behind —
# 32 orphaned databases and 834 MB were found that way on 2026-09-10 — and this
# script used to refuse on exactly the half that is cheap to lose.
set -euo pipefail

# The repo pins Node 24 (.nvmrc) but a login shell may expose an older system
# node. `db.mjs` uses `pg` from node_modules and fails obscurely with
# MODULE_NOT_FOUND under an old runtime — which is exactly how this bit once,
# leaving worktree databases behind after the worktree itself was gone.
if [ -s "$HOME/.nvm/nvm.sh" ]; then
  # shellcheck disable=SC1091
  . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1 && nvm use 24 >/dev/null 2>&1 || true
fi

die() { echo "error: $*" >&2; exit 1; }

[ $# -ge 1 ] || die "usage: $0 <n> [--force]"

N="$1"
FORCE="${2:-}"
[[ "$N" =~ ^[1-5]$ ]] || die "worktree number must be between 1 and 5"

REPO_ROOT="$(git rev-parse --show-toplevel)"
cd "$REPO_ROOT"

WT_DIR="$(cd .. && pwd)/qc-wt${N}"
DB="qc_wt${N}"
TEST_DB="${DB}_test"
REDIS_NAME="qc-wt${N}-redis"

PGHOST="${PGHOST:-localhost}"
PGPORT="${PGPORT:-5435}"
PGUSER="${PGUSER:-postgres}"
PGPASSWORD="${PGPASSWORD:-postgres}"
export PGPASSWORD

if [ -d "$WT_DIR" ]; then
  PRESENT=1
  BRANCH="$(git -C "$WT_DIR" rev-parse --abbrev-ref HEAD)"
else
  PRESENT=0
  # Still registered with git? Then the main checkout knows its branch, and the
  # unpushed-work guard below can still be asked — of the branch rather than of
  # a directory that no longer exists.
  BRANCH="$(git worktree list --porcelain | awk -v path="$WT_DIR" '
    $1 == "worktree" { current = $2 }
    $1 == "branch" && current == path { sub("^refs/heads/", "", $2); print $2 }')"
  echo "note: ${WT_DIR} does not exist — removing whatever of worktree ${N} is left." >&2
fi

if [ "$FORCE" != "--force" ]; then
  if [ "$PRESENT" = 1 ]; then
    if ! git -C "$WT_DIR" diff --quiet || ! git -C "$WT_DIR" diff --cached --quiet; then
      die "worktree ${N} (${BRANCH}) has uncommitted changes — commit or discard them first"
    fi
    # `--not --remotes` lists commits reachable from HEAD but from no remote ref:
    # exactly the work that would be lost.
    UNPUSHED="$(git -C "$WT_DIR" rev-list --count HEAD --not --remotes)"
  elif [ -n "$BRANCH" ]; then
    UNPUSHED="$(git rev-list --count "$BRANCH" --not --remotes)"
  else
    # No directory and no registration: there is no work left to inspect.
    UNPUSHED=0
  fi
  if [ "$UNPUSHED" != "0" ]; then
    die "worktree ${N} (${BRANCH}) has ${UNPUSHED} commit(s) that are on no remote — push first, or pass --force"
  fi
fi

echo "About to remove worktree ${N}:"
if [ "$PRESENT" = 1 ]; then
  echo "  directory  ${WT_DIR}  (branch ${BRANCH})"
else
  echo "  directory  ${WT_DIR}  (already gone${BRANCH:+ — still registered, branch ${BRANCH}})"
fi
echo "  databases  ${DB}, ${TEST_DB} and every ${TEST_DB}_w* / ${TEST_DB}_tpl clone"
echo "  container  ${REDIS_NAME}"
read -r -p "Type the worktree number to confirm: " CONFIRM
[ "$CONFIRM" = "$N" ] || die "not confirmed — nothing was removed"

if [ "$PRESENT" = 1 ]; then
  echo "==> removing the worktree"
  git worktree remove "$WT_DIR" ${FORCE:+--force}
else
  # Forget any registration whose directory is gone. Touches nothing that
  # still exists on disk.
  echo "==> pruning the worktree registration"
  git worktree prune
fi

echo "==> dropping databases"
# `drop` also removes anything prefixed with these names, because the sharded
# suite clones <test_db>_tpl into <test_db>_w1..N and a fixed list would go
# stale the moment TEST_WORKERS changes.
node "${REPO_ROOT}/scripts/worktree/db.mjs" drop "$DB" "$TEST_DB"

if [ -n "$(docker ps -aq -f "name=^${REDIS_NAME}$")" ]; then
  echo "==> removing container ${REDIS_NAME}"
  docker rm -f "$REDIS_NAME" >/dev/null
fi

if [ -n "$BRANCH" ]; then
  echo "==> done. Branch ${BRANCH} still exists; delete it with: git branch -D ${BRANCH}"
else
  echo "==> done."
fi
