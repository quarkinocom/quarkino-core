# Production deployment checklist

The production stack is the compose bundle staging runs — same Docker image, same compose
topology, host Nginx + Let's Encrypt — installed by [`install.md`](install.md) and upgraded by
[`upgrade.md`](upgrade.md), but with a **hardened environment**. This page is what production
needs beyond those two, and the routine controls that are neither an install nor an upgrade step. Staging is deliberately permissive for the frontend/AI
Studio testing; production must NOT copy those values.

## Environment differences vs staging

| Var                          | Staging (permissive)                                | **Production (standard)**                                                                                                                                                                                                                                                                                                                                                        |
| ---------------------------- | --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CORS_ORIGIN`                | its own origins (`*` is refused in production mode) | **Explicit comma-separated allowlist** — the real storefront + admin origins only, e.g. `https://example.com,https://www.example.com,https://admin.example.com`                                                                                                                                                                                                                  |
| `COOKIE_SAMESITE`            | `none` (cross-site frontends)                       | **`lax`** — the panel/storefront should live on `*.example.com` (same-site), so Lax works and third-party-cookie blocking is a non-issue                                                                                                                                                                                                                                         |
| `COOKIE_DOMAIN`              | `.example.com`                                      | `.example.com` (shared across the prod subdomains)                                                                                                                                                                                                                                                                                                                               |
| `DOCS_ENABLED`               | `true`                                              | Decide: `false` to hide Swagger publicly, or keep `true` if the API docs are meant to be public                                                                                                                                                                                                                                                                                  |
| `EXPOSE_VERSION`             | `false`                                             | `false`. `true` adds `version` to the public `/health` (never the commit); the developer reads both at `GET /admin/system/info`                                                                                                                                                                                                                                                  |
| `SHUTDOWN_GRACE_SECONDS`     | `10`                                                | `10`, and the container's `stop_grace_period` above it (`15s` in the deploy files). On `SIGTERM` the API tells live connections to come back and finishes what is in flight, the worker finishes its jobs; what is still open after this many seconds is left, and the process exits 1. Raise the two together ([`realtime.md`](realtime.md#deploying-without-dropping-anybody)) |
| `DATABASE_*_TIMEOUT_SECONDS` | the defaults                                        | The defaults, or all four `0` behind PgBouncer ("Database limits" below)                                                                                                                                                                                                                                                                                                         |
| `NODE_ENV`                   | `production`                                        | `production`                                                                                                                                                                                                                                                                                                                                                                     |
| `TRUST_PROXY`                | `false`                                             | `loopback,uniquelocal` behind a proxy on the host or the private network (the deploy files' default), plus a CDN's ranges in front of it. Never `true` unless the edge overwrites `X-Forwarded-For`: with it, a caller chooses its own address (#241). A count of hops is refused at boot                                                                                        |
| `METRICS_TOKEN`              | unset                                               | Unset: `GET /metrics` answers 404 and nothing is measured. Set (24 characters or more, `openssl rand -hex 24`): the route serves Prometheus text to `Authorization: Bearer <token>` ([Metrics](#metrics))                                                                                                                                                                        |
| `QUARKINO_MODULES`           | unset (every module but the opt-in ones)            | The modules this instance runs; unset or empty, every one but `helpdesk` and `chat_bots`. **The API and the worker must carry the same value**: both log `modules=[…]` at boot, so compare the two lines. The worker removes the job schedulers of every module that is off at each start                                                                                        |
| `QUARKINO_LOCALES_DIR`       | unset                                               | An operator's languages, one folder per locale ([`docs/locales.md`](locales.md)). **The API and the worker must carry the same value**, since the worker renders notifications in them. Run `npm run locales:check -- <dir>` before a deploy: it exits non-zero on an entry the boot would refuse or a message not yet translated                                                |

> An instance with `NODE_ENV=production` **does not start** with `CORS_ORIGIN=*`, and
> `quarkino preflight` and `quarkino doctor` name it (M75 T75.3). That includes a stage box running
> in production mode: it lists its own origins. Keep the two environments in **separate** `.env`
> files on separate hosts — never reuse the staging `.env`.

## Same as staging (carry over the real secrets/tokens)

`JWT_SECRET`, `COOKIE_SECRET`, `OTP_PEPPER`, `ENCRYPTION_KEY` (**generated fresh on the prod host
by `quarkino secrets:bootstrap`** (`npm run bootstrap:secrets` in a checkout) — never reuse
staging secrets; rotating one later follows
`docs/runbooks/rotate-secrets.md`), `DATABASE_URL`/`REDIS_URL` (prod
compose services), `GOOGLE_CLIENT_ID`, `SMTP_*`, `EMAIL_FROM`,
`ADMIN_EMAIL`/`ADMIN_PASSWORD` (strong, prod-only).

## Pre-launch checklist

- [ ] Fresh prod host; Docker + Nginx + Certbot installed.
- [ ] DNS A record for the prod API subdomain → prod host, resolving publicly.
- [ ] Prod `.env` with the hardened values above; **new** secrets (not staging's).
- [ ] `CORS_ORIGIN` = explicit allowlist (NOT `*`); `COOKIE_SAMESITE=lax`.
- [ ] Admin panel and storefront served from `*.example.com` (same-site).
- [ ] The bundle's five commands, `deploy/compose/docker-compose.yml` alone (never the stage
      override): `secrets`, `install` with only the recipes the instance wants, then `up -d`.
- [ ] Let's Encrypt cert issued; HTTP→HTTPS redirect; security headers verified.
- [ ] Backups on a schedule, copied off the host, and one restore tried
      ([`runbooks/backups.md`](runbooks/backups.md)).
- [ ] `vm.overcommit_memory = 1` on the host, for Redis: without it a background save can fail when memory
      is short, and Redis then refuses writes. Write that line to
      `/etc/sysctl.d/99-quarkino-redis.conf`, run `sudo sysctl --system`, then restart Redis.
- [ ] Consider: firewall (ufw: 22/80/443). Container logs rotate already (10 MB × 5 per container).
- [ ] SMTP deliverability confirmed from the prod domain (SPF/DKIM/DMARC).
- [ ] Retention windows reviewed against [`retention.md`](retention.md) — the purgeable tables,
      their windows, and which of them still have no purge job.

## Live connections

An event stream is a response that stays open and a WebSocket a connection that does; a proxy set
up for ordinary requests breaks both. The reasons, an nginx block, and what is known and not known
about Traefik are in [`realtime.md`, "Running it"](realtime.md#running-it) (M81 T81.4).

- [ ] **No response buffering for `/realtime/`** (nginx: `proxy_buffering off`; Traefik: no
      `buffering` middleware on the API's router, and no `compress` that takes
      `text/event-stream`). The same for any module route that answers with a stream.
- [ ] **A read timeout longer than the heartbeat**: over 25 seconds, the socket's ping, which is
      the longer of the two (nginx: `proxy_read_timeout 75s`).
- [ ] **`Upgrade` and `Connection` passed to the API** for `/realtime/ws` (nginx: the two
      `proxy_set_header` lines; Traefik: nothing to set).
- [ ] **The proxy's idle time to the API is shorter than the API's keep-alive**, 100 seconds, or a
      request now and then is answered 502 by the proxy with nothing in the API's log (Traefik's
      `idleConnTimeout` is 90 seconds unless set; nginx's upstream `keepalive_timeout` is 60).
- [ ] **HTTP/2 or 3 terminated at the proxy**, or a browser's six connections per origin are the
      limit on how many streams a person's tabs can hold.
- [ ] **`quarkino doctor` run from outside the proxy** says `✓ real-time stream`. A `⚠` that names
      seconds is a proxy that buffers.
- [ ] **`stop_grace_period` above `SHUTDOWN_GRACE_SECONDS`** on the API and the worker, and the
      balancer taking a process out before it is told to stop where there is more than one.
- [ ] `realtime_max_connections_per_process` (2000) is within what the API's memory and file
      descriptors allow, and `GET /admin/realtime` is somewhere an operator looks.

## Periodic controls — the fiscal archive (M40)

Two controls, one command, read-only. Run them on a schedule, and after any
restore from backup:

```bash
npm run fiscal:audit
```

- [ ] **Numbering.** Walks every series-period and accounts for every number as
      issued or voided. An **unaccounted** number is what an auditor reads as a
      deleted invoice, so the command exits non-zero on one. Run at least monthly
      and before any filing.
- [ ] **Integrity.** Re-hashes every stored document under the version it was
      issued with and compares. Immutability triggers make the ordinary edit
      impossible; this catches what a trigger cannot — a write made with the
      trigger disabled, or a restore from a doctored backup.

There is deliberately **no `--fix`**. Every finding is either a gap somebody has
to explain or evidence of tampering, and a command that quietly repaired either
would destroy the only record that it happened. Both failures are ops alerts, not
warnings: a numbering gap is a fiscal integrity failure and a hash mismatch is a
tamper signal.

### Deferred erasures — a scheduled obligation, not an optional sweep

An erasure request that a retention obligation postponed becomes executable on a recorded date. The
worker's `deferred-erasure` schedule (every 6 hours, always on, nothing to set) carries it out:
the document is deleted in full and the request closed. This is the ONLY path that may delete a
fiscal document. The worker must therefore be running (see [the worker's health](#the-workers-health)).

```bash
npm run privacy:discharge-erasures -- --dry-run   # what is due, nothing deleted
npm run privacy:discharge-erasures                # a run now: the same service the schedule runs
```

- [ ] **The worker is up.** A worker that is down is a deadline that passes unexecuted: "not yet"
      quietly becomes "never".
- [ ] A request that cannot be discharged stays pending and is retried every run; the others are
      not held up. Operators get one `ops.erasure_sweep.stuck` message a day while any is stuck, and
      the log names each (`deferred erasure could not be discharged`). Act on it.

- [ ] Confirm the numbering series match the operating jurisdiction's rules
      before the instance issues its first document — see
      [`milestones/commerce-decisions.md`](milestones/commerce-decisions.md) §12.7.
      The seeded arrangement (a separate series per document kind) is a starting
      point, not legal advice.

## Abuse control: the appeal path (M47 T47.3d)

False positives here are **certain, not possible**. Corporate NAT puts a whole office behind
one address and mobile carriers put thousands of strangers behind one — so a block placed for
good reasons will reach people who did nothing, and the question is not whether but how fast
somebody can undo it.

**The blocked person is told nothing.** The response carries no reason, no expiry, and the same
error code an ordinary rate limit returns, so an attacker cannot learn the threshold, when to
come back, or even that they were blocked rather than merely going too fast. That is deliberate,
and it means the way out cannot be discovered from the response — it has to exist somewhere a
person can find it.

- [ ] The public contact route (support address, contact form, or the phone number on the
      site) is reachable **without** passing through the API — a blocked visitor cannot use a
      page the block itself refuses to serve. Verify this from a blocked address, not from a
      description of one.
- [ ] Support knows this surface exists and knows the symptom: everything on the site returns
      "too many requests", from every browser, for everyone in one building or on one mobile
      network. That symptom does not look like a block to the person reporting it.
- [ ] An operator with `security.edit` can find the block by its address in
      **Admin → Security → Blocks** and lift it. The list shows the reason, the action, who or
      what created it and the expiry. The address is shown as a HASH — search by pasting the
      affected address, which is hashed the same way to match.
- [ ] A lift takes effect within **10 seconds** (the block-set refresh window). An operator can
      tell the affected person "try again now" and be right.
- [ ] Nothing is ever permanent: `ip_blocks.expires_at` is NOT NULL, so even an untouched block
      ends by itself. The longest an automatic block can run is a week, by the escalation
      schedule in `src/services/security/sensitive-actions.ts`.
- [ ] Ops watch **Admin → Security → Blocks → overview**. A steady handful is normal; a step
      change means either a campaign or a policy that has just started catching innocent
      people, and both need somebody to look at it rather than at the number.

## The worker's health

The worker serves no HTTP. It writes the time to `quarkino-worker-heartbeat` in the container's
temp directory every 15 seconds, and only when Redis has answered a `PING` within 5 seconds: a
blocked event loop or a lost Redis connection stops the writes. The deploy files run
`node dist/worker/health.js` as the worker's `healthcheck`: it exits 1 when the beat is missing or
older than 60 seconds, and the platform marks the container unhealthy (Docker shows it in
`docker compose ps`; Swarm restarts the task). A project's own compose file needs the same
`healthcheck` on its worker service, with `start_period: 30s`. Nothing to set.

## Database limits

PostgreSQL ends what goes on too long in the API and the worker, so that one slow query or one held
lock does not keep a connection after the caller has gone. Whole seconds, 0 for no limit; a value
that is not one stops the boot.

| Setting                                        | Default | Ends                                                            |
| ---------------------------------------------- | ------- | --------------------------------------------------------------- |
| `DATABASE_STATEMENT_TIMEOUT_SECONDS`           | `30`    | a statement of the API                                          |
| `DATABASE_WORKER_STATEMENT_TIMEOUT_SECONDS`    | `0`     | a statement of the worker, whose exports are allowed to be slow |
| `DATABASE_LOCK_TIMEOUT_SECONDS`                | `10`    | a wait for a lock another transaction holds, in both            |
| `DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_SECONDS` | `60`    | a transaction left open with nothing running in it, in both     |

A request that meets one of the first three is answered 503 `database.took_too_long` with `Retry-After: 5`, and logged
once as an error with PostgreSQL's own words as its cause. A job fails and is retried as its queue
says. A transaction the code gives a longer time (closing a stocktake, a country's divisions) has
that time from PostgreSQL too. Migrations, `quarkino upgrade`, `preflight` and every other command
have no limit of these.

**Behind PgBouncer in transaction mode, set all four to 0.** The limits are sent as the connection
opens, and PgBouncer refuses a connection that names one it does not track (`unsupported startup
parameter`). A process that meets this at start says so in a warning and runs with no limit; naming them in its `ignore_startup_parameters` lets the connection in and drops the
limit. Give them to the role instead, which holds on any pooler:

```sql
ALTER ROLE quarkino_app SET statement_timeout = '30s';
ALTER ROLE quarkino_app SET lock_timeout = '10s';
ALTER ROLE quarkino_app SET idle_in_transaction_session_timeout = '60s';
```

A role's limits reach everything that signs in as it. Run migrations and `quarkino upgrade` as
another role that owns the tables, directly and not through the pooler, and give the worker a role
without `statement_timeout`. A role's limits are also not known to the core: a transaction it gives
a longer time does not have it raised, so keep the role's no shorter than the longest you need.

## Metrics

`GET /metrics` serves Prometheus text format, and exists only when `METRICS_TOKEN` is set (24
characters or more). Scrape it with the token as a bearer; keep it off the public proxy where you
can, since a token is the only guard. It reports:

- `http_request_duration_seconds`, a histogram by route template (`/orders/{id}`, never the URL),
  method and status class (`2xx`);
- the process: event loop lag, memory, GC, open file descriptors;
- `quarkino_queue_jobs{queue,state}` for every queue, `state` one of `waiting`, `active`, `failed`,
  `delayed`, read from Redis at most every 5 seconds. The worker runs no listener: a worker that
  fails jobs shows in `failed` on the API's scrape. Alert on `failed` rising and on `waiting`
  growing with `active` at 0.
- `quarkino_storage_fallback_reads_total{location,fallback}`: files missing at the location their
  row names and read from the fallback location instead (#158 B). Expected now and then during a
  migration's window, when the fallback is set to the source. At any other time it means a location
  lost files. Alert on any increase, and turn the fallback off once the counter stays flat.
- `quarkino_storage_mirror_failures_total{mirror,operation}`: writes and deletes the mirror location
  did not take. The primary write succeeded and the mirror is now behind. Alert on any increase.

There is no database pool figure (the driver does not expose its pool) and no error-reporting hook:
errors are in the log. Nothing else to set.
