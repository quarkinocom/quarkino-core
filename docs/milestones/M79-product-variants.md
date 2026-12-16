# Milestone M79 — Product Variants (task breakdown)

**Status:** ✅ **APPROVED 2026-10-06**, by the owner's instruction to take #1281 with the
high-priority issues. Q79.1 to Q79.4 were not answered one by one; each is taken as this document
recommends, and recorded under "Risks & open questions". In `scripts/gitlab/taxonomy.json`; issues
created by `create-issues.mjs --m M79`.
**Programme:** a commerce milestone, not part of P1 (M69–M78). It runs now, on its own branch
(`p1/m79-product-variants`), after M73's squash (Q79.4).
**Standing rules:** `docs/milestones/lane-contract.md`. **Re-verify before dispatch.**

---

## Recap

**From:** M38 built the model for a product sold in several units and stopped at the operator
surface, closing with "no path creates a variant (#1281)":

- a `ProductUnit` per sellable variant, bound to the product's translation group (D38.5);
- `optionValues` on the unit, and `variantOption` on a choice field as the axis declaration;
- a unit price override in `EntryPrice` and its resolution in `price-resolver.ts`;
- lines and holds that carry a unit.

Every product still has exactly one unit, its implicit one. The purchase path resolves that unit from
the product id at every step, and no public response carries a unit.

**To:**

- An operator declares a product type's variant axes (size, colour) and creates, edits, re-orders
  and retires a product's variants, each with its own option values, code, price override and
  stock.
- A shopper picks a combination, adds that variant to the cart beside another variant of the same
  product, and buys it.
- Each variant's hold, sale, stock and waitlist are its own.
- A product without variants behaves, and reads, exactly as it does today.

**Effort:** XL — 8 tasks: 2 S · 3 M · 3 L. About 4 weeks for one lane.

**Depends on:** M38 (shipped). No P1 milestone depends on this one, and it depends on none of M73–M78.
M73 squashes migrations, so a lane running beside it must rebase its migration onto the squash
(**Q79.4**).

---

## Entry criteria

- [x] Owner approval of this breakdown (2026-10-06), Q79.1–Q79.4 taken as recommended.
- [x] `p1/m69-m72-foundation` merged. It carries #1294, without which a unit's base-price override
      cannot be stored at all, and #1280/#1292/#1293, which this milestone builds on.

## Exit criteria (the milestone DoD)

1. An operator creates a product with three variants over two axes through the admin API alone,
   each with a code, a price override and stock. The storefront shows the three, and a shopper buys
   two different ones **in one cart**.
2. **Every purchase-path step acts on the variant the line names:** the hold, the sale, the
   release, the cancellation restock, the claim restock, the waitlist and the low-stock alert. It
   is asserted per step, with a second variant of the same product left untouched.
3. **A product with no axes is byte-identical** on every public surface. The one-of-one golden
   master passes without a re-capture.
4. **Two variants of one product cannot hold the same combination.** It is refused by the database,
   not only by a check a race can pass, and asserted with two concurrent creates.
5. **A retired variant is gone from the storefront.** Carts refuse it with a reason, and every order
   that sold it still reads correctly.
6. `docs/QUARKINO-CORE-PRODUCT-OVERVIEW.md` §7.1 says variants ship, and every endpoint has its
   bundle, its scenarios and its `api-versioning.md` row.

---

## What M38 left, and what is wrong with it now

The survey for #1281 read every writer and reader of `ProductUnit`. It found three defects that were
wrong without variants and are fixed on `p1/m69-m72-foundation`:

- **#1294:** a unit's base-price override could not be stored.
- **#1292:** the price import could attach an override to another product's unit.
- **#1293:** an admin price edit could land on a unit's override.

It also found two gaps in that branch's own fixes (the waitlist's unit path and the units list).
What remains is variant work proper:

| Where                                                 | Today                                                                                                                                             | Why variants need it changed                                                                                |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `validateFieldConfig` (`config-validation.ts`)        | rebuilds a SELECT config from its options (and, since #1286, `facet`), so **`variantOption` is dropped in silence**                               | no axis can be declared; this is the same defect #1286 fixed for `facet`                                    |
| `services/inventory/options.ts`                       | `optionFieldsOf`, `validateOptionValues` and `optionSignature` exist, with **no caller**                                                          | they are the validation this milestone needs; `validateOptionValues` requires _every_ declared axis (D79.1) |
| Cart add (`cart.schemas.ts:160`)                      | body is `{ productId }`, and the line always gets the implicit unit                                                                               | a shopper cannot name a variant                                                                             |
| `@@unique([cartId, productEntryId])` on `CartLine`    | kept by M38 so a cart behaved exactly as before; the M38 corrections record it as "still open"                                                    | two sizes of one product cannot share a basket (D79.3)                                                      |
| Reservations (`reservation.repository.ts`)            | `reserveProduct`, `releaseProduct`, `markProductSold` and six more take an entry id and resolve the implicit unit; status updates filter by entry | a hold on size M would hold every size                                                                      |
| `mirrorEntryAvailability` (`entry.repository.ts:361`) | writes a product's edited `availability` to **every** unit of its group                                                                           | editing the product would overwrite each variant's stock state                                              |
| Checkout (`checkout.service.ts:408`)                  | copies the line's unit and quantity; its money and reference maps are keyed by entry                                                              | two variants of one product in one order would collide                                                      |
| Price resolver                                        | `ctx.productUnitId` is never set by any production caller                                                                                         | a variant's override is never charged                                                                       |
| Admin price API                                       | `PUT /admin/entries/{id}/prices` has no unit                                                                                                      | an override can be written only through the import                                                          |
| Public reads                                          | no unit, id or code in any response; JSON-LD `Offer` is per product                                                                               | a storefront cannot offer a choice                                                                          |
| Stock                                                 | the only stock write for an operator is the stock-movements import                                                                                | setting ten sizes' stock by CSV is not an operator surface                                                  |

---

## What the wider practice says

Researched 2026-09-29 against current documentation and source. The survey is recorded in the MR
for #1281, with its source list.

- **Axes on the type or on the product.**
  - _On the type:_ Saleor declares variant-selection attributes on the **product type**
    (`assignedVariantAttributes[].variantSelection`, dropdown/boolean/swatch/numeric only).
    commercetools gives a type attribute the `CombinationUnique` constraint. Magento's configurable
    products require a global Dropdown/Swatch attribute. Medusa added **global options** in 2.16
    because "200 products meant 200 copies of Size". Shopify can link a product's option to a
    metafield-backed list of values.
  - _On the product:_ Shopify's own options are per product and free text, which is where its
    `VARIANT_ALREADY_EXISTS` failures on a trailing space or a case difference come from.
  - The counter-argument, Saleor #5701: every product of a type is then forced onto every axis.
  - **This repository already chose type-level axes as choice fields** (M38 T38.1c, `field.types.ts`).
    The research supports that choice and names its cost, which D79.1 answers.
- **The combination is unique.**
  - Shopify refuses a duplicate server-side (`VARIANT_ALREADY_EXISTS`).
  - Medusa (`checkIfVariantWithOptionsAlreadyExists`) and Magento (a repository plugin) check in
    application code, which a race gets past.
  - Only commercetools makes it declarative. A database rule needs a canonical key; `optionSignature`
    is one.
- **SKU uniqueness varies.**
  - Saleor: unique when present.
  - Medusa: partial unique indexes, `WHERE deleted_at IS NULL`.
  - Shopify: warns and does not enforce.
  - Magento: renames a collision silently with `-N`.
- **Price lives on the variant** everywhere. A product-level price appears only as an admin shortcut
  (Magento) or through price lists. Here the product's row is the default and a unit's row
  overrides it. That already matches "a product price, overridden per variant", and the resolver
  implements it.
- **The product without options still has a variant.**
  - Shopify's `Default Title`, Medusa's default variant and Saleor's required variant all do this;
    Magento is the exception, with a separate simple type.
  - Shopify's placeholder option leaks into its storefront API: a feedback thread since 2023 reports
    `?Title=Default+Title` appearing in product URLs.
  - The implicit unit is this repository's version of it, and **it must not appear in a public
    response as an option** (exit criterion 3).
- **Resolving the variant.**
  - Shopify resolves server-side (`variantBySelectedOptions`, null when nothing matches), with
    `encodedVariantAvailability` for greying out sold-out combinations.
  - Its `selectedOrFirstAvailableVariant` silently substitutes another variant for the shopper's
    choice, which is the behaviour to avoid.
  - Saleor and Medusa leave resolution to the client, and Magento's GraphQL returns `variant: null`
    unless exactly one matches.
- **Retiring a variant.**
  - Shopify and Saleor hard-delete, with order-line snapshots.
  - Medusa soft-deletes, which lets a SKU be reused.
  - Saleor's #19790 (2026-09-15) proposes a per-variant availability flag, because hiding a variant
    today means losing its prices.
  - Here `OrderLine.productUnitId` is `Restrict` and M38 AC6 already refuses deleting a unit an
    order references, so **retire, never delete** is the only option consistent with the model.
- **Limits.** Shopify allows 3 options and 2,048 variants (raised from 100 on 2025-10-15).
  commercetools allows 100 embedded variants, or 10,000 in its modular model. Magento's product page
  ships every variation as one JSON object, about 1 MB at 1,000 variations. Every platform bounds
  the combinatorics.

## What the Quark precedent shows

M38's breakdown records the precedent for units and per-quantity pricing (`fee_unit`), and that is
what the model follows. The precedent has no operator surface for variants to copy, and nothing in it
changes the decisions below.

---

## Decisions (recommendations, for approval)

**D79.1 — A product varies along a subset of its type's axes, fixed by its first variant.** The type
declares the axes it offers (`variantOption: true` on a SELECT). A product with no variant uses none.
Its first variant fixes which of them it uses, and every later variant must use exactly that set.
This answers Saleor #5701 (a hat on a clothing type varies by colour only) without a second table,
and it keeps `validateOptionValues`' guarantee over the product's own set. Changing a product's axis
set after its first variant is refused (422); an operator retires the variants and starts again.
Alternative rejected: every product on every type axis, which is Saleor's criticised behaviour.

**D79.2 — The first variant promotes the implicit unit; it is not deleted.** The implicit unit
carries history: ledger movements, holds, order lines, a waitlist. The first variant created is that
unit, given its option values, a code and a position, and it keeps every row that points at it. Later
variants are new units. Shopify removes its standalone variant instead; that works there because a
Shopify standalone variant has no history an order can point at, and ours does.

**D79.3 — A cart holds one line per variant, not per product.** Drop
`@@unique([cartId, productEntryId])` and keep `cart_lines_one_line_per_unit`. This is the behaviour
change M38 deferred, taken now because a basket holding a size-M and a size-L shirt is the point of
the feature. A product without variants still has one unit, so its cart behaves as before.

**D79.4 — The combination and the code are unique in the database.**

- **The combination:** an `option_signature` column (`optionSignature`: sorted keys, normalised
  values) with a partial unique index on `(translation_group_id, option_signature) WHERE retired_at
IS NULL`.
- **The code:** a partial unique index on `(organization_id, code) WHERE code IS NOT NULL AND
retired_at IS NULL`.
- **Existing data:** the migration stops if existing codes collide, as #1294's does.
- **Why the database:** an application check alone is Medusa's and Magento's position, and a race
  gets past it.

**D79.5 — Retire, never delete.**

- `retired_at` on the unit: a retired variant leaves the storefront, cannot be added, and a cart
  holding it is refused at checkout with `cart.variant_retired`.
- Every order that sold it reads unchanged.
- A unit no row references may be deleted outright.
- The combination and the code are free again for a new variant: both indexes are partial on
  `retired_at IS NULL`, as Medusa's are.

**D79.6 — Resolution is by id; the product read lists the variants.** The product read carries
`options` (each axis, and each value with its label and whether any live variant is available) and
`variants` (id, code, option values, price, availability). A storefront resolves the choice from that
list, as Saleor's and Medusa's do, and the cart takes the unit's id. The server never substitutes
another variant for the one asked: that is `selectedOrFirstAvailableVariant`'s surprise. A
server-side resolver is IDEA-79.3, if a storefront needs one.

**D79.7 — Bounds.** Three axes per product and one hundred live variants per product. The admin list
stays unpaginated, the reason already recorded (one product's units, read whole), and a product read
stays small. Both limits are constants, raised by a later decision, not configuration.

**D79.8 — An axis is not a facet (yet).** A variant's option values live on its unit, not on the
product document that #1286's facets read, so a field that is both would count nothing. T79.1
refuses the combination. Counting variant options in the catalogue is IDEA-79.1.

> **Superseded 2026-10-07 by IDEA-79.1 (#1346).** A field may be both. The catalogue reads a
> variant option where a product sold by variant keeps it: `attribute=size:m` matches a product when
> ONE variant on sale and in stock has every chosen option, and a product without variants on its
> own document. The counts are of the same rows.

---

## Task dependency order

```
T79.1 axes ──► T79.2 identity ──► T79.3 admin variants ──► T79.4 stock per variant
                                          │                        │
                                          └──────► T79.5 purchase path by variant ◄┘
                                                          │
                                                          ▼
                                     T79.6 storefront read ──► T79.8 docs and overview
                                     T79.7 import/export (after T79.3)
```

## Effort roll-up

| Task  | Effort |
| ----- | ------ |
| T79.1 | S      |
| T79.2 | M      |
| T79.3 | L      |
| T79.4 | M      |
| T79.5 | L      |
| T79.6 | L      |
| T79.7 | M      |
| T79.8 | S      |

---

### T79.1 — A product type declares its variant axes `effort:S` · deps: none

**Goal / why:** `variantOption: true` on a choice field is M38's axis declaration, and today it is
dropped when the field is saved. Nothing can vary until it is stored.

**Personas:** 📊 Product · 🌐 API · 🧪 QA

**Current state:** `validateFieldConfig`'s SELECT branch returns `{ options, facet? }` only
(`config-validation.ts`). `ContentFieldConfig.variantOption` exists (`field.types.ts`) and
`optionFieldsOf` reads it (`services/inventory/options.ts`), with no caller.

**Target state:** the validator carries `variantOption: true` on a SELECT at the top level. It
refuses the flag on a MULTISELECT, inside a GROUP, when it is not a boolean, and together with
`facet` (D79.8). The field metadata reports it.

**Affected files (likely):** `src/services/content/config-validation.ts`,
`src/models/content/field.types.ts`, `src/modules/content/messages/{en,fa}/content.ts`,
`src/services/fields/metadata.ts`.

**Sub-tasks:**

- [ ] Carry and refuse the flag in the SELECT branch, beside `facetFlag`.
- [ ] Refuse `variantOption` with `facet` on one field (D79.8).
- [ ] Three message keys, en and fa.

**Acceptance Criteria (AC):**

1. Given `POST /admin/content-fields` with a SELECT and `config.variantOption: true`, then the row
   stores it and `GET` returns it.
2. Given the flag on a MULTISELECT, inside a GROUP's sub-field, or as `"yes"`, then 422 naming
   `config.variantOption` at its path, and no row.
3. Given `variantOption: true` and `facet: true` on one field, then 422 naming `config.facet`.
4. Given `variantOption: false`, then nothing is stored for it.

**Definition of Done (DoD):**

- [ ] ACs by endpoint tests in `test/endpoint/admin/content-fields.test.ts`, and the validator's unit case
- [ ] Sabotage: dropping the carry fails AC1
- [ ] Green gate; no AI trace

**Test notes:** mirror #1286's S12 and its validator unit case.

**Risks / edge cases:** an instance holding a stored `variantOption` from a hand-edited row keeps it;
nothing reads it until T79.3.

### T79.2 — A variant's identity: its combination, its code, its retirement `effort:M` · deps: T79.1

**Goal / why:** Two variants of one product must not hold the same combination, and two live
variants must not share a code. Both are refused in the database (D79.4), and a variant is retired,
never deleted (D79.5).

**Personas:** 🗄️ Data · 🔒 Security · 🧪 QA

**Current state:** `ProductUnit` has `optionValues Json` and `code String?` with no unique index,
and no retirement column. `optionSignature` exists with no caller.

**Target state:** `option_signature text NOT NULL DEFAULT ''` and `retired_at timestamptz`, with two
partial unique indexes: `(translation_group_id, option_signature) WHERE retired_at IS NULL` and
`(organization_id, code) WHERE code IS NOT NULL AND retired_at IS NULL`. The migration stops, with a
message, if live codes collide.

**Affected files (likely):** `prisma/schema.prisma`, `prisma/migrations/<new>/migration.sql`,
`src/services/inventory/options.ts`, the new-model registries this repository requires for a column
change (`scoped-tables.ts` unchanged: the table is already scoped).

**Sub-tasks:**

- [ ] The migration, with the collision pre-check.
- [ ] `optionSignature` normalised (trimmed, NFC, case kept as declared by the option list).
- [ ] A retired unit is excluded from every storefront read, `listUnitsForAdmin` shows it marked.

**Acceptance Criteria (AC):**

1. Given two concurrent creates of the same combination for one product, then exactly one row
   exists and the other is a unique violation.
2. Given a retired variant, then a new variant with its combination and its code is accepted.
3. Given two live units with one code in one organisation, then the second is refused; in two
   organisations, both are accepted.
4. Given colliding live codes before the migration, then the migration stops naming the rule, and
   the template rebuilt from it proves the index (the lane contract's migration rule).
5. The implicit unit's signature is `''`, so a product has at most one live unit with no options.

**Definition of Done (DoD):**

- [ ] ACs by integration tests against a template rebuilt from the migration
- [ ] Sabotage per index, with the template dropped (lane contract)
- [ ] Green gate; 🔒 lens applied; no AI trace

**Test notes:** AC1 with two transactions, not two sequential calls.

**Risks / edge cases:** codes on implicit units copy `data.reference`, which `EntryFieldClaim` already
keeps unique per instance, so no existing data should collide; the pre-check is for the instance
that proves otherwise.

### T79.3 — An operator creates, edits, orders and retires a product's variants `effort:L` · deps: T79.2

**Goal / why:** The operator surface M38 closed without.

**Personas:** 📊 Product · 🌐 API · 🔒 Security · 🛠️ Admin experience · 💰 Finance

**Current state:** `GET /admin/inventory/products/{entryId}/units` lists and materialises;
`PATCH /admin/inventory/units/{id}/thresholds` sets thresholds. Nothing else writes a unit. The
admin price API has no unit.

**Target state:**

| Route                                            | Permission         | Does                                                                                                                                |
| ------------------------------------------------ | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| `POST /admin/inventory/products/{entryId}/units` | `inventory.config` | creates a variant: `optionValues`, `code`, `position?`, `tracksQuantity?`, dimensions; the first promotes the implicit unit (D79.2) |
| `PATCH /admin/inventory/units/{id}`              | `inventory.config` | code, position, `tracksQuantity`, dimensions, sale window; option values only while no line references it                           |
| `POST /admin/inventory/units/{id}/retire`        | `inventory.config` | retires (D79.5), with a reason; audited                                                                                             |
| `PUT /admin/entries/{id}/prices`                 | (existing)         | gains `productUnitId?`: the override for one of the product's units                                                                 |

**Affected files (likely):** `src/routes/admin/inventory.routes.ts`,
`src/controllers/admin/admin-product-unit.controller.ts`, `src/services/inventory/unit-admin.service.ts`,
`src/services/catalog/entry-price-admin.service.ts`, `src/models/inventory/inventory.schemas.ts`,
`scripts/endpoint-inventory/bundle-map.ts`, `test/contract/boot-cost.test.ts`.

**Sub-tasks:**

- [ ] Create, with `validateOptionValues` over the product's axis set (D79.1) and the bounds (D79.7).
- [ ] Promotion of the implicit unit on the first create, in one transaction.
- [ ] Edit, retire, and the price override by unit.
- [ ] Audit actions for each; named controllers; a QA bundle and its issue.

**Acceptance Criteria (AC):**

1. Given a product with no variant and a type with `size` and `colour` axes, when an operator creates
   `{size: M, colour: black}`, then the implicit unit is that variant: same id, its history kept.
2. Given a product whose first variant used `size` only, when a variant names `colour` too, then 422:
   the product's axis set is fixed (D79.1).
3. Given a value outside the axis's option list, a missing axis, or an undeclared key, then 422 naming
   each, with the field engine's own messages.
4. Given the 101st live variant, or a fourth axis, then 422 (D79.7).
5. Given a unit a cart or order line references, when its option values change, then 409; its code
   and position may change.
6. Given a retire, then the unit is gone from every storefront read, `listUnitsForAdmin` marks it, and
   an audit row names the reason.
7. Given `PUT /admin/entries/{id}/prices` with another product's `productUnitId`, then 404; with its
   own, the override is written and the product's own row is untouched.
8. 🔒 Given an operator of another organisation, then 404 on every route and nothing is written.

**Definition of Done (DoD):**

- [ ] ACs by endpoint tests; the tenancy case per route
- [ ] Sabotage per rule
- [ ] Bundle, scenarios, boot-cost pins, `api-versioning.md` rows
- [ ] Green gate; no AI trace

**Test notes:** AC1 asserts the ledger, holds and waitlist rows still point at the same id.

**Risks / edge cases:** promotion racing a cart add of the same product; one transaction, and the
cart's mint finds the promoted unit because its signature is no longer `''` only after commit.

### T79.4 — Stock is kept per variant, and an operator can set it `effort:M` · deps: T79.3

**Goal / why:** A size's stock is its own, and an operator sets it without a CSV.

**Personas:** 📊 Product · 🗄️ Data · 🛠️ Admin experience

**Current state:** the only operator stock write is the stock-movements import.
`mirrorEntryAvailability` writes an edited product `availability` to every unit of its group.
`tracksQuantity` has no writer (T79.3 adds it).

**Target state:** `POST /admin/inventory/units/{id}/movements` records an adjustment through
`recordMovement`, the single write point, with a declared reason. `mirrorEntryAvailability` writes
only when the product has no variants. With variants, the product's `availability` is the best of
its live units, the projection that `projectToSisters` already computes. A new variant starts with no
stock unless created with an opening quantity.

**Affected files (likely):** `src/routes/admin/inventory.routes.ts`, `src/services/inventory/ledger.ts`
(no second write point), `src/repositories/content/entry.repository.ts`,
`src/repositories/cart/reservation.repository.ts` (`projectToSisters`).

**Sub-tasks:**

- [ ] The adjustment route, through `recordMovement`, audited by the movement itself.
- [ ] `mirrorEntryAvailability` narrowed; the projection from units.

**Acceptance Criteria (AC):**

1. Given an adjustment of +5 on size M, then its quantity is 5 and size L's is unchanged.
2. Given a product with variants, when its `availability` is edited in the content editor, then no
   unit changes, and the product reads the best of its units.
3. Given a product without variants, then editing `availability` behaves as today.
4. `inventory-single-write-point.test.ts` still holds: the route writes through `recordMovement`.
5. Given the low-stock alert, then it counts per variant.

**Definition of Done (DoD):**

- [ ] ACs by endpoint and integration tests
- [ ] Sabotage: the mirror left unnarrowed fails AC2
- [ ] Green gate; no AI trace

**Test notes:** AC3 is the no-variant regression; it runs against the golden-master fixture.

**Risks / edge cases:** an adjustment below zero on a tracked unit; the ledger's own rule decides,
and the route surfaces its 422.

### T79.5 — The purchase path acts on the variant the line names `effort:L` · deps: T79.3, T79.4

**Goal / why:** Holding size M must not hold size L. Every step from cart to claim acts on a unit
id, not on a product id resolved to the implicit unit.

**Personas:** 💰 Finance · 🔒 Security · 🧪 QA · 🌐 API

**Current state:**

- `POST /cart/lines` takes `{ productId }` and mints or reads the implicit unit.
- `reserveProduct`, `releaseProduct`, `markProductSold`, `restockSoldProduct`, `reserveManyAtomic`,
  `holdCartForCheckout`, `reserveManyForOrder` and `releaseOrderReservation(s)` all take entry ids.
- Status updates filter by entry.
- Checkout's maps are keyed by entry.
- The price resolver is never given a unit.

**Target state:**

- `POST /cart/lines` takes `productUnitId?`. It is required when the product has live variants
  (422 `cart.variant_required`) and refused when it names another product's unit (404).
- The cart unique moves to the unit (D79.3).
- Every reservation function takes the unit.
- Checkout and the order effects key by line.
- The resolver is given each line's unit.
- A retired variant in a cart is refused at checkout (`cart.variant_retired`).

**Affected files (likely):** `src/models/cart/cart.schemas.ts`, `src/repositories/cart/cart.repository.ts`,
`src/repositories/cart/reservation.repository.ts`, `src/services/checkout/checkout.service.ts`,
`src/services/order/workflow/effects.ts`, `src/services/order/order-desk.service.ts`,
`src/services/catalog/price-resolver.ts` callers, `prisma/` (the cart unique), the claim effects.

**Sub-tasks:**

- [ ] Cart add by unit; the migration dropping the product-level cart unique.
- [ ] The reservation API by unit, with the implicit unit as the no-variant path.
- [ ] Checkout, order effects, order desk and claims by line.
- [ ] Price resolution per line unit; the card and cart show the variant's price.

**Acceptance Criteria (AC):**

1. Given sizes M and L of one product, when both are added, then the cart has two lines, and
   checkout holds both.
2. Given a hold on M, then L stays available; given M sold, then L stays in stock; given the sale
   cancelled, then M alone is restocked.
3. Given a product with variants and no `productUnitId`, then 422 `cart.variant_required`; given
   another product's unit, then 404.
4. Given M's override of 900 and the product's 1000, then M's line charges 900 and L's 1000, through
   the same resolver layering (list, group, campaign).
5. Given a variant retired while in a cart, then checkout refuses the cart naming the line.
6. Given a product without variants, then every existing cart, checkout and order test passes
   unmodified, and the one-of-one golden master is byte-identical.
7. 🔒 Given a unit of an unpublished product or of another storefront, then the add is refused as the
   product would be.

**Definition of Done (DoD):**

- [ ] ACs by endpoint and integration tests, the second-variant control in each
- [ ] Sabotage per step (a hold by entry, a sale by entry, a restock by entry)
- [ ] Green gate; 💰 and 🔒 lenses; no AI trace

**Test notes:** exit criterion 2 is this task's test matrix: one row per step, with the untouched
sibling asserted.

**Risks / edge cases:** carts created before the migration hold one line per product and remain
valid; a race between two adds of the same variant is the unit-level unique's to refuse, as today.

### T79.6 — The storefront reads a product's options and variants `effort:L` · deps: T79.5

**Goal / why:** A shopper can only choose what the product read offers (D79.6).

**Personas:** 🌐 API · 📊 Product · 🌍 i18n · 🔎 SEO

**Current state:** no public response carries a unit. A card's price is the product's. JSON-LD emits
one `Offer` per product with `data.reference` as the SKU.

**Target state:**

- `GET /catalog/products/{slug}` and `/content/product/{slug}` gain `options` and `variants`, for a
  product with live variants only.
  - `options`: `[{ key, label, values: [{ value, label, available }] }]`, labels in the reader's
    language.
  - `variants`: `[{ id, code, options, price, availability }]`.
- A card gains `priceRange: { min, max }` when its variants differ (Q79.1).
- JSON-LD becomes a `ProductGroup` with `hasVariant` and `variesBy`.
- A product without variants reads exactly as today.

**Affected files (likely):** `src/services/catalog/catalog-read.service.ts`,
`src/models/catalog/catalog-public.schemas.ts`, `src/services/content/content-read.service.ts`,
`src/services/content/seo/entry-jsonld.ts`, `test/fixtures/one-of-one-golden-master.json` (unchanged).

**Sub-tasks:**

- [ ] The read, one batched query for a page of products (no per-product lookup).
- [ ] Per-variant price through the resolver, with the reader's group and currency.
- [ ] `ProductGroup` JSON-LD; the structured-data test.

**Acceptance Criteria (AC):**

1. Given three live variants and one retired, then `variants` has three and the retired one appears
   nowhere in the body.
2. Given size M sold out and L in stock, then `options` marks M unavailable and L available.
3. Given a `fa` reader, then axis and value labels are Persian and the values unchanged.
4. Given a product without variants, then the one-of-one golden master passes without re-capture.
5. Given a page of 24 products, then the query count is the same with and without variants
   (`content-read-budget.test.ts`).
6. Given variants, then JSON-LD validates as a `ProductGroup` whose `hasVariant` offers carry each
   code and price.

**Definition of Done (DoD):**

- [ ] ACs by endpoint and contract tests
- [ ] Sabotage: a retired variant served fails AC1
- [ ] `api-versioning.md` rows (additive), scenarios
- [ ] Green gate; no AI trace

**Test notes:** AC5 is the one that catches an N+1.

**Risks / edge cases:** a variant's price differs by customer group; the read resolves per reader,
and the card range is computed the same way.

### T79.7 — Variants import and export `effort:M` · deps: T79.3

**Goal / why:** A shop with hundreds of sizes loads them from a file, as it loads prices and stock.

**Personas:** 🗄️ Data · 🛠️ Admin experience · 🔒 Security

**Current state:** the entries import and export carry no unit. Prices and stock movements name a
unit by code, and the unit must already exist.

**Target state:** a `catalog.units` export and import: product reference, code, one column per axis,
`tracksQuantity`, position, and a retired flag on export. A re-import of an unmodified export changes
nothing. Matching is by code within the product (#1292's rule).

**Affected files (likely):** `src/services/import/definitions/units.import.ts`,
`src/services/export/definitions/units.export.ts`, the transfer registries.

**Sub-tasks:**

- [ ] Export, with axis columns derived from the product type.
- [ ] Import through the same service as T79.3, so every rule applies once.

**Acceptance Criteria (AC):**

1. Given an export re-imported unmodified, then zero writes (the M42 round-trip rule).
2. Given a row naming another organisation's product, then `out_of_scope`, refused.
3. Given a duplicate combination in one file, then the second row is refused, naming both.

**Definition of Done (DoD):**

- [ ] ACs by integration tests through the real engines
- [ ] Green gate; no AI trace

**Test notes:** follow `import-prices.test.ts`' shape.

**Risks / edge cases:** axis columns change when the type's axes change; the import refuses a column
the type no longer declares.

### T79.8 — The overview, the docs and the scenarios say what is true `effort:S` · deps: T79.6, T79.7

**Goal / why:** §7.1 has said "no path creates a second unit (#1281)" since M69; it becomes the
feature's description.

**Personas:** 📊 Product · 📚 DX

**Current state:** `docs/QUARKINO-CORE-PRODUCT-OVERVIEW.md` §7.1 and the table at line 145 say
variants cannot be made.

**Target state:** the overview, `docs/modules.md` (generated), the admin and storefront scenarios,
and `api-versioning.md` describe variants as built, with the bounds and the retirement rule.

**Affected files (likely):** `docs/QUARKINO-CORE-PRODUCT-OVERVIEW.md`, `docs/endpoints/scenarios/**`,
`docs/api-versioning.md`.

**Sub-tasks:**

- [ ] The overview's claims, each pointing at its test.

**Acceptance Criteria (AC):**

1. Every claim §7.1 makes about variants names the test that holds it, and each test exists.

**Definition of Done (DoD):**

- [ ] `gen:*:check` green; no AI trace

**Test notes:** the overview's markers (#1282) keep its claims honest.

**Risks / edge cases:** none beyond the claims drifting, which the markers catch.

---

## Candidate ideas (pending owner approval — NOT in scope yet)

- IDEA-79.1: Variant options as catalogue facets — count a variant axis's values across live units, so "size M in stock" is a filter; D79.8 refuses the combination until this exists · after M79 · M · **built 2026-10-07 (#1346)**: `test/endpoint/public/product-variants.test.ts` F1–F5
- IDEA-79.2: A variant's own images — a gallery per unit, the criticism Shopify's one-image-per-variant limit draws · after M79 · M · **built 2026-10-14 (#1347), per option value as approved**: `GET`, `PUT /admin/inventory/products/{entryId}/option-images`, `options[].values[].images` on the product read and `image` in each JSON-LD variant; `test/endpoint/admin/product-option-images.test.ts`, `test/endpoint/public/product-variants.test.ts` V8–V10
- IDEA-79.3: A server-side variant resolver — `GET /catalog/products/{slug}/variant?option=size:M`, null when nothing matches and never a substitute, for a storefront that cannot resolve from the list · after M79 · S · **built 2026-10-07 (#1348)**: `GET /catalog/products/{slug}/variant`; `test/endpoint/public/product-variants.test.ts` R1–R6
- IDEA-79.4: The order desk adds a product sold by variant — the desk's add-line takes a `productUnitId`, as the cart does since T79.5; until then such a product answers 409 `inventory.variant_required` on the desk, and is sold through the storefront · after M79 · S · **built 2026-10-07 (#1350)**: the desk's create and add-line, the placed-order add-line and the piece lookup take or list `productUnitId`; `test/endpoint/admin/order-desk-variants.test.ts`

## Risks & open questions

- **Q79.1 — what a card shows for a product whose variants differ in price. Decided (2026-10-06):
  a `priceRange`** (the lowest and the highest live variant's price, resolved for the reader),
  beside the existing `price`, which stays the product's own. The alternative, the lowest price
  only as "from", loses the range a storefront may want.
- **Q79.2 — D79.3 confirmed (2026-10-06):** the cart holds one line per variant. It is the one
  behaviour change a shop without variants cannot see, and M38 left it open on purpose.
- **Q79.3 — the bounds confirmed (D79.7, 2026-10-06):** three axes and one hundred live variants
  per product.
- **Q79.4 — where M79 runs. Decided (2026-10-06): now, on its own branch, after M73's squash**, so
  its two migrations (T79.2, T79.5) are written on the squashed baseline and need no rebase.
  The four answers are the document's own recommendations, taken on the owner's instruction to
  build #1281; any of them can be reversed before T79.5 and T79.6 without redoing the tasks before.
- **Risk — the purchase path is the widest change.** T79.5 touches every step that moves stock. The
  mitigation is the per-step matrix with a sibling variant asserted untouched, and the golden
  master for every product without variants.
- **Risk — the implicit unit's promotion (D79.2).** It is the one place history and a new variant
  meet. It runs in one transaction, with the ledger, holds and waitlist rows asserted by id.
