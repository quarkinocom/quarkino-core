---
id: POST /admin/links/checks
auth: admin
feature: "—"
test: test/endpoint/admin/link-check.test.ts
dependsOn:
  - POST /admin/auth/login
settings: []
i18n: n/a
notes: "202 and a queued run. Not idempotent: a second request is a second measurement, not a repeat."
perf:
  notBenchable: "every request starts a run and enqueues a job — a load test measures the queue filling up, not the endpoint"
---

# POST /admin/links/checks — scenarios

- **Auth:** admin · **Permission:** `links.create` (expanded from the `content:manage` capability)
- **Test:** `test/endpoint/admin/link-check.test.ts`

## A feature that fetches a URL somebody else wrote

The check is small — read the outbound links in entry bodies, ask each one once, report. The surface
is not: a job that fetches whatever an editor typed will, on request, fetch the cloud metadata
service. That boundary is `src/lib/http/safe-fetch.ts` and it has its own suites; this document is
about the endpoint, and the audit table below says which file proves which claim so neither gets
rewritten.

202, not 200. The answer is _this has been asked for_. A checker that fetched two hundred URLs on the
request path would time out long before it could say anything useful, and the queued run is what
makes the work survive the request.

**It is deliberately not idempotent.** Asking twice starts two runs. The value of a check is
comparative — what changed since Tuesday — so a second request is a second measurement. A
deduplicating endpoint would make the comparison impossible and would hide a check somebody asked
for.

## 🔴 The two guards in front of it answer differently, and the existing suite could not tell

`authenticateAdmin` and `requirePermission` fail for different reasons, and this endpoint
distinguishes them: no credentials is **401**, a signed-in customer is **403** ("Administrator access
required" — they got as far as being identified), and an admin lacking the capability is **403** from
the permission guard. The suite written with the feature asserts `[401, 403]).toContain(...)`, which
passes under either and would go on passing if the admin gate stopped running at all.

🔴 And the capability is `content:manage`, not `links.create`. `links.create` is a _permission_,
expanded from the capability by the legacy alias layer. Asking the test kit for an actor without
`links.create` returns the least-privileged role that does not _list_ it — and no role lists it,
because roles hold capabilities — so the actor comes back holding everything and a 202 is read as a 403. That is how this scenario first passed while proving nothing.

| #   | Given / When                                       | Then                                                                                                  | Class              |
| --- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | an operator with the capability                    | 202 `{ id, status: "PENDING" }`; the row carries the requester; the job is enqueued with the run's id | happy · round-trip |
| S2  | the same request twice                             | two runs, two rows — a check is a measurement, not a resource to upsert                               | conflict           |
| S3  | a successful request                               | an audit row naming the actor and the run, with the stored target type `link_check_run`               | round-trip         |
| S4  | an admin without `content:manage`                  | 403 `FORBIDDEN`; no run is created and nothing is enqueued                                            | forbidden          |
| S5  | no cookie · a garbage token · a signed-in customer | 401, 401, **403** — and no run in any case                                                            | unauth             |
| S6  | a successful request, body read as raw text        | exactly `id` and `status`; neither the actor's id nor the organisation appears                        | pii                |

**Not applicable.** `validation` (no body, no query, no parameters), `notfound`, `list`,
`feature-gate` (the check is not gated, and it passes no options to the
boundary — the operator-facing `allowPrivateNetwork` widening is a caller's argument elsewhere, not a
setting this run reads), `locale` (the coverage sentence is built in English in the
controller — recorded as a known gap, not asserted here), `ratelimit` (the expense is the queued run,
and the job's own `concurrency: 1` is the limit that matters).

## Audit — what already proved what, before this bundle

| Claim                                                                          | Where it is proved                                                  |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| 202 rather than inline work, and the job is enqueued                           | `link-check.test.ts` → `AC 7 — records the request and answers 202` |
| the refusal is on the **resolved address**, inside the connection's own lookup | `test/unit/safe-fetch.test.ts` → `🔒 the address check (AC 1)`      |
| an IP literal is judged before any lookup                                      | same file, `refuses a private address written literally`            |
| a redirect into a denied range is refused **on that hop**                      | same file, `🔴 refuses a REDIRECT into a denied range`              |
| no raw `fetch` to a variable host in `src/`, against an exemptions registry    | same file, `🔴 AC 5 — no raw fetch outside the boundary`            |
| sequential with a fixed delay between every pair                               | `link-check.test.ts` → `AC 8 — never has two requests in flight`    |

None of those is rewritten here. What this bundle adds is everything above the service: the envelope,
the two guards apart, the absence over the wire.
