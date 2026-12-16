---
id: POST /admin/broadcasts/{id}/preview
auth: admin
feature: "—"
permission: broadcasts.edit
test: test/endpoint/admin/broadcasts.test.ts
dependsOn:
  - POST /admin/broadcasts/
settings: []
i18n: n/a
notes: "Exactly one real message, to the acting operator; a test send that carries no broadcast id. The answer carries the cost estimate."
---

# POST /admin/broadcasts/{id}/preview — scenarios

- **Auth:** admin, `broadcasts.edit` (the capability `broadcasts:manage`), and **no** step-up
- **Depends on:** `POST /admin/broadcasts/`
- **Test:** `test/endpoint/admin/broadcasts.test.ts`

A draft sent to the operator who asked, and what sending the whole would cost (M81 T81.17).

## There is no destination parameter

The rule of the template test send: an endpoint with nowhere to put an address cannot be argued
into mailing one. The destination is the acting account's own, on the broadcast's channel: its
verified email address, its verified phone number, or the account itself for a kind that addresses
a person. An operator with none is 400 with the test send's own key
(`notification.test_send_email_unverified`, `…_phone_unverified`, `…_no_push_device`).

## It is a real message, and it is not one of the broadcast's

The delivery is written and its job enqueued as any is, through the broadcast's own channel, so
what arrives is what a recipient would get. It is marked `isTest` (billed where the channel bills,
left out of the delivery analytics) and its `broadcastId` is **null**: the broadcast's counts must
not say that anybody was sent to.

A marketing preview carries the operator's own account-level way out whatever their consent: they
are checking the message, not receiving it. Everything else is asked as of a recipient, and a
refusal comes back as `status: SKIPPED` with the reason a recipient's delivery would record
(`its template renders no unsubscribe link`, the kill switch's sentence).

## `estimate`

`recipients` is the audience's count now, by the predicate its pages are read with: for the
kernel's two audiences no operator's account is counted (M81 review Q7). For a metered kind whose channel states a price,
`costMinor` is that count times the price of ONE unit: a floor, because a long text is several
units and a person passed over costs nothing. `null` is "not priced" and is not zero. Nothing
refuses a send over it: the standing policy for metered channels is a ledger, a kill switch and two
alerts, and no hard ceiling.

## The lenses

- **Operator.** Audited (`broadcast.previewed`): on a metered channel it is a billed message.
- **UX.** A preview is of a draft only (409 afterwards): what was sent is read, not re-sent.
- **Super-admin.** Not organisation-scoped: a broadcast addresses the instance's accounts, and its capability is the instance's.
- **Customer.** Dismissed: no customer reaches it (the 403 row), and what a customer receives is `test/integration/broadcasts.test.ts`.

| #   | Given / When                                               | Then                                                                                                                                                  | Class      |
| --- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | a draft on an email channel                                | 200; `preview.status: QUEUED` to the operator's own address; `estimate.recipients` is the audience's count and the prices are `null`                  | happy      |
| S2  | 🔒 the same request                                        | one job is enqueued, to the operator; one delivery exists, `isTest`, with `broadcastId` null; the broadcast is still a draft and no fan-out is queued | round-trip |
| S3  | a body naming `to`                                         | 400 `REQUEST_VALIDATION`: there is no such property                                                                                                   | validation |
| S4  | an operator whose email address is not verified            | 400 `notification.test_send_email_unverified`; nothing enqueued, no delivery                                                                          | validation |
| S5  | a broadcast that was sent                                  | 409 `broadcast.not_a_draft`; nothing enqueued                                                                                                         | conflict   |
| S6  | an id nobody has                                           | 404 `broadcast.not_found`                                                                                                                             | notfound   |
| S7  | no session; a customer; an operator without the capability | 401; 403; 403; nothing enqueued                                                                                                                       | unauth     |
| S8  | the capability and no step-up                              | 200: one message to oneself asks for none                                                                                                             | happy      |

**Not applicable.** `list`: one record. `ownership`: the destination is the session's own account and there is no other to name. `feature-gate`: a kind whose feature is off answers `SKIPPED` with the reason. `locale`: `locale` chooses the content, falling back to the default. `pii`: the response holds the operator's own address and nobody else's. `ratelimit`: the back office's tier. The metered estimate is `test/integration/broadcasts.test.ts`.
