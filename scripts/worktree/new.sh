#!/usr/bin/env bash
#
# Provision an isolated worktree for a parallel M30 QA session (T30.7).
#
#   scripts/worktree/new.sh <n> <issue> [bundle]
#   scripts/worktree/new.sh 2 42 T30.31
#
# Creates ../qc-wt<n> on a fresh branch off origin/main, gives it its own
# Postgres databases and its own Redis container, installs dependencies, applies
# migrations, and prints the session brief.
#
# The isolation is the point. Two sessions sharing a database TRUNCATE each
# other's tables mid-run, and two sessions sharing a Redis keyspace flush each
# other's caches and rate-limit counters. Both produce failures that look like
# flakes, cost hours, and teach the wrong lesson.
#
# Redis gets a whole container rather than a logical-database block because the
# arithmetic does not fit: Redis has 16 logical databases, the sharded suite
# uses one per worker, and a main checkout at 6 workers plus three worktrees at
# 5 needs 21. A container per worktree costs a few megabytes and removes the
# question.
set -euo pipefail

# The repo pins Node 26 (.nvmrc) but a login shell may expose an older system
# node. `db.mjs` uses `pg` from node_modules and fails obscurely with
# MODULE_NOT_FOUND under an old runtime — which is exactly how this bit once,
# leaving worktree databases behind after the worktree itself was gone.
if [ -s "$HOME/.nvm/nvm.sh" ]; then
  # shellcheck disable=SC1091
  . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1 && nvm use 26 >/dev/null 2>&1 || true
fi

die() { echo "error: $*" >&2; exit 1; }

[ $# -ge 2 ] || die "usage: $0 <n> <issue> [bundle]
  n      worktree number, 1-5 (decides the databases, the Redis port and the paths)
  issue  GitLab issue number the session works on
  bundle optional bundle id, e.g. T30.31 — used in the branch name

env:
  WT_BRANCH  branch name to create (default: qa/<bundle|issue>-<issue>)
  WT_MODE    qa (default) or feature — decides which brief is printed
  WT_BASE    the commit the branch starts from (default: origin/main); a lane
             under a coordinator starts from the coordinator's branch

  A feature milestone:
    WT_MODE=feature WT_BRANCH=feat/m36-media-policies $0 1 52"

N="$1"
ISSUE="$2"
BUNDLE="${3:-}"

[[ "$N" =~ ^[1-5]$ ]] || die "worktree number must be between 1 and 5"
[[ "$ISSUE" =~ ^[0-9]+$ ]] || die "issue must be a number"

command -v docker >/dev/null 2>&1 || die "docker is required (each worktree gets its own Redis)"

REPO_ROOT="$(git rev-parse --show-toplevel)"
cd "$REPO_ROOT"

WT_DIR="$(cd .. && pwd)/qc-wt${N}"
# `WT_BRANCH` overrides the QA default, because a feature milestone is not a QA
# bundle and `qa/issue-195` would be the wrong name on its merge request.
BRANCH="${WT_BRANCH:-qa/${BUNDLE:-issue}-${ISSUE}}"
# `qa` (an M30 endpoint bundle) or `feature` (a milestone). It only decides which
# brief is printed — the isolation is identical either way.
MODE="${WT_MODE:-qa}"
DB="qc_wt${N}"
TEST_DB="${DB}_test"
REDIS_NAME="qc-wt${N}-redis"
# Base 6390, not 6385. At the old base worktree 4 landed on 6389, which the
# neighbouring backend checkout's Redis already holds — `docker run -p` fails
# rather than corrupting anything, but it blocks a lane at provisioning time for
# a reason nothing in the error names. 6391-6395 are clear of every container
# this machine runs.
REDIS_PORT=$((6390 + N))
WORKERS="${TEST_WORKERS:-5}"

# 🔴 Prisma's default pool is sized from the CPU count, not from what a test
# worker needs — on a twenty-core machine that is tens of connections per
# client, and a worktree runs `TEST_WORKERS` clients at once. Postgres on 5435
# allows 100 with 3 reserved, and a five-worktree round with the coordinator's
# gate on top is six consumers of that one budget. Nothing here is shared, so
# the failure is not corruption: it is `too many clients already` arriving in
# whichever lane happens to start its suite last, which reads as that lane's
# bug.
#
# So the pool is BOUNDED rather than left to the CPU count. Five is above what a
# sequential test file uses and the arithmetic still fits: five worktrees at
# TEST_WORKERS=3 is 75, leaving the coordinator its headroom.
POOL="${PG_CONNECTION_LIMIT:-5}"

PGHOST="${PGHOST:-localhost}"
PGPORT="${PGPORT:-5435}"
PGUSER="${PGUSER:-postgres}"
PGPASSWORD="${PGPASSWORD:-postgres}"
export PGPASSWORD

[ -d "$WT_DIR" ] && die "$WT_DIR already exists — remove it with scripts/worktree/remove.sh $N"

echo "==> fetching origin"
git fetch origin --quiet

echo "==> creating worktree $WT_DIR on branch $BRANCH"
# A lane of a stacked milestone starts from the coordinator's branch, not from
# main (docs/milestones/lane-rules.md).
git worktree add -b "$BRANCH" "$WT_DIR" "${WT_BASE:-origin/main}"

# A worktree whose directory is gone and whose databases are not (removed by
# hand, or before remove.sh dropped them) left them behind. The directory check
# above says this worktree is new, so they are dropped, not reused: after a
# squash their history is not a prefix of the folder, and `migrate deploy` of
# the baseline fails on the first table they already hold (M73 T73.6). The test
# database would be rebuilt by global-setup; the development one would not.
echo "==> dropping anything an earlier worktree ${N} left, then creating $DB and $TEST_DB"
node "${REPO_ROOT}/scripts/worktree/db.mjs" drop "$DB" "$TEST_DB"
node "${REPO_ROOT}/scripts/worktree/db.mjs" create "$DB" "$TEST_DB"

echo "==> starting redis container $REDIS_NAME on :$REDIS_PORT"
if [ -n "$(docker ps -aq -f "name=^${REDIS_NAME}$")" ]; then
  docker start "$REDIS_NAME" >/dev/null
else
  docker run -d --name "$REDIS_NAME" -p "${REDIS_PORT}:6379" redis:7-alpine >/dev/null
fi

echo "==> writing $WT_DIR/.env"
if [ -f .env ]; then
  # Start from the main checkout's .env so secrets and third-party config come
  # along, then override only the resource URLs.
  grep -vE '^(DATABASE_URL|TEST_DATABASE_URL|REDIS_URL|TEST_WORKERS)=' .env > "$WT_DIR/.env"
else
  cp .env.example "$WT_DIR/.env"
  echo "warning: no .env in the main checkout; copied .env.example — fill in the secrets" >&2
fi
cat >> "$WT_DIR/.env" <<EOF

# --- worktree ${N} (scripts/worktree/new.sh) --------------------------------
# Its own databases and its own Redis container. The sharded suite then clones
# ${TEST_DB} into ${TEST_DB}_w1..${WORKERS}, so nothing is shared with the main
# checkout or with another worktree. The shard URLs are derived by rewriting the
# PATH of this one, so the connection_limit parameter survives onto every
# worker. No backticks anywhere in this heredoc: the delimiter is unquoted so
# that ${N} and the URLs interpolate, which means a backticked word in PROSE
# is command-substituted and the script prints a command-not-found right
# after "writing .env" — reported by two lanes in one round (#820, #837).
DATABASE_URL=postgresql://${PGUSER}:${PGPASSWORD}@${PGHOST}:${PGPORT}/${DB}
TEST_DATABASE_URL=postgresql://${PGUSER}:${PGPASSWORD}@${PGHOST}:${PGPORT}/${TEST_DB}?connection_limit=${POOL}
REDIS_URL=redis://localhost:${REDIS_PORT}
TEST_WORKERS=${WORKERS}
EOF

echo "==> installing dependencies"
cd "$WT_DIR"
npm ci --silent

# `vendor/` is gitignored and holds the Typst compiler and the Noto Naskh
# Arabic font. Nothing in `npm ci` fetches them, so a worktree without this step
# fails six invoice-render tests with an ENOENT deep inside a font parser — which
# reads as a broken feature in whatever the lane last edited rather than as a
# missing artefact. Idempotent, and it re-verifies the pinned hashes.
echo "==> vendoring the renderer and fonts"
(cd "$WT_DIR" && node scripts/vendor/renderer.mjs >/dev/null)

echo "==> prisma generate + migrate deploy"
npx --no prisma generate >/dev/null
npx --no prisma migrate deploy >/dev/null
DATABASE_URL="postgresql://${PGUSER}:${PGPASSWORD}@${PGHOST}:${PGPORT}/${TEST_DB}" \
  npx --no prisma migrate deploy >/dev/null

# Prove the isolation instead of assuming it. This is not ceremony: until
# 2026-08-20 `vitest.config.ts` read `process.env` before anything had loaded
# `.env`, so a worktree silently ran against the MAIN checkout's test database
# and truncated its tables. The harness self-test now asserts the worker's
# database is derived from THIS checkout's configuration.
echo "==> verifying resource isolation"
if ! npx vitest run test/harness/worker-isolation.test.ts > /tmp/qc-wt${N}-isolation.log 2>&1; then
  echo "error: worktree ${N} failed its isolation self-test — see /tmp/qc-wt${N}-isolation.log" >&2
  echo "       Do NOT run the suite here: it may be pointed at another checkout's database." >&2
  exit 1
fi
if ! grep -q "${TEST_DB}" /tmp/qc-wt${N}-isolation.log; then
  echo "error: worktree ${N} is not using ${TEST_DB} — check DATABASE_URL/TEST_DATABASE_URL in its .env" >&2
  exit 1
fi

cat <<EOF

════════════════════════════════════════════════════════════════════════════
 Worktree ${N} is ready.
════════════════════════════════════════════════════════════════════════════

  path        ${WT_DIR}
  branch      ${BRANCH}
  issue       #${ISSUE}$([ -n "$BUNDLE" ] && echo "  (bundle ${BUNDLE})")
  databases   ${DB} · ${TEST_DB} (+ _w1..${WORKERS} clones)
  redis       ${REDIS_NAME} on localhost:${REDIS_PORT}
  workers     TEST_WORKERS=${WORKERS} · pool ${POOL} per worker (${PGPORT} allows 100 in total)

EOF

if [ "$MODE" = "feature" ]; then
cat <<EOF
 Read .claude/skills/parallel-milestones/SKILL.md before starting. A feature
 milestone WRITES the files a QA bundle may not, so the rules are different:

  · You may touch prisma/schema/, migrations and i18n — under the
    registry protocol in that skill. Append, never reorder; regenerate, never
    hand-merge; and escalate the two dangerous ones (migration order, pinned
    counts) rather than guessing.
  · Run only what you are working on while you work. The full gate belongs at
    the end of a sub-task, not in the edit loop.
  · Never change another milestone's behaviour to make yours pass. Open an issue.
  · Push your branch and open a merge request. Do NOT merge — the main session
    merges, one at a time, in dependency order.

 When you are done:  scripts/worktree/remove.sh ${N}

EOF
else
cat <<EOF
 Read .claude/skills/parallel-sessions/SKILL.md before starting. The rules that
 bite hardest:

  · Run only your lane while working:  npx vitest run test/endpoint/<area>
  · Before you push, the fast check — and NOT the gate, which is thirteen
    minutes and belongs to the coordinator, once per merged batch:
      npm run typecheck \
        && npx vitest run test/endpoint/<area> \
        && npx vitest run test/endpoint/_meta/
    The _meta run is the fail-closed registry set your own area never touches.
  · Never touch prisma/schema/, a migration, src/plugins/*,
    src/i18n/messages/*, scripts/**, vitest.config.ts, test/helpers/* or any
    generated artifact. Escalate to the main session instead.
  · Never change product behaviour to make a test pass. Open an issue.
  · Push your branch and open a merge request. Do NOT merge — the main session
    merges, one at a time.
  · Record perf as pending. Benchmarking is serial and belongs to the main session.

 When you are done:  scripts/worktree/remove.sh ${N}

EOF
fi
