---
id: GET /admin/realtime/
auth: admin
feature: "—"
permission: realtime.view
test: test/endpoint/admin/realtime.test.ts
dependsOn:
  - POST /admin/auth/login
settings:
  - realtime_heartbeat_seconds
  - realtime_recheck_seconds
  - realtime_max_connections_per_user
  - realtime_max_connections_per_process
  - realtime_max_topics_per_connection
  - realtime_max_connection_minutes
i18n: n/a
notes: "Counts and settings, never a topic, a person or an address. Read with a real Redis and a listening app: the figures are a hub's, and a hub is two connections to it."
---

# GET /admin/realtime/ — what the live connections are doing

A long-lived connection is a resource a person holds for free, and until M81 T81.4 nothing reported
how many there were. This endpoint answers for the instance: per process, the connections by
transport, the subscriptions by kind, what waits for slow readers and the most that ever did, the
last hour's events published, dropped (by why) and connections refused; then the totals, and the
`realtime` settings a new connection is held to.

- **Tier:** `realtime:view`, which the developer and the super-admin hold and no operational role
  does. `settings:manage` does not open it: the answer names hosts and process ids.
- **Feature:** none. With `realtime` off it answers `enabled: false`, which is when somebody looks.
- **Test:** `test/endpoint/admin/realtime.test.ts`
- **Whose:** the instance's. An operator acting for one organisation is 403 `organization.instance_only` (#222), covered by `test/endpoint/_meta/instance-writes.test.ts`.

Connections live in whichever API process the balancer chose, so no process can answer alone. Each
writes a report of itself to Redis every ten seconds; this route reads them, drops what was not
renewed for thirty, and puts the answering process first with figures of this moment.

## 🔴 A view that is wrong still answers 200

A count that is off by a connection, a process listed after it died, a total that forgot a
process: each is a 200 with plausible numbers. So the rows compare the answer with the hub's own
figures after real connections were opened and closed (S2), and with reports written by hand for a
process that is alive, one that is gone and one that was never a report (S4).

| #   | Given / When                                                                                | Then                                                                                                                                                             | Class     |
| --- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| S1  | 🔒 an operator without `realtime:view`; one with `settings:manage` only; nobody; a customer | 403; 403; 401; refused. The narrow grant alone, and a super-admin, are served                                                                                    | forbidden |
| S2  | two streams (one with two topics) and a socket with one, three events published             | the first process is `current`, and its connections, `byTransport`, `byKind`, topics, queue and Redis connections equal `hub.stats()`; `lastHour.published` is 3 | happy 200 |
| S2  | 🔒 the same answer                                                                          | holds neither the person's id nor a topic's name, and passes the PII scan                                                                                        | pii/leak  |
| S2  | one of the three connections closes                                                         | the next answer holds two                                                                                                                                        | contract  |
| S3  | the per-person ceiling set to 1 and a second connection refused; then the feature off       | `lastHour.refusedPerPerson` is 1; `enabled: false`, still 200; `settings` are the six in effect, the changed one included                                        | contract  |
| S4  | a fresh report of another process, a stale one, and a field that is not a report            | two processes, the other not `current` with its figures as written; the totals add them; the stale and the malformed fields are removed from the store           | edge      |
| S4  | the dashboard tile `kernel.realtime`, with and without the capability                       | the same total; not served without it                                                                                                                            | contract  |

**Not applicable:** `round-trip`, `conflict` and `validation` (nothing is written and nothing is
sent: no body, no query), `list` (one page of counts, not a collection), `notfound` (no id),
`locale` (numbers and keys; no prose), `feature-gate` (deliberately not gated: S3), `ownership`
and `tenant` (the instance's connections are the instance's: an organisation has none of its own,
and the view carries no person), `ratelimit` (the tier's, counted by
`test/endpoint/_meta/rate-limit-policy.test.ts`).

## What the lenses found

- **Operator:** the question is "why are the streams slow, or refused". The answer needs the
  refusals and the drops by cause, not only how many are connected: hence `lastHour`, and S3.
- **Super admin:** one toggle's blast radius. A ceiling lowered here refuses the next connection of
  every person on the instance; the view shows the value in effect, so what was changed and what
  it did are on one page.
- **Customer:** an operator's view of connections is the classic place to leak who is online. S2
  asserts no id is in it; the kinds are module names, not people.
- **UI, UX:** dismissed. No panel reads it yet (`x-stability: experimental`), and there is no flow:
  one read.

**Perf:** measured on the built artifact (`docs/endpoints/perf/GET_admin_realtime.json`): p95 25 ms
for the answering process alone, holding no connection. What it reads is the feature's state, the six
settings in one query and one hash with a field per process, so the figure grows with the number of
processes and with nothing else; it was not measured with more than one.
