---
id: GET /admin/broadcasts/
auth: admin
feature: "—"
permission: broadcasts.list
test: test/endpoint/admin/broadcasts.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "Each broadcast with its counts, kept on its row once it has ended and read from its deliveries before; `availableAudiences` on every page, the empty one included."
---

# GET /admin/broadcasts/ — scenarios

- **Auth:** admin, `broadcasts.list` (the capability `broadcasts:manage`), and **no** step-up
- **Depends on:** nothing
- **Test:** `test/endpoint/admin/broadcasts.test.ts`

The broadcasts an instance has drafted and sent (M81 T81.17), newest first.

## The counts: kept for a broadcast that ended, read for one that has not

A broadcast that ended with none of its deliveries waiting keeps the counts it ended with on its
row (M81 review Q8), and the list answers those, with `final: true`. For the others the list reads
the deliveries of the page's broadcasts in ONE grouped query (by broadcast and status) and folds
it, so a page of twenty is two reads at most and not twenty, and `final` is `false`. A draft reads
as five zeroes; a broadcast whose deliveries the delivery log's retention has purged reads as it
ended.

## `availableAudiences` is the instance's, not the page's

Every audience a composed module declares, in the order the units declare them: the kernel's
`all_users` and `with_identity` first. A panel builds the draft form's choices from it. Those two
hold customers only (M81 review Q7): an account that holds a role is in neither, and `all_users`
is labelled `Every customer`.
`takesParams` says whether the audience checks parameters. `paramOptions` holds, by the parameter's
name, the values of one that takes one of a list, each with a label in the request's language: the
identity providers composed here for `provider` of `with_identity`, the same ones the audience
accepts. What any other parameter is, is the audience's own documentation, because the engine does
not know.

## The lenses

- **Operator.** `status` filters, and the list contract sorts by `createdAt`, `title` and `status`.
  There is no search by title: a list of decisions somebody made is short. Recorded.
- **UI.** A broadcast whose audience's module is no longer composed is listed with
  `audience.available: false` and no label. It is not hidden: it is the record of a send.
- **Super-admin.** Not organisation-scoped: a broadcast addresses the instance's accounts, and its capability is the instance's.
- **Customer.** Dismissed: no customer reaches it (the 403 row), and what a customer receives is `test/integration/broadcasts.test.ts`.

| #   | Given / When                                                              | Then                                                                                                          | Class      |
| --- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | two broadcasts, one of them sent with one delivery                        | 200; newest first; the counts' totals are `0` and `1`                                                         | happy      |
| S2  | `?status=SENT`                                                            | 200; only the sent one                                                                                        | list       |
| S3  | the same request                                                          | `availableAudiences` is `all_users`, `with_identity` and the fixture's, with `takesParams`                    | happy      |
| S3b | the same request                                                          | `paramOptions.provider` of `with_identity` lists the providers; one of them makes a draft                     | happy      |
| S3c | the list in Persian, then English                                         | the kernel's audiences by name and description in each, with their keys; the fixture's literal with null keys | locale     |
| S4  | `?status=GONE`                                                            | 400 `REQUEST_VALIDATION` naming `status`                                                                      | validation |
| S5  | no session; a session token that is not one                               | 401                                                                                                           | unauth     |
| S6  | a customer; an operator without `broadcasts:manage`, with a fresh step-up | 403; no table changed                                                                                         | forbidden  |
| S7  | the developer, the super-admin, an editor                                 | 200, 200, 403                                                                                                 | forbidden  |
| S8  | the capability and no step-up                                             | 200: a read asks for none                                                                                     | happy      |
| S9  | a finished broadcast whose deliveries are purged                          | 200; its counts as it ended, `final: true`, read from its row                                                 | round-trip |

**Not applicable.** `notfound`: takes no id. `round-trip`, `conflict`: a read. `ownership`: the instance's. `feature-gate`: behind no feature. `locale`: operators' data. `pii`: no person is in it; an operator is an id. `ratelimit`: the back office's tier, walked by `rate-limit-walk`.
