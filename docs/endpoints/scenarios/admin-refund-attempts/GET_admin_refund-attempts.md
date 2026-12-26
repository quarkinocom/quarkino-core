---
id: GET /admin/refund-attempts/
auth: admin
feature: "—"
test: test/endpoint/admin/refund-attempts.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "PENDING is EXCLUDED when no staleness threshold is given — a refund claimed seconds ago is a call still in flight."
---

# GET /admin/refund-attempts/ — scenarios

- **Auth:** admin · `orders.list`
- **Test:** `test/endpoint/admin/refund-attempts.test.ts`

## A queue of decisions the system could not take

An `ERROR` attempt means the gateway never answered. The money may have left and may not have; the
claim is deliberately **not** released (D50.15) and the amount sits outside the refundable total
until a person reconciles against the provider's own statement. This endpoint is that person's
worklist.

It spans orders on purpose. An operator working from a provider's statement has a list of
unexplained refunds, not one order they already suspect — hanging this off `/admin/orders/{id}`
would mean knowing the answer before asking the question.

## The default is the time a call can still be answered (#254)

With `stalePendingMinutes` omitted, a `PENDING` attempt is listed once it is **15 minutes** old and a
younger one never is. It had no default and hid every `PENDING`; since a stuck one holds its order's
refunds back, an operator has to see it. A refund claimed seconds ago is a call still in flight, and putting
it in front of an operator invites them to settle something that is about to answer for itself —
which then produces exactly the state this whole surface exists to clean up.

`ERROR` needs no threshold. It has already failed to answer.

S2 is the scenario that makes this real, and it works only because of its fixture: a **freshly
claimed** PENDING attempt that must not appear. A test that omitted the parameter with no PENDING
row present would pass against a queue that included them all.

## The organisation boundary, and the fact that nothing else checks it

`OrderRefundAttempt` is `scoped("Order")`, so it carries no organisation column of its own. Both
organisation guards derive their model sets from `scopingColumns()`, which yields only models that
**do** — so neither examines a read of this model at all (#688). S7 and the resolution endpoint's
matching scenario are the only things standing between this surface and a cross-organisation leak.

⚠️ Because of that, the corpus is asserted before the verdict. A leak test whose fixture silently
built one organisation, or one attempt, returns exactly the same green as one that built two and
found no leak — forever. So the scenario first asserts that two organisations exist, that they
differ, that both attempts exist, and that **both would be returned by a queue that did not narrow**.
Confirming the instrument could have produced a positive is the whole difference.

The total is narrowed as well as the page. A response that hides the row while the count still
reports it tells the caller the row exists, which is the half of a leak that survives a naive fix.

## What is deliberately not in the response

The gateway's own refund reference is there — an operator needs it to find the line on a statement.
The shop's own tokens are not: the payment's `providerRef` and the idempotency key never appear.
They are what a request to the gateway is authorised and deduplicated by, and an operator's screen is
not where they belong.

| #   | Given / When                                                     | Then                                                                                    | Class     |
| --- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------- | --------- |
| S1  | several `ERROR` attempts                                         | 200; all of them, oldest first — what has sat longest is what is at risk                | happy     |
| S2  | 🔴 a freshly claimed `PENDING` attempt, no `stalePendingMinutes` | absent — the omitted parameter excludes what may still be answered — AC 5               | list      |
| S3  | the same attempt, with a threshold it now exceeds                | present                                                                                 | list      |
| S4  | an attempt the gateway did answer                                | never offered — it is not a decision anybody has to take                                | list      |
| S5  | 🔴 an attempt with a gateway reference                           | the gateway's refund reference is served; `providerRef` and the idempotency key are not | pii       |
| S6  | 🔒 an operator with no `orders.list`                             | 403 at the route gate                                                                   | forbidden |
| S7  | 🔴 two organisations, two attempts, corpus asserted first        | only this organisation's row, and `total` is narrowed too — AC 7                        | ownership |
| S8  | a guest                                                          | 401                                                                                     | unauth    |

**Not applicable:** `validation` beyond the schema's own bounds (`stalePendingMinutes` is an integer
1–20160 and the list contract supplies the rest; a malformed value is a 400 from the shared
querystring contract, which `_meta/list-pagination-contract` asserts for every list endpoint),
`round-trip` (read-only), `notfound` (takes no id), `conflict`, `feature-gate`, `locale` (the payload
is references, amounts and timestamps — no translatable content), `ratelimit` (app default; not
metered, because reading a worklist reaches no gateway and spends nothing).

## `answeredAt` is an answer, and an `ERROR` row has none (#9: F-100)

`answeredAt` means the gateway told us; `resolvedAt` means a person decided. An `ERROR` row used to be
stamped `answeredAt` the moment the call failed, and once an operator resolved it carried both, the
pair the schema calls impossible. An `ERROR` row now has `answeredAt: null` until its resolution
sets `resolvedAt`; a `FAILED` and a `SUCCEEDED` row keep their stamp. Rows written before this change
keep what they have.
