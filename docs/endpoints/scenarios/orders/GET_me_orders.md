---
id: GET /me/orders/
auth: user
feature: "—"
test: test/endpoint/orders/my-orders.test.ts
dependsOn:
  - POST /auth/otp/verify
settings:
  - "rate limit: authenticated-read tier, by actor"
i18n: n/a
notes: "The total is counted with the same `where` the rows are — asserted, because the wallet history's was not until #855 was fixed."
---

# GET /me/orders/ — scenarios

- **Auth:** user · **Test:** `test/endpoint/orders/my-orders.test.ts`
- **Query contract:** `defaultListContract` — `sort` on `createdAt`, a `createdFrom`/`createdTo`
  range, `page`, `pageSize`. `listQuerySchema` is `additionalProperties: false`.

## What this endpoint is for

A customer's own order history, newest first. It is one of the four surfaces that answer "where is my
order", and the only one that answers it without already knowing an order id.

## The two rules that are not the same rule

An order is absent from this list for two unrelated reasons, and a test that conflates them proves
neither:

- **It is not yours.** `listOrdersForUserPage` scopes by `userId`.
- **It is not in a state a customer may see.** `customerVisibleOrderFilter()` excludes states whose
  `customerVisible` flag is false — today that is `draft`, an order an operator is still building,
  which may hold a piece, a negotiated price and a half-typed address (M39 T39.1b).

The two are **ANDed rather than merged** (#694), and the comment in `listMyOrders` says why: the
second fragment is an access rule, and a merge would let a contract key silence it — or be silenced
by it. S3 and S4 exercise them separately, and the sabotage pass confirmed they fail separately.

## 🔴 The total is part of the answer

`listOrdersForUserPage` builds one `where` and hands the same object to `findMany` and to `count`.
That is worth an assertion rather than a nod, because the same pair on the wallet history did **not**
share it — `countWalletEntries` had no filter parameter at all, so a date-filtered read returned zero
rows and a total of three (#855, found by T30.19). That is now repaired the same way this endpoint
was built: `listWalletEntriesPage` is one function spending one `where` twice, and the two
single-purpose functions were deleted so the pair cannot be re-formed.

S5 asserts both halves against a filter that matches nothing. Asserting only the rows would pass
against exactly the wallet's defect.

## Each row is the customer's order, an allow-list — F-065

The rows are the same customer projection as `GET /me/orders/{id}`: the fields named in
`src/models/order/customer-order.fields.ts` and no others. A row no longer carries `closedByAdminId`,
`createdByAdminId`, `priceLockedBy`, `referrerUserId`, `manualDiscountReason` or `suppressionReason`, and
a line no longer carries `reason` or `overrideReason`. The leak is asserted on the single read
(`my-orders.test.ts`, "S6b 200 🔒 — no operator's id and no operator's written reason (F-065)"), where
the order is fetched by id; S9 here keeps the payment-secret check on the list.

Each row carries its `refunds`, as the single read describes them (an empty array when none). The
page reads them in one query for the refund attempts and one for the store-credit refunds, however
many orders it holds (`refunds.test.ts` R8).

## Why the rate limit is read from a header

The limiter's state is not reset between tests the way the database is. Spending the budget here
would leave every later scenario in the file sharing the remainder, so S10 reads
`x-ratelimit-limit` instead. The lookup document one file over does exhaust its budget, and says why
it can.

## What the lenses produced

- **The operator lens** asked whether a customer should see a draft being built _for them_ — the
  case where an operator is composing an order on the phone with the customer. Rejected as a scenario
  and kept as prose: the draft's prices are still being negotiated, and showing a customer a figure
  an operator has not agreed to is worse than showing them nothing. The endpoint's answer is
  currently the right one.
- **The customer lens** asked for a status filter. It is `category`: see below.

## `category`: the tabs of a history

A storefront shows the history in tabs, "to pay", "on the way", "done", "cancelled", and each tab is
a group of states, not a state: a shop adds its own `in_atelier` and it belongs in "on the way".
`category` takes the workflow's groups, comma-separated (`PENDING,PROCESSING`), and narrows to orders
whose state is in one of them; the rows and `total` narrow together (S11). The groups are an enum on
the wire, so a misspelt or empty one is a 400 naming `category` (S12), not an empty tab. A state is
in the group its own row declares, which is why no setting maps them. The count of each tab is
`GET /me/orders/counts`.

| #   | Given / When                                                                                           | Then                                                                              | Class       |
| --- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- | ----------- |
| S1  | two orders, one older                                                                                  | 200, newest first, `total` 2, `cache-control: private, no-store`                  | happy       |
| S2  | a customer who has never ordered                                                                       | 200 with an empty list and `total` 0 — not a 404                                  | happy, list |
| S3  | 🔴 another customer's order exists                                                                     | it is absent from the rows **and** from the total                                 | ownership   |
| S4  | 🔴 a `draft` order belonging to this customer                                                          | absent from the rows and the total — `customerVisible` is a property of the state | list        |
| S5  | 🔴 `createdFrom=2999-01-01`                                                                            | zero rows **and** a total of zero — the count takes the same `where`              | list        |
| S6  | `page=1&pageSize=2` then `page=2&pageSize=2` over three orders                                         | 2 then 1, no row on both pages                                                    | list        |
| S7  | `pageSize=0`, `pageSize=9999`, then `?statuss=paid`                                                    | 400 `REQUEST_VALIDATION` each time, naming the field                              | validation  |
| S8  | no cookie, then a garbage token                                                                        | 401 both times                                                                    | unauth      |
| S9  | 🔴 an order carrying a Stripe `paymentIntentId`                                                        | no credential material and no payment secret anywhere in the body                 | pii         |
| S10 | a successful read                                                                                      | `x-ratelimit-limit` is present and positive                                       | ratelimit   |
| S11 | 🔴 orders in four states and a draft; `category=PROCESSING`, then `PENDING,CANCELLED`, then `REFUNDED` | the paid and shipped ones, `total` 2; the pending and cancelled ones; empty       | list        |
| S12 | `category=SHIPPED` (a state, not a group), then `category=PENDING,`                                    | 400 `REQUEST_VALIDATION` naming `category` both times                             | validation  |

**Not applicable:** `forbidden` (the session is the authorisation; there is no capability to lack),
`notfound` (a collection), `round-trip` and `conflict` (a read), `feature-gate` (not gated),
`locale` (the row carries no translatable content — `status` is a state key the storefront renders).
