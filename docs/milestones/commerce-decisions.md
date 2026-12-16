# Commerce decisions — the binding rules (tax, shipping, orders, payment, coupons)

> Extracted from the owner ↔ client Q&A (2026-08) and reconciled with the earlier
> Quark study (MCP knowledge `11-commerce-tax-shipping.md`, `14-commerce-rules.md`).
> These are the **authoritative rules** the M4/M5 breakdowns build on. Where the
> client was explicit, that wins over earlier assumptions.

## 1. Currency & price display

- **EUR only**, integer **cents** internally. No floats, no per-product currency.
- Each product has a **selling price** (`price_cents`, shown) and an optional
  **original price** (`compare_at_cents`).
- **Displayed price is what the customer pays** — no tax added on top at the price.
- Product page, under the price (three lines, verbatim intent):
  > €1,200
  > **VAT included · Signature packaging included · International shipping calculated at checkout**
- Never show "Free" (outlet-cheapening) and never a "€0" tax line.

## 2. Tax / VAT — INCLUSIVE, single rate

- Prices are **VAT-inclusive at 22% (Italy)**, the **same regardless of destination
  country** (client: "کشور به کشور برای ما فرق نداره").
- The customer only ever sees the gross price; the **net / VAT split appears ONLY on
  the official invoice**, not in the storefront.
  - Back-out math: `net = round(price / 1.22)`, `vat = price − net`. (e.g. €1,200 →
    net €983.61 + VAT €216.39.)
- **B2C — no buyer VAT number** is collected or required.
- **Non-EU deliveries:** import duties / local taxes are the **recipient's**
  responsibility — a note, never charged by us.
- Model: `taxBehavior = INCLUSIVE`, one tax class "standard" at 22%. (The general
  NONE/INCLUSIVE/EXCLUSIVE + TaxClass + per-country TaxRate model from the Quark
  study stays available for the future, but the first client ships INCLUSIVE-22%-flat.) The
  resolved net/VAT is **snapshotted on the order** at checkout.

## 3. Shipping — free in EU, charged outside; MANUAL rates; customer picks a courier

- **Inside the EU: shipping is FREE** (complimentary, included in the price).
- **Outside the EU + UK: shipping is charged, and the amount depends on the
  destination country.**
- **No live carrier API.** Rates are **pre-defined by the admin** (client:
  "پیشنهاد خودم دستی هست قطعا"). The owner sets the number per destination.
- The store offers **up to 3 shipping OFFERS / couriers** (different price, quality,
  speed); the **customer chooses one at checkout**.
- Shipping is **per-order by destination**, **not per-product** and it does **not
  change per product**. It may be tiered by a weight/size band, but a product never
  carries its own shipping cost, and two items never "sum" two shipping fees.
- Shipping must be **known at checkout, before the order is placed**: when the
  customer enters the destination address, we resolve the available courier offers
  - prices for that country's zone, the customer picks one, and it's added to the
    total (snapshotted on the order).
- **Delivery method options:** Home Delivery, and **Private Pickup by Appointment**
  (price 0, no address). **Never "Collect in Store"** (we have no stores).
- Model: `ShippingZone { name, countries[] }` (EU-free zone vs per-country
  outside-EU/UK zones) · `ShippingMethod { title, courier, description, media, enabled, sortOrder }`
  · `ShippingRate { method, zone, priceCents }`. EU zone → price 0. Dispatched
  fully insured, signature required.
- Delivery **time is not customer-selectable** — the store decides. The customer may
  write requests in a **free-text request box** at checkout (any request).

## 4. Inventory & the Reserve (48h hold) — one-of-one pieces

- Every piece is **unique, quantity 1**. Availability confirmed on order acceptance.
- **Unique reference per piece** (e.g. `XXX-VER-001`) — MUST be enforced unique
  (the client once caught two cart items sharing a reference). Today `reference`
  lives in the product's JSON `data`; M4 must enforce uniqueness.
- **"Reserve the Piece"** is the primary CTA: places the piece on **HOLD for 48
  hours**; the acquisition completes on **full payment within 48h**, otherwise the
  hold releases and the piece returns to the collection.
- Backend: a first-class **RESERVED state with a 48h expiry** + a **worker/cron**
  that releases stale holds back to `in_stock`. Availability transitions:
  `in_stock → reserved → sold` (or back to `in_stock` on expiry/cancel).

## 5. Payment — Stripe as the gateway, no card data on our server

- **Stripe is the gateway, never a listed payment method.** Displayed methods:
  Card / PayPal / Apple Pay / Google Pay / Shop Pay (all via Stripe). Do **not**
  print "Stripe" as an option.
- **Card data never touches our server** — Stripe Elements / PaymentIntent on the
  client; we hold only a PaymentIntent id + status. Non-negotiable for this business.
- **Signed Stripe webhooks** (verify signature), **idempotent** handling, **refunds**
  supported. `tax_behavior=inclusive` passed to Stripe to match our pricing.
- **Consent checkbox above Pay** (Terms + Privacy) is **required**; capture the
  acceptance (timestamp + document version) on the order — legally required.

## 6. Orders & fulfillment — MANUAL, 4-stage tracking with emails

- Fulfillment is **manual**: the admin sets the status and **enters the tracking
  code** from the admin panel (no carrier API — client confirmed manual).
- **Four shipment stages**, each firing **an email to the customer** AND visible to
  the customer in their account:
  1. **Handed to courier** (تحویل کریر شد)
  2. **Shipped** — courier dispatched, ETA ~date (کریر ارسال کرد، تاریخ تقریبی)
  3. **Out for delivery** — arriving today (امروز تحویل می‌شه)
  4. **Delivered** (تحویل شد)
- Order-confirmation email line: "Your <piece> is being prepared in our signature
  presentation…" + the 14-day return note.
- **Invoice** issued **on sale, in the customer's name**, with the net/VAT
  breakdown. **Format TBD — the client will send the template.** (Model the data now;
  final PDF layout later.)

## 7. Cancellation & returns

- **Customer-initiated cancellation: yes**, but behind a **guarded / deliberate flow**
  (the client's "depth line" — a confirmation step, not one-click).
- **14-day right of withdrawal** (EU/Italian consumer law). Provenance **seal**: if
  returned with the seal removed / signs of use, the refund may be reduced (Art. 57
  Italian Consumer Code). Refund the full amount incl. standard delivery within 14
  days via the original method.
- **Legal guarantee of conformity: 2 years.** **Authenticity commitment:** full
  refund without time limit if proven inauthentic by a qualified independent authority.

## 8. Gift packaging

- Cart option **"Gift Packaging"** — a checkbox "Add luxury gift packaging" (a cart
  attribute, not a separate line unless priced later).

## 9. Coupons — rule-based, extensible (Quark as the product reference)

- A **discreet** entry point: **"Have a private code?"** (not a loud "discount code").
- A **rule-based coupon engine** — several rule types now, and **new rules must be
  easy to add** later (a rule registry, matching our clean-core / typed-registry
  approach). Reference: the Quark coupon module's rule set (studied earlier).
- Rule types to support (initial set, each independently toggleable on a coupon):
  1. **Percentage** off (cart or eligible items).
  2. **Fixed amount** off (cents).
  3. **Minimum cart total** to qualify.
  4. **Product / collection / brand scope** (applies only to matching items).
  5. **Validity window** (start/end).
  6. **Usage limits** — global total uses + **per-customer** uses.
  7. **First-order-only** (new customer).
  8. **Free shipping** coupon (waives the shipping fee).
  9. (extensible) e.g. tiered / buy-X-get-Y / specific-customer — added via the
     same registry without touching the engine core.
- Discounts are computed server-side, snapshotted on the order; a code is
  re-validated at payment time (windows/limits can change between cart and pay).

## 10. Media (see the M3 breakdown) — no URL entry; upload to our S3

- Admins **upload** images/videos; **pasting a URL is not accepted**. A product needs
  a **featured image**, an **image album**, and a **separate video album**; the rich-
  text editor must also upload embedded media to our server. All media lands in
  **Contabo S3**; resources are served with **S3 URLs**, cacheable, with **optimized
  formats** (e.g. PNG→WebP). Full detail in `M3-media-and-content-hardening.md`.

## 11. Operations (owner commitments — a later Ops milestone)

- **Repository ownership:** moves to the company GitHub org near launch (3 repos:
  backend / frontend / admin); currently on the owner's repo. No code change — a
  handoff step.
- **Docs:** Swagger + README + English comments + tests (already the standard).
- **Backups:** daily full-server + daily/12h database backups, **off-site**, with a
  **tested restore**. Media lives in S3 (separately protected) so a DB-only restore
  is sufficient to recover.
- These are tracked in the **Ops & Hardening** milestone, not the feature milestones.

## 12. Fiscal documents — the required field list (M40 T40.0a)

> ⚠️ **Status: ENGINEERING-DERIVED, PENDING LEGAL SIGN-OFF.** This list was
> assembled from Council Directive 2006/112/EC (the VAT Directive) Article 226
> and the shape the Quark precedent's `invoices` table reached in production. It
> has **not** been reviewed by counsel, and it is not legal advice. The owner
> gate T40.0a is **not met** by this section; it is the candidate the review
> starts from.
>
> What the review changes is **configuration and column nullability**, not the
> machinery: the document model, its numbering, its immutability and its hashing
> are complete and do not depend on the answer. That is deliberate — a missing
> mandatory field must be an additive migration on a table whose rows are never
> edited, and never a rebuild.

### 12.1 Jurisdiction

The instance bills from **one** legal entity at a time, configured through
`getLegalEntity()` (`commerce_legal_name`, `commerce_vat_number`,
`commerce_legal_address`, `commerce_governing_law`). The reference deployment is
an EU seller, so Article 226 is the baseline. A white-label instance billing from
outside the EU changes the field list, which is why every field below is a column
on the document rather than a rule in code, and why the mandatory/optional split
is enforced at ISSUE time from a per-instance profile rather than by NOT NULL.

**Open for the review:** whether more than one jurisdiction applies to a single
instance simultaneously (a seller registered in two member states). The model
supports it — the seller identity is stored per document, not per instance — but
nothing selects between two entities today.

### 12.2 Invoice — the field list

Traced to Article 226 by its numbered point. `LegalDocument` column names in
brackets.

| #   | Field                                                                              | Art. 226  | Status                                        | Column                                                                                    |
| --- | ---------------------------------------------------------------------------------- | --------- | --------------------------------------------- | ----------------------------------------------------------------------------------------- |
| 1   | Date of issue                                                                      | (1)       | **mandatory**                                 | `issuedAt`                                                                                |
| 2   | Sequential number identifying the invoice uniquely                                 | (2)       | **mandatory**                                 | `series` + `period` + `number` → `documentNumber`                                         |
| 3   | Supplier VAT identification number                                                 | (3)       | **mandatory**                                 | `sellerVatNumber`                                                                         |
| 4   | Customer VAT identification number, where the customer is liable                   | (4)       | conditional — **mandatory** on reverse charge | `buyerVatNumber`                                                                          |
| 5   | Supplier full name and address                                                     | (5)       | **mandatory**                                 | `sellerLegalName`, `sellerAddress`, `sellerPostalCode`, `sellerCity`, `sellerCountryCode` |
| 6   | Customer full name and address                                                     | (5)       | **mandatory**                                 | `buyerName`, `buyerAddress`, `buyerPostalCode`, `buyerCity`, `buyerCountryCode`           |
| 7   | Quantity and nature of the goods or services                                       | (6)       | **mandatory**                                 | line `quantity`, `unit`, `title`                                                          |
| 8   | Date of supply, where it differs from the issue date                               | (7)       | conditional                                   | `effectiveAt`                                                                             |
| 9   | Taxable amount per rate, unit price excluding tax, discounts not in the unit price | (8)       | **mandatory**                                 | line `unitPriceMinor`, `netMinor`, `discountMinor`; `netMinor`                            |
| 10  | VAT rate applied                                                                   | (9)       | **mandatory**                                 | line `taxPercent`; `taxBreakdown[].percent`                                               |
| 11  | VAT amount payable                                                                 | (10)      | **mandatory**                                 | `taxMinor`, `taxBreakdown[].amountMinor`                                                  |
| 12  | Exemption reference, where the supply is exempt                                    | (11)      | conditional                                   | `taxNoteKey`                                                                              |
| 13  | "Reverse charge", where the customer is liable                                     | (11a)     | conditional                                   | `reverseCharge` + `taxNoteKey`                                                            |
| 14  | "Cash accounting", where that scheme applies                                       | (7a)      | not applicable today                          | —                                                                                         |
| 15  | "Self-billing", where the customer issues                                          | (10a)     | not applicable today                          | —                                                                                         |
| 16  | "Margin scheme", where one applies                                                 | (13)–(14) | not applicable today                          | —                                                                                         |

Beyond Article 226, and carried because the precedent proved they are needed:

| Field                                                 | Why                                                                                                                                                                                                            | Status                    | Column                     |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- | -------------------------- |
| Currency                                              | Article 230 permits any currency; the VAT amount must also be in the national one. Stored as the code the order was placed in.                                                                                 | **mandatory**             | `currency`                 |
| Supplier registration / company number                | Not a VAT number, and a different requirement in most member states' company law.                                                                                                                              | optional                  | `sellerRegistrationNumber` |
| Supplier telephone                                    | Precedent (`seller_tel`); customer-service reality rather than statute.                                                                                                                                        | optional                  | `sellerPhone`              |
| Buyer email                                           | How the document is delivered. Never a substitute for the address.                                                                                                                                             | optional                  | `buyerEmail`               |
| Payment reference                                     | Ties the document to the settlement that discharged it.                                                                                                                                                        | optional                  | `paymentReference`         |
| Due date and payment terms                            | Precedent (`due_at`); a net-30 business buyer is ordinary. Defaults to the issue date, i.e. immediate.                                                                                                         | optional                  | `dueAt`, `paymentTermDays` |
| Governing law                                         | Already on the current DTO; contractual rather than fiscal.                                                                                                                                                    | optional                  | `sellerGoverningLaw`       |
| Place of supply and the components that applied there | What makes the tax reasoning reproducible after a rate change.                                                                                                                                                 | **mandatory in practice** | `jurisdictions`            |
| `documentedAt`                                        | When the document was POSTED to the books, as distinct from when the supply happened (`effectiveAt`) and when the document was issued (`issuedAt`). Three dates, and a report picks between them deliberately. | **mandatory**             | `documentedAt`             |

**Deliberately absent — and each is a decision, not an omission:**

- **No foreign key to any mutable record.** No `sellerCityId`, no `taxRateId`, no
  `customerId` used to render the document. The precedent stored location ids and
  thereby rewrote every historical invoice whenever a city row was renamed. Every
  identity field above is a stored VALUE. The one reference kept is `orderId`,
  which is provenance, is never read to render, and points at a row that is
  itself append-only in the respects that matter.
- **No counterparty signature timestamps.** The precedent stores `seller_signed_at`
  and `buyer_signed_at`. Article 226 requires neither, and an unused nullable
  timestamp on an immutable document invites a later meaning nobody agreed. Left
  as **IDEA-40.3**; adding them is an additive migration, which is exactly the
  property this design was chosen for.

### 12.3 Credit note — the field list

A credit note is the same document with `kind = CREDIT_NOTE` (D40.1), so every
field above applies unchanged. What it adds:

| Field                                  | Why                                                                                                                | Status                                                 | Column                    |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------ | ------------------------- |
| The invoice it corrects                | Article 219 makes a credit note a document _amending_ a specific invoice; without the reference it amends nothing. | **mandatory, enforced by a database check constraint** | `reversesDocumentId`      |
| Per line, the invoice line it reverses | So a partial credit reconciles to the cent against a named line rather than against a total.                       | **mandatory**                                          | line `reversesLineId`     |
| The reason for the credit              | Several member states require one.                                                                                 | optional                                               | `reasonKey`, `reasonNote` |

The check constraint runs both ways: `CREDIT_NOTE` **requires**
`reversesDocumentId`, and `INVOICE` **forbids** it. The discriminator is enforced,
never trusted (T40.3a AC8).

### 12.4 Retention period

**Ten years from the end of the year the document was issued in**, applied
identically to invoices and credit notes.

The figure is the longest of the ordinary EU commercial-and-tax retention
obligations rather than a specific member state's, chosen because the cost of
keeping a document too long is disk and the cost of keeping it too briefly is an
unanswerable question from an authority. It is recorded as
`LEGAL_DOCUMENT_RETENTION_YEARS` and classified `retained` in
`services/retention/policy.ts`, which means **no scheduled job may delete a fiscal
document at all** — the ten years is the floor a future disposal process would
have to clear, not a purge window anything acts on today.

**Open for the review:** whether the operating jurisdiction's period is shorter
(several are seven years), and whether it differs by document type. Shortening it
is a constant; nothing else moves.

### 12.5 Erasure versus retention — DEFERRED erasure, and it is settled

A stored invoice carries the buyer's name and address because Article 226 requires them. An erasure
request under GDPR Article 17 asks for exactly that data to go.

**The resolution is deferred erasure: the retention obligation POSTPONES the request, it does not
cancel it.** Article 17(3)(b) exempts processing necessary for compliance with a legal obligation —
that is what lets the invoice be kept — but the exemption is bounded by the obligation itself. This is
the standard reading and it is now implemented, not left open.

The shape, in four parts:

1. **The invoice survives the erasure intact.** `LegalDocument` is classified `erase: "retain"` in
   `services/privacy/personal-data.ts` with the legal obligation as its recorded reason.
2. **The request is RECORDED against the retained document.** A `PendingErasure` row carries the
   subject, the document it is blocked on, and the date it becomes executable. Without it, a person
   asks to be forgotten, the invoice is retained, and _nothing remembers that they asked_ — so in ten
   years the document simply sits there. That row is the whole difference between honouring a request
   late and never honouring it.
3. **When retention lapses the document is DELETED IN FULL.** Not scrubbed, not anonymised. At that
   point the legal basis for keeping it has expired and the original request becomes executable.
   `npm run privacy:discharge-erasures` is the executor.
4. **The subject is told.** Article 12 makes this an obligation rather than a courtesy: the erasure
   sends `privacy.erasure_deferred`, naming what is retained, why, and **the date the retention
   expires**. A silent partial erasure is the failure mode — the person believes they are gone and
   they are not.

**Anonymisation was considered and REJECTED, and this is settled rather than open.** A scrubbed
invoice is a document that no longer satisfies the statute it exists to satisfy: the buyer identity is
mandatory content under Art. 226(5), not incidental metadata. It is also impossible in place, since
the document is immutable at the database level. So the document is kept whole while the obligation
stands and goes whole when it lapses.

Three properties worth stating because each is a way this could have been got wrong:

- **The date on the record governs, never the current setting.** It is resolved once, at the moment of
  the request, from the document's own issue date and the retention period in force then. An operator
  who shortens the setting afterwards cannot bring somebody's document forward; one who lengthens it
  cannot push an accepted request away. The subject was told a date, and that date is the contract.
- **A pending request cannot be silently discarded.** The foreign key to the document is `RESTRICT`,
  so no other path can remove a document that still carries an unhonoured request. Releasing that link
  is the discharge path saying "this is being honoured now", and it is the only thing that makes the
  delete legal.
- **There is exactly one way a fiscal document may be deleted, and it is narrow.** The immutability
  trigger admits `DELETE` — never `UPDATE`, for any reason — and only when a session setting is set
  with `SET LOCAL` inside the deleting transaction. It cannot leak to another session, cannot outlive
  the statement, and appears in the code that uses it rather than in a privileged role somebody
  forgets about. Every other path is refused exactly as before.

**Still open for the review:** whether the operating jurisdiction's period is shorter than ten years
(§12.4), which moves every future `executableAt` but no accepted one.

### 12.6 Numbering — explainable, and gapless in the case that matters

The requirement is **not** "the sequence has no holes" but "every hole has an
answer" — and the design gets the stronger property for free in the common case.

- A number is allocated by an atomic `UPDATE … SET current_value = current_value + 1
… RETURNING` **inside the issuing transaction**. A transaction that fails
  mid-issue therefore rolls the counter back with everything else, and the next
  document takes the number the failed one would have. Nothing is burned.
- A Postgres `SEQUENCE` is deliberately **not** used. Sequences do not roll back —
  correct for surrogate keys, wrong here, because a failed issue would burn a
  number and an auditor reads a burned number as a deleted invoice.
- Where a number genuinely cannot be recovered — a document voided after it was
  committed — a `NumberVoid` row records the series, period, number, reason, actor
  and time. The audit command then walks a series-period from its first number to
  its last and accounts for every one as issued or voided, failing loudly on
  anything else.

**Open for the review:** whether the jurisdiction demands a literally unbroken
sequence. If it does, the answer is already the default behaviour; the void
mechanism is what makes the exceptional case explainable rather than silent.

### 12.7 One series per document kind, by default

Per D40.2, a series is a **row** (`NumberingSeries`), not a constant. An instance
declares one per document kind, and two kinds sharing a series is expressed by
pointing them at the same row.

The seeded default is **separate** series for `INVOICE` and `CREDIT_NOTE`, because
a shared series makes a credit note consume an invoice number, and where that is
not permitted the resulting gap in the invoice sequence cannot be repaired after
the fact. The invoice series reproduces today's `INV-<year>-000001` byte for byte.

**Open for the review:** whether the jurisdiction permits or requires a shared
series. Changing it is configuration and touches no code.
