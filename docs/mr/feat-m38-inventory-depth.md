# M38 — Inventory Depth & Product Variants

Puts a **sellable unit** underneath every product, moves the purchase path onto it, gives stock an
**append-only ledger** that reconciles, and adds serial tracking, thresholds, composites and a
back-in-stock waitlist — **without a one-of-one shop being able to tell any of it shipped.**

All thirteen sub-tasks are done, plus one decision the owner answered mid-build.

| Sub-task   | Title                                                    |
| ---------- | -------------------------------------------------------- |
| **T38.1a** | Units of measure                                         |
| **T38.1b** | The ProductUnit model and the implicit unit              |
| **T38.1c** | Options, price-per-quantity and resolution               |
| **T38.1d** | Carts, reservations and order lines on the unit          |
| **D38.5**  | Stock binds to the translation group (owner, 2026-08-30) |
| **T38.3a** | The movement vocabulary and reasons                      |
| **T38.3b** | The append-only ledger and the single write point        |
| **T38.3c** | Derived balance and reconciliation                       |
| **T38.2a** | InventoryItem                                            |
| **T38.2b** | Binding items to sales, and serial lookup                |
| **T38.4a** | Thresholds and alerts                                    |
| **T38.5a** | Composite units and derived availability                 |
| **T38.5b** | Composites in cart, checkout and reservation             |
| **T38.6a** | Back-in-stock waitlist                                   |

## The safety claim, and how it is proved

**The golden master was captured from `main` before the first schema change** (D38.4) and committed
on its own, ahead of the model. Ten public surfaces — the catalog listing plain, sorted and
availability-filtered; the facets; product detail in both availability states; the content read for
each; the content listing; and a cart round-trip — compared byte-for-byte with a committed fixture.

It has stayed green through all fifteen commits, including the one that rebound stock to the
translation group. A golden master captured _after_ a change proves only that the change agrees with
itself; captured before it, any diff is a defect.

## The five decisions worth reviewing

### 1. Stock binds to the translation GROUP (D38.5)

T38.1b's premise — "uniqueness moves to the unit" — was written against ground #533 had already
changed. Reference uniqueness had moved to `entry_field_claims`, keyed per translation group.

Reported from the worktree rather than decided there; the owner answered on 2026-08-30 and the
reasoning is physical: two rows describing one handbag cannot each hold it, or selling from both
sells the same object twice. `ProductUnit` now carries its own `organizationId` and
`translationGroupId` with **no FK to `entries`** — the shape `entry_field_claims` already has.

`data.availability` stays per row as a display projection, now written to **every sister** in the
same transaction. Before this, the `en` and `fa` rows could disagree and a customer reading the
other translation was still offered a piece that had gone.

The migration merges the units the earlier backfill minted per row. Their movements cannot be
deleted — the ledger is append-only and RESTRICTs the unit it cites — so they are re-pointed and the
surplus opening balances corrected by a compensating `adjustment`. **The migration obeys the
discipline it installed:** the trigger is never disabled and no ledger row is ever removed.

### 2. Authority moved once, and nothing is ever authoritative twice

`product_units.availability` is what every guard tests; the entry's jsonb is the projection. T38.1b
wrote that mirror the _other_ way round while the entry was still the guard, and T38.1d flipped it.
At no point were both authoritative.

### 3. A hold is not a movement

T38.3b's sub-task list says to route reserve/release/expiry through the ledger. Reserving leaves the
piece exactly where it was, so a row there makes the balance disagree with the shelf. Movements are
written for **sale** and **cancelled sale** only. Exit criterion 3 is still met and enforced by a
meta-test that reads the source tree. Called out rather than quietly followed.

### 4. Reconciliation reports; it does not heal

A self-healing reconciler destroys the evidence of the bug that caused the drift. `npm run
inventory:reconcile` is read-only, exits non-zero on drift, and `--correct` is a second deliberate
decision that writes a _compensating movement_ attributed to whoever asked.

### 5. The public verification endpoint is not an oracle

A serial-verification endpoint lets anyone ask about any string. Every negative path — verification
off, serial unknown, product gone — throws the same error from the same branch, and the test asserts
the responses are **byte-identical**. Disclosure is closed by default, opted into per field, and the
allow-list lives in code: a setting naming `acquisitionCostMinor` discloses nothing.

## Gate

```
typecheck ✅   lint ✅   format:check ✅   gen:inventory:check ✅   gen:bundles:check ✅
TEST_WORKERS=5 npx vitest run  →  EXIT=0
Test Files  482 passed (482)
Tests      4110 passed (4110)
```

Run **after** rebasing onto `e8cac89`, which already contains M46 — a conflict-free rebase is not
proof, so the whole gate ran again on the merged result. Baseline on `main` before this branch was
457 files / 3853 tests.

## ⚠️ Pinned counts

| Count                                    | main  | this branch | note                                                             |
| ---------------------------------------- | ----- | ----------- | ---------------------------------------------------------------- |
| `notificationEvents`                     | 59    | **62**      | M38 adds three; **M46 added none**, so 59 + 3 reconciles exactly |
| Endpoints (`gen:inventory`)              | 492   | **501**     | +9                                                               |
| Bundles (`gen:bundles`)                  | 74    | **75**      | +1                                                               |
| `system-roles` developer / super_admin   | 23/21 | **23/21**   | unchanged                                                        |
| `field-registry` `SURFACE_TYPES.setting` | 9     | **9**       | unchanged                                                        |

The three events are `commerce.stock.drift`, `commerce.stock.low` and `inventory.back_in_stock`. The
count was verified by running the registry, not by adding up intentions.

The `inventory` permission resource was mapped onto **existing** coarse capabilities
(`settings:manage` in full, `orders:manage` read-only) rather than adding a new one, which is why
the role counts did not move. The waitlist's disclosure allow-list is stored as comma-separated TEXT
rather than a new multi-select setting type, specifically to avoid moving the field-registry count
for one feature.

**Bundle id collision resolved during the rebase:** M46 and this branch had both claimed `T30.79`.
M46 landed first and keeps it; this bundle became **T30.82**, appended after M46's T30.80/T30.81
rather than inserted — the ids are contiguous and the GitLab issues are cut from them.

## Every guard verified against broken code

Not one of these was merely seen green. Two of my own tests turned out to be asserting nothing until
the thing they watch was broken on purpose.

| Guard                    | Broken how                                         | Failed with                                |
| ------------------------ | -------------------------------------------------- | ------------------------------------------ |
| Golden master            | `toProductCard` returns a constant availability    | `public payload changed: catalog.products` |
| No-float schema rule     | `ratioToBase` retyped `Float`                      | three assertions naming the field          |
| Exact conversion         | exactness check removed                            | AC7                                        |
| Availability mirror      | mirror dropped from `reserveProduct`               | `'in_stock'` where `'reserved'` was due    |
| One-of-one guard         | availability guard dropped from the update         | two reservation tests                      |
| Hold exclusivity         | every hold made non-exclusive                      | the index test and AC4                     |
| Round-once rule          | rounded per unit instead of at the total           | AC1 and the round-the-total test           |
| Option axes              | undeclared-key check dropped                       | the axis test                              |
| Movement sign            | sign check removed                                 | AC1 — a write-off could increase stock     |
| Single write point       | `stockMovement.create` added to `price.service.ts` | the meta-test, naming that file            |
| Group binding            | projection limited to `locale = 'en'`              | the both-sisters test                      |
| Group binding            | `ensureImplicitUnit` keyed back to the row         | four tests — the double-sell, reproduced   |
| Reconciler               | `correct` defaulted to true                        | AC2                                        |
| Drift / low-stock dedupe | day stamp dropped from the key                     | the once-per-window tests                  |
| Item state               | movement removed from `moveItem`                   | AC2                                        |
| Serial oracle            | endpoint admits an undisclosed serial exists       | AC4                                        |
| Disclosure allow-list    | cost leaked from the service                       | the allow-list test                        |
| Stop-sell                | threshold dropped from the guarded update          | the stop-sell test                         |
| Cycle guard              | guard removed                                      | two composite tests                        |
| Component hold           | balance guard removed                              | AC2 and AC1                                |
| Component ordering       | insertion order instead of sorted                  | the ordering test                          |
| Waitlist batch           | notify every waiter                                | three tests                                |
| Waitlist order           | newest-first instead of oldest                     | three tests                                |
| Waitlist disclosure      | repeat join throws                                 | the disclosure test                        |

### Three breaks did NOT fail — and that is the useful part

Sabotaging a guard is cheap; the value is in the ones that survive it. Three did, and each was a
test that looked perfectly reasonable in review. They are written up at length because the _reason_
each was hollow generalises well beyond this branch — the fixes themselves are two lines each.

**1. The serial-uniqueness pre-check — a test that could not tell which layer was holding the line.**

`receiveItem()` checks for a duplicate serial before inserting, and there is also a unique index on
`(organization_id, serial)`. I weakened the service check to look per-unit instead of per-shop. The
suite stayed green: the index refused the insert and the `P2002` handler turned it into the same
409, so the assertion — "a duplicate serial is refused with a 409" — was still true.

Nothing was wrong with the code. What was wrong was that the test could not distinguish _the service
checks this_ from _the database catches it anyway_. It would have gone on passing if the index had
been dropped in a later migration and the service check were the only thing left — which is the
arrangement that loses a race. The fix asserts the guarantee where it actually lives: a direct
`prisma.inventoryItem.create` that bypasses the service entirely, so only the index can refuse it.

**2. The disclosure allow-list — a backstop mistaken for the guarantee.**

I made `verifySerial()` attach `acquisitionCostMinor` to its result unconditionally. The suite stayed
green, because the route's response schema has `additionalProperties: false` and Fastify stripped
the field before it reached the client.

That is defence in depth doing its job, and it is exactly why the test was misleading: it asserted a
property of the _serialiser_, not of the code that decides what may be disclosed. A future
refactor — a new route, a debug endpoint, a service call from a job — would reach the leaking
function without that schema in front of it. The fix calls `verifySerial()` directly and asserts the
returned object's keys, so the allow-list is tested where the decision is made.

**3. The component ordering — a test that could never fail, whatever the code did.**

This is the one worth remembering. T38.5b requires components to be locked in a fixed order so two
sets sharing a part queue instead of deadlocking. I asserted it by creating three units, adding them
as components in a scrambled order, and checking the resolved list came back sorted by id.

Then I changed `orderBy: { componentUnitId: "asc" }` to `orderBy: { createdAt: "asc" }` — the exact
bug the test exists to catch — and it passed.

The ids were **cuids, which embed a timestamp prefix and therefore already sort in creation order**.
Sorted-by-id and sorted-by-creation-time were the same sequence, so the assertion compared a list
against itself. It was not a weak test; it was a test of the id format that could not fail for any
implementation of the code under test.

Coverage would have counted the line. Review would have read "asserts components come back sorted"
and moved on. Only breaking the thing on purpose surfaced it. The fix creates the units with
explicit ids (`u-zzz`, `u-aaa`, `u-mmm`) inserted in an order that disagrees with their sort order,
so the two sequences are genuinely different and the assertion has something to say. It now fails
when the ordering is broken.

The general shape: **a guard is only worth what it fails on.** Two of these asserted an outcome that
something else was already guaranteeing, and one asserted a property of a library. None of the three
would have been found by reading the diff.

## Registries touched

| Registry                                                   | What                                                                                                                                                                    |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prisma/schema.prisma`                                     | 8 models appended in one block: `UnitOfMeasure`, `ProductUnit`, `StockLocation`, `StockReason`, `StockMovement`, `InventoryItem`, `UnitComponent`, `StockWaitlistEntry` |
| Migrations                                                 | 9, `20260830100000`–`20260830220000`; each references only tables that existed at branch time plus its own                                                              |
| `services/authz/scoped-tables.ts`                          | all 8 classified                                                                                                                                                        |
| `services/privacy/personal-data.ts`                        | all 8 classified; `StockWaitlistEntry` and `StockMovement` are the two that hold anything personal                                                                      |
| **`services/retention/policy.ts`**                         | all 8 — a **third** mandatory registry the `parallel-milestones` protocol does not list                                                                                 |
| `services/privacy/export-sections.ts` + `export-bundle.ts` | the waitlist rendered under `consents`                                                                                                                                  |
| `services/authz/catalog.ts` + `legacy-aliases.ts`          | new `inventory` resource, mapped onto existing capabilities                                                                                                             |
| `i18n/messages/{en,fa}/inventory.ts`                       | new domain file per milestone + one import and one array entry each                                                                                                     |
| `services/media/attachments/groups.ts`                     | `inventory_item` owner type with a `certificate` group                                                                                                                  |
| `routes/admin/index.ts`, `routes/index.ts`                 | one import and one registration each                                                                                                                                    |
| `services/audit/audit.service.ts`                          | `StockReasonWrite` action, `StockReason` target                                                                                                                         |
| `scripts/endpoint-inventory/bundle-map.ts`                 | bundle **T30.82** appended as phase 3                                                                                                                                   |
| `test/helpers/db.ts`                                       | 8 tables truncated; the unit/reason/location vocabularies restored after it                                                                                             |

## Two pre-existing tests changed

1. `reservation-repo.test.ts` — the forged second hold now has to name a unit, because
   `product_unit_id` is NOT NULL on reservations. Same guarantee, stated about the row that actually
   gets sold. That NOT NULL exists _because_ this test caught a real weakening: with a nullable
   column, Postgres treats NULLs as distinct and a forged hold slips past an index that used to
   refuse it.
2. `product-units-backfill.test.ts` — **replaced**, not repaired. It read the shipped `INSERT` out of
   the migration file and ran it, so SQL and test could not drift. D38.5 drops `entry_id`, so neither
   statement can be replayed against the schema they leave behind, and the pre-collapse shape cannot
   be reconstructed because the new partial unique forbids it. It is now
   `product-units-group-binding.test.ts`, asserting the _outcome_: the columns, the index, one unit
   per product, and the double-sell actually refused. CI builds the test database from empty on every
   run, so the migrations are still exercised end to end.

## Findings for the coordinator

1. **A third mandatory registry.** `services/retention/policy.ts` (M37 T37.5a) fails on any
   unclassified model, and the `parallel-milestones` skill lists eight shared files without it.
2. **Colocated tests are typechecked by nothing.** `src/**/*.test.ts` is excluded by
   `tsconfig.build.json` and not included by `tsconfig.test.json`. A breaking change to
   `AuthoredPrice` would have been a compile error; it was caught by running the tests instead.
   Tracked separately by the coordinator — not fixed here.
3. **T38.1a's "current state" is stale** — it claims an `OrderLine.quantity` column that never
   existed. D38.1 says so correctly. Corrected in the milestone doc.
4. **Two variants of one product cannot share a cart yet.** The product-level cart unique was kept,
   because exit criterion 1 says a cart behaves exactly as it did. Relaxing it is a behaviour change
   and wants its own decision. **Still open.**
5. **The public verification endpoint scopes itself to the ROOT organisation.** A public request
   carries no acting organisation, and serials are unique _per_ organisation — so on a multi-tenant
   instance an unscoped lookup would answer with whichever tenant matched. Correct for a single-shop
   instance, which is every instance today; a marketplace needs the endpoint to resolve its
   organisation from the host, which is a feature rather than a filter.

## Decisions D38.1–D38.5 as they met the real code

- **D38.1 (integer quantity)** — implemented, enforced by a schema test that parses
  `schema.prisma`: no `Float` anywhere, every quantity `Int`, `Decimal` only on a ratio allow-list.
  All arithmetic BigInt. One wrinkle: the rule first caught `ProductUnit.tracksQuantity`, a Boolean
  flag whose name ends in "Quantity"; it now skips Booleans, since a Boolean cannot hold a fraction.
- **D38.2 (waitlist FCFS, batch = units available)** — implemented as one rule,
  `slots = available − outstanding claims`, from which every AC follows. Claim window defaults to 24
  hours. Ordering forced in the tests with explicit `createdAt`, never a timing race.
- **D38.3 (location from the first row, organisation inherited)** — implemented exactly.
  `stock_location_id` NOT NULL on every movement, one `default` seeded per organisation by the
  migration, and no `organization_id` column — asserted against `information_schema`.
- **D38.4 (golden master first)** — implemented, captured first, and it earned its place.
- **D38.5 (stock binds to the group)** — answered by the owner mid-build and implemented; see above.

Closes #233
Closes #234
Closes #235
Closes #236
Closes #237
Closes #238
Closes #239
Closes #240
Closes #241
Closes #242
Closes #243
Closes #244
Closes #245
Closes #65
