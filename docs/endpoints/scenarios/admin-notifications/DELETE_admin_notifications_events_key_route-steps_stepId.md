---
id: DELETE /admin/notifications/events/{key}/route-steps/{stepId}
auth: admin
feature: "—"
test: test/endpoint/admin/notification-route-ordering.test.ts
dependsOn:
  - POST /admin/notifications/events/{key}/channels/{channelKind}/steps
settings: []
i18n: n/a
notes: "🔴 Position 0 is the primary and is NOT removable — disabling it is a different operation."
perf:
  notBenchable: "not idempotent — after the first request every other one measures the 404"
---

# DELETE /admin/notifications/events/{key}/route-steps/{stepId} — scenarios

- **Auth:** admin · **Permission:** `notifications.edit`
- **Test:** `test/endpoint/admin/notification-route-ordering.test.ts`

## 🔴 The primary is not removable (issue AC 3)

Deleting the step at position 0 is refused with
`notification.route_primary_not_removable`. The reason is not squeamishness about the first row: a
route whose lowest position is 1 reads as **"there is a fallback and nothing in front of it"**, and
every consumer of the list would have to decide for itself whether the first surviving step is now
the primary or whether the route is broken.

The operation an operator actually wants is to **disable** the primary, which is a different
endpoint (`PATCH …/channels/{channelKind}`) and leaves the list's shape intact.

The endpoint deliberately does **not** promote the next step. Promotion is a reorder, the reorder
endpoint takes the whole list, and doing it silently here would be exactly the guess that endpoint
was built to refuse.

🔴 **The rule is also what keeps a re-sync idempotent.** `syncNotificationEvents` upserts the
primary at position 0 for every declared kind and audience and never touches the fallbacks after it.
If the primary could be deleted, the next sync would silently put it back — so the operator's delete
would appear to work and then undo itself at the next deploy. Refusing it makes the outcome the
same at both moments.

## Deleting does not renumber

A route of three steps loses its middle one and is left holding positions 0 and 2. That is not a
defect: position is an ordering key, not an index, and `listRouteSteps` orders by it. It matters for
the test, because asserting "the survivors are 0 and 1" would be asserting a renumber the code never
performs.

## The audit is the only place the removed route survives (#765)

A removal is the one route mutation whose "what changed" cannot be reconstructed afterwards: the row
is gone. A log naming only the step id therefore leaves an auditor unable to say what is **left**,
which is the question that matters — a customer's message goes out by whatever the route now is.

Since #765 this endpoint writes its own action, `notification_event.route_remove`, rather than the
`notification_event.update` it shared with an append, a reorder and a plain event edit, and carries
the resulting route as metadata: every surviving step's id, channel kind, audience, bound channel and
position. S7 asserts both the survivors and the absence of the removed id, and compares the record
against the database rather than taking either as evidence for the other.

## Not applicable

`list`, `locale`, `feature-gate`, `ratelimit`, `pii` — as for the append, one document over.
`conflict` does not apply either: a second delete of the same id is a 404, which is `notfound`.

| #   | Given / When                                           | Then                                                                                                              | Class              |
| --- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | a fallback step at position 1 of a two-step route      | 200; the row is gone, the primary survives, and the response shows one step                                       | happy + round-trip |
| S2  | 🔴 the step at position 0                              | 400 `notification.route_primary_not_removable`; **both** rows survive                                             | validation         |
| S3  | the middle step of a three-step route                  | 200; the survivors keep positions 0 and 2 — deleting does not renumber                                            | round-trip         |
| S4  | a step id that never existed, then one already deleted | 404 `notification.route_step_not_found` both times                                                                | notfound           |
| S5  | an admin without `notifications:manage`                | 403, and the step survives                                                                                        | forbidden          |
| S6  | no cookie, then a garbage token                        | 401 both times, and the step survives                                                                             | unauth             |
| S7  | the audit row the removal wrote                        | actor, `notification_event.route_remove`, and the surviving order — without the removed id, equal to the database | round-trip         |
