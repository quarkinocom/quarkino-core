# Milestone M40 — Returns, Claims & Legal Invoicing (task breakdown)

> **Status (2026-09-28): SHIPPED.** The milestone is closed on the tracker, 34 of 34 issues closed. The status line below is the one this document carried while the milestone was built.
>
> Status: **APPROVED and briefed, 2026-08-30.** Open questions answered in `## Decisions taken`.
> Blocked on M38 (put a specific unit back) — brief is ready, dispatch is not.
>
> Issues #72–#76 are the **product scope** and stay as written. This is the **engineering cut**,
> numbered `T40.<n><letter>`, where `<n>` matches the product-scope task it expands.

## Recap — goal (from → to)

- **From:** the back half of the commerce lifecycle is held together by three shortcuts. A withdrawal
  is `requestWithdrawal`
  ([src/services/order/order-cancel.service.ts:102](../../src/services/order/order-cancel.service.ts#L102))
  which writes an `OrderEvent`, sends an email and returns a deadline — **no record, no process, no
  queue**. An invoice is an `InvoiceDTO` assembled on demand from the order
  ([src/services/order/order-invoice.service.ts](../../src/services/order/order-invoice.service.ts),
  140 lines), so a change to that file rewrites every historical invoice. And a number comes from
  `nextInvoiceNumber`, which does `tx.order.count({ where: { invoiceNumber: { startsWith: prefix } } })`
  — a count-then-increment behind a five-attempt unique-violation retry.
- **To:** a return is a record with a life of its own; an invoice is a stored, hashed, immutable
  document that reproduces byte-for-byte in ten years; a credit note exists for every euro that goes
  back; and every number is either issued or explicitly voided, so a tax inspector's question about a
  gap has an answer.

**Effort:** XL. **Deps:** M37 T37.5 (retention classification must exist before fiscal documents are
modelled), M38 T38.3 (a return puts a _specific_ item back, which needs the movement ledger),
M39 T39.1j (an edit after invoicing is what forces the credit note). **Needed by:** M43 (a tax report
computed from documents rather than orders).

## What the Quark precedent actually shows

`Modules/Invoice`, `Modules/Cart`'s claims and `Modules/Accountant` are the reference. The invoice
table in particular is the most directly useful schema in the entire Quark codebase for this
milestone — it is what a real fiscal document needed in production, and it is **richer than our
plan**.

### Take

| Finding                                                                                                                                                                                                                                | Where                              | Why it matters                                                                                                                                                                                                               |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **The complete counterparty snapshot, both sides.** `seller_name`, `seller_eco_no`, `seller_reg_no`, `seller_address`, `seller_postal`, `seller_tel`, `seller_signed_at` — and the identical `buyer_*` set including `buyer_signed_at` | `invoices`                         | 🔑 #73 says "seller and buyer identity as stored values"; this is the field list, proven. The two **`signed_at`** timestamps are the part we would not have thought of: a document that records when each party accepted it. |
| **`idx` + `prefix` as an explicit numbering pair**, and the _same_ pair on `accountant_documents`                                                                                                                                      | `invoices`, `accountant_documents` | Numbering is a cross-cutting concern serving several document types, not an invoice feature. T40.4a builds it as such.                                                                                                       |
| **A credit note is the same document with `is_returned` and `main_invoice_id`**                                                                                                                                                        | `invoices`                         | A real design choice, not an oversight — one series, one table, one reporting query that nets. Weighed against a separate table in T40.3a.                                                                                   |
| **`due_at` — payment terms on the invoice**                                                                                                                                                                                            | `invoices`                         | 🔑 **Absent from our scope entirely.** A business buyer on net-30 is normal, and it is a field plus a reminder, not a project. → **T40.2f**                                                                                  |
| **Three distinct reason fields per claimed item** — `claimed_reason` (what the customer said), `damaged_reason` (what the inspector found), `rejected_reason` (why the decision went that way)                                         | `cart_claim_items`                 | 🔑 #72 says "reason" once. Three parties speak during a return and each statement matters later; collapsing them loses the inspection record. → **T40.1d**                                                                   |
| **`claimed_count` vs `confirmed_count` per item**, plus `recycled_amount` and a `damaged` flag                                                                                                                                         | `cart_claim_items`                 | Partial acceptance is the normal case, and each item carries how much came back, how much was accepted and what it was worth.                                                                                                |
| **An attachment on the claimed item** — `addClaimItem($item_id, $count, $reason, $attachment)`                                                                                                                                         | `Services/ClaimSaver.php:211`      | A photo of the damage is the evidence the whole decision rests on. Not in #72. → **T40.1c**                                                                                                                                  |
| **`documented_at` distinct from `effected_at` and `confirmed_at`**                                                                                                                                                                     | `invoices`                         | "When it happened", "when it was posted to the books" and "when it was approved" are three different dates, and a report picks deliberately between them.                                                                    |

`Modules/Accountant` goes further — `documents` with `balanced` and `verified` flags over `postings`
grouped into `segregates` — i.e. real double-entry. That is beyond this milestone, and it is recorded
as **IDEA-40.6** rather than smuggled in.

### Refuse

| Anti-pattern                                                                                                                                                      | Evidence                       | Our rule                                                                                                                                                                                                           |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 🔴 **The invoice is mutable.** Plain `timestamps()` with an `updated_at`, no hash, no write protection — the fiscal document is an ordinary editable row          | `invoices`                     | This is precisely the hole #73 exists to close, and the precedent confirms it is a real one rather than a theoretical worry. Immutability goes in the **database**, and a content hash makes tampering detectable. |
| 🔴 **The snapshot is not a snapshot.** `seller_country_id`, `seller_province_id`, `seller_city_id`, `buyer_*_id` are **foreign keys to mutable location records** | `invoices`                     | Storing an id defeats the entire purpose: rename the city row and every historical invoice changes. Store the **values**, never the references. This is the sharpest lesson in the table.                          |
| 🔴 **Money and counts in floating point** — `addPriceField()` is `float(20,8)`; `claimed_count` and `confirmed_count` are `float(15,2)`                           | `invoices`, `cart_claim_items` | A credit note that must reconcile to the cent against its parent invoice cannot be built on binary floating point. Integer minor units, as everywhere else here.                                                   |
| 🔴 **State as a spread of timestamps.** `raised_at`, `process_started_at`, `confirmed_at`, `rejected_at`, `finalized_at` alongside an integer `status`            | `cart_claims`                  | Same failure as `cart_orders`' thirteen booleans. We already have a data-driven workflow engine with states, transitions, guards and effects — the claim reuses it, which is also what #72 asks for.               |
| 🔴 **Numbering by counting rows** — `idx` is assigned from the current maximum                                                                                    | `Modules/Invoice`              | We do the same thing today and it is the defect T40.4a fixes. Counting rows means a deleted or voided document silently **reuses** its number, which is worse than a gap.                                          |

## Entry criteria

- [ ] **Owner gate T40.0a** — legal review of the required document fields for the operating
      jurisdiction. Every task below is shaped by its answer, and guessing produces a document that
      is wrong in a way nobody notices for a year.
- [ ] M37 T37.5 merged — fiscal documents must be classifiable as retained before they exist, or the
      first retention sweep written afterwards will be written against a table it does not know about.
- [ ] M38 T38.3 merged — "restock the returned item" means a movement against a specific item.
- [ ] Owner approves this breakdown.

## Exit criteria — the milestone DoD

1. A customer raises a return, attaches evidence, and follows its state; an operator inspects, decides
   per item, and finalises — all through the **existing** workflow engine, with no second state machine.
2. An invoice is a stored document. Change the legal entity, the rates, the customer's address and the
   product's title, and re-reading a two-year-old invoice returns exactly what it said.
3. Immutability is enforced by the database, and a content hash makes tampering detectable.
4. Every euro returned has a credit note against a named parent invoice, and the sum of credits can
   never exceed it — by constraint, asserted under concurrency.
5. Every allocated number is issued or voided with a reason, and an audit command walks a series and
   accounts for all of it.
6. Fiscal documents survive account erasure in anonymised form and no purge job can reach them.
7. Green gate on every commit; no AI trace.

## Task dependency order

Numbering is built **first** despite carrying the highest product number, because both documents
allocate from it.

```
T40.0a (owner gate: legal field review)
   │
T40.4a  NumberingSeries + atomic allocation
   ├── T40.4b  voids + the series audit command
   ├── T40.4c  migrate existing invoice numbers
   │
   └── T40.2a  the Invoice document model
          ├── T40.2b  issue as a workflow effect
          │      └── T40.2d  backfill ── T40.2e  repoint the DTO + tax report
          ├── T40.2c  DB immutability + content hash
          │      └── T40.3a  the credit note
          │             └── T40.3b  partial-refund allocation
          │                    └── T40.3c  issue from every path + the DB bound
          │                           └── T40.3d  reporting nets
          └── T40.2f  payment terms and due date

T40.1a  Claim + ClaimItem, workflow-as-data
   └── T40.1b  reasons + eligibility
          └── T40.1c  customer surface + evidence
                 └── T40.1d  operator queue, inspection, per-item decision
                        ├── T40.1e  effects: restock · credit note · refund   (needs T40.3c)
                        │      └── T40.1f  reconcile with withdraw/cancel
                        └── T40.1g  notifications
```

## Effort roll-up

| Task   | Effort       | Task   | Effort |
| ------ | ------------ | ------ | ------ |
| T40.0a | S (decision) | T40.3a | M      |
| T40.4a | M            | T40.3b | L      |
| T40.4b | M            | T40.3c | M      |
| T40.4c | S            | T40.3d | M      |
| T40.2a | L            | T40.1a | L      |
| T40.2b | M            | T40.1b | M      |
| T40.2c | M            | T40.1c | M      |
| T40.2d | M            | T40.1d | L      |
| T40.2e | M            | T40.1e | L      |
| T40.2f | S            | T40.1f | M      |
|        |              | T40.1g | S      |

**4 L + 12 M + 4 S + 1 gate.** The invoice half (T40.4 + T40.2 + T40.3) and the claims half (T40.1)
are separable and should be separate merge requests.

---

### T40.0a — Owner gate: the required document fields `effort:S` · deps: none

**Goal / why:** #76's own entry criteria calls for it. An invoice is a legal artefact whose mandatory
fields are set by the jurisdiction, and the cost of discovering a missing one **after** ten thousand
immutable documents have been issued is a data-migration problem on records that must not be edited.

**Personas:** 💰 Finance · 📚 Docs

**Current state:** `InvoiceDTO` carries what M29 T29.14 needed: seller legal name, VAT number, address
and governing law from `getLegalEntity`; customer name and email; lines with net/tax/class; totals;
the tax breakdown; jurisdictions; a reverse-charge flag and a statutory note key. Nobody has checked
that list against a statute. The Quark precedent carries **more** — economic and registration numbers,
postal code, telephone, and a signature timestamp per party.

**Target state:** a written field list per document type (invoice, credit note), reviewed against the
operating jurisdiction, recorded in `docs/milestones/commerce-decisions.md`, with each field marked
mandatory or optional and each mandatory one traced to its requirement.

**Affected files (likely):** `docs/milestones/commerce-decisions.md`, this document.

**Sub-tasks:**

- [ ] Confirm the operating jurisdiction and whether more than one applies.
- [ ] Field list per document type, mandatory vs optional, each mandatory one traced to a requirement.
- [ ] Decide the retention period and whether it differs by document type.
- [ ] Decide the gapless-numbering requirement: literally unbroken, or explainable with voids.
- [ ] Decide whether counterparty signature timestamps are required.

**Acceptance Criteria (AC):**

1. Given the review, then a field list exists per document type with mandatory fields traced to their
   requirement, and T40.2a's model is written against it.
2. Given the numbering requirement, then T40.4a's design is chosen against it rather than assumed.
3. Given the retention period, then it is recorded and T40.4c's classification uses it.
4. Given any field the review adds beyond the current DTO, then it appears in T40.2a's sub-tasks
   before implementation starts.
5. Series are ROWS, not constants (D40.2): an instance declares a series per document kind, and two
   kinds sharing a series is expressed by pointing them at the same row.
6. The seeded default is a SEPARATE series per kind, because a shared series makes a credit note
   consume an invoice number, and where that is not permitted the resulting gap cannot be repaired.
7. Given a jurisdiction whose rules differ, then changing them is configuration and touches no code —
   asserted by driving both arrangements through the same test.

**Definition of Done (DoD):**

- [ ] The review is recorded in writing
- [ ] T40.2a and T40.4a rewritten against it
- [ ] No code written under this task

**Test notes:** none — this task's output is a decision.

**Risks / edge cases:** the temptation is to skip this and model "what looks right". The whole
milestone's value is that the documents are _acceptable to an authority_, which is not a property that
can be tested for in code.

---

### T40.4a — NumberingSeries and atomic allocation `effort:M` · deps: T40.0a

**Goal / why:** every document in this milestone allocates a number, and the mechanism we have today
is wrong in a way that is currently invisible.

**Personas:** 💰 Finance · 🗄️ Data · 🔒 Security

**Current state:** `nextInvoiceNumber`
([src/repositories/order/order.repository.ts:208](../../src/repositories/order/order.repository.ts#L208))
builds `INV-<year>-` and appends `count + 1` where the count is `tx.order.count({ where: {
invoiceNumber: { startsWith: prefix } } })`. `ensureInvoiceNumber` wraps it in a five-attempt retry on
unique violation. Three consequences: allocation is **O(n)** in the number of invoices ever issued;
concurrent issuance collides by design and is absorbed by retries; and if a number is ever freed the
count **reuses** it — a duplicate number, which is worse than a gap.

**Target state:** `NumberingSeries(key, prefix, format, currentValue, resetPolicy, periodKey)` with
allocation through a database-level atomic increment — `UPDATE … SET current_value = current_value + 1
RETURNING`, or a Postgres sequence per series-period — never read-then-write. Allocation happens
**inside** the issuing transaction so a rollback cannot silently consume one. A default series is
seeded reproducing today's `INV-<year>-<6 digits>` exactly.

**Affected files (likely):** `prisma/schema.prisma` + migration,
new `src/services/numbering/numbering.service.ts`, `src/repositories/order/order.repository.ts`,
`prisma/seed/`.

**Sub-tasks:**

- [ ] Model `NumberingSeries` keyed by document type, with prefix, zero-padded format, reset policy
      (never / yearly) and the period it is counting in.
- [ ] Atomic allocation with no read-then-increment anywhere in the path.
- [ ] Yearly reset at the period boundary, with the period recorded on the document so a number is
      unique within `(series, period)`.
- [ ] Seed the default invoice series matching current output byte for byte.
- [ ] A series configuration change applies only to future allocations.

**Acceptance Criteria (AC):**

1. Given many concurrent allocations, then every number is unique and no retry loop is needed —
   asserted under real parallel load, not sequentially.
2. Given allocation, then it does not read a count of existing documents — asserted by the query plan
   and by allocation time being flat as the table grows.
3. Given the default series, then the numbers it produces are identical in format to today's
   `INV-<year>-000001`.
4. Given a yearly-reset series crossing the boundary, then the counter restarts and numbers stay
   unique within `(series, period)` — asserted with a test that explicitly crosses 31 December.
5. Given a series whose prefix or padding is changed, then documents already issued are untouched and
   only later allocations use the new configuration.
6. Given two document types, then they allocate from independent series without interfering.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, AC1 under genuine concurrency
- [ ] Green gate; 🔒 security cleared; docs updated
- [ ] No AI trace; style matches neighbours

**Test notes:** AC4 is the one that would otherwise be found in January. AC2 is best asserted by
allocating against a table seeded with a large number of rows and comparing timings.

**Risks / edge cases:** gapless numbering and transactional rollback are in genuine tension — a
sequence that never gaps serialises writers, and one that never blocks will gap. T40.0a decides which
requirement actually applies; T40.4b implements the "explainable" answer.

---

### T40.4b — Voids and the series audit command `effort:M` · deps: T40.4a

**Goal / why:** the real requirement is not "no gaps" but "every gap has an answer". A number allocated
by a transaction that then rolled back has to be recorded as such, or the sequence cannot be explained.

**Personas:** 💰 Finance · ⚙️ DevOps

**Current state:** a failed transaction after `ensureInvoiceNumber` leaves nothing behind, because the
number was derived from a count rather than reserved — so there is no record of a hole and no way to
tell a hole from a mis-count.

**Target state:** a void record for every allocated-but-unused number, carrying the reason and the
time; and a command that walks a series from its first to its last number and reports each as issued
or voided, failing loudly on anything unaccounted for.

**Affected files (likely):** `prisma/schema.prisma` + migration,
`src/services/numbering/numbering.service.ts`, `src/commands/` or `scripts/`,
`docs/production-checklist.md`.

**Sub-tasks:**

- [ ] Void record: series, period, number, reason, actor or system cause, time.
- [ ] Record the void on rollback — reliably, given the allocating transaction has aborted.
- [ ] Audit command over a series and period, reporting issued / voided / unaccounted.
- [ ] Add the audit to the production checklist as a periodic control.

**Acceptance Criteria (AC):**

1. Given a transaction that allocates a number and rolls back, then the number is recorded as void
   with its reason.
2. Given the audit command over a series, then every number between the first and the last is reported
   as issued or voided, and any other case is reported as an error with a non-zero exit.
3. Given a deliberately injected unaccounted number, then the audit detects and reports it.
4. Given the audit over a yearly-reset series, then each period is audited independently.
5. Given a large series, then the audit completes within a documented bound.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] The command documented in the production checklist
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** AC1 is the interesting one — recording a void from a transaction that has aborted means
the void cannot live in that transaction. Decide the mechanism deliberately and assert it.

**Risks / edge cases:** the naive implementation writes the void inside the transaction that is rolling
back, which discards it. That failure is silent and would only be found by the audit.

---

### T40.4c — Migrate existing numbers and classify retention `effort:S` · deps: T40.4a

**Goal / why:** history joins the new mechanism without a single document being renumbered.

**Personas:** 💰 Finance · 🗄️ Data

**Current state:** invoice numbers live on `Order.invoiceNumber` (unique, nullable). Retention is
unclassified — there is no `src/services/retention/` at all; it arrives with M37 T37.5.

**Target state:** existing numbers placed into the default series with the series' counter set past the
highest existing value, so the next allocation continues rather than colliding. Fiscal documents
classified `retained` with the T40.0a period, unreachable by any purge.

**Affected files (likely):** `prisma/migrations/`, `src/services/numbering/numbering.service.ts`,
`src/services/retention/` (M37), `docs/production-checklist.md`.

**Sub-tasks:**

- [ ] Migration placing existing numbers in the default series, additive only.
- [ ] Set each series-period counter past its highest existing value.
- [ ] Retention classification for every fiscal document type.
- [ ] Assert no purge job can reach a retained document.

**Acceptance Criteria (AC):**

1. Given existing invoice numbers, then the migration leaves every one of them unchanged.
2. Given the migration, then the next allocation in each series-period continues past the highest
   existing number and never collides.
3. Given a retained document and a purge sweep with an aggressive policy, then the document survives.
4. Given the migration run twice, then the result is identical.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** AC3 needs the M37 purge machinery, so this task lands after it.

**Risks / edge cases:** renumbering a historical document is never acceptable. The migration must be
strictly additive, and AC1 is the assertion that proves it.

---

### T40.2a — The Invoice document model `effort:L` · deps: T40.4a, T40.0a

**Goal / why:** the invoice stops being something the code computes and becomes something the database
stored.

**Personas:** 💰 Finance · 🗄️ Data · 🔒 Security

**Current state:** `InvoiceDTO`
([src/services/order/order-invoice.service.ts:17](../../src/services/order/order-invoice.service.ts#L17))
is assembled on every request from the order plus `getLegalEntity()` from settings. The snapshot
discipline underneath is genuinely good — `rulesSnapshot`, `taxSnapshot`, `taxBreakdown` and the
per-line `netCents`/`taxCents`/`taxClassKey` are already frozen at order time, which is what makes this
task tractable. What is missing is the artefact: the seller identity is read **live** from settings, the
DTO shape is code, and the rendering is code.

**Target state:** `Invoice` + `InvoiceLine`, storing the complete document: series, number, period,
issue date, `effectiveAt`, currency, the full seller identity **as values**, the full buyer identity
including tax profile **as values**, every line with net/tax/gross/class/quantity/unit, the totals, the
tax breakdown by rate, the jurisdictions, the reverse-charge treatment and its note, and the payment
reference. Nothing on it is a foreign key to a mutable record — that is the sharp lesson from the
precedent.

**Affected files (likely):** `prisma/schema.prisma` + migration,
new `src/services/invoice/invoice.service.ts`, `src/services/order/order-invoice.service.ts`,
`src/services/settings/commerce-settings.ts`.

**Sub-tasks:**

- [ ] Model `Invoice` + `InvoiceLine` against the T40.0a field list.
- [ ] Seller identity as stored values — legal name, VAT/registration numbers, address parts, postal
      code, telephone — never as a settings reference.
- [ ] Buyer identity as stored values including the tax profile in force.
- [ ] Line: title, reference, quantity, **unit**, unit price, net, tax, tax class, gross, kind.
- [ ] Totals, tax breakdown by component, jurisdictions, reverse-charge note key.
- [ ] Counterparty acceptance timestamps if T40.0a requires them.
- [ ] A `documentedAt` distinct from `issuedAt` and `effectiveAt`, per the precedent.

**Acceptance Criteria (AC):**

1. Given an issued invoice, when the legal entity's settings, the tax rates, the customer's address
   and the product's title have all changed, then re-reading the invoice returns exactly the original
   values — asserted by mutating all four and re-reading.
2. Given the invoice, then no column is a foreign key to a mutable record — asserted by inspecting the
   schema, and stated in the MR.
3. Given a reverse-charge order, then the invoice stores the treatment and its statutory note key, and
   reproduces them after the rules change.
4. Given a multi-component tax order, then every component is stored with its label, percent and
   amount, and they sum to the stored tax total.
5. Given a line, then `net + tax == gross` and the lines sum to the invoice totals to the cent.
6. Given the T40.0a field list, then every mandatory field is present and non-null on an issued
   invoice — asserted field by field.
7. Given an invoice, then it names its series, number and period, and `(series, period, number)` is
   unique.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated
- [ ] No AI trace; style matches neighbours

**Test notes:** AC1 is the milestone's headline property and deserves a test that mutates every input
the DTO reads today and asserts the stored document is unmoved.

**Risks / edge cases:** storing the seller identity per invoice looks redundant until the company
changes address, at which point it is the entire point. The precedent stored it and then undermined
itself by storing location **ids** — AC2 exists to stop us repeating that.

---

### T40.2b — Issue as a workflow effect `effort:M` · deps: T40.2a

**Goal / why:** the invoice is issued at a defined business moment, by the same mechanism that runs
every other order side effect, and issuing twice is impossible.

**Personas:** 💰 Finance · 🗄️ Data

**Current state:** `ensureInvoiceNumber` is **lazy** — a number is minted the first time an invoice is
requested. So an order's invoice date is the date somebody first looked at it, which is not a fiscal
fact. The workflow's effect registry (`src/services/order/workflow/effects.ts`) is where every other
consequence of a state change lives.

**Target state:** `effect.issue_invoice`, registered like the others, running inside the state-change
transaction, allocating its number from the series in that same transaction, and idempotent so a
replayed effect issues nothing further. The issuing moment is workflow **data** — an owner wires it to
the transition their accountant says it belongs on.

**Affected files (likely):** `src/services/order/workflow/effects.ts`,
`src/services/invoice/invoice.service.ts`, `prisma/seed/order-workflow.ts`.

**Sub-tasks:**

- [ ] The effect, registered through `defineOrderEffect`, running inside the transaction.
- [ ] Number allocated in the same transaction; a rollback records a void (T40.4b).
- [ ] Idempotency: exactly one invoice per order, whatever the replay.
- [ ] Wire it to the default workflow at the paid transition, as data.
- [ ] Retire lazy numbering once every order is issued through the effect.

**Acceptance Criteria (AC):**

1. Given a replayed issue effect, then exactly one invoice exists for the order.
2. Given the state change that issues, then the invoice and the state move commit together — a failure
   in either leaves neither.
3. Given a rolled-back issue, then the allocated number is recorded as void.
4. Given an owner who moves the issuing transition, then invoices are issued at the new point without
   a code change.
5. Given an order that never reaches the issuing transition, then it has no invoice and no number.
6. Given the effect, then it validates at save time against the effect registry — an unknown key
   cannot be wired.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs updated
- [ ] No AI trace; style matches neighbours

**Test notes:** AC2 needs an injected failure on each side of the transaction in turn.

**Risks / edge cases:** the lazy path must not survive alongside the effect, or two mechanisms will
mint numbers into the same series with different rules.

---

### T40.2c — Database immutability and the content hash `effort:M` · deps: T40.2a

**Goal / why:** immutability enforced only in a service is eventually bypassed by a migration or a fix
script written at speed. Put it where it cannot be.

**Personas:** 🔒 Security · 🗄️ Data · 💰 Finance

**Current state:** nothing is immutable. Every table is an ordinary writable Prisma model, and the
Quark precedent shows exactly what happens when a fiscal document is left that way — its invoices carry
a plain `updated_at`.

**Target state:** a database-level rule refusing `UPDATE` and `DELETE` on issued invoices and their
lines; a content hash over a canonical serialisation of the stored document; and a verification command
that recomputes and compares. The hash covers the document, not the row's metadata, so it is stable
across a schema addition.

**Affected files (likely):** `prisma/migrations/` (a trigger or rule),
`src/services/invoice/invoice.service.ts`, `src/commands/` or `scripts/`,
`docs/production-checklist.md`.

**Sub-tasks:**

- [ ] Database-level refusal of update and delete on issued documents.
- [ ] Canonical serialisation for hashing — field order fixed, so the hash is reproducible.
- [ ] Hash stored at issue; verification command over a range.
- [ ] Decide and document how a schema addition interacts with existing hashes.
- [ ] Add the verification to the production checklist.

**Acceptance Criteria (AC):**

1. Given an issued invoice, when an update is attempted **through a direct database write**, then it
   is refused — asserted with raw SQL, not only through the service.
2. Given a delete attempt on an issued invoice, then it is refused likewise.
3. Given a modified stored document, then the verification command detects it and exits non-zero.
4. Given the canonical serialisation, then hashing the same document twice in different processes
   produces the same hash.
5. Given a new nullable column added later, then existing hashes still verify — the documented rule
   holds.
6. Given verification over the whole table, then it completes within a documented bound.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, AC1 asserted via raw SQL
- [ ] Green gate; 🔒 **security cleared** — this is a tamper-evidence control
- [ ] Documented in the production checklist; no AI trace

**Test notes:** AC1 is the whole task. A test that only tries the service call proves nothing about the
migration script that will eventually be written.

**Risks / edge cases:** AC5 is the trap — a hash over `SELECT *` breaks the moment a column is added.
Hash a declared field list, and make adding to it a deliberate, versioned act.

---

### T40.2d — Backfill, with an insufficiency report `effort:M` · deps: T40.2b

**Goal / why:** history must not be split between two mechanisms, and an order whose snapshot cannot
produce a faithful invoice must be **reported**, never approximated.

**Personas:** 🗄️ Data · 💰 Finance

**Current state:** orders placed before M29 T29.14 have `netCents`/`taxCents`/`taxClassKey` as **null**
on their lines — the schema comment says so explicitly — and may have no `rulesSnapshot` at all. Those
are exactly the orders a naive backfill would quietly invent numbers for.

**Target state:** a backfill producing a stored invoice for every order that has an invoice number,
from its frozen snapshot; and a report listing every order whose snapshot cannot support one, with the
missing fields named. Nothing is guessed.

**Affected files (likely):** `scripts/` or `src/commands/`, `src/services/invoice/invoice.service.ts`,
`src/services/order/order-rules-snapshot.ts`.

**Sub-tasks:**

- [ ] Backfill from `rulesSnapshot` + `taxSnapshot` + `taxBreakdown` + line splits.
- [ ] Seller identity: reconstruct from the snapshot where recorded, otherwise report insufficiency —
      do not read today's settings.
- [ ] Insufficiency report naming the order and the missing fields.
- [ ] Idempotent and resumable.
- [ ] Dry-run mode reporting what it would do.

**Acceptance Criteria (AC):**

1. Given an order with a complete snapshot, then its backfilled invoice matches what the current DTO
   produces today, field by field.
2. Given an order whose snapshot lacks a required field, then it is reported with the field named and
   **no invoice is created**.
3. Given the backfill run twice, then no duplicate invoice exists.
4. Given a dry run, then it writes nothing and reports the same outcome the real run would produce.
5. Given a pre-T29.14 order with null line splits, then it appears in the insufficiency report rather
   than being backfilled with derived figures.
6. Given the backfill interrupted midway, then re-running resumes without redoing completed work.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] The insufficiency report reviewed with the owner before the real run
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** AC5 needs a fixture order shaped like a pre-M29 one, which the repository history can
supply.

**Risks / edge cases:** a fabricated historical invoice is worse than a missing one — it is a document
asserting facts nobody verified. AC2 and AC5 are the controls, and the owner should see the report
before anything is written.

---

### T40.2e — Repoint the endpoint and the tax report `effort:M` · deps: T40.2d

**Goal / why:** one source of truth. As long as the DTO computes and the document is stored, they can
disagree, and the disagreement will be found by a customer.

**Personas:** 🌐 API · 💰 Finance · 🧪 QA

**Current state:** `getMyInvoice(userId, orderId)` builds the DTO from the order. `taxReport` and
`salesReport` ([src/services/reports/tax-report.service.ts](../../src/services/reports/tax-report.service.ts))
read **orders**, bucketing by the tax snapshot.

**Target state:** the invoice endpoint reads the stored document and keeps its response shape; the tax
report is computed from stored invoices and credit notes. Both sources are run in parallel through a
transition period and reconciled, because switching a tax report's source without proving they agree is
how a filing goes wrong.

**Affected files (likely):** `src/services/order/order-invoice.service.ts`,
`src/services/reports/tax-report.service.ts`, `src/routes/order/order.routes.ts`,
`src/routes/admin/reports.routes.ts`.

**Sub-tasks:**

- [ ] Endpoint reads the stored document; response shape unchanged.
- [ ] Tax and sales reports computed from documents.
- [ ] Reconciliation command comparing document-derived and order-derived figures for a period.
- [ ] Remove the order-derived path only after reconciliation is clean, as a separate commit.

**Acceptance Criteria (AC):**

1. Given the existing invoice endpoint, then its response shape is unchanged for every existing
   consumer — asserted by a contract test against the previous schema.
2. Given a period with both sources available, then the reconciliation reports zero difference in
   every bucket.
3. Given a period containing credit notes, then the document-derived report nets them and the
   order-derived one is expected to differ — the difference is explained, not ignored.
4. Given an order without a stored invoice, then the endpoint behaves as documented rather than 500ing.
5. Given the CSV exports, then their columns and formatting are unchanged.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Reconciliation clean before the order-derived path is removed
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** AC1 is a contract test against the frozen previous schema, which the M30 kit supports.

**Risks / edge cases:** removing the old path in the same commit as the switch removes the ability to
compare. Two commits, deliberately.

---

### T40.2f — Payment terms and the due date `effort:S` · deps: T40.2a

**Goal / why:** **not in issue #73** — surfaced by the Quark study, which carries `due_at` on the
invoice. A business buyer on net-30 is ordinary, and the order desk (M39) makes assisted sales to
exactly those buyers.

**Personas:** 💰 Finance · 🔔 Notifications

**Current state:** payment is expected immediately; there is no notion of terms, and no date by which
an invoice is due.

**Target state:** payment terms on the invoice — a term in days from issue, resolving to a stored
`dueAt` — defaulting to immediate, settable per customer or per order, with an overdue notification and
a report of what is outstanding.

**Affected files (likely):** `prisma/schema.prisma` + migration,
`src/services/invoice/invoice.service.ts`, `src/services/notifications/events/order.events.ts`,
`src/services/reports/`, `src/services/settings/commerce-settings.ts`.

**Sub-tasks:**

- [ ] Terms as a setting with a per-customer and per-order override.
- [ ] `dueAt` stored on the invoice, resolved at issue.
- [ ] Overdue notification, fired once per invoice at the configured points.
- [ ] Outstanding-invoices report.

**Acceptance Criteria (AC):**

1. Given terms of net-30, then the issued invoice's `dueAt` is 30 days from issue and is stored, not
   derived at read time.
2. Given the default, then `dueAt` equals the issue date and behaviour is unchanged from today.
3. Given an overdue invoice, then the notification fires once per configured point, in the customer's
   locale.
4. Given a paid invoice, then no overdue notification fires.
5. Given the outstanding report, then it lists unpaid invoices past due with their ages.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 no security-relevant change (stated); docs updated; no AI trace

**Test notes:** AC2 is the regression guard — a shop that does not use terms must see no change.

**Risks / edge cases:** terms interact with M39 T39.5d's partial payment. If deposits ship, "overdue"
means the balance, not the total.

---

### T40.3a — The credit note as a document `effort:M` · deps: T40.2c

**Goal / why:** when money goes back, produce the document that says so — in the same immutable,
hashed, numbered form as the invoice it corrects.

**Personas:** 💰 Finance · 🔒 Security

**Current state:** a refund adjusts `Order.refundedCents` and calls the provider
(`pre.refund_payment` in [src/services/order/workflow/effects.ts:154](../../src/services/order/workflow/effects.ts#L154)).
Nothing is issued, nothing is numbered, and nothing states which lines were credited.

**Target state:** a credit note referencing its parent invoice, with its own series and number, its own
issue and effective dates, and lines that reverse specific invoice lines with their own net and tax.
Immutable and hashed exactly as an invoice.

> **Design decision to record:** the precedent makes a credit note **the same table** with
> `is_returned` and `main_invoice_id`, which gives one series, one reporting query and one immutability
> rule. #74 proposes a separate `CreditNote`. Decide explicitly in this task and record why — a
> separate table is clearer to read; a shared one is harder to get wrong in reporting.

**Affected files (likely):** `prisma/schema.prisma` + migration,
new or extended `src/services/invoice/`, `src/services/order/workflow/effects.ts`.

**Sub-tasks:**

- [ ] Decide and record: one table with a document kind, or two.
- [ ] Model the note and its lines, each referencing the invoice line it reverses.
- [ ] Its own series, or a shared one — following the T40.4a design.
- [ ] Same immutability rule and same hashing as the invoice.
- [ ] Customer-facing access alongside their invoices.

**Acceptance Criteria (AC):**

1. Given a credit note, then it names its parent invoice and each of its lines names the invoice line
   it reverses.
2. Given a credit note, then it is immutable at the database level and hashed exactly as an invoice —
   asserted by the same raw-SQL test.
3. Given a full credit, then its totals equal the parent invoice's totals exactly.
4. Given a customer, then they can retrieve their own credit notes and nobody else's — asserted with a
   second customer's id.
5. Given the numbering, then a credit note's number comes from the series the design chose and is
   unique within its series and period.
6. Given the design decision, then it is recorded in the document with its reasoning.
7. One `LegalDocument` table carries both kinds (D40.1); there is no separate credit-note table.
8. Given `kind = CREDIT_NOTE`, then the reversed-invoice reference is REQUIRED by a database check
   constraint; given `kind = INVOICE`, then it is forbidden by the same constraint — the discriminator
   is enforced, not trusted.
9. Given number assignment, then it is one implementation for both kinds: a number is assigned once
   and never reused, asserted with a forced concurrent issue rather than a sequential one.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** AC2 should literally reuse T40.2c's test with a different fixture — if it needs a
different test, the immutability rule was implemented twice.

**Risks / edge cases:** the one-table-or-two decision is cheap now and expensive later; make it
explicitly rather than by whichever file gets written first.

---

### T40.3b — Partial-refund tax allocation `effort:L` · deps: T40.3a

**Goal / why:** the genuinely hard arithmetic in this milestone. Crediting part of a discounted,
mixed-rate order must reconcile to the cent against the parent invoice, for every tax treatment.

**Personas:** 💰 Finance · 🗄️ Data

**Current state:** `allocateRefund`
([src/services/checkout/order-money.ts:343](../../src/services/checkout/order-money.ts#L343))
already allocates a refund's tax proportionally using the `Money` helper in integer minor units, and
`allocateRefundForOrder` bounds a card refund by what the card actually captured (excluding the wallet
portion). That is the foundation; what it does not do is produce **per-line** credited figures.

**Target state:** allocation from a refund amount to specific credited lines with their own net and tax,
reusing `allocateRefund`'s remainder discipline rather than inventing a second rule, correct for
standard, reduced, exempt and reverse-charge treatments, and for lines that carried a discount or an
M39 override.

**Affected files (likely):** `src/services/checkout/order-money.ts`,
`src/services/commerce/tax/compute.ts`, `src/services/invoice/`.

**Sub-tasks:**

- [ ] Per-line credited net and tax from a refund amount, or from an explicit line selection.
- [ ] Discounted lines credited on the **discounted** base, not the list price.
- [ ] Mixed tax classes in one order.
- [ ] Reverse-charge and exempt treatments as their own cases.
- [ ] A worked-example corpus with awkward numbers, committed as the specification.

**Acceptance Criteria (AC):**

1. Given a partial refund of one line, then the credited net and tax reconcile to the cent against the
   parent invoice line.
2. Given a line that carried a discount, then the credit reflects the discounted base — asserted
   against a worked example, not a derived expectation.
3. Given a mixed-tax-class order, then each class's component in the credit note's breakdown is
   correct and the components sum to the credited tax.
4. Given a reverse-charge order, then the credit has zero tax and the correct net, and carries the same
   statutory note.
5. Given an exempt order, then likewise, with the exemption's own note.
6. Given the awkward-amount corpus, then every case reconciles exactly.
7. Given several partial credits summing to the full amount, then their sum equals the invoice exactly
   with no drift from rounding.
8. Given the same inputs twice, then the allocation is identical — no dependence on row order.
9. Given two kinds sharing one series, then numbers interleave in issue order with no gaps and no
   reuse (D40.2) — the arrangement is supported, not merely permitted.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, AC6 over a committed corpus
- [ ] The allocation rule documented where an accountant can read it
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** build the corpus first and treat it as the specification, exactly as #74 says. AC7 is
where rounding drift shows up and convenient test numbers hide it.

**Risks / edge cases:** the M39 line override and the M39 order-level adjustment both change the base a
credit is computed against. If M39 lands first, this task must cover both; if not, it must not assume
they do not exist.

---

### T40.3c — Issue from every money-returning path, and bound it in the database `effort:M` · deps: T40.3b

**Goal / why:** a refund that skips its document is how the books stop balancing, and a bound checked
only in application code is how concurrent refunds exceed what was paid.

**Personas:** 💰 Finance · 🔒 Security

**Current state:** `Order.refundedCents` accumulates and the invariant `Σrefunds ≤ totalCents` is
enforced in application code — `allocateRefundForOrder` computes `remaining = max(0, cardCaptured -
order.refundedCents)`. Two concurrent refunds each reading the old `refundedCents` is exactly how that
check is defeated.

**Target state:** a single issuing point every money-returning path goes through — claim finalisation,
operator refund, cancellation after invoicing, wallet refund — idempotent per refund; and a
**database-level** constraint that the sum of credits against an invoice cannot exceed it.

**Affected files (likely):** `prisma/migrations/` (the constraint),
`src/services/order/workflow/effects.ts`, `src/services/invoice/`,
`src/services/payments/payment-settlement.service.ts`, `src/services/order/claim/`.

**Sub-tasks:**

- [ ] One issuing point; every path calls it rather than issuing its own note.
- [ ] Idempotency per refund, so a replayed effect issues one note.
- [ ] Database constraint bounding total credits by the parent invoice.
- [ ] Enumerate the money-returning paths and assert each issues — per path, not in aggregate.
- [ ] Refuse a refund beyond the remaining refundable amount **before** any money moves.

**Acceptance Criteria (AC):**

1. Given every money-returning path enumerated — claim finalisation, operator refund, cancellation
   after invoicing, wallet refund — then each issues a credit note, asserted **per path**.
2. Given two concurrent refunds that would together exceed the invoice, then one fails at the database
   constraint and the total never exceeds — asserted under genuine concurrency.
3. Given a refund exceeding the remaining refundable amount, then it is refused with a keyed error
   before the provider is called.
4. Given a replayed refund effect, then exactly one credit note exists for it.
5. Given a wallet refund, then it issues a note and reconciles with the wallet ledger.
6. Given a refund whose provider call fails, then no credit note is issued and nothing is left
   half-done.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, AC2 under genuine concurrency
- [ ] Green gate; 🔒 **security cleared** — this bounds money leaving the business
- [ ] Docs + OpenAPI updated; no AI trace

**Test notes:** AC1 rots the same way M39 T39.5b's does. Prefer a design where issuing is structurally
unavoidable and assert that property, rather than testing that each caller remembered.

**Risks / edge cases:** AC6's ordering matters — the existing code deliberately calls the provider
**before** writing, so a refund failure never leaves a piece back in stock. The credit note must fit
that ordering rather than break it.

---

### T40.3d — Reporting: invoices and credit notes net `effort:M` · deps: T40.3c

**Goal / why:** a tax return balances only if the documents net correctly, per rate, per period.

**Personas:** 💰 Finance · 📊 Product

**Current state:** `taxReport` buckets **orders** by their tax snapshot, and refunds are invisible to
it — `refundedCents` is not subtracted anywhere in the report path.

**Target state:** reports computed over documents, with credit notes as negative entries in the same
series logic, netting per rate and per period. A credit note issued in a later period than its invoice
appears in the period it was issued, which is the correct fiscal treatment and is worth asserting
because the naive implementation attributes it to the invoice's period.

**Affected files (likely):** `src/services/reports/tax-report.service.ts`,
`src/services/reports/report-aggregate.ts`, `src/routes/admin/reports.routes.ts`.

**Sub-tasks:**

- [ ] Documents as the report source, credit notes negative.
- [ ] Netting per rate and per period.
- [ ] Cross-period credit notes attributed to their own issue period.
- [ ] A worked end-to-end example committed as the specification.
- [ ] CSV exports carrying the document kind.

**Acceptance Criteria (AC):**

1. Given a period containing invoices and credit notes, then the net figures balance against a
   committed worked example.
2. Given a credit note issued in a later period than its invoice, then it appears in its own issue
   period and the earlier period is unchanged.
3. Given a mixed-rate period, then netting is per rate and each rate balances independently.
4. Given a reverse-charge invoice and its credit note, then both appear with zero tax and correct net.
5. Given the CSV export, then each row names the document kind and the file reconciles with the report.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, AC1 against a committed example
- [ ] Green gate; 🔒 security cleared; docs updated; no AI trace

**Test notes:** AC2 is the one a naive implementation fails, and it is also the one an accountant will
check first.

**Risks / edge cases:** restating a closed period is a serious matter. Attributing a credit note to its
invoice's period does exactly that, silently.

---

### T40.1a — Claim and ClaimItem, as workflow data `effort:L` · deps: none

**Goal / why:** a return becomes a record with a lifecycle, expressed with the engine we already have
rather than a second one built beside it.

**Personas:** 📊 Product · 🗄️ Data · 🎨 Admin experience

**Current state:** there is no claim. `requestWithdrawal` writes an `OrderEvent` of type
`withdrawal_requested`, sends `order.withdrawal` and returns a deadline computed from a **hardcoded**
`WITHDRAWAL_WINDOW_DAYS`. The order workflow engine (`src/services/order/workflow/`) has states,
transitions, guards, pre/effect/post handlers and a closed registry — everything a claim needs.

**Target state:** `Claim(orderId, reasonKey, stateKey, workflowVersion, …)` and
`ClaimItem(claimId, orderLineId, inventoryItemId, requestedQty, acceptedQty, outcome, …)`, with the
claim's states and transitions **seeded as data in the same tables the order workflow uses**, or in a
parallel pair following the identical pattern. The precedent's states — raised → process → confirmed /
rejected → finalised — are the right five; its expression of them as five timestamps is what we refuse.

**Affected files (likely):** `prisma/schema.prisma` + migration,
new `src/services/order/claim/`, `src/services/order/workflow/`, `prisma/seed/`.

**Sub-tasks:**

- [ ] Model `Claim` and `ClaimItem`.
- [ ] Decide: reuse `OrderState`/`OrderTransition` with a document-kind discriminator, or a parallel
      pair. Record the reasoning; do **not** write a second engine either way.
- [ ] Seed the five states and their transitions, with guards and effect keys.
- [ ] Per-item outcome and accepted quantity.
- [ ] Three distinct reason fields per item, per the precedent: claimed, inspected, rejected.

**Acceptance Criteria (AC):**

1. Given the claim lifecycle, then it is expressed as rows, and an owner can add a state without a
   migration — asserted by adding one in a test.
2. Given a claim, then no bespoke state machine exists in the codebase for it — asserted by inspection
   and stated in the MR.
3. Given a claim item, then it records what the customer claimed, what the inspector found and why a
   rejection happened, as three separate fields.
4. Given a partially accepted claim, then each item carries its own requested and accepted quantity and
   its own outcome.
5. Given an unknown effect key wired to a claim transition, then it fails validation at save time, not
   at run time.
6. Given the claim, then it names the order and the specific order lines it concerns.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs updated; no AI trace

**Test notes:** AC1 and AC5 together are what prove the engine was reused rather than reimplemented.

**Risks / edge cases:** building a second workflow engine is the architectural mistake #72 explicitly
names. The discriminator-vs-parallel-tables decision is real and should be recorded, but either answer
is acceptable; a bespoke engine is not.

---

### T40.1b — Reason vocabulary and computed eligibility `effort:M` · deps: T40.1a

**Goal / why:** a withdrawal has a deadline; an authenticity claim does not. Whether a returned piece
goes back on sale depends on why it came back. Those are rules, and rules belong in data.

**Personas:** 📊 Product · 💰 Finance · 🌍 i18n

**Current state:** `WITHDRAWAL_WINDOW_DAYS` is a constant in
[src/services/order/order-cancel.service.ts](../../src/services/order/order-cancel.service.ts), and
`WITHDRAWAL_NOTES` is a hardcoded array. Eligibility is `state.category === "COMPLETED"` plus a
delivered `OrderEvent` plus the constant.

**Target state:** reasons as seeded rows — withdrawal, damaged, not as described, authenticity, wrong
item — each carrying its own rules: a deadline in days or none, whether an accepted item is restocked
or withdrawn, whether shipping is refunded, and whether evidence is required. Eligibility computed
from the reason's rules against the order, with keyed, localised refusals naming the deadline.

**Affected files (likely):** `prisma/schema.prisma` + migration, `prisma/seed/`,
`src/services/order/claim/`, `src/services/settings/commerce-settings.ts`,
`src/services/i18n/`.

**Sub-tasks:**

- [ ] Reason model with its per-reason rules; seed the five.
- [ ] Deadline derived from a **defined event** — delivery — not approximated.
- [ ] Eligibility computation with keyed refusals carrying the deadline as a parameter.
- [ ] Reason labels through the i18n catalog so an owner's own reason is translatable.
- [ ] Migrate `WITHDRAWAL_WINDOW_DAYS` into the withdrawal reason's rule.

**Acceptance Criteria (AC):**

1. Given a delivered order within the withdrawal window, then a withdrawal claim is accepted.
2. Given an order outside the window, then a withdrawal claim is refused with a keyed, localised
   message naming the deadline; given an authenticity reason with no deadline, then it is accepted.
3. Given an order not yet delivered, then a withdrawal claim is refused with its own keyed reason.
4. Given the deadline, then it is computed from the delivery event, and an order with no delivery
   event has no window rather than a window from an approximated date.
5. Given a reason requiring evidence, then a claim without an attachment is refused.
6. Given an owner adding a reason, then it works without a code change and its label is translatable.
7. Given the existing window of 14 days, then the seeded withdrawal reason reproduces today's
   behaviour exactly.
8. A damaged return is WITHDRAWN from stock with its reason (D40.3); there is no reduced-price
   restock path and no "returned, reduced" condition state.
9. Given a reason that withdraws, then the ledger records the removal with that reason, so "how much
   did damage cost us this quarter" is answerable from movements rather than from prose.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs updated; no AI trace

**Test notes:** AC7 is the regression guard: today's behaviour must survive the move into data.

**Risks / edge cases:** the withdrawal deadline is a legal figure. Deriving it from a defined event is
the requirement; approximating it from the order date would be wrong in a way that only surfaces in a
dispute.

---

### T40.1c — The customer surface, with evidence `effort:M` · deps: T40.1b

**Goal / why:** the customer says what they are sending back, why, and shows it — and can then see
where the return has got to.

**Personas:** 📊 Product · 🔒 Security · 🌍 i18n

**Current state:** `POST /me/orders/:id/withdraw` and `/cancel` exist. There is no claim to view, no
per-line selection, and no way to attach anything.

**Target state:** raise a claim selecting specific lines with a reason and quantity each; attach
evidence through the existing media pipeline (private, never public); view the claim's state on the
order; cancel a claim while it is still in the raised state. Quark's `addClaimItem(..., $attachment)`
is the precedent for evidence, and it is what an inspection decision rests on.

**Affected files (likely):** `src/services/order/claim/`, `src/routes/order/` or `src/routes/account/`,
`src/services/media/`, `src/services/order/order-read.service.ts`.

**Sub-tasks:**

- [ ] Raise: line selection, per-item reason and quantity, optional or mandatory evidence per reason.
- [ ] Evidence upload through the existing media path, stored private, size- and type-bounded.
- [ ] View: the claim and its items on the customer's order, with state and per-item outcome.
- [ ] Cancel while raised; refused once processing has started.
- [ ] Ownership enforced on every endpoint.

**Acceptance Criteria (AC):**

1. Given a delivered order, when a customer raises a claim for one line, then the claim exists in the
   raised state, the order is unchanged, and the customer can see it.
2. Given another customer's order, then raising or viewing a claim against it is a 404 — never a 403
   that confirms it exists.
3. Given a claim raised twice for the same item, then the second is refused with a keyed conflict.
4. Given evidence uploaded, then it is private, reachable only by the claimant and an operator with the
   capability, and bounded in size and type.
5. Given a claim in processing, then the customer cannot cancel it and is told why.
6. Given the customer's order view, then the claim's state is visible and localised.
7. Given a claim for more than the ordered quantity of a line, then it is refused.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 **security cleared** — evidence is customer-uploaded content
- [ ] Endpoint scenarios + round-trip verification
- [ ] Docs + OpenAPI updated; no AI trace

**Test notes:** AC2 with a second customer's id is the standard ownership assertion and must be present
on every endpoint here.

**Risks / edge cases:** customer-uploaded evidence is an untrusted-file surface. It goes through the
existing media validation, never around it, and it is never public.

---

### T40.1d — The operator queue, inspection and per-item decision `effort:L` · deps: T40.1c

**Goal / why:** receiving and inspecting a return is real work that needs a queue, and the decision is
per item, not per claim.

**Personas:** 🎨 Admin experience · 💰 Finance · 🔒 Security

**Current state:** nothing. A withdrawal request produces an email and an order event, and what happens
next is entirely outside the system.

**Target state:** an operator queue filterable by state, reason and age; a receive step; an inspection
step recording what was found per item — including a damaged flag and the inspector's own reason,
distinct from the customer's; and a decision per item, accept or reject with its own reason. The claim
finalises only when every item has an outcome.

**Affected files (likely):** `src/services/order/claim/`, `src/routes/admin/`,
`src/services/admin-search/`, `src/services/history/` (M37).

**Sub-tasks:**

- [ ] Queue endpoint with filters, sorting and pagination, behind a capability.
- [ ] Receive step marking the goods as arrived.
- [ ] Inspection per item: condition, damaged flag, inspector's reason, optional operator evidence.
- [ ] Decision per item: accept with quantity, or reject with reason.
- [ ] Finalisation guard requiring every item to have an outcome.
- [ ] Change history on every operator action.

**Acceptance Criteria (AC):**

1. Given an operator accepting one item and rejecting another on the same claim, then each item records
   its own outcome and its own reason.
2. Given a claim with an item still undecided, then finalisation is refused naming the item.
3. Given the inspection, then the inspector's finding is stored separately from the customer's claimed
   reason — both are readable afterwards.
4. Given an operator without the capability, then the queue and every decision endpoint are 403.
5. Given every operator decision, then change history records the actor, the item, the outcome and the
   reason.
6. Given the queue, then it is filterable by state, reason and age, and paginated.
7. Given a decision on an already-decided item, then it is refused rather than silently overwritten.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; endpoint scenarios + round-trip verification
- [ ] Docs + OpenAPI updated; no AI trace

**Test notes:** AC3 is the precedent's lesson made testable — assert both reasons are retrievable after
finalisation.

**Risks / edge cases:** AC7 matters more than it looks. A re-decided item after the effects have run
would restock or refund twice.

---

### T40.1e — Effects: restock, credit note, refund `effort:L` · deps: T40.1d, T40.3c

**Goal / why:** the consequences of a decision, each idempotent, each through the mechanism that
already owns it.

**Personas:** 💰 Finance · 🗄️ Data · 🔒 Security

**Current state:** refunds run through `pre.refund_payment` (the provider call, deliberately **before**
anything is written, so a refund failure never leaves a piece back in stock), `effect.mark_refunded`
and `effect.refund_to_wallet`. Restocking a specific item needs M38's movement ledger. Credit notes
need T40.3c.

**Target state:** claim-finalisation effects registered in the same registry: restock each accepted
item through the movement ledger with a returned-in movement, issue the credit note for exactly the
accepted amount, and refund through the provider that took the original payment. Whether an accepted
item is restocked or withdrawn is decided by its **reason's rule** (T40.1b), because a damaged return
must not become purchasable.

**Affected files (likely):** `src/services/order/workflow/effects.ts`, `src/services/order/claim/`,
`src/services/catalog/stock-ledger.service.ts` (M38), `src/services/invoice/`,
`src/services/payments/payment-settlement.service.ts`.

**Sub-tasks:**

- [ ] Restock effect writing a returned-in movement against the specific item.
- [ ] Reason-driven restock-or-withdraw, so a damaged piece does not return to sale.
- [ ] Credit note for exactly the accepted amount, through T40.3c's single issuing point.
- [ ] Refund through the original provider, honouring the existing wallet/card split.
- [ ] Idempotency on each effect.
- [ ] Ordering: the provider call first, as the existing code deliberately does.

**Acceptance Criteria (AC):**

1. Given an accepted item with a restocking reason, then a returned-in movement is written against the
   specific item and it becomes available.
2. Given an accepted item with a damaged reason, then it is **not** restocked and its state reflects
   that — asserted by attempting to purchase it.
3. Given a finalised claim, then a credit note exists for exactly the accepted amount and the refund is
   issued through the provider that took the original payment.
4. Given a rejected claim, then no restock, no credit note and no refund occur, and the reason is
   recorded and communicated.
5. Given the total refunded across all claims on an order, then it never exceeds what was paid —
   asserted under concurrent claim processing on the same order.
6. Given a replayed finalisation, then each effect runs once.
7. Given a refund whose provider call fails, then nothing is restocked and no credit note is issued.
8. Given an order paid partly from the wallet, then the refund splits as the existing code splits it.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, AC5 under genuine concurrency
- [ ] Green gate; 🔒 **security cleared** — this moves money and stock
- [ ] Docs updated; no AI trace

**Test notes:** AC5 is the invariant #72 calls out as absolute, and T40.3c's database constraint is what
actually enforces it — this test proves the constraint reaches this path.

**Risks / edge cases:** restocking a one-of-one piece is not always right, which is why the reason
drives it. AC2 is the assertion that a damaged return cannot be sold again.

---

### T40.1f — Reconciling with the existing withdraw and cancel paths `effort:M` · deps: T40.1e

**Goal / why:** two mechanisms for the same customer intent is how a support team learns to distrust
the system. One of them becomes a claim; the other stays, deliberately.

**Personas:** 🌐 API · 📊 Product

**Current state:** `POST /me/orders/:id/withdraw` records intent and emails. `POST /me/orders/:id/cancel`
(`cancelMyOrder`) cancels through the workflow with its refund effects. They overlap: a withdrawal is a
post-delivery return; a cancellation is pre-delivery.

**Target state:** withdrawal **becomes** a claim with the withdrawal reason, keeping its endpoint
working for existing clients; cancellation stays as it is, because cancelling an undelivered order is
genuinely a different act. The distinction is documented so the next reader does not merge them.

**Affected files (likely):** `src/services/order/order-cancel.service.ts`,
`src/services/order/claim/`, `src/routes/account/`, OpenAPI.

**Sub-tasks:**

- [ ] Withdrawal endpoint creates a claim; response shape preserved or versioned deliberately.
- [ ] Cancellation left alone; the boundary documented.
- [ ] The `withdrawal_requested` order event kept or migrated, decided explicitly.
- [ ] Existing withdrawal notifications preserved.

**Acceptance Criteria (AC):**

1. Given the existing withdrawal endpoint, then it creates a claim and its response remains valid for
   existing consumers — asserted by a contract test.
2. Given a withdrawal outside the window, then the refusal is the same keyed error with the same
   parameters as today.
3. Given cancellation of an undelivered order, then behaviour is unchanged.
4. Given the documented boundary, then it states when each path applies.
5. Given a customer who withdraws, then exactly one claim is created, not a claim plus a legacy event
   that later diverge.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** AC2 preserves an already-localised, already-parameterised error — the storefront depends
on the `days` parameter.

**Risks / edge cases:** the tempting move is to fold cancellation into claims too. Resist it: a
cancellation before dispatch has no goods coming back and no inspection, and forcing it through a
return workflow would make the common case worse.

---

### T40.1g — Notifications across the claim lifecycle `effort:S` · deps: T40.1d

**Goal / why:** a return is the moment a customer is least confident. Silence is the failure mode.

**Personas:** 🔔 Notifications · 🌍 i18n · 📊 Product

**Current state:** one event exists — `order.withdrawal`
([src/services/notifications/events/order.events.ts](../../src/services/notifications/events/order.events.ts))
— and nothing else in this area.

**Target state:** an event per meaningful transition, to the customer in their locale, plus an ops
notification when a claim is raised so the queue is not a place things are discovered late.

**Affected files (likely):** `src/services/notifications/events/order.events.ts`,
`src/services/order/claim/`.

**Sub-tasks:**

- [ ] Events: raised (customer + ops), received, decided per item, finalised with the refund, rejected
      with the reason.
- [ ] Locale resolution, including a guest claimant.
- [ ] Dedupe per claim and transition.
- [ ] Owner-editable templates through the existing engine.

**Acceptance Criteria (AC):**

1. Given each claim transition, then the customer is notified in their own locale.
2. Given a claim raised, then an ops notification fires once.
3. Given a rejection, then the customer receives the recorded reason.
4. Given a finalisation, then the customer is told what was refunded and when to expect it.
5. Given a replayed transition, then no duplicate notification is sent.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 no security-relevant change (stated); docs updated; no AI trace

**Test notes:** AC5 must exercise the real queue — the dedupe lives in the job id.

**Risks / edge cases:** the rejection notification carries an operator-written reason to a customer.
Whether it is sent verbatim or is a selection from a vocabulary is a product decision worth making
before it is written.

---

## Notifications sweep (🔔)

| Trigger               | To the customer                                  | To ops                                 | Task   |
| --------------------- | ------------------------------------------------ | -------------------------------------- | ------ |
| Claim raised          | Confirmation with the claim reference            | New claim in the queue                 | T40.1g |
| Goods received        | Received, inspection to follow                   | —                                      | T40.1g |
| Item decided          | Per-item outcome, with the reason on a rejection | —                                      | T40.1g |
| Claim finalised       | What was refunded, and when to expect it         | —                                      | T40.1g |
| Credit note issued    | The document, alongside the invoice              | —                                      | T40.3a |
| Invoice issued        | Existing order confirmation carries it           | —                                      | T40.2b |
| Invoice overdue       | Reminder at the configured points                | Outstanding report                     | T40.2f |
| Numbering audit fails | —                                                | Ops alert — a fiscal integrity failure | T40.4b |
| Integrity check fails | —                                                | Ops alert — a tamper signal            | T40.2c |

**Explicit "no notification" decisions:** allocating a number; voiding a number (it appears in the
audit, and notifying per void would be noise); backfilling a historical invoice.

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-40.1 — Exchanges as a first-class flow:** deferred by #76 and currently modelled as a return
  plus a new order. Once claims exist, an exchange is a claim whose finalisation opens an M39 draft
  order for the replacement · target M40 follow-up · effort M.
- **IDEA-40.2 — Carrier return labels:** #76 defers label generation to the carrier work. The claim
  records the intent; generating and emailing a label is the natural next step · target M43 · effort M.
- **IDEA-40.3 — Counterparty signature timestamps:** the precedent stores `seller_signed_at` and
  `buyer_signed_at` on every invoice. If T40.0a's review says they are needed they become part of
  T40.2a; if not, they are a useful record of acceptance anyway · target M40 · effort S.
- **IDEA-40.4 — Proforma invoices:** a document issued before payment for a buyer who needs one to
  release funds. Same machinery, different series and no fiscal weight · target M40 follow-up ·
  effort M.
- **IDEA-40.5 — A restocking fee:** several reasons in the vocabulary would carry one; it is a rule on
  the reason and a line on the credit note · target M40 follow-up · effort S.
- **IDEA-40.6 — Double-entry accounting:** Quark's `Modules/Accountant` posts every commercial event
  into `documents` over `postings` grouped by `segregates`, with `balanced` and `verified` flags. Far
  beyond this milestone, but it is what a finance team eventually asks for, and the document model here
  is the right foundation · target M43 or later · effort XL.
- **IDEA-40.7 — Invoice PDF rendering:** the stored document is data; a rendered PDF with the shop's
  branding is what a customer actually wants to receive. Deliberately separate, so a rendering change
  can never alter a stored document · target M40 follow-up · effort M.
- **IDEA-40.8 — Claim SLA and ageing alerts:** a queue without an age alarm becomes a place claims sit.
  The queue's age filter is in T40.1d; alerting on it is the follow-up · target M41 · effort S.
- **IDEA-40.9 — Return-rate reporting by product and by reason:** the claim data answers "which pieces
  come back and why", which is a merchandising question as much as an ops one · target M43 · effort M.
- **IDEA-40.10 — Customer-visible return shipping instructions per reason:** each reason's rule already
  carries whether shipping is refunded; carrying the instructions too makes the customer email
  self-sufficient · target M40 follow-up · effort S.

## Decisions taken, 2026-08-30

### D40.1 — ONE document table with a kind discriminator.

The precedent chose one; #74 assumed two. One wins, and the deciding argument is the numbering: an
invoice and a credit note share a series mechanism, a locking rule, a PDF pipeline, an immutability
guarantee and an archival duty. Two tables means two implementations of "the number is assigned once
and never reused", which is the single rule a tax authority actually cares about.

`LegalDocument(kind: INVOICE | CREDIT_NOTE, ...)`. Where the kinds genuinely differ — a credit note
points at the invoice it reverses — the column is nullable and a check constraint requires it for
`CREDIT_NOTE` and forbids it for `INVOICE`, so the discriminator is enforced rather than trusted.

**Folded into:** T40.3a AC7-AC9.

### D40.2 — The series is CONFIGURATION, and the default is a separate series per kind.

Whether a credit note shares the invoice series follows from the jurisdiction, and this is a
white-label core that will run under more than one. So the answer cannot be a constant in code:
series are rows, an instance declares one per kind, and sharing is expressed by pointing two kinds at
the same series rather than by a boolean somewhere.

The DEFAULT is separate, because a shared series makes a credit note consume an invoice number — and
where that is not permitted, the damage is a gap in the invoice sequence that cannot be repaired
after the fact.

⚠️ **Owner:** the seeded default is a starting point, not legal advice. Confirm the numbering rules for
each jurisdiction the instance bills in before it issues its first document.

**Folded into:** T40.0a AC5-AC7, T40.3b AC7.

### D40.3 — A damaged return is WITHDRAWN, never restocked at a reduced price.

Owner decision, 2026-08-30. There is no "returned, reduced" sales channel.

T40.1b's reason rules could express one and deliberately do not: introducing it would mean a second
condition state on the item, a second price basis, and a storefront surface for it — a product line,
not a return reason. A damaged return leaves stock with a reason, and what happens to the object
afterwards is outside the system.

**Folded into:** T40.1b AC7-AC8.

## Risks & open questions

1. **T40.0a is a genuine blocker, not a formality.** Every field this milestone stores is stored
   immutably. Discovering a missing mandatory field after ten thousand documents exist is a migration
   over records that must not be edited.
2. **The immutability rule must be in the database.** The precedent shows a fiscal document left as an
   ordinary writable row for six years. Application-level enforcement is bypassed by the first
   fix-script written under pressure.
3. **Gapless numbering and rollback are in tension.** T40.0a decides which requirement actually
   applies; T40.4b implements the explainable-with-voids answer. Do not discover this during
   implementation.
4. **The backfill can fabricate history.** Pre-T29.14 orders have null line splits by design. AC2 and
   AC5 of T40.2d exist to make them visible, and the owner should read the insufficiency report before
   the real run.
5. **Open question:** one document table with a kind discriminator, or separate invoice and credit-note
   tables? The precedent chose one; #74 assumes two. Decide in T40.3a and record why.
6. **Open question:** does a credit note need its own series, or does it share the invoice series? This
   follows from the jurisdiction's rules and belongs in T40.0a's review.
7. **Open question:** is a damaged return ever restocked at a reduced price rather than withdrawn?
   T40.1b's reason rules can express it, but whether the business wants a "returned, reduced" channel
   is a product decision.
8. **This milestone depends on M38 T38.3 for "restock the specific item".** If M38's owner gate is
   refused, T40.1e must restock at the product level instead, which is weaker but workable — and that
   fallback should be decided rather than discovered.
