---
id: GET /me/orders/{id}/invoice
auth: user
feature: "—"
test: test/endpoint/orders/invoice.test.ts
dependsOn:
  - GET /me/orders/{id}
settings:
  - legal_name
  - vat_number
  - legal_address
i18n: n/a
notes: "An order from before the stored documents, holding a number, is computed; its seller is read live (#874)."
---

# GET /me/orders/{id}/invoice — scenarios

- **Auth:** user · **Test:** `test/endpoint/orders/invoice.test.ts`
- **Bundle AC 4:** invoice data reproduces the order's snapshot figures exactly, including tax
  components and currency, and a customer cannot fetch another customer's invoice by id.

## 🔴 This endpoint has two implementations and they do not agree

`getMyInvoice` answers from the stored `LegalDocument` where one exists (M40 T40.2e), and otherwise
**computes** an invoice from the order. The fallback is documented and deliberate — "an order the
backfill reported as insufficient, or one issued before M40" — and it differs from the stored path in
exactly the two properties an invoice is supposed to have. Every scenario below states which path it
is on.

### #872, fixed: a read takes no number

Two allocators wrote one `INV-<year>-` namespace: the series, for an issued document, and a counter of
orders, for the first read of an order without one. Neither saw the other, so two orders could be shown one
fiscal number, and the read also stopped the desk from editing the order. The second allocator is gone. An
order that is paid and not invoiced is 409 `order.invoice_not_issued_yet`; one that already holds a number is
computed as before, and its invoice, when it is issued, takes that number
(`test/integration/order-invoice-at-dispatch.test.ts`).

### #874 — the computed path reads the seller live

Three lines below `getLegalEntity()` the function says: _"Everything below reads the ORDER, and the
rules frozen onto it — never the shop's live configuration."_ `seller` is bound in the statement
above it. Rename the shop and the same invoice reprints under a different legal name and VAT number
(S9). The stored path was checked the same way and does not move (S4).

## How AC 4 is actually asserted

"Reproduces the snapshot exactly" is only demonstrated by changing what it could have come from
instead. Each frozen field has a live source it could plausibly read:

| Field            | The live source it does **not** use                                                              |
| ---------------- | ------------------------------------------------------------------------------------------------ |
| `taxBreakdown`   | the tax engine's current components                                                              |
| `jurisdictions`  | the zone table                                                                                   |
| `currency`       | the currency setting                                                                             |
| `vatRatePercent` | a stored rate — it is **derived from the money**, so two components or an exempt line stay right |

S3 names each frozen value. S4 goes further and moves the order's money and tax split _underneath_ an
issued document, then reprints: an issued invoice is immutable, and that is only shown by changing
the thing it was derived from.

## A dismissed claim, falsified rather than argued

The snapshot reader is a cast, not a parse — `readOrderRulesSnapshot` checks `version` and returns
`candidate as OrderRulesSnapshot`. A v1 blob missing `tax.rates` throws inside
`jurisdictionsFromSnapshot`, so the invoice 500s. That looked like a live hazard, because the
project's own policy is to extend v1 **additively without bumping the version** (the `couponVersions`
comment says so outright), which means a reader can meet a v1 written before a field existed.

Checked rather than assumed: `git log --diff-filter=A` shows `tax: TaxSnapshot` and
`jurisdictionsFromSnapshot` both arrived in the file's **first** commit (T29.14). No order can carry
a v1 snapshot without `tax.rates`. The later additive fields — `shipping`, `discretionary`,
`couponVersions` — are all read through `?.`. Dismissed, and written down so the next reader does not
re-derive it.

## What the lenses produced

- **The finance lens** asked whether `totals.subtotalCents` should come from the document like every
  other total; on the stored path it comes from the order. Kept as an observation: the stored
  document has no subtotal column, and `refundedCents` is documented as coming from the order for a
  stated reason. Worth a look if the document schema ever grows one.
- **The customer lens** asked why an unpaid order is a 409 rather than an empty invoice. The 409 is
  right: an invoice for an unpaid order is a document asserting a payment that did not happen.

| #   | Given / When                                                                                           | Then                                                                                                                      | Class      |
| --- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | a paid order with a stored `LegalDocument`                                                             | 200; the document's totals and a rate of 22 derived from the money                                                        | happy      |
| S2  | a paid order holding a number, with **no** document (the fallback)                                     | 200 from the order's own frozen columns, under that number; still no document row                                         | happy      |
| S2b | 🔴 a paid order whose invoice is not issued                                                            | 409 `order.invoice_not_issued_yet`; no number is taken                                                                    | conflict   |
| S2c | 🔴 five orders: unpaid; paid, not issued; issued; a number from before the documents; issued, not paid | the order's `invoiceNumber` in `GET /me/orders/` is the invoice's exactly for the two this answers 200, null for the rest | contract   |
| S3  | 🔴 the order's frozen snapshot                                                                         | tax components, jurisdiction, currency and note key all match the **snapshot** (AC 4)                                     | happy      |
| S4  | 🔴 the ORDER is amended after its document was issued                                                  | the invoice does not move — an issued document is immutable                                                               | round-trip |
| S5  | an unpaid order                                                                                        | 409, and no invoice number was burned reaching the refusal                                                                | conflict   |
| S6  | 🔴 another customer's invoice, and an unknown id                                                       | 404 both, byte-identical (AC 4)                                                                                           | ownership  |
| S7  | this customer's own `draft`                                                                            | 404                                                                                                                       | notfound   |
| S8  | no cookie, then a garbage token                                                                        | 401 both times                                                                                                            | unauth     |
| S9  | 🔴 the fallback path, then the shop is renamed                                                         | the same invoice names a **different seller and VAT number** (#874)                                                       | contract   |
| S10 | 🔴 an order no invoice can be issued for, beside an invoiced one (#872)                                | 409, not the other order's number                                                                                         | conflict   |
| S11 | the same fallback invoice read twice                                                                   | the number it holds does not change                                                                                       | round-trip |
| S12 | an order carrying a Stripe `paymentIntentId`                                                           | no credential material, no payment secret, no `rulesSnapshot` in the body                                                 | pii        |

**Not applicable:** `forbidden` (no capability to lack), `validation` (the only input is a path id),
`list`, `feature-gate` (not gated), `locale` (`taxNoteKey` is returned as a **key** precisely so the
caller localises it — the invoice is locale-independent by design, AC 8), `ratelimit` (the
`authenticated-read` tier default).
