---
kind: env
action: required
---

**Only behind a transaction pooler (PgBouncer):** before upgrading, set these four to `0`, or the API
and the worker cannot open a connection (`unsupported startup parameter`). Give the limits to the
database role instead: `docs/production-checklist.md`, "Database limits". Connected to PostgreSQL
directly, as the deploy files are, nothing has to be set.

| New setting                                    | Default | Ends                                               |
| ---------------------------------------------- | ------- | -------------------------------------------------- |
| `DATABASE_STATEMENT_TIMEOUT_SECONDS`           | 30      | a statement of the API                             |
| `DATABASE_WORKER_STATEMENT_TIMEOUT_SECONDS`    | 0 (off) | a statement of the worker                          |
| `DATABASE_LOCK_TIMEOUT_SECONDS`                | 10      | a wait for a lock, in both                         |
| `DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_SECONDS` | 60      | a transaction left open with nothing running in it |

Nothing was limited before. A request that meets one is a 503 `database.took_too_long` with
`Retry-After`, where it used to wait. `quarkino upgrade`, migrations and every command run without
these limits.
