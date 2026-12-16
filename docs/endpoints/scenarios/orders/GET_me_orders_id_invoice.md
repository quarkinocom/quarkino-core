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
notes: "🔴 Two implementations. The fallback mints a colliding fiscal number (#872) and reads the seller live (#874)."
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

### #872 — two different orders are shown the same invoice number

There are two allocators over one `INV-<year>-` namespace:

|                                      | Writes to                      | Counts                                             |
| ------------------------------------ | ------------------------------ | -------------------------------------------------- |
| `nextInvoiceNumber`                  | `Order.invoiceNumber`          | orders whose number starts with the prefix, **+1** |
| `allocateNumber(INVOICE_SERIES_KEY)` | `LegalDocument.documentNumber` | the series' own cursor                             |

They format identically on purpose — the seed says the series "reproduces today's output byte for
byte" so an upgrading instance keeps its sequence. Each column is `@unique` in its own table, and
neither constraint can see the other, so nothing in the database can notice.

Alice's modern order gets `INV-2026-000001` from the series. Bob's legacy order — the kind
`documentInsufficiency` refuses a document for, which is precisely the kind the fallback exists to
serve — is viewed, `ensureInvoiceNumber` counts zero orders with a 2026 invoice number, and mints
`INV-2026-000001`. Two customers, one fiscal number, and it cannot be repaired after the fact.

`numbering.service.ts` says twice that "a duplicate fiscal number is the one failure worse than a
gap", and M40 T40.4a named this exact hazard in its own "Current state". The series was defended with
`raiseSeriesFloor`; the legacy allocator on the read path was not retired. **`getMyInvoice`'s
fallback is the only caller of `ensureInvoiceNumber` left in the codebase.**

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

| #   | Given / When                                          | Then                                                                                  | Class      |
| --- | ----------------------------------------------------- | ------------------------------------------------------------------------------------- | ---------- |
| S1  | a paid order with a stored `LegalDocument`            | 200; the document's totals and a rate of 22 derived from the money                    | happy      |
| S2  | a paid order with **no** document (the fallback)      | 200 from the order's own frozen columns; still no document row                        | happy      |
| S3  | 🔴 the order's frozen snapshot                        | tax components, jurisdiction, currency and note key all match the **snapshot** (AC 4) | happy      |
| S4  | 🔴 the ORDER is amended after its document was issued | the invoice does not move — an issued document is immutable                           | round-trip |
| S5  | an unpaid order                                       | 409, and no invoice number was burned reaching the refusal                            | conflict   |
| S6  | 🔴 another customer's invoice, and an unknown id      | 404 both, byte-identical (AC 4)                                                       | ownership  |
| S7  | this customer's own `draft`                           | 404                                                                                   | notfound   |
| S8  | no cookie, then a garbage token                       | 401 both times                                                                        | unauth     |
| S9  | 🔴 the fallback path, then the shop is renamed        | the same invoice names a **different seller and VAT number** (#874)                   | contract   |
| S10 | 🔴 a modern order and a legacy order, in one shop     | both are shown `INV-2026-000001` (#872)                                               | conflict   |
| S11 | the same fallback invoice read twice                  | the number is allocated once and does not change; the row carries it                  | round-trip |
| S12 | an order carrying a Stripe `paymentIntentId`          | no credential material, no payment secret, no `rulesSnapshot` in the body             | pii        |

**Not applicable:** `forbidden` (no capability to lack), `validation` (the only input is a path id),
`list`, `feature-gate` (not gated), `locale` (`taxNoteKey` is returned as a **key** precisely so the
caller localises it — the invoice is locale-independent by design, AC 8), `ratelimit` (the
`authenticated-read` tier default).
