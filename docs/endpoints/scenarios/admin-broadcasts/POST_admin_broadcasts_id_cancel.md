---
id: POST /admin/broadcasts/{id}/cancel
auth: admin
feature: "—"
permission: broadcasts.process
test: test/endpoint/admin/broadcasts.test.ts
dependsOn:
  - POST /admin/broadcasts/{id}/send
settings: []
i18n: n/a
notes: "The row and every waiting delivery are closed in one transaction; a message in a provider's hands at that instant goes. Asked again it answers the same."
---

# POST /admin/broadcasts/{id}/cancel — scenarios

- **Auth:** admin, `broadcasts.process` (the capability `broadcasts:manage`), and **no** step-up
- **Depends on:** `POST /admin/broadcasts/{id}/send`
- **Test:** `test/endpoint/admin/broadcasts.test.ts`

Stopping a broadcast that has not finished (M81 T81.17).

## One transaction, and what it is serialised against

The cancel moves the row from `QUEUED`, `SENDING` or `FAILED` (the fan-out gave up, F-539) to `CANCELLED` and, in the same transaction,
closes every delivery of the broadcast that is still waiting as `SKIPPED` with one reason. Two
other writers are in flight, and each meets it at one place:

- **The fan-out** writes a page under a lock on the broadcast's row and reads the status under it.
  So a cancel either commits first, and the page is not written, or waits for the page and then
  closes its rows with the rest.
- **The delivery worker** sends a broadcast's delivery only while its row is waiting. The jobs
  already on the queue find their rows closed and send nothing.

What it cannot stop is a message a provider is being handed at that instant. It goes, its row
says `SENT` when it lands, and the counts say so. "Cancelled" means no FURTHER delivery, which is
what the response's `stopped` counts.

The cancel's transaction keeps the counts on the broadcast's row (M81 review Q8), so the answer's
`counts` carries `final: true`. The message that went across the cancel is counted again by its
own worker when it lands, and the kept counts then say what went, as the rows do.

## No step-up, on purpose

Stopping is the act that must not wait for a second factor.

## Asked again

A broadcast already cancelled answers 200 with `cancelled: false`, `stopped: 0`, and nothing is
recorded. A draft (nothing to stop) and a finished one are 409 `broadcast.not_cancellable`.

## The lenses

- **Operator.** `broadcast.cancelled` holds how many were stopped and the counts as they stood.
- **UX.** There is no resume. Recorded as not built.
- **Super-admin.** Not organisation-scoped: a broadcast addresses the instance's accounts, and its capability is the instance's.
- **Customer.** Dismissed: no customer reaches it (the 403 row), and what a customer receives is `test/integration/broadcasts.test.ts`.

| #   | Given / When                                                   | Then                                                                                                                              | Class      |
| --- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | a broadcast being sent, with one delivery gone and two waiting | 200; `cancelled: true`, `stopped: 2`; counts `3/1/0/2/0`; the row is `CANCELLED` with who stopped it                              | round-trip |
| S2  | the same request                                               | the sent delivery stays `SENT`; the two are `SKIPPED` with the cancel's reason; another broadcast's waiting delivery is untouched | round-trip |
| S3  | asked again                                                    | 200; `cancelled: false`, `stopped: 0`; no table changed; one audit entry in all                                                   | conflict   |
| S4  | a draft; a broadcast that is `SENT`                            | 409 `broadcast.not_cancellable`; no table changed                                                                                 | conflict   |
| S5  | an id nobody has                                               | 404 `broadcast.not_found`                                                                                                         | notfound   |
| S6  | no session; a customer; an operator without the capability     | 401; 403; 403; no table changed                                                                                                   | unauth     |
| S7  | the capability and no step-up                                  | 200                                                                                                                               | happy      |

**Not applicable.** `validation`: no body, and the id's bound is the read's. `list`: one record. `ownership`, `feature-gate`, `locale`, `pii`: as the list's document says. `ratelimit`: the back office's tier. A cancel DURING a fan-out, with jobs then run against the closed rows, is `test/integration/broadcasts.test.ts`.
