# Probes and metrics

Four addresses that a load balancer, an orchestrator, a monitoring system and a curious developer
ask. They exist so a machine can decide to send traffic here, restart the process, or wake a person.
No panel screen shows them and no session is involved.

## Who, and what must be true first

- **Anybody** reaches `GET /`, `GET /health` and `GET /health/ready`. No feature, no session.
- **The scraper** needs the token in `METRICS_TOKEN` (24 characters at least; a shorter one stops the
  API from booting). Unset or empty: the address does not
  exist.
- `EXPOSE_VERSION=true` adds the release to the liveness answer; the commit is never there.
- The **worker** is another process and answers none of these. Its own check is a heartbeat file read
  by `node dist/worker/health.js`, exit 0 or 1 [src/worker/health.ts].

## The map

```mermaid
flowchart TD
  LB["Load balancer"] -->|"GET /health/ready"| R{"database and Redis answer within 1 s"}
  R -->|"both"| OK["200 ok: send traffic"]
  R -->|"one does not"| DOWN["503 unavailable: take out of rotation"]
  ORC["Orchestrator"] -->|"GET /health"| L["200 while the process can answer"]
  SCR["Scraper"] -->|"GET /metrics"| T{"METRICS_TOKEN set"}
  T -->|"no"| N["404, as an unknown address"]
  T -->|"yes, wrong bearer"| U["401"]
  T -->|"yes, right bearer"| M["200 text"]
  DEV["Developer"] -->|"GET /"| ROOT["name, status, where the API docs are"]
```

## Journeys

### J1. A developer opens the API's address in a browser

**Where they are.** A bare address from a deployment note; no page was promised.

1. They open it → `GET /` → the service's name, `status: "ok"`, and `docs`: the path of the
   interactive API documentation, or `null` where `DOCS_ENABLED` is off.
2. They follow `docs`, or know by the `null` that this deployment serves none.

**Result.** They know they reached the API and not a proxy's error page.

**If, and else.**

| What is different                  | Answer                                      | What they see              | What next                                     |
| ---------------------------------- | ------------------------------------------- | -------------------------- | --------------------------------------------- |
| Any other address                  | 404 `error.not_found` in the usual envelope | JSON, not a page           | Check the prefix the proxy adds               |
| Their address is blocked for abuse | 429, `Retry-After: 60`                      | The same as a rate limit   | Wait; an operator lifts the block (01-access) |
| More requests than the ceiling     | 429 `error.rate_limited`                    | JSON with the seconds left | Wait                                          |
| Another language in the browser    | Refusals are localised, `status` is not     | —                          | —                                             |

**What else changes.** Nothing.

**Order and time.** Answers without touching the database. _The abuse gate and the rate limiter run
first, as on every route_ [src/app.ts].

**Can it be taken back.** There is nothing to take back.

### J2. An orchestrator asks whether the process is alive

**Where they are.** A container healthcheck, every few seconds.

1. → `GET /health` → 200 `{status: "ok", timestamp}`, plus `version` where the instance chose to
   publish it. It asks neither the database nor Redis: a restart does not bring back a database.
2. Anything else, or no answer, several times in a row: the container is restarted.

**Result.** A hung process is replaced; a healthy process with a sick database is left alone.

**If, and else.**

| What is different                      | Answer             | What happens                                 | What next                                                                                             |
| -------------------------------------- | ------------------ | -------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| The process is shutting down           | Connection refused | Counted as a failure                         | The stop grace must be longer than the process's own ([the live-connection notes](../../realtime.md)) |
| The probe and people share one address | 429 under load     | The healthcheck fails although all is well   | Probe from inside the network; `/health` is limited like any route (only readiness is exempt, J3)     |
| Redis, the limiter's store, is away    | 200                | Alive                                        | `/health` skips the limiter when its store fails, so an outage does not become a restart loop (F-326) |
| An old app version asks                | 200                | The client-version gate exempts this address | —                                                                                                     |

**What else changes.** Nothing. The request is counted in the metrics.

**Order and time.** The `version` is for support ("which build are you on"); the full answer is the
developer's `GET /admin/system/info` ([running the instance](running-the-instance.md)).

**Can it be taken back.** Not applicable.

### J3. A load balancer decides whether to send traffic

**Where they are.** A balancer with two API processes behind it, asking each.

1. → `GET /health/ready` → the process asks the database and Redis at the same time, each with one
   second at most → 200 `{status: "ok", db: "ok", redis: "ok", storage: true}`. `storage` says whether
   the active and private storage locations answered a cached check (at most a minute old); it does not
   decide `status` or the code.
2. Redis is stopped for maintenance → 503 `{status: "unavailable", db, redis}` with the failing one
   named, within about a second. The route is exempt from the rate limiter.
3. The balancer takes the process out, and puts it back at the next 200.

**Result.** Requests go only where they can be served.

**If, and else.**

| What is different                           | Answer                    | What the balancer sees | What next                                                                                       |
| ------------------------------------------- | ------------------------- | ---------------------- | ----------------------------------------------------------------------------------------------- |
| The database hangs rather than refuses      | 503 after 1 s             | Out of rotation        | —                                                                                               |
| Both are down                               | 503                       | Both marked            | Every process is out at once: the site is down, honestly                                        |
| Redis refuses connections, or never answers | 503 within about a second | Out of rotation        | Fixed (F-326): the probe skips the limiter, and the language header gives up on Redis after 1 s |
| Object storage does not answer              | 200, `storage: false`     | Still in rotation      | Reported only; look at the storage locations                                                    |
| The worker is dead                          | 200                       | Nothing                | Ready says nothing of the worker; its own heartbeat check must be wired                         |
| Migrations are pending                      | 200                       | Nothing                | The boot's own check decides that (`doctor`)                                                    |

**What else changes.** The first call opens one Redis connection, kept for the next.

**Order and time.** Each probe is raced against its own timer, so a late answer is dropped, not
counted.

**Can it be taken back.** Not applicable.

### J4. An operator's monitoring collects figures

**Where they are.** A scraper's configuration file; the panel has no screen for it.

1. They set `METRICS_TOKEN` for the API and the same token in the scraper, and restart.
2. Every 15 s → `GET /metrics` with `Authorization: Bearer …` → 200, the text format, `no-store`.
   Inside: how long requests took by route template, method and status class (an address that matches
   no route is one series, `unmatched`), the process's memory and event loop, and
   a gauge of jobs per queue: waiting, active, failed and delayed.
3. They draw three alerts: 5xx share, waiting jobs that grow, failed jobs above zero.

**Result.** A queue nobody consumes is seen before a customer misses an e-mail.

**If, and else.**

| What is different             | Answer                                     | What they see                       | What next                                                   |
| ----------------------------- | ------------------------------------------ | ----------------------------------- | ----------------------------------------------------------- |
| No token configured           | 404, as an address that does not exist     | "target down, 404"                  | Set the variable; nothing in the answer says so, on purpose |
| Token wrong or missing        | 401 `auth.missing_or_invalid_access_token` | "target down, 401"                  | Fix the scraper; the comparison leaks no timing             |
| Token shorter than 24         | The API refuses to start                   | A boot error naming the variable    | A longer token                                              |
| Redis does not answer         | 200 after 2 s, queue figures missing       | A gap in the graph, not a zero      | —                                                           |
| Two API processes             | Each tells its own requests                | Half the traffic, if one is scraped | Scrape every process; queue figures are the same from each  |
| Scraped more than once in 5 s | Queue figures from the cache               | Same numbers                        | —                                                           |

**What else changes.** Nothing is stored.

**Order and time.** A changed token needs a restart. An operator's panel session does not open this
address: the token is the only key.

**Can it be taken back.** Unset the variable and restart: the address is gone.

## Seen as a product

1. **Fixed (F-326):** the limiter and the language header use a Redis connection that gives up on a command after 1 s (`createBoundedRedisConnection`, `src/lib/queue/connection.ts`). The limiter then fails closed: a limited route answers 503 `common.temporarily_unavailable`; `/health/ready` is exempt from it and `/health` skips it when its store fails (`src/plugins/rateLimit.plugin.ts`, `src/routes/health/health.routes.ts`).
2. Liveness passes through the same per-address ceiling as everybody else; readiness is exempt (checked: `config: { rateLimit: false }` on `/health/ready`). Behind a proxy that hides the client address a busy site could starve its own liveness check. _Unverified_ how the deployed proxies are set.
3. No figure says how many database connections are in use, and the worker process exposes none of
   its own (checked: the route is registered in the API only).
4. Nothing tells a customer "the site is under maintenance" from these addresses; that notice is in
   [the site's configuration](site-bootstrap.md).

## Operations told here

| Operation           | Journey | Scenario document                                                |
| ------------------- | ------- | ---------------------------------------------------------------- |
| `GET /`             | J1      | [scenario](../../endpoints/scenarios/health/GET_root.md)         |
| `GET /health`       | J2      | [scenario](../../endpoints/scenarios/health/GET_health.md)       |
| `GET /health/ready` | J3      | [scenario](../../endpoints/scenarios/health/GET_health_ready.md) |
| `GET /metrics`      | J4      | [scenario](../../endpoints/scenarios/health/GET_metrics.md)      |
