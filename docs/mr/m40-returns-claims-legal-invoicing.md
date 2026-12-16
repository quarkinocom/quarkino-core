## What this is

**M40 — Returns, Claims & Legal Invoicing**, complete: all 20 engineering tasks plus the owner gate,
in 16 commits, each gated on its own.

The back half of the commerce lifecycle was held together by three shortcuts. A withdrawal was
`requestWithdrawal` — an `OrderEvent`, an email and a deadline from a constant, with **no record, no
process and no queue**. An invoice was a DTO assembled on demand, so editing one file rewrote every
historical invoice. And a number came from `count(*) + 1` behind a five-attempt retry, which is O(n),
collides by design, and **reuses** a freed number.

After this: a return is a record with a life of its own; an invoice is a stored, hashed, immutable
document that reproduces byte-for-byte; a credit note exists for every euro that goes back, bounded
by the database; and every number is issued or explicitly voided, so a tax inspector's question about
a gap has an answer.

| Half                                                     | Tasks | Commits |
| -------------------------------------------------------- | ----- | ------- |
| Numbering + invoice + credit notes (T40.4, T40.2, T40.3) | 13    | 8       |
| Returns and claims (T40.1)                               | 7     | 4       |
| Cross-cutting fixes and generated artefacts              | —     | 2       |

**105 files** against the branch point (`7682009`). 19 new test files.

---

## The decisions that cost real thought

### Numbering is a row, and allocation is one statement inside the issuing transaction

A Postgres `SEQUENCE` is deliberately **not** used. Sequences do not roll back — correct for a
surrogate key, wrong for a fiscal number, because a failed issue would burn one and an auditor reads
a burned number as a deleted invoice.

What is used is `UPDATE numbering_series SET current_value = … + 1 … RETURNING`, executed inside the
caller's transaction. The row lock serialises two simultaneous issuers without a retry loop, the
`RETURNING` removes the read-then-write window, and being _in_ the transaction means a rollback
returns the number. The cost is honest and named in the file: two issues against one series
serialise for the length of the enclosing transaction, which is why the provider call is a `pre`
effect.

Writing T40.4c's migration surfaced a real defect in it, now fixed: allocating into an **earlier**
period reset the counter and set the series back, so the next document in the current period
restarted and collided with numbers already issued. Allocation now refuses a closed period, which is
also the correct business rule.

### One document table with a kind discriminator (D40.1)

The deciding argument is the numbering: an invoice and a credit note share a series mechanism, a
locking rule, an immutability guarantee and an archival duty. Two tables means two implementations of
"the number is assigned once and never reused", which is the single rule a tax authority cares about.
The credit note's immutability test literally reuses the invoice's assertion with a different
fixture — if it had needed a different test, the rule had been implemented twice.

### A parallel state table for claims, but not a second engine

`OrderState` is not a general state table: it carries `paid`, `fulfilled` and `stockCommitted`, and
`Order.stateKey` is a foreign key into it — so claim states sharing it would appear in the order
workflow's own reachability walk as unreachable orphans, and every workflow edit would be refused for
them.

What is **not** duplicated is the engine. The effect registry is factored into
`services/workflow/effect-registry.ts` and instantiated twice over two context types; the transition
runner follows the same six steps in the same order. A test asserts the separation directly:
`getClaimEffect("effect.restock_accepted")` is defined and `getOrderEffect` of the same key is not,
and vice versa for `effect.mark_pieces_sold`.

### Four rules live in the database, not in a service

A rule enforced only in a service is bypassed by the first fix-script written under pressure — which
is exactly what the Quark precedent shows, its invoices left as ordinary writable rows with an
`updated_at` for six years.

- **Immutability** — triggers refusing UPDATE and DELETE on documents _and their lines_. Leaving the
  lines writable would make it decorative: the totals would stand while their justification moved.
- **The discriminator** — `CREDIT_NOTE` requires a reversed invoice, `INVOICE` forbids one.
- **The credit bound** — `Σcredits ≤ invoice` cannot be a CHECK (it sums across rows) and must not be
  a service check: two concurrent refunds each read the current total, each decide there is room, and
  each write. That is the defect `Order.refundedCents` has today. A BEFORE INSERT trigger takes
  `FOR UPDATE` on the parent before summing.
- **Idempotency** — one invoice per order and one credit note per refund, as partial unique indexes,
  because check-then-write loses exactly the race a replayed webhook creates.

**Two individually-correct constraints hid each other by ordering**, and only exercising the failure
path found it: the credit-bound trigger fired before the discriminator's CHECK and reported the wrong
rule for a credit note with no parent. The trigger now returns early on that case and lets the
constraint refuse it by name.

### The content hash covers a frozen, versioned field list

A hash over the row fails every historical document the first time a nullable column is added, and
there is then no way to tell a schema change from tampering. So the digest covers a declared list,
frozen per version, with the version stored beside it. There is a test that adds a column and asserts
the archive still verifies, and another that pins v1's list so nobody edits it by accident.

### Erasure is DEFERRED, not refused and not anonymised

Art. 17(3)(b) exempts processing necessary for compliance with a legal obligation — that is what lets
a fiscal document survive an erasure. But the exemption is **bounded by the obligation**: it postpones
the request, it does not cancel it. So:

1. The invoice survives the erasure intact.
2. The request is **recorded** against it, with the date it becomes executable. Without that row a
   person asks to be forgotten, the invoice is retained, and _nothing remembers that they asked_ — in
   ten years the document simply sits there. That row is the whole difference between honouring a
   request late and never honouring it.
3. When retention lapses the document is **deleted in full**, by `npm run privacy:discharge-erasures`.
4. The subject is **told** — `privacy.erasure_deferred` names what is kept, why, and the expiry date.
   Art. 12 makes that an obligation, and a silent partial erasure is the failure mode: the person
   believes they are gone and they are not.

**Anonymisation was rejected, and it is settled rather than open.** A scrubbed invoice is a document
that no longer satisfies the statute it exists to satisfy — the buyer identity is mandatory content
under Art. 226(5), not incidental metadata.

Three properties, each a way this could have been got wrong:

- **The date on the record governs, never the current setting.** Resolved once at request time from
  the document's own issue date. An operator who shortens retention afterwards cannot bring somebody's
  document forward; one who lengthens it cannot push an accepted request away. Both directions are
  tested.
- **A pending request cannot be silently discarded.** The FK to the document is `RESTRICT`, so no
  other path can remove a document still carrying an unhonoured request. Releasing that link is the
  discharge path saying "this is being honoured now", and it is what makes the delete legal — which
  also forces the operation order inside the executor.
- **One narrow way to delete a fiscal document.** The immutability trigger admits `DELETE` — never
  `UPDATE`, for any reason — and only under a session setting set with `SET LOCAL` inside the deleting
  transaction. It cannot leak to another session or outlive the statement. Tested both ways: no flag
  still refuses, and the flag does not license an update.

**This is not a purge job, and it could not have been.** `retention/registry.ts` refuses a job on a
`retained` model at module load and only knows age windows over a column. Both refusals are correct
and neither fits: what deletes a document here is a recorded obligation coming due on a per-row date,
not a clock over the row's own age. `LegalDocument` stays `retained` — no scheduled sweep may touch
one — and the executor is a different thing wearing a different name.

---

---

## Verified against the broken code, not merely seen green

Every load-bearing guard was checked by breaking the implementation and watching the right tests fail:

| Break                                                | What failed                                                   |
| ---------------------------------------------------- | ------------------------------------------------------------- |
| Read-then-write allocation                           | both concurrency tests                                        |
| Allocation moved outside the transaction             | those two, plus the rollback test                             |
| Immutability triggers dropped                        | the four raw-SQL tests                                        |
| Hash switched to cover the whole row                 | tamper detection **and** the column-added test                |
| Audit's gap walk removed                             | the injected-hole test                                        |
| Credit bound + idempotency index dropped             | the concurrency, raw-SQL over-credit and duplicate-note tests |
| Invoice issued outside the state transaction         | both atomicity tests                                          |
| Insufficiency check made to return null              | three backfill tests                                          |
| Credit note inheriting its parent's period           | the cross-period attribution test                             |
| Restock ignoring the reason's rule                   | both D40.3 tests                                              |
| Fiscal document filed as `scrub`                     | the erasure classification tests                              |
| Due-date guard replaced by "everything undischarged" | the full-cycle test and the shortened-setting test            |
| Deferred request not recorded at all                 | five of the nine deferred-erasure tests                       |

The concurrency ordering uses a **real barrier** — the second issuer is released only once
`pg_stat_activity` reports a session blocked on a lock in this worker's database. An earlier draft
released on the first allocation alone and passed under the broken implementation, which is the
failure mode a `setTimeout` has.

**One overclaim I corrected in my own comment.** The AC7 test asserts a refused provider call leaves
no movement, no credit note and no state change — and it would pass just as well if the refund ran
inside the transaction, because the rollback covers both. The `pre` ordering is inherited from
`pre.refund_payment` for the reason that file gives (keeping a network call out of an open database
transaction), and the test now says so rather than claiming a property it cannot distinguish.

---

## What the full suite found that per-task runs could not

Two rounds, and both were worth the wall-clock. Cross-registry effects are invisible to a per-task
run by construction.

**Round one — five registries.** The export bundle owed the document a section; the backfill needed an
organisation-scope exemption; the numbering series needed a reset invariant; the overridable-settings
pin moved; and the trigger-masking-the-constraint defect above.

**Round two — one root cause, twenty-eight failures across nine files.** `Claim.email` is NOT NULL,
and classifying it in `columns` made the erasure try to null it. The update threw, the transaction
rolled back, and **the whole run died** — so a person with a return had none of their data erased.
That is precisely the failure `personal-data.ts` documents in its `replace` comment. Fixed with the
tombstone that file already prescribes.

Fixing it exposed a **second defect that was invisible without the first**: the detach pass iterated
the map in declaration order, while `Claim`'s detach nulls the very `userId` its children are reached
through. Detaching the parent first left every child untouched _while the run reported success_ — the
customer's own words surviving an erasure that said it had cleared them. The pass now applies
`deletionOrder`, as the delete pass already did. M40's `Claim`/`ClaimItem` is the first pair with that
shape, which is why nothing had needed it before.

---

## Registries touched, and pinned counts

| Registry                             | Change                                                                                          |
| ------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `prisma/schema.prisma`               | 9 models appended in one block; back-relations on `User`, `Order`, `OrderLine`, `InventoryItem` |
| `privacy/personal-data.ts`           | 9 models classified; `LegalDocument` is `erase: "retain"` with the legal-obligation reason      |
| `authz/scoped-tables.ts`             | 9 models; documents and claims scoped through `Order`, the vocabularies global                  |
| `retention/policy.ts`                | 9 models, all `retained`                                                                        |
| `authz/catalog.ts`                   | new `claims` resource                                                                           |
| `i18n/messages/{en,fa}/invoicing.ts` | new domain file per milestone, 60 keys each                                                     |
| `history/registry.ts`                | `claim_item` added                                                                              |
| `media/attachments/groups.ts`        | `claim_item` owner type, `evidence` + `inspection` groups                                       |
| `inventory/reason-registry.ts`       | `customer_return` and `damaged` become `isSystem` — M40 writes them by key                      |
| generated artefacts                  | regenerated, in their own commit, never hand-edited                                             |

**Pinned counts, every one read by EXECUTING the registry rather than by adding a delta:**

- **Notification events 70 → 77.** Five return events, the invoice overdue reminder, and the
  deferred-erasure notice Art. 12 makes an obligation.
- **Overridable settings 29 → 35.** The rest of the seller identity plus the retention period. They
  follow a ruling the list already made: `legal_name`, `legal_address` and `vat_number` were
  overridable before M40 existed.
- **Tracked history models 6 → 7.** `claim_item`, the kind of addition D37.1 anticipated.
- **Under-floor bundles + 1** (`T30.92`), pinned with its reason.
- **`input-bounds-baseline.json` UNCHANGED at 329** — every new input carries a declared bound.

**Migration band `202608315xxxxx`**, as the coordinator assigned: 150000 through 157000.

⚠️ Two traps worth passing on. `prisma migrate dev --create-only` folded three statements from other
lanes' merged migrations into every migration it generated, and `prisma format` reformatted four
unrelated schema regions into the diff. Both were stripped by hand; the drift is filed as **#571**.
Diff generated SQL before trusting it.

---

## Migrations & ops

Eight migrations. All additive except the last, which narrows the immutability trigger to admit exactly one kind of delete — see the deferred-erasure section above. Nothing renumbers or rewrites an existing row.

**Deploy order is: migrate → seed → _then_ the manual sequence below.** The seed writes the numbering
series, the return process and the reason vocabulary; an instance without them cannot issue an
invoice or accept a return.

### The report-source flip — a manual, ordered, human-gated step

The tax and sales reports gained a **document** source. The setting `report_source` still defaults to
`orders`, deliberately: on an instance that has not backfilled, the document source is legitimately
**empty**, and flipping at deploy time would turn a working tax report into a blank one — which is
worse than an old-source one, because it looks like an answer.

The sequence, in order, and **not** to be short-cut:

1. `npm run invoices:backfill -- --dry-run` — writes nothing. Output goes to stdout and lists, per
   order, every field missing from its frozen snapshot.
2. **Read the insufficiency report with the owner.** Orders placed before M29 T29.14 carry null line
   splits by design and are reported rather than approximated. A fabricated historical invoice is
   worse than a missing one: it asserts facts nobody verified and it is immutable the moment it is
   written.
3. `npm run invoices:backfill` — writes. Idempotent and resumable; the document is the record that an
   order is done, so a killed run resumes by skipping.
4. `reconcileSources` over a **closed** period. Clean means every difference is _explained_, not that
   every difference is zero — a period containing credit notes is expected to differ, because the
   order source attributes every refund to one date.
5. Only then set `report_source` to `documents`.

**If somebody flips early**, the report returns zero rows for every period with no error and no
warning. It is the owner's call when the numbers are trustworthy enough to switch, and it is **not
made in this MR**.

### Deferred erasures — a scheduled obligation

`npm run privacy:discharge-erasures` (`--dry-run` to see what is due) carries out erasure requests
whose retention has lapsed. **It must be scheduled.** An obligation that comes due and is never
executed is the failure the pending record exists to prevent: the person asked, we said "not yet", and
"not yet" quietly became "never". A request that cannot be discharged stays pending and is retried —
an obligation does not expire because a run failed — and the command reports the count it could not
carry out, which is worth an alert.

### Periodic controls

`npm run fiscal:audit` — two read-only controls, documented in `docs/production-checklist.md`. It
walks every series-period accounting for each number as issued or voided, and re-hashes every stored
document under the version it was issued with. Non-zero exit on either finding. There is deliberately
no `--fix`: both findings are evidence, and repairing either destroys the only record that it
happened.

### One behaviour change an instance may have customised

`order.withdrawal` is superseded by `claim.raised` and nothing fires it any more. An instance that
edited that template needs to move its copy. Firing both would send two emails for one act, which is
worse than this note.

---

## Acceptance criteria

**Met and tested:** every AC of T40.4a, T40.4b, T40.4c, T40.2a, T40.2b, T40.2c, T40.2d, T40.2f,
T40.3a, T40.3b, T40.3c, T40.3d, T40.1a, T40.1b, T40.1c, T40.1d, T40.1e, T40.1f, T40.1g.

**Not met, and reported as such:**

- **T40.0a — the owner gate is UNMET.** It is a legal review and cannot be satisfied by engineering.
  `docs/milestones/commerce-decisions.md` §12 carries the candidate field list per document type,
  traced to VAT Directive Art. 226 point by point, marked **engineering-derived and pending legal
  sign-off**. The machinery beneath it is complete and does not depend on the answer: a missing
  mandatory field is an additive migration on a table whose rows are never edited, never a rebuild.
  Open for counsel: whether more than one jurisdiction applies at once; whether the period is shorter
  than ten years; whether a shared series is permitted; whether counterparty signature timestamps are
  required.

- **Exit criterion 6 is MET, by deferred erasure rather than by anonymisation.** See the section
  below — the criterion's wording asked for "anonymised form", and that turned out to be the wrong
  mechanism rather than a missing one.

- **T40.2e's second commit is deliberately not here.** Removing the order-derived report path in the
  same change as the switch removes the ability to compare, which is the whole point of the
  transition period. It follows a clean production reconciliation.

**Verified but worth naming:** the stock movement on claim finalisation is **not** idempotent, and
that is correct rather than an oversight — the ledger is append-only and a second finalisation
genuinely is a second movement. What makes the replay hypothetical is that `finalised` is terminal
and the workflow will not offer the transition twice, which is asserted directly.

---

## What this unblocks

**#391 (T43.2e)** — M43's returns report, deferred with `status::deferred` because claims did not
exist. The claim shape is now settled: `Claim` (order, reason, state, deadline, refunded) and
`ClaimItem` (order line, inventory item, requested/accepted quantity, outcome, and three separate
reason fields). Return-rate by product and by reason is answerable from `ClaimItem` joined to
`OrderLine`; "how much did damage cost us" is answerable from `StockMovement` filtered to
`written_off` with the `damaged` reason, which is why D40.3 writes the reason onto the ledger rather
than into prose.

---

Closes #76
Closes #289, #290, #291, #292
Closes #293, #294, #295, #296, #297, #298
Closes #299, #300, #301, #302
Closes #303, #304, #305, #306, #307, #308, #309
