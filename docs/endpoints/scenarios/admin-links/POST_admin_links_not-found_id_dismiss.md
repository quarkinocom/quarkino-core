---
id: POST /admin/links/not-found/{id}/dismiss
auth: admin
feature: "—"
test: test/endpoint/admin/not-found-collector.test.ts
dependsOn:
  - GET /admin/links/not-found
settings:
  - not_found_resurface_after_hits
i18n: n/a
notes: "Sticky, not deleting. The path keeps counting, and `dismissedAtHitCount` is the watermark that makes coming back measurable."
---

# POST /admin/links/not-found/{id}/dismiss — scenarios

- **Auth:** admin · **Permission:** `links.edit` (expanded from `content:manage`)
- **Test:** `test/endpoint/admin/not-found-collector.test.ts`

## It hides the row; it does not stop the counting

A dismissal writes `dismissedAt` and `dismissedAtHitCount` and nothing else. The path keeps being
collected and keeps incrementing, which is what makes the two useful decisions afterwards possible:
the row survives eviction longer than an ordinary one, and the instance can bring it back once the hits
since dismissal pass `not_found_resurface_after_hits`.

**`dismissedAtHitCount` is a watermark, not a record.** Resurfacing compares `hitCount` to it, so
dismissing again at a higher count moves the bar up rather than logging a second dismissal. S3 asserts
that — the second dismissal of a path that has been hit since is a NEW decision about a different
volume of traffic, and treating it as a no-op would leave the old watermark deciding.

## Deleting would have been the wrong shape

A deleted row is re-created by the very next hit, as a fresh path with `hitCount` 1 and no memory of
having been judged. That is the behaviour a dismissal exists to prevent, and it is why the eviction
policy puts dismissed rows last as well.

## Not applicable

`list`, `conflict` (a second dismissal is a decision, not a clash — S3), `validation` (the only input is
the path parameter), `feature-gate`, `locale`, `pii` (the response is the collected row, which holds a
referrer by design and nothing per visitor), `ratelimit` (tier `authenticated-write`, derived and
centrally asserted).

| #   | Given / When                                                       | Then                                                                                 | Class              |
| --- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------ | ------------------ |
| S1  | a collected path in the queue                                      | 200 with `dismissedAt` set and `dismissedAtHitCount` equal to the current `hitCount` | happy · round-trip |
| S2  | the same path, then the queue is listed                            | absent from the default list and present under `?dismissed=true`                     | round-trip         |
| S3  | a dismissed path hit twice more, then dismissed again              | 200; the watermark moves to the new count rather than staying at the old one         | happy · edge       |
| S4  | a dismissed path hit again                                         | the hit still counts — dismissal hides the row, it does not stop the collector       | round-trip         |
| S5  | an id that never existed                                           | 404 `NOT_FOUND` in the standard envelope                                             | notfound           |
| S6  | a dismissal, then the audit log                                    | one `not_found.dismiss` row naming the actor, the path and the hit count at the time | round-trip         |
| S7  | an admin lacking `content:manage`, then a customer, then no cookie | 403 `FORBIDDEN`, 403, then 401 `UNAUTHORIZED`                                        | forbidden · unauth |

## 🔴 S2 is the round-trip, and S1 is not

S1 reads the response and the row, which proves two columns were written. It does not prove the
dismissal DID anything — the queue is a separate query with its own `where`, and a list that ignored
`dismissedAt` would leave S1 perfectly green while the operator watched the row they just dismissed stay
exactly where it was. S2 is the assertion that fails in that case, and it is why the two scenarios are
separate rather than one.
