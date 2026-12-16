---
id: POST /checkout/{orderId}/offline-payment/receipt/upload
auth: public
feature: checkout
test: test/endpoint/checkout/offline.test.ts
dependsOn:
  - POST /checkout/{orderId}/offline-payment
settings: []
i18n: n/a
notes: "#1091 — the door that did not exist. The receipt field's only reachable values were ids the payer was never meant to have, because no public endpoint accepted receipt bytes at all."
perf:
  notBenchable: "uploads one receipt file for one offline payment: every request changes the payment the next one reads, so no two requests measure the same operation"
---

# POST /checkout/{orderId}/offline-payment/receipt/upload — scenarios

- **Auth:** public (`authenticateOptional`) · **Feature:** `checkout`
- **Test:** `test/endpoint/checkout/offline.test.ts`

## Why this endpoint exists

`POST /checkout/{orderId}/offline-payment/receipt` has always taken a `receiptAssetId`, and until
#1091 the submit checked only that the id named a row. Two facts about that, which are the same fact
from two sides:

- **Any asset in the instance could be cited.** A case document, another customer's receipt, a data
  export — and the operator who opens the payment to confirm it is shown that file. Worse than the
  two doors #910 closed before it: the payment record then asserts a relationship that does not
  exist, and a human acts on it.
- **No endpoint accepted receipt bytes.** `grep -rn "receipt" src/routes/` found the submit and the
  two admin confirm/reject routes and nothing else, so a customer could not produce a legitimate id
  at all. The feature was half-built and the half that existed was the unguarded one.

So the check and the door land together, the way #1022's did for return evidence one issue earlier.
Adding the check alone would have refused every receipt rather than accepting a borrowed one.

## A guest may use it, deliberately

The submit endpoint is `authenticateOptional` — a guest holding the order's `cart_token` may claim an
offline payment (#862) — so the upload takes the same access rule through the same
`loadPayableOrder`. A door only signed-in customers could reach, in front of a field guests are
expected to fill, would leave the guest half of the flow exactly where this issue found it.

The cost is stated rather than discovered: `assetReferenceRefusal` binds an upload to its uploader,
so a guest who uploads and then SIGNS IN before submitting is refused and uploads again. That is the
price of #898's second side — a member claiming a guest's upload — and it is recoverable in one step.

## The refusal gives one reason for four

`assetReferenceRefusal` distinguishes `missing`, `intent`, `spent` and `actor`; the submit maps all
four to one message. A refusal that told them apart would be an oracle for which asset ids exist, on
an endpoint a guest can reach with no credential but an order's cart token.

Every row below runs as a **guest** — `claimable()` checks out without an account — so the guest
path is the default case here rather than a variant of it.

| #   | Given / When                                                     | Then                                                                                   | Class              |
| --- | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------ |
| U1  | a PNG on an order the caller holds the cart token for            | 201 `{ assetId }`; private policy, order intent, unspent, `createdById` null, no-store | happy + round-trip |
| U2  | the id from U1 submitted as `receiptAssetId`                     | 200 `CLAIMED`, and the intent is spent                                                 | happy              |
| U3  | 🔴 an asset uploaded for a DIFFERENT order the caller also holds | the submit refuses; the attempt stays `PENDING`                                        | ownership          |
| U4  | 🔴 an asset with no intent at all — a case document, a media row | the submit refuses; the attempt stays `PENDING`                                        | ownership          |
| U5  | the same receipt id submitted against a second order             | refused — the intent is single-use                                                     | conflict           |
| U7  | a stranger with no cookie, or somebody else's cart token         | 404 — the same refusal the submit gives, never a 403; no asset is written              | ownership          |
| U8  | a file that is not an image or a PDF                             | refused by the policy; no asset is written                                             | validation         |

**Not applicable:** `unauth` (public by design — a guest must be able to send their own receipt),
`forbidden` in the capability sense (the admin surface is confirm/reject), `list`, `locale`,
`feature-gate` (the `checkout` prefix, asserted once on `POST /checkout/`).
