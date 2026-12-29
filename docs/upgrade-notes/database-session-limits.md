---
kind: env
action: none
---

**Behind a transaction pooler (PgBouncer)** the limits cannot be sent as the connection opens. The API
and the worker see that at start, say so in a warning and run with none, as before. To have them there,
give them to the database role and set these four to `0`: `docs/production-checklist.md`, "Database
limits". Connected to PostgreSQL directly, as the deploy files are, nothing has to be set.

| New setting                                    | Default | Ends                                               |
| ---------------------------------------------- | ------- | -------------------------------------------------- |
| `DATABASE_STATEMENT_TIMEOUT_SECONDS`           | 30      | a statement of the API                             |
| `DATABASE_WORKER_STATEMENT_TIMEOUT_SECONDS`    | 0 (off) | a statement of the worker                          |
| `DATABASE_LOCK_TIMEOUT_SECONDS`                | 10      | a wait for a lock, in both                         |
| `DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_SECONDS` | 60      | a transaction left open with nothing running in it |

Nothing was limited before. A request that meets one is a 503 `database.took_too_long` with
`Retry-After`, where it used to wait. `quarkino upgrade`, migrations and every command run without
these limits.
