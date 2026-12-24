---
id: GET /admin/broadcasts/{id}
auth: admin
feature: "—"
permission: broadcasts.view
test: test/endpoint/admin/broadcasts.test.ts
dependsOn:
  - POST /admin/broadcasts/
settings: []
i18n: n/a
notes: "The counts are the deliveries' while it is sent, and the ones it ended with, kept on the broadcast, once it has ended: those outlive the delivery log's retention."
---

# GET /admin/broadcasts/{id} — scenarios

- **Auth:** admin, `broadcasts.view` (the capability `broadcasts:manage`), and **no** step-up
- **Depends on:** `POST /admin/broadcasts/`
- **Test:** `test/endpoint/admin/broadcasts.test.ts`

One broadcast and how far it has got (M81 T81.17).

## Five counts, two sources, and `final` says which

Until the broadcast ends, `total`, `sent`, `failed`, `skipped`, `pending` are a `GROUP BY status`
over the deliveries that carry its id, read when asked, and `final` is `false`. Once it is `SENT`,
`CANCELLED` or `FAILED` and none of its deliveries waits, the counts it ended with are kept on its
own row (M81 review Q8) and answered from there, with `final: true` and `pending: 0`; the
deliveries are not read. Three things follow, and each is a row or a sentence here:

- **While it is `SENDING` they move**, and `total` is how many deliveries have been WRITTEN, not
  the audience's size. It is the audience's size once the status is `SENT`.
- **A preview is not counted.** It is a test send and carries no broadcast id.
- **They outlive the delivery log.** Deliveries are purged by age (ninety days by default); a
  broadcast is kept, and so are the counts it ended with. What goes with the deliveries is the
  list of who failed and who was passed over (`GET /{id}/deliveries`).

The kept counts are written in the statement that finishes a broadcast, in a cancel's transaction,
and at a failure or when the last delivery a failed broadcast had enqueued settles. A message in a
provider's hands at the instant of a cancel goes, and its worker's settle counts it again as what
it became; nothing else changes them.

`skipped` is everybody who was passed over without a try: no consent for a marketing message, the
group switched off by the person, no address or identity the channel reaches, and every delivery a
cancel stopped.

## Why people were passed over

`skippedByReason` counts the skipped by the reason their delivery records, most first. The reasons
live on the deliveries and are purged with them, while the count of the skipped is kept. Once the
rows no longer add up to the kept count it is `null`: a smaller number would be a wrong one.

## The lenses

- **Operator.** `failure` says why a `FAILED` broadcast stopped. `audience.available: false` says
  the audience's module is gone.
- **UI.** Each operator is an id and the shared actor beside it (`createdBy`, `sentBy`, `cancelledBy`), null where nobody has done that yet.
- **Super-admin.** Not organisation-scoped: a broadcast addresses the instance's accounts, and its capability is the instance's.
- **Customer.** Dismissed: no customer reaches it (the 403 row), and what a customer receives is `test/integration/broadcasts.test.ts`.

| #   | Given / When                                                                    | Then                                                                                         | Class      |
| --- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ---------- |
| S1  | a broadcast with two sent, one failed, one skipped and one waiting delivery     | 200; counts `5/2/1/1/1`                                                                      | happy      |
| S2  | another broadcast's delivery beside them                                        | not counted                                                                                  | happy      |
| S3  | an id nobody has                                                                | 404 `broadcast.not_found`                                                                    | notfound   |
| S4  | an id of 65 characters                                                          | 400 `REQUEST_VALIDATION` naming `id`                                                         | validation |
| S5  | no session; a customer; an operator without the capability                      | 401; 403; 403                                                                                | unauth     |
| S6  | the capability and no step-up                                                   | 200                                                                                          | happy      |
| S7  | a broadcast finished by the last delivery to settle, its deliveries then purged | 200; counts `4/2/1/1/0` and `final: true`, kept on the row; a draft beside it `final: false` | round-trip |
| S8  | three skipped for two reasons, one failed; finished; one skipped row purged     | `skippedByReason` `2` and `1`, the same after it finished, then `null`                       | round-trip |

**Not applicable.** `round-trip`, `conflict`: a read. `list`: one record. `ownership`, `feature-gate`, `locale`, `pii`: as the list's document says. `ratelimit`: the back office's tier.
