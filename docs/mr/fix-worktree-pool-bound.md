## Summary

Nothing in this repository sets `connection_limit`, so Prisma sizes its connection pool from the
CPU count rather than from what a test worker needs. That was invisible while one session ran the
suite. It stops being invisible the moment five worktrees and the coordinator's gate draw on one
Postgres budget of 100 connections with 3 reserved.

This bounds the pool in the worktree provisioner, before the round starts rather than after the
first lane reports a failure that is not its own.

## Scope

One file, one commit: `scripts/worktree/new.sh`.

## Key changes

`TEST_DATABASE_URL` written into a worktree's `.env` now carries `?connection_limit=${POOL}`,
default 5, overridable with `PG_CONNECTION_LIMIT`. The worktree's `DATABASE_URL` is left alone — it
is one client, and it is what `prisma migrate deploy` uses.

The parameter reaches every worker because the sharding derives each worker's URL by rewriting only
the **path**: `workerDatabaseUrl` in `test/setup/workers.ts` and `urlForDatabase` in
`test/setup/global-setup.ts` both assign `url.pathname` and leave the query string intact. The same
is true of `stripWorkerSuffix` in the isolation harness, so the neighbour-database check still
resolves to the right URL.

The arithmetic, which is now stated in the script rather than left to be rediscovered: five
worktrees at `TEST_WORKERS=3` is 75 of the 97 available, leaving the coordinator its gate.

## Behavior / compatibility

Only worktrees provisioned after this change. Existing `.env` files are untouched. The main
checkout is unaffected — it sets no `connection_limit` and continues to use Prisma's default.

## Testing & verification

- `bash -n scripts/worktree/new.sh` clean.
- The `pg` client accepts `connection_limit` in a connection string — verified against the real
  server on 5435, because `connectToMaintenanceDb` and the isolation harness both build a raw `pg`
  client from this URL and an unknown parameter there would fail at provisioning time, in the one
  step whose whole job is to prove the worktree is safe.
- The path-only rewrites above were read rather than assumed; a query string survives all three.

Not verified by provisioning a worktree end to end. The first `new.sh` run of the round is that
test, and it fails closed: the script refuses to hand over a worktree whose isolation self-test did
not pass.

## Migrations & ops

None. Postgres configuration is unchanged — this bounds the client rather than raising the server's
limit, so no restart of a database the owner is using.

## Security 🔒

No security-relevant changes.

## Reviewer guide

The comment above `POOL=` says why the number exists. Everything else is one query parameter.

## Refs

Prerequisite for the M30 parallel round (`docs/milestones/M30-parallel-round.md`, !155). Related:
#818, the cleanup tool that cannot run in the state that needs it.
