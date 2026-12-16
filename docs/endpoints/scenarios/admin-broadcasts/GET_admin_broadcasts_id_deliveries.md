---
id: GET /admin/broadcasts/{id}/deliveries
auth: admin
feature: "—"
permission: broadcasts.view
test: test/endpoint/admin/broadcasts.test.ts
dependsOn:
  - POST /admin/broadcasts/{id}/send
settings: []
i18n: n/a
notes: "The failures by default, or the people passed over; by cursor; a person is an account's id and never an address."
---

# GET /admin/broadcasts/{id}/deliveries — scenarios

- **Auth:** admin, `broadcasts.view` (the capability `broadcasts:manage`), and **no** step-up
- **Depends on:** `POST /admin/broadcasts/{id}/send`
- **Test:** `test/endpoint/admin/broadcasts.test.ts`

What did not go (M81 T81.17): a broadcast's failures, and the people it passed over.

## Two lists, and neither is "everything"

`status=FAILED` (the default) is what was tried and could not be delivered, each with
`failureClass`: the provider's own class of the failure that ended it (`terminal` for a recipient
that refused or is gone). `status=SKIPPED` is who was passed over without a try, each with the
reason its row records. The sent are not listed: they are a count, and a list of everybody an
announcement reached is the audience.

## 🔒 A person is an id here

Each row holds `userId` and no address. The delivery's `recipient` column, an email address or a
phone number, is not selected, so no schema has a property to put one in. The list answers "who,
and why"; the address is one request away for whoever may read the account.

## By cursor, signed for this list

Newest first, by `createdAt` and `id`. The cursor is signed for the broadcast AND the status: one
taken from another broadcast's list, or from the other status, is 400
`pagination.invalid_cursor`.

## The lenses

- **Operator.** The reason is the delivery's own sentence, redacted at the provider: never a
  vendor's raw message.
- **UI.** `limit` is refused above the bound, not clamped.
- **Super-admin.** Not organisation-scoped: a broadcast addresses the instance's accounts, and its capability is the instance's.
- **Customer.** Dismissed: no customer reaches it (the 403 row), and what a customer receives is `test/integration/broadcasts.test.ts`.

| #   | Given / When                                               | Then                                                               | Class      |
| --- | ---------------------------------------------------------- | ------------------------------------------------------------------ | ---------- |
| S1  | three failures, one sent, one skipped; `limit=2`           | 200; two items, `failureClass: terminal`, the reason, and a cursor | list       |
| S2  | the next page                                              | the third failure and `nextCursor: null`; the three ids once each  | list       |
| S3  | 🔒 both pages                                              | no address is in either body; every item has a `userId`            | pii        |
| S4  | `status=SKIPPED`                                           | 200; the one passed over, with its reason and `failureClass: null` | happy      |
| S5  | a cursor of another broadcast's list                       | 400 `pagination.invalid_cursor`                                    | validation |
| S6  | `status=SENT`                                              | 400 `REQUEST_VALIDATION` naming `status`                           | validation |
| S7  | an id nobody has                                           | 404 `broadcast.not_found`                                          | notfound   |
| S8  | no session; a customer; an operator without the capability | 401; 403; 403                                                      | unauth     |
| S9  | the capability and no step-up                              | 200                                                                | happy      |

**Not applicable.** `round-trip`, `conflict`: a read. `ownership`, `feature-gate`, `locale`: as the list's document says. `ratelimit`: the back office's tier. A failure that a provider produced, listed here, is `test/integration/broadcasts.test.ts`.
