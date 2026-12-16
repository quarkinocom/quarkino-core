---
id: GET /metrics
auth: public
feature: "—"
test: test/endpoint/health/metrics.test.ts
dependsOn: []
settings:
  - METRICS_TOKEN
i18n: n/a
perf:
  notBenchable: "a scrape every few seconds by one machine, off by default; its cost is the registry's text render and a cached Redis read, not a latency anyone waits on."
notes: "B7 — Prometheus text, OFF unless METRICS_TOKEN is set; the token is the route's only guard."
---

# GET /metrics — scenarios

- **Tier:** 0 (infrastructure)
- **Auth:** public in the route table, **guarded by its own bearer token**. It sits beside
  `/health` and not under `/admin` on purpose: a scraper is a machine with one static secret, not an
  operator with a role.
- **Depends on:** nothing to answer; the queue gauges read Redis when a scrape asks, at most every
  five seconds, and leave their series out when Redis does not answer.
- **Test:** `test/endpoint/health/metrics.test.ts`

## 🔴 Off means off

With `METRICS_TOKEN` unset the route answers **404**, with or without an `Authorization` header, and
the process measures nothing: no hook, no gauge, no Redis connection. A token that is set but wrong
is **401**, compared as two SHA-256 digests in constant time so neither its content nor its length
can be measured. The route is public in the table only because the platform's own auth does not
apply to it.

## What it must never carry

A label is a route **template**, a method or a status **class**. A raw URL as a label is a series per
id, and Prometheus keeps every series it has seen, so S4 and S5 assert that no path, id, slug or
token ever appears in the body, and that every unmatched path is one series.

| #   | Given / When                                           | Then                                                                               | Class     |
| --- | ------------------------------------------------------ | ---------------------------------------------------------------------------------- | --------- |
| S1  | `METRICS_TOKEN` unset, with or without a bearer        | 404                                                                                | feature   |
| S2  | no header, a wrong token, another length, a non-bearer | 401 for each, and no series in the body                                            | auth      |
| S3  | the right token                                        | 200, `text/plain`, `no-store`, process defaults and `quarkino_queue_jobs` by state | happy 200 |
| S4  | requests to `/health` and to two unknown paths         | `route="/health"` and one `route="unmatched"`; no path and no token in the body    | pii/leak  |
| S5  | a request to a parametrised route                      | labelled by its template, never by the slug that was asked for                     | contract  |

The queue gauges are the worker's too: a worker that fails jobs shows in `failed` on the API's scrape,
so the worker runs no listener of its own.
