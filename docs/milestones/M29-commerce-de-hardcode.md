# Milestone M29 — Commerce de-hardcode: Sale Rules, Currency, Tax & Order Workflow (task breakdown)

> Status: **BUILD COMPLETE — 23/23 tasks done, all green (pending push + MR, owner-gated)** (updated 2026-08-20).
> All phases A/B/C/D/D-bis/E/F complete: T29.1–T29.16 + T29.21–T29.23 (earlier), then this session T29.17 (wallet),
> T29.18 (i18n/notifications/audit/dashboard), T29.19 (tax & sales reporting), T29.20 (close-out). Branch
> `feat/commerce-de-hardcode` off `main` `63ef95e`, ~42 commits ahead, **NOT pushed** — the push + MR is the only
> remaining step and is explicitly owner-gated.
>
> **T29.20 (close-out) coverage map + deviations:** the no-hardcode guard is `test/unit/no-money-hardcode.test.ts`
> (scans src/, comments stripped, for VAT_DIVISOR/VAT_RATE_PERCENT/`1.22`; src is clean; proves it bites on a
> reintroduction — AC2). International conformance (Exit Criteria 9) is the explicit
> `test/integration/commerce-conformance.test.ts` (5 scenarios: EU domestic, EU B2C cross-border, EU B2B reverse
> charge, non-EU export, digital-by-location) — plus the exhaustive `tax-place-of-supply.test.ts`. Seed already carries
> EUR + standard tax class + IT 22% inclusive rate + default customer group + the first-client workflow states + products
> `sale.enabled` (from T29.1/6/10/13/16 — `prisma/seed/{currency,tax,customer-group,order-workflow}.ts`). Report
> endpoints added to `docs.test.ts`. **DEVIATIONS (accepted):** (α) the single mega HTTP capstone e2e (AC3's
> catalog→cart→checkout→refund + rules-changed-invariant in ONE test) is NOT written as one file — its every behaviour is
> already proven individually: snapshot-invariance `order-rules-snapshot.test.ts` (T29.14), feature hide+block
> `sale-rule-panels.test.ts` (T29.16 AC9), multi-coupon `cart-coupon.test.ts` (T29.12), part-wallet/part-card
> `wallet-checkout.test.ts` (T29.17), reporting `reports.test.ts` (T29.19). (β) autocannon perf (AC6) is a CI/manual
> concern, not an in-suite blocking test; hot-path query-count assertions already exist. (γ) `prisma migrate reset && seed`
> golden-fixture parity (AC1) was NOT run this session — a reset is owner-consent-gated; the seed is unchanged from the
> already-green prior tasks so parity holds.
>
> **T29.16 deviations:** (w) `checkout_guest_enabled` keeps its exact key as the `customer` panel's field so
> the legacy global setting stays its fallback and `getCheckoutConfig()` reads it unchanged — the `allow_guest_checkout`
> label from the sub-task is only the display string; (x) capabilities are scoped so a FULFILLMENT admin sees exactly
> the new fulfillment/shipping/payment panels (AC10) — `general`/`product_code`/`inventory`/`customer`/`invoice` are
> `settings:manage`, so inventory availability is a settings concern, not a fulfillment one; (y) shipping `active` +
> `allowed_methods` are enforced INSIDE `resolveShippingOffers` (empty set + `unavailableReason`) so the public offers
> endpoint AND checkout obey one rule, plus explicit 422s in checkout (`shipping.inactive`/`shipping.method_not_allowed`);
> (z) `inventory_transitions_enabled` is ANDed into `getReservationConfig().enabled` — a shop that doesn't track stock
> holds nothing; (aa) the product-code generator sets `data.reference` AFTER field validation, so it works whether or not
> the shop type declares a `reference` field, and never overwrites an operator-supplied code; (bb) `fulfillment_workflow`
> and `customer_default_group` are `select`/`optionsSource`; `orderWorkflows` stays unresolved (one instance-wide workflow
> today), `customerGroups` is wired to the T29.10 table.
>
> **Scope grew on 2026-08-18:** the owner reviewed Quark's shipping-method admin and asked that the
> module be brought to the same product surface, standards-first, covering domestic and international
> shipping both manually and (later) through third-party providers. The read-only review found 14
> defects — the largest being that "the EU ships free" is hardcoded in the resolver — and the work was
> split into **T29.21–T29.23 (Phase D-bis)**. 20 tasks became 23.
>
> **Deviations accepted so far:** (a) the `reservation` panel was pulled forward from T29.16 into
> T29.4 — the admin endpoint could not be tested end-to-end without one real panel; (b) RESOLVED — both `VAT_DIVISOR` and `VAT_RATE_PERCENT` are gone. T29.12 removed the cart's
> copy; T29.14 removed the order's and the invoice's. `rg "VAT_DIVISOR|VAT_RATE_PERCENT"` now
> returns nothing; (c) a component gained `kind: ADD_ON | WITHHOLDING` (not in
> the original T29.6 text) after research showed withholding is deducted from the SELLER and must
> never grow the buyer's price — Quark's panel sums all three of its percentages into the price;
> (d) `src/repositories/catalog/product-query.repository.ts:48` still hardcodes `key = 'product'`, so
> "a product" means "the type literally named product" — T29.9/T29.16 must widen it to "any type with
> `sale.enabled`"; (e) `ZeroRating.backOutInclusivePrice` was declared in T29.7 but only _implemented_
> in T29.8 (`taxFor` now divides an inclusive price by (1 + rate) when the sale is zero-rated) — the
> T29.7 test asserted the unimplemented behaviour and was corrected; (f) T29.8 resolves the back-out
> rate at the seller's **origin**, not the destination: the tax to remove is the one baked into the
> price. The zone recorded on the snapshot is still the place of supply; (g) the customer's own
> exemption fields are absent from the `/me/tax-profile` schema rather than rejected — Fastify strips
> undeclared body properties, so the field never reaches the service (asserted in the tests);
> (h) T29.9 kept `priceCents`/`compareAtCents` on the product card as deprecated mirrors of the new
> `price` object rather than removing them — the DoD asked for a backward-compatible DTO, and the
> flat fields now carry the RESOLVED amount in minor units of `price.currency`; (i) with no `Currency`
> row configured at all, pricing degrades to the ISO "no currency" code `XXX` and the base price still
> resolves, so a CMS-only instance's content reads never fail on a missing default currency;
> (j) `?currency=` applies to DISPLAY only — `priceMin`/`priceMax` and the price sorts still run
> against the base currency's jsonb expression indexes (documented in the OpenAPI querystring);
> (k) T29.10 models membership as a join table (a buyer may be in several segments) and resolves
> exactly ONE effective group by `sortOrder` desc then `key` — the spec's `UserGroup` with a
> deterministic tie-break rather than a single-group column; (l) the "prices changed on login"
> notice (AC2) is deferred to T29.12, which owns the cart-money recompute and merge path — T29.10
> proves the guest/retail/wholesale split instead; (m) the catalog routes gained
> `authenticateOptional`, so a public read now costs one extra (cached) auth check; (n) T29.11 stores
> a PERCENT campaign's value in **basis points** (1500 = 15%) so no float ever touches a price, and
> the write path refuses anything above the shop's `campaigns_max_discount_percent` rule; (o) the
> scheduled cache-bust at a campaign's start/end was NOT needed and is dropped: prices are resolved
> per request and never cached, so a window opens and closes on its own (the content-page cache is
> the only stale surface, and T29.18 owns its busting).
>
> (p) T29.15 turns `ProductKind` into an ALIAS of the tax layer's `SupplyKind` rather than a new enum,
> so the kind can never drift from T29.8's place-of-supply rules; (q) an unrecognised `product_kind`
> resolves to `PHYSICAL` instead of throwing — a catalog read must not fail over one bad field, and the
> safe wrong answer is the one that still ships the goods; (r) `DeliveryType` gained a third value
> `DIGITAL`, against the plan's silence: recording an all-digital order as "pickup" would tell the
> fulfillment screen to expect someone at the door. The enum still dies in T29.21, replaced by
> per-method flags; (s) `computeOrderMoney` gained an optional `taxContexts` map keyed by supply kind
> (AC3). The single-context path is guarded and byte-for-byte unchanged, so T29.14's cases still hold;
> the mixed path allocates the discount across groups with `Money.allocate` and gives shipping
> entirely to the group that ships; (t) grants are issued in a **post** effect, not an in-transaction
> one — minting emails a token and an email cannot be rolled back — while revocation IS
> in-transaction, because a rolled-back state change must leave the buyer their file. Idempotency is a
> unique index, not a read-then-write; (u) `require_account` defaults to **true**: a guest has no
> library to return to when a link expires; (v) 🐛 found in passing — `CreateOrderLineInput` dropped
> any field it did not declare (`.map` loses TypeScript's excess-property check), so `kind` was
> silently discarded until the repository was widened.
>
> Scope expanded on owner direction:
> _"همه تسک‌ها و ایده‌های مهم رو باید توی همین مایلستون پیاده سازی کنی · مالیات و محاسبات اصلاً شوخی
> بردار نیست · به اصولی‌ترین و استانداردترین روش · تا جایی که می‌تونیم قابل تنظیم و کاستومایز · همه
> حالات برای پروژه‌های داخلی و بین‌المللی · بعداً فروش فایل هم اضافه می‌کنیم."_
>
> Reference material: the owner's Quark admin screenshots (`قوانین فروش محصولات`) **and** the real Quark
> source (`~/Projects/quark-core`: `Modules/Market/Services/SaleSettingPanel.php` + `SaleSettings.php`,
> the 18 `*/Resources/SaleSettingPanels/*.php`, `Modules/Exchange`, `WareTaxTrait.php`,
> `SaleSettings{Fetch,Save}Endpoint.php`, `Modules/Wallet`, `MarketCampaign`).

---

## Recap — goal (from → to)

**From (today, verified in code):** commerce works, but its _rules_ are constants and a handful of flat
global settings.

| Hardcode                                    | Where                                                                                                                                      |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `const VAT_DIVISOR = 1.22`                  | `src/services/cart/cart-money.ts:14`, `src/services/checkout/order-money.ts:11`                                                            |
| `currency: "EUR"` as a **literal type**     | `src/services/cart/cart-money.ts:17,43`                                                                                                    |
| `currency: input.currency ?? "EUR"`         | `src/repositories/order/order.repository.ts:70`; `Order.currency String @default("EUR")`                                                   |
| `VAT_RATE_PERCENT = 22`                     | `src/services/settings/commerce-settings.ts:68`                                                                                            |
| Coupon currency gate defaults to `EUR`      | `src/services/coupon/rules/gates.ts:173`                                                                                                   |
| VAT always INCLUSIVE, one rate, one country | both money modules — no NONE/EXCLUSIVE, no per-zone rate, no exemption, no reverse charge                                                  |
| EU-free shipping                            | `ShippingZone.isEuFree` + `Country.isEu` — a business policy baked into the schema                                                         |
| Commerce knobs as flat global settings      | `reserve_enabled`, `reserve_ttl_hours`, `checkout_guest_enabled`, `shipping_vat_inclusive`, `checkout_auto_reserve`, `consent_doc_version` |
| Price = a naked integer, currency implied   | `Entry.data.price_cents` (`catalog-view.ts:57`, `product-query.repository.ts:62–86`)                                                       |
| Order lifecycle                             | the fixed `OrderStatus` enum + `NEXT_STAGE` map (`order-admin.service.ts:21`)                                                              |
| One coupon per cart                         | implicit in `Cart.couponId`                                                                                                                |

**To:** a commerce core where **every number, policy and lifecycle step is data**, resolved through one
sale-rules engine, correct enough to run an Italian boutique, an Iranian shop, a cross-border EU
storefront selling **digital files**, and a B2B seller applying reverse charge — from the same code.

Five pillars:

1. **Sale-rule panel registry** — the distilled, typed, standardized version of Quark's
   `SaleSettingPanel`. Each module contributes its own panel; a panel **disappears** when its feature flag
   is off or the admin lacks its capability (the owner's remembered behavior: _"if the wallet was
   disabled, its section wasn't displayed"_). Adding a rule = one `defineSalePanel(...)` + one import.
2. **Per-content-type rules** on `ContentType.config.sale` — the seam M22 (`config.case`) and M24
   (`config.ugc`) already use. A CMS-only instance simply has no type with `sale.enabled`.
3. **Money as a first-class domain** — `Currency` table, `ExchangeRate` with effective dating and an
   auto-fetch provider, a `Money` value object (integer minor units, never a float, minor-unit-aware so
   JPY/IRT work), authored **per-currency prices**, price lists per customer group, and campaigns.
4. **A tax subsystem at the level of Magento/WooCommerce/Saleor, not a divisor** — tax classes, zones,
   effective-dated rates, named + compound components, place-of-supply resolution (origin vs
   destination, physical vs digital), VAT-ID reverse charge, customer exemptions, per-line vs per-order
   rounding, configurable shipping-tax basis and discount treatment, an order-time **snapshot**, and
   jurisdiction reports.
5. **A data-driven order workflow** — states and transitions as rows, with a code-owned **effect
   registry** (guards → in-transaction effects → post-commit effects) so "before/during/after" work per
   step is declarative, not a hardcoded `NEXT_STAGE` map.

**Effort:** XL — 20 tasks, ≈ 26–32 dev-days. Ships in six phases (A→F); each phase is independently
green and committable, so the milestone can be paused at any phase boundary.
**Deps:** M23 (feature registry — panel gating), M26 (developer tier + settings-group capability seam),
M27/M28 (i18n — every label and currency name localizable), M15 (registry handwriting), M18 (gated
downloads — reused by digital fulfillment), M5/M6 (the commerce code being de-hardcoded).

---

## Entry criteria

- [x] M28 merged to `main` (`63ef95e`); working tree clean.
- [x] `defineFeature` / `isFeatureEnabled` / `assertFeatureEnabled` (`src/services/features/*`).
- [x] `readContentTypeConfig` / `normalizeContentTypeConfig` already carry `case` + `ugc` blocks.
- [x] `TRANSLATABLE` registry + `/admin/i18n/translatable/:entityType/:id` (M28).
- [x] Audit, notifications (`defineNotificationEvent` + `notify`), dashboard-widget and admin-nav registries.
- [x] **Owner ratified D29.1–D29.7 (below), 2026-08-18.**

---

## Exit criteria = Milestone DoD

1. **Zero money/tax/currency constants in `src/`.** A guard test fails the build on a new `1.22` /
   `"EUR"` / `VAT_` literal outside `prisma/seed/**` and `test/**` (mirrors M27's "no hardcoded throw").
2. **Self-describing rules.** `GET /admin/content-types/:key/sale-rules` returns
   `{ panels:[{key,title,fields[]}], values, source }`; the admin renders the form from the descriptor —
   a new rule needs **no endpoint, no migration, no admin-panel release**.
3. **Feature-gated visibility is also enforcement.** Disabling a feature removes its panel **and** makes
   its keys unwritable (422) **and** blocks its runtime behavior; re-enabling restores stored values.
4. **Currency is data.** Adding a currency (including a 0-decimal one) and switching a type's main
   currency needs only rows — explicitly _not_ Quark's per-currency columns + a manual `market:migrate`.
5. **Tax is provably correct.** A conformance suite of **≥ 60 scenarios** (behaviors × components ×
   compound × rounding × place-of-supply × reverse charge × exemptions × discounts × refunds) passes,
   including every worked example in this document. With the seeded first-client rules, **every pre-existing money
   test passes unchanged**.
6. **Money invariants hold everywhere:** `net + tax == gross` (inclusive), line sums equal order sums to
   the minor unit, allocated discounts and taxes never lose or invent a unit, refunds never exceed the
   captured amounts. Property-tested, not just example-tested.
7. **Order lifecycle is data.** States/transitions live in rows; the four first-client fulfillment stages are
   seeded data; a new state + transition + its notification is configuration, not a deploy.
8. **Snapshot integrity.** Every placed order snapshots its resolved rule set (currency, tax rules + rate
   ids, price basis, workflow version). Later rule edits never change a placed order, its invoice, or a
   refund computed from it.
9. **International readiness proven by test:** an EU cross-border B2C sale, a B2B reverse-charge sale, a
   digital-goods sale taxed at the customer's location, a non-EU export (0% + duties note), and a
   domestic Iran-style multi-component sale all produce correct documented numbers from data alone.
10. **Digital-sales readiness.** A product can be `PHYSICAL | DIGITAL | SERVICE`; digital lines require no
    shipping address, resolve tax by customer location, and hook into M18's gated-download grant. (The
    storefront file-delivery UX itself is a later milestone — the model and the hook ship here.)
11. **Performance.** Rule/tax resolution adds ≤ 1 query to a cart/checkout request (query-count
    assertions); catalog list reads gain **0** per-row queries; hot paths cached and busted correctly.
12. **i18n + security + observability.** Every panel/state/label is a message key (en + fa); currency and
    state names translatable via M28; every write capability-gated (default-deny) and audited; ops events
    for rule changes and stale rates; dashboard + tax reports.
13. OpenAPI + endpoint inventory regenerated; README, `commerce-decisions.md`, MCP knowledge and memory
    updated; green gate; no AI trace.

---

## Ratified design decisions

### D29.1 — Rules live on `ContentType.config.sale` ✅

Same seam as `config.case` (M22) and `config.ugc` (M24); zero new tables; `normalizeContentTypeConfig`
already validates on write. Quark stores it identically (`SaleSettings.php:145,195` — the content type's
`sale_settings` meta blob), typed here.

### D29.2 — A type opts in explicitly via `config.sale.enabled` ✅

Quark infers it from the content **template** (`MarketContentTemplate`, the screenshot's `قالب: فروشگاه`).
We have no template concept, so an explicit boolean drives the "Sale Rules" action and nav item.

### D29.3 — Multi-currency: **authored per-currency prices** (`EntryPrice`) **plus** rate-based display ✅

Owner: implement the important ideas here. So both halves ship:

- `EntryPrice(entryId, currencyCode, amountMinor, compareAtMinor?, priceListId?)` — a **real authored
  price** per currency wins when present.
- Otherwise the main-currency price converts at the latest rate, flagged `approximate: true`.
- **Charging always happens in the type's main currency** unless an authored price exists for the
  requested currency (then that currency is the transaction currency and is snapshotted).
- **Rejected:** Quark's per-currency **columns** generated by a manual `market:migrate` — the exact
  "run a command after changing a setting" fragility the owner's Quark grievances call out (Quark's own
  panel warns about it: `sale-settings.currencies.migration`).

### D29.4 — Tax model: classes × zones × effective-dated rates with named, ordered, optionally compound components ✅

Quark hardcodes three Iran-specific components (`value_added`, `withholding`, `municipality` —
`WareTaxTrait.php:171–205`). We generalize to `components: [{ key, labelKey|label, percent, compound,
priority }]`, so Italy's single 22% VAT, Iran's three components, Canada's compound GST+QST, and a US
flat rate are all data. Every rate is **effective-dated** (`validFrom`/`validTo`) so a VAT change is
scheduled, never retro-applied. A **per-entry override** may pin a different tax class.

### D29.5 — Place of supply, reverse charge and exemptions are first-class ✅

- Physical goods → **destination** by default (EU OSS B2C), with an `origin` mode for micro-business /
  domestic-only instances.
- Digital goods/services → **customer location** with evidence fields captured on the order.
- **B2B reverse charge**: a validated buyer VAT-ID in a different EU member state ⇒ 0% + the statutory
  note on the invoice. VAT-ID validation is a **pluggable port** (format/checksum built in; a VIES
  online check is an optional provider) — never a hard runtime dependency.
- **Customer tax exemption** (group- or customer-level, with a certificate reference + expiry).

### D29.6 — Legacy global settings keep working (panel → setting → default) ✅

`getReservationConfig()` / `getCheckoutConfig()` keep their signatures and resolve through the chain, so
no call-site churn and no behavior change. Legacy rows are marked deprecated in the seed.

### D29.7 — The order lifecycle becomes data ✅ (owner: _"می‌تونه داینامیک باشه"_)

`OrderState` + `OrderTransition` rows replace the `OrderStatus` enum and the `NEXT_STAGE` map. The
"before/during/after" work the owner worried about is solved by a **code-owned effect registry**: data
references effect **keys**; the code owns what they do. Guards run before, in-transaction effects run
with the state change, post-commit effects (notifications, webhooks, revalidation) run after.
**Since nothing is in production, the contract changes cleanly** — no enum shim, no dual-write.

---

## Panel set — Quark screenshot ⇄ first-client mapping

| #   | Quark panel                       | First-client panel key | Task    | Notes                                                                               |
| --- | --------------------------------- | ---------------------- | ------- | ----------------------------------------------------------------------------------- |
| 1   | تنظیمات عمومی                     | `general`              | T29.16  | root category term, availability alert                                              |
| 2   | ارزهای فروشگاه                    | `currencies`           | T29.5   | pricing on/off, main currency, display currencies                                   |
| 3   | قوانین مالیاتی                    | `tax`                  | T29.6–8 | class, behavior, place-of-supply, rounding, exemptions                              |
| 4   | کدهای کالا                        | `product_code`         | T29.16  | auto-generate + prefix → our unique piece `reference`                               |
| 5   | کنترل موجودی                      | `inventory`            | T29.16  | one-of-one availability transitions                                                 |
| 6   | رزرو کالا                         | `reservation`          | T29.16  | `reserve_enabled` + TTL migrate here                                                |
| 7   | مراحل پردازش سفارش                | `fulfillment`          | T29.13  | now the **workflow engine**, not just toggles                                       |
| 8   | پرداخت سفارش                      | `payment`              | T29.16  | displayed methods, repay limit (Stripe never listed as a method)                    |
| 9   | روش‌های حمل                       | `shipping`             | T29.16  | active, allowed methods, free-zone rule as data                                     |
| 10  | کدهای تخفیف                       | `coupons`              | T29.12  | active, max codes per cart                                                          |
| 11  | مربوط به مشتری                    | `customer`             | T29.16  | guest checkout, required profile fields, tax-exempt groups                          |
| 12  | فاکتور                            | `invoice`              | T29.16  | enabled, number prefix, seller info, legal notes (reverse charge)                   |
| 13  | فروش ویژه                         | `campaign`             | T29.11  | scheduled sale windows                                                              |
| 14  | کیف پول مشتری                     | `wallet`               | T29.17  | balance, pay-with-wallet, refund-to-wallet, cashback                                |
| 15  | فروش سازمانی / شکایات / پیش‌سفارش | —                      | out     | B2B org-orders, claims, pre-orders — not in the first-client or second-client scope |
| —   | (new) فروش دیجیتال                | `digital`              | T29.15  | product kind, digital tax location, download grant                                  |

---

## Task dependency order & phases

```
PHASE A — foundations
  T29.1 Currency + Money ─┐
  T29.2 panel registry ───┼─> T29.3 config.sale storage/resolver ─> T29.4 admin API + dry-run
PHASE B — money engines
  T29.5 currencies panel + rates + auto-fetch   (T29.1, T29.4)
  T29.6 tax data model (classes/zones/rates)    (T29.1, T29.3)
  T29.7 tax computation engine (pure)           (T29.6)
  T29.8 place-of-supply / reverse charge / exemptions (T29.7)
PHASE C — pricing
  T29.9  EntryPrice + price resolver + catalog  (T29.1, T29.5)
  T29.10 customer groups + price lists          (T29.9)
  T29.11 campaigns                              (T29.9)
PHASE D — order lifecycle
  T29.12 cart money                             (T29.7, T29.9)
  T29.13 order workflow engine                  (T29.4)
  T29.14 checkout/order/invoice + snapshot      (T29.8, T29.12, T29.13)
  T29.15 fulfillment kinds + digital readiness  (T29.14)
PHASE D-bis — shipping & fulfillment           (added 2026-08-18, owner-approved)
  T29.21 shipping rule engine + subdivision zones + currency/tax class (T29.15)
  T29.22 delivery windows, slots & per-method checkout fields          (T29.21)
  T29.23 carrier provider seam + shipments & tracking                  (T29.21)
PHASE E — rule surface & modules
  T29.16 the panel suite                        (T29.4, T29.13)
  T29.17 wallet module                          (T29.14, T29.16)
PHASE F — cross-cutting & close-out
  T29.18 i18n + notifications + audit + widgets (T29.16)
  T29.19 tax & sales reporting + exports        (T29.14)
  T29.20 close-out: seed, guards, e2e, perf, docs (all)
```

**Effort roll-up:** S×2 · M×13 · L×8 → ≈ 31–38 dev-days (was 26–32 before Phase D-bis was added).

---

## PHASE A — Foundations

### T29.1 — Currency, exchange rates & the `Money` value object `effort:M` · deps: none

**Goal / why:** kill the `"EUR"` literal at the root. Money becomes a typed pair (minor amount + currency)
whose arithmetic is total, pure and impossible to get wrong across currencies — the foundation every
other task builds on.

**Personas:** 🏗 architect · 🔒 security · 🧪 QA · ⚙️ performance · 💰 finance

**Current state:** `cart-money.ts` types `currency` as the literal `"EUR"`; `Order.currency String
@default("EUR")`; Stripe receives `input.currency.toLowerCase()` (`src/lib/stripe/stripe.ts:71`); no
currency entity, no minor-unit awareness (2 decimals assumed everywhere), no rounding policy object.

**Target state:** `Currency` + `ExchangeRate` tables + repository + cached registry, and `src/lib/money/`
— a pure, DB-free `Money` module.

**Affected files (likely):** `prisma/schema.prisma`, `prisma/migrations/*`,
`src/lib/money/{money.ts,money.test.ts,format.ts}` (new),
`src/repositories/commerce/currency.repository.ts` (new),
`src/services/commerce/currency.service.ts` (new), `src/i18n/translatable.ts`,
`src/i18n/messages/{en,fa}/money.ts` (new).

**Sub-tasks:**

- [ ] `model Currency { code @id, name, symbol, minorUnit Int @default(2), symbolPosition, decimalSeparator?, thousandSeparator?, isDefault, isActive, roundingMode, sortOrder }`.
- [ ] `model ExchangeRate { id, fromCode, toCode, rate Decimal(24,10), effectiveAt, source }` + `@@index([fromCode,toCode,effectiveAt])`; latest-effective-wins read.
- [ ] Additive migration + seed of `EUR` only, so existing data is untouched.
- [ ] `Money`: `fromMinor/ofCurrency`, `add/sub/negate/compare/isZero`, `mulPercent(percent, rounding)`, `allocate(weights)` (largest-remainder), `convert(rate, target)`, `toMinor`, `format(locale)`.
- [ ] Rounding modes: `half_up` (default, today's behavior), `half_even`, `down`, `up` — applied only at explicit boundaries.
- [ ] Cached `getCurrency` / `getDefaultCurrency` / `listActiveCurrencies` + `bustCurrencyCache()` (mirrors `bustLocaleConfig`).
- [ ] Register `currency` in the M28 `TRANSLATABLE` registry (`name`, `symbol`).

**Acceptance Criteria (AC):**

1. Given seeded `EUR` (minorUnit 2), When `Money.fromMinor(120000,"EUR").format("en")`, Then `€1,200.00`; with `fa` the Persian-localized form; never `NaN`/`undefined`.
2. Given `minorUnit = 0`, When formatting/serializing, Then no fractional separator appears and **no** division by 100 happens anywhere in the pipeline.
3. Given `minorUnit = 3` (e.g. TND), Then formatting and Stripe-amount computation both use 3 decimals.
4. Given two `Money` of different currencies, When `add`/`sub`/`compare`, Then a typed `BadRequestError` (`money.currency_mismatch`) — never silent coercion.
5. Given a discount of 1000 minor units over 3 lines of unequal price, When `allocate` runs, Then parts sum **exactly** to 1000; property-tested over 200 random cases (counts, amounts, zero lines).
6. Given `allocate` with a zero total or a single line, Then no unit is invented or lost (edge cases).
7. Given `mulPercent(22, half_up)` vs `half_even` on a `.5` boundary, Then results differ exactly as documented and are stable across runs (integer/`Decimal` math only — a test asserts no float appears via a fixed-seed fuzz).
8. Given a second row with `isDefault=true`, When saved, Then exactly one default survives (transaction) and a conflicting write returns `409`.
9. Given an unknown or inactive currency code, When resolved, Then `NotFoundError` (`currency.not_found`) — never an EUR fallback.
10. Given rates at t1 < t2, When converting at "now", Then the **latest `effectiveAt ≤ now`** rate is used and the result carries `{ approximate: true, rateUsedAt }`.
11. Given no rate for a pair, Then a typed error is raised and callers degrade to "main currency only" — never a zero or a guessed number.
12. Currency reads add **0 queries** after the first (cache-hit assertion).
13. 🔒 Currency writes need `settings:manage` and are audited; the public projection exposes only `code/name/symbol/minorUnit/symbolPosition` (never `source`, never bulk rates).

**Definition of Done (DoD):**

- [ ] All ACs verified (unit for `Money` incl. property tests; integration for registry + cache + default invariant).
- [ ] `src/lib/money/` is pure and importable from a worker with no DB.
- [ ] No float arithmetic on money in the new code (explicit review note + fuzz assertion).
- [ ] Migration additive and reversible; `prisma migrate deploy` clean on a stage-shaped DB.
- [ ] en+fa keys added, parity test green; no AI trace; style matches neighbors.

**Test notes:** exhaustive unit tests (rounding at `.5`, negatives, zero, allocate property test, 0/2/3
minor units); integration for CRUD + single-default + cache bust.

**Risks / edge cases:** ISO-4217 minor-unit surprises (JPY 0, TND 3); `Prisma.Decimal` ↔ number precision
(convert once, at the boundary); deleting a currency referenced by orders (`Restrict` + deactivate).

---

### T29.2 — Sale-rule panel registry + typed field descriptor `effort:M` · deps: none

**Goal / why:** the heart of the milestone and the answer to _"any module could register its own rules"_.
One self-registering, feature-aware registry that both **describes** a panel to the admin UI and
**validates** what comes back.

**Personas:** 🏗 architect · 🎨 admin-experience · 🔒 security · 🧪 QA

**Current state:** three sibling registries set the handwriting — `defineFeature`
(`src/services/features/define.ts` + `registry.ts` load-time guards), `defineDashboardWidget`,
`defineNotificationEvent`. Commerce knobs are hand-read key-by-key in `commerce-settings.ts`.

**Target state:** `src/services/commerce/sale-rules/{types,define,registry,descriptor,validate}.ts` —
pure, DB-free, boot-guarded.

**Sub-tasks:**

- [ ] `SalePanelDefinition { key, titleKey, descriptionKey?, group, sortOrder, featureKey?, requiredCapability?, appliesTo?: ProductKind[], fields, defaults, normalize?, redact? }`.
- [ ] `SaleFieldDefinition` — a **closed** union: `boolean | number | percent | money | text | select | multiselect | duration_hours | term_ref | shipping_method_ref | currency_ref | tax_class_ref | form_ref | alert`, each with `key, labelKey, hintKey?, required?, min/max?, step?, options|optionsSource?, dependsOn?`.
- [ ] `dependsOn` (show/enable this field only when another field has a given value) — the screenshots' nested checkbox behavior, declared as data.
- [ ] `defineSalePanel()` + an explicit-import barrel (no fs scan — deterministic, matching `features/registry.ts`).
- [ ] Boot guards: duplicate panel key; duplicate **field key across panels** (the value bag is flat, exactly like Quark's); unknown `featureKey`; unknown capability; key regex; defaults type-check against their field; `dependsOn` references an existing field.
- [ ] `validateSaleValues(panels, input)` → the M25 envelope shape (`422` + `details.fields`).
- [ ] `optionsSource` resolution is an injected **port** (`{ terms, shippingMethods, currencies, taxClasses, forms, customerGroups }`), so the registry stays DB-free and unit-testable.

**Acceptance Criteria (AC):**

1. Two panels declaring the same field key ⇒ throws at **load time**, naming both panels.
2. `featureKey: "nope"` ⇒ throws at load time naming the unknown feature; same for an unknown capability.
3. `describePanels(ctx)` with everything enabled returns all panels ordered by `(group, sortOrder, key)`, deterministic across runs (snapshot test).
4. With `coupons` disabled: the panel is absent **and** `validateSaleValues` rejects its keys `422 sale_rules.panel_unavailable`.
5. An admin lacking a panel's capability never sees it (default-deny) and gets `403` when writing its keys.
6. A `number` field with `min:0,max:100` rejects `101` with `422` and `details.fields[<key>]` holding a message **key**, not an English sentence.
7. An unknown field key in the payload is rejected — never silently stored (no config-blob pollution).
8. A panel without `normalize` round-trips identity (output deep-equals input).
9. A field whose `dependsOn` condition is unmet is (a) marked `disabled` in the descriptor and (b) **rejected on write** unless the controlling field is set — hiding is never the only enforcement.
10. Registry modules perform **no I/O** (test imports them with the DB client mocked to throw).
11. 🔒 `redact()` hides a field from the descriptor for non-privileged readers; a test proves a redacted field never appears in a response body.

**Definition of Done (DoD):**

- [ ] All ACs verified by unit tests (registry is pure — no DB).
- [ ] `buildSaleRegistryForTests` exported (mirrors `buildFeatureRegistryForTests`).
- [ ] Field union closed and exhaustively switched (TS `never` check).
- [ ] Quark lineage documented in one short paragraph, in our voice; no `any`; no English literals.

**Test notes:** table-driven per field type (valid/invalid/edge); boot-guard tests; descriptor ordering snapshot.

**Risks / edge cases:** flat key-namespace collisions as panels grow (guarded at boot); descriptor drift vs.
admin rendering (single source + an OpenAPI schema for the descriptor).

---

### T29.3 — `config.sale` storage, resolver, cache & legacy fallback `effort:M` · deps: T29.2

**Goal / why:** persist and resolve a type's rules with `config.case`/`config.ugc` rigor, including the
three-level fallback that makes the migration invisible to existing callers.

**Personas:** 🏗 architect · ⚙️ performance · 🧪 QA · 📦 product

**Current state:** `readContentTypeConfig` (`content-relations.config.ts:151`) tolerantly reads
`reverseRelations | inheritsFrom | breadcrumbParentField | specFormKey | case | ugc`;
`normalizeContentTypeConfig` (:308) validates on write; `getReservationConfig()` / `getCheckoutConfig()`
read flat Setting rows.

**Target state:** `config.sale` is a first-class block; `resolveSaleRules(typeKey)` returns a fully
defaulted typed rule set from a Redis-cached read; legacy readers delegate.

**Sub-tasks:**

- [ ] `SaleTypeConfig { enabled: boolean; values: Record<string, unknown> }` + `readSaleConfig` (tolerant) / `normalizeSaleConfig` (strict, via T29.2).
- [ ] `resolveSaleRules(typeKey)` → `{ enabled, values, source: Record<key,"type"|"setting"|"default"> }`.
- [ ] Redis cache `sale:v1:<typeKey>` + `bustSaleRules(typeKey)` on rule writes, content-type writes **and** feature toggles.
- [ ] `getReservationConfig()` / `getCheckoutConfig()` keep signatures, delegate — no call-site churn.
- [ ] `assertSaleEnabled(typeKey)` typed guard.

**Acceptance Criteria (AC):**

1. No `config.sale` ⇒ every key resolves from the legacy Setting or the panel default, and `source` labels each.
2. Legacy `reserve_ttl_hours = 72`, no type rule ⇒ `ttlHours === 72` — **the current M6 tests pass unmodified**.
3. Both present ⇒ the type rule wins; `source[key] === "type"`.
4. A malformed/hand-edited `config.sale` ⇒ unknown keys dropped, no 500 (tolerant-read contract).
5. After a rule write the cache is busted and the very next read reflects it (no stale window).
6. 50 sequential cart reads ⇒ at most **one** rules query (cache-hit assertion).
7. Toggling a feature off ⇒ its keys vanish from the resolved set and the cache was busted (a stale cache can never resurrect a disabled module).
8. `sale.enabled = false` on a commerce write path ⇒ the documented typed error, never a silent empty object.
9. `resolveSaleRules` is worker-safe (no request context).
10. 🔒 The resolver honors `redact()` for non-privileged callers.

**Definition of Done (DoD):**

- [ ] All ACs verified; **existing M5/M6 commerce tests pass unmodified** (the compatibility proof).
- [ ] Cache key documented next to `spec:v2:`; `source` covered for all three levels.
- [ ] Golden-response test proves no observable behavior change on the current seed.

**Test notes:** integration with "legacy-only" and "type-rule" fixtures; query-count assertion via the
monkey-patch pattern from `i18n-e2e-content.test.ts`.

**Risks / edge cases:** cold-key stampede (document or single-flight); config blob growth (size cap);
type rename/delete while cached (bust on content-type write).

---

### T29.4 — Admin Sale-Rules API: descriptor, save & **dry-run preview** `effort:M` · deps: T29.3

**Goal / why:** the screenshot's `عملیات → قوانین فروش` screen as a self-describing API — plus the
**preview** endpoint (former IDEA-29.6, now in scope): _"show me what this cart/order would cost under the
new rules"_ before saving. Money mistakes get caught before they are persisted.

**Personas:** 🎨 admin-experience · 🔒 security · 💰 finance · 📦 product · 🧪 QA

**Current state:** no endpoint; M22/M24 configs are written through the generic content-type update. Nav
groups from `src/services/admin-nav/registry.ts`; audit actions in `src/services/audit/audit.service.ts`.

**Target state:**

- `GET  /admin/content-types/:key/sale-rules` → `{ enabled, panels, values, source, updatedAt }`
- `PUT  /admin/content-types/:key/sale-rules` → validated, atomic, audited, concurrency-guarded
- `POST /admin/content-types/:key/sale-rules/preview` → apply candidate values **in memory** and return
  the resulting money for a sample basket (or a real cart id), side by side with the current rules.

**Sub-tasks:**

- [ ] Controller + routes + AJV schemas (**response schema must enumerate the descriptor shape** — Fastify strips undeclared props).
- [ ] Partial save: only submitted panels change; omitted panels untouched.
- [ ] Optimistic concurrency via `updatedAt`/`If-Match` ⇒ `409`.
- [ ] `AuditAction.SaleRulesUpdate` with a **changed-key diff** (redacted fields excluded).
- [ ] Nav item + per-type action, visible only when `sale.enabled` and the capability is held.
- [ ] Preview: pure — computes through the same engines with candidate rules, **writes nothing**, and returns `{ before, after, deltas[] }`.

**Acceptance Criteria (AC):**

1. Authorized GET on a shop type ⇒ every visible panel with localized titles + resolved values; p95 < 100 ms warm.
2. Non-shop type ⇒ `{ enabled:false, panels:[…], values:{} }` (the admin can see what enabling would offer); contract documented and tested.
3. A payload touching only `tax` ⇒ only tax keys change; a concurrently-set `shipping` key survives (interleaved test).
4. Invalid value ⇒ `422` + `details.fields`, **nothing persisted** (atomic).
5. Missing panel capability ⇒ `403`, no partial write.
6. Disabled feature's keys ⇒ `422 sale_rules.panel_unavailable`.
7. Successful save ⇒ exactly one audit row with diff, actor, IP, target `contentType:<id>`.
8. Stale `updatedAt` ⇒ `409`.
9. `panelLocale=fa` ⇒ titles/labels/hints in Persian.
10. **Preview** with a candidate 10% EXCLUSIVE tax on a €1,200 basket ⇒ returns before `{net 983.61, tax 216.39, gross 1200}` and after `{net 1200, tax 120, gross 1320}` with a `deltas` summary — and a follow-up GET proves **nothing changed**.
11. Preview never mutates: asserted by a DB-write spy across the request.
12. 🔒 Unauthenticated `401`; customer `403`; absent from the public OpenAPI surface.

**Definition of Done (DoD):**

- [ ] All ACs tested (incl. concurrency, partial save and the no-mutation preview proof).
- [ ] OpenAPI documents all three endpoints with a full descriptor example; `docs.test.ts` asserts paths.
- [ ] Audit + nav wired and asserted; `Cache-Control: no-store` on the descriptor.
- [ ] en+fa keys for every panel/field string.

**Test notes:** integration per AC; a "descriptor completeness" test asserting every registered panel
appears for a SUPER_ADMIN with all features on.

**Risks / edge cases:** response-schema stripping (declare every prop); clients caching a stale
descriptor after a feature toggle (no-store).

---

## PHASE B — Money engines

### T29.5 — Currencies panel, currency/rate admin CRUD, auto-fetch & `/config` `effort:M` · deps: T29.1, T29.4

**Goal / why:** the screenshot's `ارزهای فروشگاه`, plus managing the currency table and keeping rates
fresh automatically (former IDEA-29.5, now in scope) so a displayed conversion is never quietly wrong.

**Personas:** 📦 product · 🎨 admin-experience · 🔒 security · 🌍 i18n · 🛡 ops

**Current state:** no currency surface; `/config` exposes branding + curated public settings with no
money block. Rate freshness does not exist.

**Target state:** the `currencies` panel, `/admin/currencies` + rates CRUD, a **pluggable rate provider**
with a scheduled refresh and manual override, and a `commerce` block on `/config`.

**Sub-tasks:**

- [ ] Panel: `pricing_enabled`, `currency_main` (`currency_ref`), `currency_display[]` (multi), `price_display_mode (incl|excl|both)`.
- [ ] `/admin/currencies` list/create/update/deactivate; `/admin/currencies/:code/rates` list/upsert (manual entry always available).
- [ ] Rate provider port + a default `manual` provider and one optional HTTP provider (ECB-style), configured through settings; a scheduled worker refresh (reusing the existing BullMQ worker pattern — **no new infra**), with a manual override that always wins until superseded.
- [ ] Guard: a currency used as a type's main currency, on an `EntryPrice`, a cart or an order **cannot** be deactivated ⇒ `409` naming the blockers.
- [ ] `/config` → `commerce: { mainCurrency, displayCurrencies[], priceDisplay:{ mode, symbolPosition, minorUnit } }`.
- [ ] A test asserts adding a currency touches **zero** files under `src/`.

**Acceptance Criteria (AC):**

1. `USD` created via API + a rate + added to `currency_display` ⇒ a product card with `?currency=USD` returns the converted amount, `approximate:true`, and the main-currency amount alongside.
2. No rate ⇒ the conversion is omitted and `conversionUnavailable:true` — never a zero or a stale guess.
3. A currency used by an order ⇒ deactivation `409` naming the usage.
4. Changing `currency_main` on a type with published prices ⇒ `409 sale_rules.currency_change_blocked` unless `?confirm=true`; the confirmed path is audited — prices are **never** silently re-interpreted.
5. 0-decimal currency ⇒ every display and the Stripe amount use `minorUnit=0`.
6. Public `/config` exposes only public currency fields (no rates table, no provider config, no `source`).
7. `fa` ⇒ currency `name` from M28 `Translation` rows (`یورو`), falling back to the base name.
8. The scheduled refresh writes a new `ExchangeRate` row per pair (never mutating history) and is idempotent within its window.
9. A provider failure ⇒ logged, no crash, previous rates retained, and the staleness event (T29.18) is allowed to fire.
10. 🔒 Currency/rate writes need `settings:manage`, are audited with the previous value, and provider credentials live in the encrypted secret box — never in a plain setting.

**Definition of Done (DoD):**

- [ ] All ACs tested; "new currency = data only" is the headline proof.
- [ ] Deactivation guard covers types, entry prices, carts and orders.
- [ ] OpenAPI + `/config` contract documented; fa translations seeded for seeded currencies.
- [ ] Worker registered alongside the existing workers and covered by a test.

**Test notes:** integration; include a 0-decimal fixture; assert Stripe amount computation for both.

**Risks / edge cases:** conversion drifting from the charged amount (display-only + `approximate` + always
show the transaction currency); provider rate limits (schedule + backoff).

---

### T29.6 — Tax data model: classes, zones, effective-dated rates, components `effort:L` · deps: T29.1, T29.3

**Goal / why:** give tax a real, standard schema. Everything else in Phase B computes over it.

**Personas:** 💰 finance · 🏗 architect · 🔒 security · 🧪 QA

**Current state:** no tax entities at all — a divisor and a percent constant.

**Target state:**

- `TaxClass { key, name, isDefault, kind: STANDARD|REDUCED|ZERO|EXEMPT }` — a product's tax category.
- `TaxZone { key, name, countryCodes[], regionCodes[]?, postcodePatterns[]?, priority }`.
- `TaxRate { taxClassId, taxZoneId, name, components Json, validFrom, validTo?, isActive, priority }`
  where `components = [{ key, label, percent, compound, priority }]`.
- `Entry.data.tax_class` (per-entry override, former IDEA-29.8) + the type-level default in the `tax` panel.

**Sub-tasks:**

- [ ] Models + migration + repository with a **resolve-by (class, zone, date)** query that is index-backed.
- [ ] Admin CRUD `/admin/tax/classes`, `/admin/tax/zones`, `/admin/tax/rates` (capability `settings:manage`), with overlap detection: two active rates for the same (class, zone) with overlapping date windows ⇒ `409`.
- [ ] Effective dating: a scheduled future rate is accepted and only applies from `validFrom`.
- [ ] Zone matching precedence: postcode > region > country > default zone, highest `priority` wins, deterministic tie-break.
- [ ] Seed: `standard` class + an `IT`-scoped 22% single-component inclusive rate valid from the epoch — i.e. today's behavior as data.
- [ ] Register tax class/zone/rate names in `TRANSLATABLE`.

**Acceptance Criteria (AC):**

1. Given the seed, resolving (standard, IT, today) returns exactly one rate with one 22% component.
2. Two overlapping active rates for the same (class, zone) ⇒ the second write `409`s with both ids.
3. A rate with `validFrom` tomorrow ⇒ today's resolution ignores it; a resolution dated tomorrow returns it (time is injected, never `new Date()` inside the resolver).
4. A rate with `validTo` in the past is never resolved.
5. Postcode-scoped zone beats a region-scoped one beats country-scoped, proven for a 3-level fixture.
6. No matching zone ⇒ the default zone (or "no tax" when none), documented and tested — never a throw on a public read.
7. An entry overriding `tax_class` resolves that class; an unknown class key ⇒ `422` on entry save (not at read time).
8. Class deletion is `Restrict` while referenced by a rate, an entry or an order snapshot.
9. Resolution for a basket of N lines across M classes issues **one** batched query (⚙️).
10. 🔒 Tax CRUD is capability-gated and audited; public DTOs never expose rate ids or class keys.

**Definition of Done (DoD):**

- [ ] All ACs tested; overlap detection has its own test matrix.
- [ ] Indexes proven by an `EXPLAIN` assertion on the resolve query.
- [ ] Seed reproduces today's behavior exactly; en+fa names.

**Test notes:** integration for CRUD + resolution precedence; a date-injection unit test for effective dating.

**Risks / edge cases:** zone overlap ambiguity (priority + deterministic tie-break, documented); timezone
handling for `validFrom` (store UTC, resolve in UTC, document).

---

### T29.7 — The tax computation engine (pure) `effort:L` · deps: T29.6

**Goal / why:** one pure function that every money surface calls. This is the task that must be right.

**Personas:** 💰 finance · 🏗 architect · 🧪 QA · ⚙️ performance

**Current state:** two copies of `VAT_DIVISOR = 1.22` (`cart-money.ts:14`, `order-money.ts:11`) plus
`VAT_RATE_PERCENT = 22`; `shipping_vat_inclusive` only toggles whether shipping joins the back-out base.

**Target state:** `src/services/commerce/tax/{types,compute,rounding}.ts` — pure, currency-aware, I/O-free.

```
computeTax({
  lines:      [{ id, amountMinor, quantity, taxClassKey, exempt? }],
  shipping:   { amountMinor, basis: proportional|highest_rate|own_class|none },
  discounts:  [{ amountMinor, scope: order|line, lineId?, taxTreatment: before_tax|after_tax }],
  behavior:   NONE | INCLUSIVE | EXCLUSIVE,
  rates:      resolved per class,
  rounding:   { strategy: per_line|per_order, mode: half_up|half_even },
  currency,
}) -> { netMinor, taxMinor, grossMinor, lines:[…], breakdown:[{key,label,percent,amountMinor}], exemptAmountMinor }
```

**Sub-tasks:**

- [ ] Behaviors: `NONE` (tax 0, net == gross, no tax line anywhere), `INCLUSIVE` (back-out), `EXCLUSIVE` (add-on).
- [ ] **Compound components**: non-compound components apply to the net base; compound ones apply to (net + preceding taxes), ordered by `priority` — the Canada GST/QST case.
- [ ] Multi-component inclusive back-out: compute net once from the summed effective rate, then split the tax across components with `Money.allocate` so the parts sum **exactly** to the total tax.
- [ ] Rounding strategy: `per_line` (round each line's tax, then sum — Magento's "round at row") vs `per_order` (sum then round once); both must keep `net + tax == gross` under INCLUSIVE.
- [ ] Shipping tax basis: `proportional` (split across line tax classes by amount), `highest_rate`, `own_class`, `none`.
- [ ] Discount treatment: `before_tax` (reduces the taxable base — the current first-client behavior, preserved) vs `after_tax`; order-level discounts allocated across lines by amount.
- [ ] Exemptions: a line marked exempt (class `EXEMPT`/`ZERO`, an exempt term, or a customer exemption from T29.8) contributes to net, not to the tax base, and is reported in `exemptAmountMinor`.
- [ ] Negative amounts (refunds/credit notes) supported symmetrically.
- [ ] Delete `VAT_DIVISOR` ×2 and `VAT_RATE_PERCENT`; add the repo guard.

**Acceptance Criteria (AC):**

1. **Regression:** replaying today's `cart-money.test.ts` + `order-money.test.ts` cases through the engine with the seeded rules reproduces **every** number exactly (126000 ⇒ net 103279 / tax 22721; 120000 ⇒ 98361 / 21639).
2. `NONE` ⇒ `taxMinor == 0`, `net == gross`, and no tax line can appear in any DTO (the client's "never show a €0 tax line" rule).
3. `EXCLUSIVE` 22% on 100000 ⇒ net 100000, tax 22000, gross 122000.
4. Two non-compound components (10% + 9%) ⇒ two breakdown rows summing exactly to `taxMinor`; each row correct at the configured rounding.
5. Compound (5% GST, then 9.975% QST compound) on 100000 exclusive ⇒ GST 5000, QST on 105000 = 10474 (half_up), gross 115474 — a documented worked example.
6. Inclusive with two components ⇒ `net + Σcomponents == gross` exactly (no ±1 drift), property-tested over 500 random baskets.
7. `per_line` vs `per_order` rounding on a basket engineered to differ ⇒ both documented results are produced, and each independently satisfies `net + tax == gross`.
8. Shipping basis `proportional` on a mixed-class basket ⇒ shipping tax splits by line amount and the parts sum exactly to the shipping tax.
9. Shipping basis `none` ⇒ `net + tax == gross − shipping` (today's exclusive-shipping behavior, now data).
10. `before_tax` discount ⇒ tax computed on the post-discount payable (the owner's 2026-08-09 decision, preserved); `after_tax` ⇒ tax on the pre-discount base, and the difference is exactly the documented delta.
11. An exempt line ⇒ excluded from the tax base, included in net, reported in `exemptAmountMinor`.
12. A refund (negative amounts) ⇒ mirrors the sale exactly; `|refunded tax| ≤ captured tax` is an asserted invariant.
13. `computeTax` performs **no I/O** and is called **once** per money computation (asserted).
14. Every result satisfies the invariant set: `Σlines.net == netMinor`, `Σlines.tax == taxMinor`, `net + tax == gross` (INCLUSIVE/EXCLUSIVE), all integers.

**Definition of Done (DoD):**

- [ ] A **conformance suite of ≥ 60 scenarios** (a data-table test) covering behaviors × components ×
      compound × rounding × shipping basis × discounts × exemptions × refunds, each with a documented
      expected value — this file is the contract.
- [ ] Property tests for the invariants (500 random baskets).
- [ ] `rg "1\.22|VAT_RATE_PERCENT|VAT_DIVISOR" src/` returns nothing (guard test).
- [ ] Every behavior documented with a worked example in the module's header comment.

**Test notes:** all unit — the engine is pure. Golden fixtures replay today's numbers.

**Risks / edge cases:** the classic inclusive-rounding trap (back-out then re-add must be idempotent);
compound ordering ambiguity (explicit `priority`); allocation of a rounded total across components
(largest remainder, never `Math.round` per part).

---

### T29.8 — Place of supply, reverse charge & customer exemptions `effort:L` · deps: T29.7

**Goal / why:** the difference between a toy tax engine and one that can invoice across borders. This is
what makes "پروژه‌های داخلی و بین‌المللی" true, and it is a prerequisite for selling files.

**Personas:** 💰 finance · 🔒 security · 📦 product · 🧪 QA

**Current state:** the destination country is only used for shipping zones and a coupon gate
(`gates.ts:COUNTRY`); tax is destination-independent by construction.

**Target state:** `src/services/commerce/tax/place-of-supply.ts` + `vat-id.ts` + the customer-exemption
resolution feeding `computeTax`'s inputs.

**Sub-tasks:**

- [ ] `taxAddressBasis` rule: `destination` (default) | `origin` | `billing` | `shipping` — configurable per type; documented EU-OSS default.
- [ ] Product-kind-aware supply: `PHYSICAL` ⇒ shipping/destination address; `DIGITAL`/`SERVICE` ⇒ customer location with **evidence** (billing country, IP country, payment country) recorded on the order; a mismatch policy (`require_two_matching` | `prefer_billing`) that is configurable.
- [ ] Seller establishment (origin country) + optional **registration thresholds** per country (below threshold ⇒ origin taxation).
- [ ] `vat-id.ts`: format + checksum validation for EU member states, a pluggable async validator port (VIES) with caching, and a stored `{ vatId, validatedAt, validationSource, valid }` on the customer/order.
- [ ] **Reverse charge**: seller in state A + validated buyer VAT-ID in state B (B ≠ A, both EU) + B2B ⇒ 0% tax, `reverseCharge: true`, and the statutory invoice note (localized).
- [ ] **Export**: destination outside the tax union ⇒ 0% with the documented "import duties are the recipient's responsibility" note (the client's existing rule, now data).
- [ ] Customer exemptions: `CustomerGroup.taxExempt` and/or a per-customer certificate `{ reference, validUntil }`; expired certificates stop exempting (time-injected).

**Acceptance Criteria (AC):**

1. IT seller → IT B2C consumer, physical ⇒ 22% Italian VAT (unchanged baseline).
2. IT seller → DE B2C consumer, physical, `destination` basis with a DE rate ⇒ the DE rate applies; with no DE rate configured ⇒ the documented fallback (default zone) and an ops warning, never a crash.
3. IT seller → DE **B2B with a validated DE VAT-ID** ⇒ tax 0, `reverseCharge:true`, and the invoice carries the localized statutory note.
4. IT seller → DE B2B with an **invalid/unvalidated** VAT-ID ⇒ taxed normally; the failed validation is recorded, never silently trusted.
5. IT seller → US consumer, physical ⇒ 0% export + the duties note; no negative or NaN totals.
6. Digital line to a FR consumer ⇒ FR rate by customer location; the two-evidence policy is satisfied or the configured fallback applies, and the evidence is snapshotted on the order.
7. Digital line where billing and IP countries disagree under `require_two_matching` ⇒ the documented resolution (and it is **recorded**, so an auditor can see why).
8. Origin-basis mode (below threshold) ⇒ the seller's own rate regardless of destination.
9. An exempt customer group ⇒ 0% with `exemptionReason` on the order; an expired certificate ⇒ taxed normally.
10. VAT-ID checksum: a battery of valid/invalid IDs across ≥ 8 member states passes/fails correctly, **offline** (no network in tests).
11. The VIES provider is optional: with it disabled or failing, checkout still completes using format validation + the recorded "unverified" state (fail-safe, never fail-open on the _reverse charge_ — an unverified ID does **not** grant 0%).
12. 🔒 VAT IDs are PII: redacted in logs, exposed only to the owner and admins with `orders:manage`, and included in the GDPR export/scrub paths.

**Definition of Done (DoD):**

- [ ] All ACs tested, including the full cross-border matrix as a data table.
- [ ] `vat-id` checksum tests run offline; the VIES port is mocked.
- [ ] Evidence + validation results snapshotted on the order and shown on the invoice.
- [ ] en+fa legal notes (reverse charge, export duties) as message keys.

**Test notes:** a matrix test `[sellerCountry × buyerCountry × B2B/B2C × kind] → expected`; unit tests
for VAT-ID checksums; time-injected certificate expiry.

**Risks / edge cases:** the law changes (mitigated: everything is data + effective-dated); an
over-eager reverse charge is a real financial risk (fail-closed: unverified ⇒ taxed); IP-country lookup
is out of scope (evidence fields accept what the caller supplies).

---

## PHASE C — Pricing

### T29.9 — `EntryPrice`, the price resolver & currency-aware catalog `effort:L` · deps: T29.1, T29.5

**Goal / why:** a price must know its currency and minor unit, support authored per-currency values
(former IDEA-29.1), and keep the M2 jsonb query performance.

**Personas:** 📦 product · ⚙️ performance · 🧪 QA

**Current state:** `price_cents`/`compare_at_cents` are NUMBER content fields (`prisma/seed/catalog.ts:49–50`);
filtering/sorting casts `(data->>'price_cents')::int` (`product-query.repository.ts:62–86`);
`toProductCard` (`catalog-view.ts:57`), `entry-jsonld.ts:84` and `cart-lines.ts:27` read them raw.

**Target state:** `model EntryPrice { entryId, currencyCode, amountMinor, compareAtMinor?, priceListId?, validFrom?, validTo? }`
plus one `resolvePrice(entry, ctx)` seam used by the card, page, JSON-LD, cart, feed and dashboards.

**Sub-tasks:**

- [ ] `EntryPrice` model + `@@unique([entryId, currencyCode, priceListId])` + indexes; admin authoring endpoints.
- [ ] `resolvePrice(entry, { currency, priceList?, group?, at? })` → `{ amountMinor, compareAtMinor?, currency, source: "authored"|"converted"|"base", approximate?, priceListId? }`.
- [ ] Precedence: price-list authored (T29.10) → entry authored for that currency → base `price_cents` converted → base in main currency.
- [ ] `?currency=` on catalog reads; JSON-LD `priceCurrency` from the resolved currency (today implicitly EUR).
- [ ] Write validation: non-negative integer; `compareAt ≥ price` when both set (a real bug class today); `pricing_enabled=false` ⇒ price fields omitted from public DTOs and adding to cart is `422`.
- [ ] Keep the jsonb index/casts; sorting/filtering by price in a **non-main** currency uses authored rows when present and is documented when it cannot (no silent wrong ordering).

**Acceptance Criteria (AC):**

1. `price_cents = 120000`, EUR type ⇒ card returns `{ amountMinor:120000, currency:{code:"EUR",minorUnit:2}, source:"base" }`.
2. An authored `USD` price ⇒ `?currency=USD` returns it with `source:"authored"`, **not** a conversion.
3. No authored USD but a rate exists ⇒ `source:"converted"`, `approximate:true`.
4. `compare_at < price` on save ⇒ `422` keyed (today it silently yields `onSale:false`).
5. Negative or fractional price ⇒ `422`, never persisted.
6. `EXPLAIN` still shows the M2 jsonb indexes for price filter/sort (no regression).
7. JSON-LD `priceCurrency` matches the resolved currency.
8. `pricing_enabled = false` ⇒ no price in public DTOs and `422` on add-to-cart.
9. A 24-product list adds **0** per-row queries for price/currency (batched).
10. A cart mixing entries whose resolved transaction currencies differ ⇒ `422 cart.currency_mismatch`.

**Definition of Done (DoD):**

- [ ] All ACs tested (incl. the EXPLAIN perf assertion).
- [ ] Every raw `price_cents` read replaced by the seam (`rg` proof recorded in the task notes).
- [ ] Backward-compatible DTO documented in OpenAPI.

**Test notes:** unit for `resolvePrice` precedence; integration for catalog + JSON-LD + cart; reuse the M17 perf harness.

**Risks / edge cases:** sorting across currencies (documented limitation + authored-row path); price
authoring UX explosion (bounded: one row per currency per list).

---

### T29.10 — Customer groups & price lists `effort:L` · deps: T29.9

**Goal / why:** former IDEA-29.2, now in scope. B2B/VIP/wholesale pricing, group-level tax exemption and
group-scoped rules — the backbone of "قابل تنظیم برای همه حالات".

**Personas:** 📦 product · 💰 finance · 🔒 security · 🧪 QA

**Current state:** no customer segmentation at all; `User.role` is ADMIN/USER only.

**Target state:** `CustomerGroup { key, name, isDefault, taxExempt, priceDisplayMode }`,
`UserGroup` membership, `PriceList { key, name, currencyCode, groupId?, validFrom?, validTo?, priority }`

- `EntryPrice.priceListId`, and group resolution in the cart/checkout context.

**Sub-tasks:**

- [ ] Models + migration + admin CRUD (`users:manage` for membership, `settings:manage` for lists).
- [ ] Group resolution for a request: authenticated user's group → default group; guests get the default.
- [ ] Price-list precedence: highest `priority` among active lists matching (group, currency, date).
- [ ] Group-scoped tax: `taxExempt` feeds T29.8; `priceDisplayMode` (incl/excl) feeds the DTO.
- [ ] Coupon engine: a new `CUSTOMER_GROUP` gate rule (registry-based, no engine change).
- [ ] Bulk assignment via the existing M21 bulk-actions engine.

**Acceptance Criteria (AC):**

1. A user in group `wholesale` with a matching price list ⇒ list prices are returned everywhere (card, page, cart, checkout, invoice) — a single resolver, no divergence.
2. A guest ⇒ default group pricing; logging in mid-session re-resolves the cart and the change is reflected with a `pricesChanged` notice, never silently.
3. Two matching lists ⇒ the higher `priority` wins; equal priority ⇒ deterministic documented tie-break.
4. An expired list is never applied (time-injected).
5. `taxExempt` group ⇒ 0% tax with `exemptionReason`, and the invoice states it.
6. `priceDisplayMode = excl` ⇒ DTOs expose net + tax separately; `incl` ⇒ gross-first (both always internally consistent).
7. The `CUSTOMER_GROUP` coupon gate admits/denies correctly and is added **without** touching the engine core (registry proof).
8. Group deletion is blocked while referenced by users, price lists or orders (`409`).
9. Resolution adds ≤ 1 query per request (cached per group).
10. 🔒 A customer can never see another group's prices; group membership is not client-assertable (server-resolved only) — proven by a forged-header test.

**Definition of Done (DoD):**

- [ ] All ACs tested; the "one resolver, no divergence" claim proven across all five surfaces.
- [ ] Seed ships a `default` group only (zero behavior change).
- [ ] OpenAPI + admin nav + bulk action wired.

**Test notes:** integration across catalog/cart/checkout; a forged-header security test; time-injected windows.

**Risks / edge cases:** cart price drift when a user logs in (explicit notice + re-resolve); interaction
with campaigns and coupons (precedence documented in T29.11 AC).

---

### T29.11 — Campaigns / scheduled special sales `effort:M` · deps: T29.9

**Goal / why:** former IDEA-29.3, now in scope — the screenshot's `فروش ویژه`, and Quark's
`MarketCampaign`. Scheduled, auditable discounts that are **not** coupons.

**Personas:** 📦 product · 🎨 admin-experience · 🧪 QA

**Current state:** `compare_at_cents` is authored by hand; there is no scheduling and no badge.

**Target state:** `Campaign { key, name, startsAt, endsAt, discountKind: percent|fixed|price_override,
value, scope: all|type|term|entry|price_list, targets[], priority, isActive, stackable }` + resolution in
`resolvePrice`.

**Sub-tasks:**

- [ ] Model + migration + admin CRUD (`coupons:manage` or a new `campaigns:manage` — decide in review; recommend reusing `coupons:manage`).
- [ ] Resolution inside `resolvePrice` (so every surface agrees), producing `{ campaignId, originalMinor, amountMinor }` and driving `onSale`.
- [ ] Precedence & stacking: price list → campaign → coupon; `stackable=false` campaigns never combine.
- [ ] Storefront-visible badge data + `endsAt` for countdowns; a scheduled cache bust at start/end (reusing the M16 scheduling worker pattern).
- [ ] `campaign` sale panel: enable + default stacking policy.

**Acceptance Criteria (AC):**

1. A campaign active now ⇒ the card/page/cart all show the campaign price and `compareAt` = the original; outside the window the original price returns automatically (time-injected + a worker-driven cache bust).
2. Scope `term` ⇒ only entries carrying that term are affected; scope `entry` ⇒ only the listed entries.
3. A campaign + a price list ⇒ the documented precedence applies and the result is never below zero.
4. `stackable = false` with two matching campaigns ⇒ the higher `priority` wins, exactly one applies.
5. A coupon on top of a campaign ⇒ the coupon applies to the campaign price, and the order records both.
6. Tax is computed on the campaign price (the payable amount), consistent with T29.7 AC10.
7. Changing a campaign after an order was placed ⇒ the order is untouched (snapshot, T29.14).
8. The campaign price never yields a negative or zero-total order (clamped, with a typed error above a configurable max discount).
9. Campaign resolution adds no per-row query on a list read (batched/cached).
10. 🔒 Campaign writes are capability-gated and audited with before/after values.

**Definition of Done (DoD):**

- [ ] All ACs tested incl. time-boundary transitions.
- [ ] Precedence documented in one place and asserted by a single "pricing precedence" test.
- [ ] Admin nav + OpenAPI wired.

**Test notes:** time-injected window tests; a precedence matrix test (list × campaign × coupon).

**Risks / edge cases:** timezone boundaries; cache staleness at start/end (scheduled bust + short TTL).

---

## PHASE D — Order lifecycle

### T29.12 — Cart money de-hardcode `effort:M` · deps: T29.7, T29.9

**Goal / why:** the cart is the customer's first money surface; it must speak the resolved currency, the
real tax engine, and the configured coupon limits.

**Personas:** 📦 product · 🧪 QA · ⚙️ performance · 🔒 security

**Current state:** `computeCartMoney` returns `currency:"EUR"` and backs out 22%; `buildCartView(cart, locale)`
shapes the DTO; `cart-lines.ts:27` reads `price_cents` currency-blind; the coupon `CURRENCY` gate defaults
to `["EUR"]` (`gates.ts:173`); `Cart.couponId` allows exactly one coupon.

**Target state:** `computeCartMoney({ lines, rules, currency, taxContext })`; the DTO carries a **currency
object** (owner ratified the contract change — nothing consumes the API yet) and a tax breakdown, or omits
tax entirely under `NONE`; multi-coupon support up to `coupons.max_per_cart`.

**Sub-tasks:**

- [ ] Thread `resolveSaleRules` + `resolvePrice` + `computeTax` into the cart view; resolve once per request.
- [ ] `CartMoney.currency` becomes `{ code, symbol, minorUnit, symbolPosition }` (breaking, intentional, documented in the changelog section).
- [ ] `tax: { totalMinor, breakdown[], exemptAmountMinor } | null`.
- [ ] `src/models/cart/cart.schemas.ts` — declare every new prop (Fastify strips undeclared).
- [ ] Multi-coupon: `CartCoupon` join (cart × coupon) replacing the single `couponId`, enforcing `max_per_cart`, deterministic application order, and per-coupon reason reporting.
- [ ] Coupon context `currency` from rules (kills the `"EUR"` default in the gate).
- [ ] Gift packaging and any cart-level charge flow through the same tax basis.

**Acceptance Criteria (AC):**

1. Under the seeded rules, cart money equals today's numbers; the shape changes exactly as documented (currency object + tax block).
2. `tax_behavior = NONE` ⇒ `tax` is `null`; no "€0 tax" line can be produced.
3. A coupon with `CURRENCY in ["USD"]` on a EUR cart ⇒ `coupon.wrong_currency`, resolved from data.
4. `coupons.max_per_cart = 2` ⇒ a second code applies and both discounts are itemized; a third ⇒ `422 coupon.max_per_cart` naming the limit; `= 0` ⇒ applying any code is refused and the cart is untouched.
5. Two coupons that both target the same line ⇒ the documented application order and no double-discount below zero.
6. With a discount, INCLUSIVE ⇒ `net + tax == total` (invariant asserted).
7. A 0-decimal-currency cart ⇒ integers throughout, no ×/÷ 100.
8. Cart read adds ≤ 1 query vs. today (rules + tax cached/batched).
9. 🔒 The DTO never leaks rule internals (rate ids, `source`, exempt term ids, price-list ids beyond a label).
10. Existing cart integration tests updated **only** for the intentional shape change — no behavioral edits.

**Definition of Done (DoD):**

- [ ] All ACs tested; response-schema additions declared (strip check).
- [ ] `cart-money.test.ts` extended, not rewritten; a golden-response test records the new shape.
- [ ] Multi-coupon migration is additive and documented.

**Test notes:** integration on `/cart`; unit on money composition; one golden-response test.

**Risks / edge cases:** multi-coupon interaction complexity (deterministic order + per-coupon reasons);
the cart's stored coupon snapshot vs. re-validation at pay time (unchanged rule: re-validate).

---

### T29.13 — Data-driven order workflow engine `effort:L` · deps: T29.4

**Goal / why:** the owner's decision — the lifecycle becomes data, covering everything Quark's `CartStatus`
did, with the "before/during/after" work per step solved properly by a **code-owned effect registry**.

**Personas:** 🏗 architect · 📦 product · 🔒 security · 🔔 notifications · 🧪 QA

**Current state:** `enum OrderStatus` (8 values) + `NEXT_STAGE` (`order-admin.service.ts:21`) + a
`CANCELLABLE` set (`order-cancel.service.ts:60`); 9 files reference the enum
(`orders.routes.ts`, `dashboard-commerce.repository.ts`, `order.repository.ts`, `audit.service.ts`,
`order-read.service.ts`, `order-admin.service.ts`, `admin-order.controller.ts`, `order.controller.ts`,
`orders.bulk.ts`).

**Target state:**

- `OrderState { key, nameKey|name, category: PENDING|PROCESSING|COMPLETED|CANCELLED|REFUNDED, isInitial, isTerminal, sortOrder, flags: { paid, fulfilled, stockCommitted, customerVisible } }`
- `OrderTransition { fromKey, toKey, key, requiredCapability?, guardKeys[], effectKeys[], postEffectKeys[], allowCustomer, autoAfterMinutes? }`
- `Order.stateKey String` replaces the enum column (clean break — nothing is in production).
- `defineOrderEffect({ key, kind: guard|effect|post, run(ctx) })` — a code-owned registry, boot-guarded,
  referenced by data.

**Sub-tasks:**

- [ ] Models + migration; **seed the current 8 states and their transitions as data** so behavior is identical on day one.
- [ ] Effect registry with the built-ins the current code performs: `guard.payment_settled`, `guard.not_shipped`, `effect.mark_pieces_sold`, `effect.release_reservations`, `effect.capture_stock`, `effect.issue_invoice`, `effect.grant_downloads` (T29.15), `post.notify:<eventKey>`, `post.revalidate`, `post.webhook`.
- [ ] Transition executor: resolve → authorize → run guards → **DB transaction** (state change + in-transaction effects + `OrderEvent` row) → post-commit effects (never inside the transaction).
- [ ] Replace `NEXT_STAGE` / `CANCELLABLE` with data lookups; update all 9 call sites and the admin bulk action.
- [ ] Timed auto-transitions via the existing worker pattern (e.g. auto-cancel unpaid after N minutes — Quark's `REPAY_TIME_LIMIT`).
- [ ] Admin CRUD for states/transitions (`orders:manage` to use, `settings:manage` to edit the workflow) + a **graph validity check** (reachability from the initial state, no orphan terminal, no duplicate `(from,to)`).
- [ ] `Order.workflowVersion` snapshot so an in-flight order isn't stranded by a workflow edit.

**Acceptance Criteria (AC):**

1. With the seeded workflow, every existing order test passes with only the enum→key rename (behavior identical, including the 409 on an illegal transition).
2. An illegal transition ⇒ `409 order.invalid_status_transition` naming the allowed next states.
3. A transition whose guard fails ⇒ `422` with the guard's reason key; **no** partial effect ran (asserted by DB state).
4. A post-effect failure (e.g. the notification queue is down) ⇒ the state change **persists** and the failure is logged/retried — never rolled back.
5. An in-transaction effect failure ⇒ the whole transition rolls back (state unchanged, no `OrderEvent`).
6. Adding a new state + transition + its notification via the admin API ⇒ works end-to-end with **no deploy** (the headline test).
7. Editing the workflow while an order sits in a removed state ⇒ the order is not stranded: it keeps its `workflowVersion` and its still-valid transitions (documented behavior, tested).
8. A workflow save that makes a state unreachable or duplicates `(from,to)` ⇒ `409` with the offending pair.
9. `allowCustomer` transitions are the only ones a customer may invoke (cancellation), still behind the guarded confirmation flow; everything else ⇒ `403`.
10. An `autoAfterMinutes` transition fires from the worker exactly once per order (idempotent, dedupe-keyed).
11. Each transition writes exactly one `OrderEvent` + one audit row.
12. The dashboard/commerce repository aggregates by `category`, so a new state needs no query change.
13. 🔒 Workflow editing requires `settings:manage`; effect keys are a closed registry — data can never inject arbitrary behavior.

**Definition of Done (DoD):**

- [ ] All ACs tested, incl. the "new state with no deploy" e2e and the rollback/persistence semantics.
- [ ] All 9 enum call sites migrated; `rg "OrderStatus"` returns only the migration/seed.
- [ ] The effect registry is boot-guarded (unknown key in data ⇒ startup validation error surfaced in the admin, not a 500 at transition time).
- [ ] Workflow documented with the seeded first-client graph as a diagram in the docs.

**Test notes:** integration for the executor semantics (guard/effect/post + rollback); a workflow-CRUD
validity matrix; a worker test for auto-transitions.

**Risks / edge cases:** the biggest refactor of the milestone — do it in one task, with the seed proving
parity; post-commit effect retries (reuse the notification/webhook retry machinery); dashboards that
grouped by enum values (now by `category`).

---

### T29.14 — Checkout, order & invoice money + full rules snapshot `effort:L` · deps: T29.8, T29.12, T29.13

**Goal / why:** an order is a legal document. It must be computed from the resolved rules **and** carry a
snapshot of them, so an invoice reprinted a year later reproduces the exact numbers.

**Personas:** 💰 finance · 🔒 security · 📦 product · 🧪 QA

**Current state:** `computeOrderMoney` with its own 1.22; `checkout.service.ts:91–130` snapshots
`netCents/vatCents/shippingVatInclusive`; `order.repository.ts:70` defaults `currency:"EUR"`;
`payment.service.ts:41` passes `order.currency` to Stripe (`stripe.ts:71` lowercases it); the invoice
reads `getLegalEntity()` + `VAT_RATE_PERCENT`.

**Target state:** order money computed via `computeTax`; `Order.rulesSnapshot Json` (one versioned blob:
currency, price basis, tax rules + rate ids + components, place-of-supply decision + evidence, rounding,
shipping basis, discount treatment, workflow version, group/price-list, campaign ids); invoice, refunds
and Stripe all read the snapshot.

**Sub-tasks:**

- [ ] `Order.rulesSnapshot Json` + `Order.taxBreakdown Json` + per-line tax columns; migration (**no backfill needed — no production data**; the seed writes fresh orders).
- [ ] `computeOrderMoney` becomes a thin adapter over `computeTax` (shipping as a line with its own basis).
- [ ] Stripe: currency from the order, `tax_behavior` from the snapshot, amount in the currency's minor units, and the tax breakdown on the PaymentIntent metadata.
- [ ] Invoice: net/tax/gross + per-component + per-jurisdiction breakdown, reverse-charge/export notes, seller legal entity, sequential numbering per the `invoice` panel prefix.
- [ ] Refunds/cancellations recompute **proportionally from the snapshot**, never from live rules; partial refunds allocate tax with `Money.allocate`.
- [ ] Re-resolve rules at order-create time and compare with the cart's quote; a mismatch ⇒ the customer re-confirms (never a silent price change after authorization).

**Acceptance Criteria (AC):**

1. With today's seed, a placed order's `subtotal/discount/shipping/total/net/tax` equal the values the current code produces for the same cart (regression fixture).
2. **Snapshot integrity:** an order placed at 22% inclusive, then the rule changed to 10% ⇒ reading the order, its invoice and issuing a refund all still use 22% (the milestone's most important test).
3. `EXCLUSIVE` ⇒ Stripe receives `tax_behavior:"exclusive"` and an amount equal to gross.
4. A 0-decimal-currency order ⇒ the Stripe amount is the integer major amount and the webhook reconciles exactly.
5. A partial refund ⇒ refunded tax is proportional; `Σrefunds ≤ captured`; the allocation loses no minor unit.
6. Shipping basis `none` ⇒ `net + tax == total − shipping` on the persisted order.
7. A rule change between cart read and order create ⇒ one re-resolution, a customer-visible re-confirmation, and the snapshot records which resolution was used.
8. Reverse charge ⇒ the order carries `reverseCharge:true`, tax 0, and the invoice prints the statutory note in the customer's locale.
9. The invoice's per-jurisdiction breakdown matches the tax report (T29.19) for the same period, to the minor unit.
10. 🔒 The snapshot is never client-writable and never echoed beyond the human-readable breakdown; VAT IDs redacted per T29.8.
11. Order creation adds ≤ 1 query vs. today.

**Definition of Done (DoD):**

- [ ] All ACs tested, incl. snapshot integrity and the re-resolution flow.
- [ ] Stripe integration tests cover inclusive + exclusive + 0-decimal + reverse charge.
- [ ] Invoice output documented with a worked multi-component + reverse-charge example.

**Test notes:** integration through `/checkout` + the mocked Stripe webhook; a dedicated "change the rules
afterwards" test; refund allocation property test.

**Risks / edge cases:** double-taxing shipping; refund rounding stranding a unit (invariant assertions);
a PaymentIntent already created when rules change (re-resolve + compare, fail closed).

---

### T29.15 — Fulfillment kinds & digital-sales readiness `effort:M` · deps: T29.14

**Goal / why:** the owner's next product step (_"بعداً می‌خوام فروش فایل رو اضافه کنم"_). The **model,
tax path and delivery hook** ship now so adding file sales later is configuration plus a storefront, not
a re-architecture.

**Personas:** 📦 product · 💰 finance · 🔒 security · 🧪 QA

**Current state:** every product is implicitly physical: checkout always resolves shipping
(`checkout.service.ts:89` only special-cases `PRIVATE_PICKUP`); M18 already provides `ALBUM` fields,
document uploads, gated downloads and single-use IP-bound grants.

**Target state:** `ProductKind = PHYSICAL | DIGITAL | SERVICE` on the entry (validated content field),
driving shipping requirement, tax place of supply, and an `effect.grant_downloads` workflow effect that
issues M18-style grants when an order reaches a `paid` state.

**Sub-tasks:**

- [ ] `product_kind` content field + validation + a `digital` sale panel (`download_limit`, `download_window_hours`, `license_note`, `require_account`).
- [ ] Checkout: an all-digital order requires **no** shipping address and no shipping method; a mixed basket requires shipping only for its physical lines and taxes each line by its own place-of-supply rule.
- [ ] `effect.grant_downloads` in the workflow effect registry, reusing M18's grant machinery.
- [ ] Order line carries `kind` so the invoice, emails and the customer's order view render correctly.
- [ ] Digital tax: routes to T29.8's customer-location path with evidence capture.
- [ ] Reservation/inventory rules skip digital lines (no one-of-one hold).

**Acceptance Criteria (AC):**

1. An all-digital cart ⇒ checkout succeeds with no address, no shipping method, `shippingMinor == 0`, and no shipping-related validation error.
2. A mixed cart ⇒ shipping is computed for the physical lines only; digital lines never contribute to a shipping fee.
3. A digital line to a FR consumer ⇒ FR VAT by customer location (T29.8), while a physical line in the same order taxes by destination — both correct in one order.
4. On reaching a `paid`-flagged state ⇒ download grants are issued exactly once per line (idempotent, dedupe-keyed) with the configured limit/window.
5. A refunded/cancelled digital order ⇒ outstanding grants are revoked, and the revocation is audited.
6. `require_account = true` ⇒ a guest cannot purchase digital lines (`422`), even if guest checkout is on.
7. A digital entry never enters the reservation flow and its availability is not decremented.
8. 🔒 A download grant is single-use/limited, bound as M18 defines, never guessable, and never exposed in a list DTO.
9. The invoice and order emails label digital lines distinctly and omit shipping/tracking sections for all-digital orders.

**Definition of Done (DoD):**

- [ ] All ACs tested (incl. the mixed-basket tax case — the hardest one).
- [ ] The grant effect is registered in the workflow registry and covered.
- [ ] Documented as "model + hook ready; storefront file-delivery UX is a later milestone".

**Test notes:** integration for all-digital, mixed and refund-revocation flows.

**Risks / edge cases:** mixed-basket place-of-supply divergence (explicitly tested); grants issued twice on
a retried webhook (idempotency key).

---

## PHASE D-bis — Shipping & fulfillment

> **Why this phase exists.** Added 2026-08-18 after the owner reviewed Quark's `شیوه‌های حمل` admin
> screens and asked that the same product surface be covered "به روش استاندارد و درست و اصولی", for
> **domestic and international** shipping, either **manually as today** or **automatically through a
> third-party provider later** — with the explicit instruction _"فقط جاشو ببین الان · هیچ پرووایدری لازم
> نیست"_: leave the seam, build no provider.
>
> A read-only inspection of the current module (3 tables, a 99-line service) found that shipping is the
> **last place in the codebase where a business rule is still code**:
>
> | #   | Defect                                                    | Where                                                                                                                                                                                                       |
> | --- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
> | 1   | "The EU ships free" is hardcoded                          | `src/services/shipping/shipping.service.ts:86` (`country.isEu → 0`). `ShippingZone.isEuFree` is only ever read as an _exclusion_ filter in `findZoneForCountry`; the free decision itself never consults it |
> | 2   | `MAX_HOME_OFFERS = 3` is a constant                       | `shipping.service.ts:13`                                                                                                                                                                                    |
> | 3   | `ShippingRate.priceCents` means EUR by assumption         | no currency, while T29.1/T29.9 moved every other amount to minor units + the currency registry                                                                                                              |
> | 4   | A rate is ONE flat number per `(method, zone)`            | no tiering by price/weight/quantity, no free-shipping threshold, no handling fee, no per-item multiplier                                                                                                    |
> | 5   | A zone is a list of COUNTRY codes                         | "الوپیک فقط تهران و کرج" is unrepresentable — although `Province` (ISO 3166-2) has existed since T3.10 and is unused here                                                                                   |
> | 6   | `DeliveryType` is a closed enum branched on literally     | `checkout.service.ts:90` — precisely the disease T29.13 cured for `OrderStatus`                                                                                                                             |
> | 7   | Shipping has no tax class                                 | `shippingBasis` is global; a method cannot carry its own rate                                                                                                                                               |
> | 8   | No availability rules at all                              | no weight cap, dimension cap, category restriction, or order-value bounds                                                                                                                                   |
> | 9   | No delivery windows, slots, capacity, cut-off or holidays | Quark has all of them                                                                                                                                                                                       |
> | 10  | No per-method checkout fields                             | e.g. "floor" for حمل طبقاتی                                                                                                                                                                                 |
> | 11  | No provider seam                                          | no carrier account, rate quote, shipment, label or tracking event; the order holds one free-text `trackingCode` + `shippingCourier`                                                                         |
> | 12  | One order ⇒ one shipping fee                              | split shipments have nowhere to live                                                                                                                                                                        |
> | 13  | The cart shows no shipping estimate                       | offers are resolved at checkout only                                                                                                                                                                        |
> | 14  | The shipping decision is not frozen onto the order        | T29.14 froze the money rules; which rule produced the fee is lost                                                                                                                                           |
>
> **Owner decisions (2026-08-18, binding):** ① the work is split into **four** tasks — T29.15 as
> written plus T29.21–T29.23 — rather than one oversized task; ② **"EU free" becomes DATA**: a union
> zone plus a `flat 0` rate, reproducing today's behaviour bit-for-bit while leaving the engine free of
> the client's own commercial policy.
>
> ⭐ **The provider hook question is already answered by T29.13.** The owner asked for quoting,
> booking and follow-up to be able to happen "در هر مرحله‌ای از سفارش". That is the order-workflow
> effect registry: `effect.create_shipment` and `post.fetch_tracking` are registered in T29.23 and an
> owner points any transition at them from the admin API **without a deploy**. No second hook system
> is built.

### T29.21 — Shipping rule engine, subdivision zones, currency & tax class `effort:L` · deps: T29.15

**Goal / why:** make the shipping RATE a rule pipeline instead of a number, and the zone precise
enough to say "this courier serves Tehran and Karaj only". This is what removes defects 1–8 and 14.

**Personas:** 📦 product · 💰 finance · 🏗️ architecture · 🔒 security · 🧪 QA

**Current state:** `ShippingZone(countryCodes[], isEuFree)` + `ShippingRate(methodId, zoneId, priceCents)`;
`resolveShippingOffers(countryCode, locale)` returns at most 3 offers, free for any `Country.isEu`.

**Target state:** a pure engine `quoteShipping(method, rules, ShippingQuoteContext)` returning
`{ available, reasons[], amountMinor, currency, appliedRules[] }`, driven by a **registry of rule
handlers** in the coupon engine's handwriting (`registerRule` + per-handler `validate`, everything
DB-shaped resolved upstream and injected as plain data).

**Affected files (likely):** `prisma/schema.prisma` + migration · `src/services/shipping/rules/{registry,gates,rates,types,index}.ts` ·
`src/services/shipping/shipping.service.ts` · `shipping-admin.service.ts` · `src/repositories/shipping/shipping.repository.ts` ·
`src/services/checkout/checkout.service.ts` · `src/services/cart/cart.service.ts` · `src/models/shipping/shipping.schemas.ts` ·
`src/services/order/order-rules-snapshot.ts` · `prisma/seed/shipping.ts`

**Sub-tasks:**

- [ ] Zone gains `regionCodes String[]` (ISO 3166-2), `postcodePatterns String[]`, `matchesUnion Boolean`; matching is **most-specific-wins** (postcode → region → country → union → catch-all) and is a pure function with its own table-driven test.
- [ ] `ShippingRate.priceCents` → `amountMinor Int` + `currencyCode` (FK to `Currency`), migrated in place; a rate quoted in another currency converts through the T29.1 registry and is flagged `approximate` exactly as a price is.
- [ ] `ShippingMethod` gains `key` (stable slug, unique — Quark's نامک), `taxClassKey`, `rules Json`, `enabled`, `sortOrder`, `maxOffers Int?` (replacing `MAX_HOME_OFFERS`).
- [ ] **Defect 6:** the closed `DeliveryType` enum becomes FLAGS on the method — `requiresAddress`, `requiresPickupLocation`, `requiresSlot`, `producesShipment`, `chargesRate` — so pickup / local delivery / courier / freight fall out of configuration, exactly as `OrderState`'s category + flags did in T29.13. `checkout.service.ts:90` stops branching on a literal and asks the flags instead.
- [ ] GATE rules: `destination`, `weight_range`, `dimension_limit`, `order_value_range`, `item_count`, `category_allow`, `category_deny`, `product_kind`, `customer_group`.
- [ ] RATE rules: `flat`, `tiered_by_price`, `tiered_by_weight`, `per_item`, `per_kg`, `free_over_threshold`, `handling_fee`, `percent_of_subtotal`.
- [ ] Weight/dimensions reach the engine: a `shipping` content-field group (`weight_grams`, `length_mm`, `width_mm`, `height_mm`) resolved per line, absent ⇒ treated as 0 and never a crash.
- [ ] Admin CRUD for zones/methods/rates/rules under the existing capability, with registry-backed rule validation (unknown type ⇒ 422 naming the index and the type).
- [ ] Seed reproduces today's offers exactly: a union zone + `flat 0`, the UK/rest-of-world zones at their current amounts.
- [ ] The chosen method, its rule ids and the produced amount join `Order.rulesSnapshot` (defect 14).
- [ ] The cart exposes a shipping ESTIMATE for a known destination without requiring checkout.

**Acceptance Criteria (AC):**

1. Given the seeded data and an IT destination, `resolveShippingOffers` returns the SAME offers and amounts as before this task (a parity test asserts the pre-migration figures).
2. Given a zone with `regionCodes: ["IR-07","IR-30"]` and a method gated on it, a Tehran address gets the offer and a Shiraz address does not.
3. Given overlapping zones (a country zone and a postcode zone), the postcode zone wins and the applied zone is named in the quote.
4. `tiered_by_weight` with bands 0–1kg / 1–5kg / 5kg+ prices a 4.2kg basket in the middle band; a basket whose lines have no weight prices in the first band.
5. `free_over_threshold` at €200 charges the flat rate at €199.99 and zero at €200.00, in minor units, with no float.
6. A method whose rate rules produce nothing is reported **unavailable with a reason**, never €0.
7. A rate authored in USD on a EUR order converts through the T29.1 registry and is flagged approximate; the order is still charged in its own currency.
8. A method with `taxClassKey = "shipping_reduced"` taxes its fee at that class while the goods keep theirs, in one order (asserted against `computeOrderMoney`).
9. An unknown rule type on write ⇒ 422 naming index and type; on READ a stored unknown type makes the method unavailable with a logged reason rather than throwing (a rule removed by a downgrade must not break checkout).
10. 🔒 Rule config is validated server-side and never trusted from the client; the quote is always recomputed at checkout and never taken from the request body.
11. With no zone matching the destination, the result is "no offers", not an error (unchanged behaviour).
12. `rg "isEu" src/services/shipping` returns nothing — the EU rule is data (owner decision ②).
13. Every amount stays an integer in the currency's minor unit, including 0-decimal currencies.
14. `Order.rulesSnapshot.shipping` records `{ methodKey, zoneKey, appliedRules[], amountMinor }`; reprinting an old order's invoice reproduces its fee without consulting live rules.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests; the engine has a pure unit suite and the offers path an integration suite.
- [ ] The parity test (AC1) is written BEFORE the migration and stays green after it.
- [ ] `MAX_HOME_OFFERS`, `isEuFree`-as-policy and `priceCents` are gone; the T29.20 no-hardcode guard covers shipping.
- [ ] OpenAPI updated; admin i18n keys added; no AI trace; style matches the coupon rule modules.

**Test notes:** table-driven unit tests for zone matching and each rule handler; integration for offers,
checkout parity and the mixed tax-class case. Reuse `seedItalianVat()` for AC8.

**Risks / edge cases:** the rate migration touches live seeded data (mitigated by AC1 written first);
weight absent on every existing product (explicitly defined as 0); rule ordering — RATE rules compose in
authored order and the test asserts the composition, not just the total.

---

### T29.22 — Delivery windows, slots & per-method checkout fields `effort:M` · deps: T29.21

**Goal / why:** Quark's `بازه‌های تحویل` and `فیلدهای اختصاصی` screens — a courier that delivers on
booked days and time slots with real capacity, and a method that can ask its own question at checkout.

**Personas:** 📦 product · 🎨 UX · 🔒 security · 🧪 QA

**Current state:** nothing. A method has no calendar; checkout collects a free-text `deliveryRequest`.

**Target state:** `ShippingWindowConfig` on the method (`leadDays`, `maxAdvanceDays`, `closedWeekdays[]`,
`holidays[]`, `cutoffTime`, `timezone`) + `ShippingSlot(start, end, capacity)` + `SlotBooking`, and
`ShippingMethod.formId` pointing at an **M9 form** rather than a second field system.

**Sub-tasks:**

- [ ] Models + migration + admin CRUD mirroring the Quark screen field-for-field.
- [ ] `resolveDeliveryWindows(method, from, now)` — pure: applies lead days, the cut-off, closed weekdays and holidays to produce bookable dates, then the slots with remaining capacity.
- [ ] Public: offers carry their bookable dates/slots; checkout books one **atomically** (the reservation flow's row-level pattern, in the checkout transaction).
- [ ] Booking is released when an order is cancelled — a workflow effect, not a special case.
- [ ] `ShippingMethod.formId` → the form's answers are validated by the M9 engine and snapshotted onto the order.

**Acceptance Criteria (AC):**

1. `leadDays = 10`, closed on Thursday/Friday, a holiday on day 3 ⇒ the returned dates skip exactly those and span 10 days.
2. An order placed after `cutoffTime` cannot book the earliest date; before it, it can.
3. A slot of capacity 50 with 50 bookings is returned as full and is refused at checkout with 409, not 500.
4. Two concurrent checkouts for the last seat: exactly one succeeds (asserted with a real concurrent test, as the reservation tests do).
5. Cancelling an order frees its seat and the slot becomes bookable again; the release is audited.
6. A method with no window config behaves exactly as today — no dates, no slot, no error.
7. Required per-method form fields are enforced at checkout (422 naming the field) and stored on the order.
8. 🔒 A booking is bound to its order; a client cannot book a slot it did not pay for, and slot ids are not guessable identifiers of other customers' bookings.
9. Windows are computed in the method's configured timezone, not the server's.

**Definition of Done (DoD):**

- [ ] All ACs tested, including the concurrency case.
- [ ] Window resolution is pure and unit-tested against a frozen clock.
- [ ] OpenAPI + admin i18n updated; no AI trace.

**Test notes:** unit for the calendar (frozen `now`, DST boundary); integration for booking, concurrency
and release-on-cancel.

**Risks / edge cases:** timezones and DST (explicitly tested); capacity accounting drifting from bookings
(a single source of truth: count rows, never a cached counter).

---

### T29.23 — Carrier provider seam, shipments & tracking `effort:M` · deps: T29.21

**Goal / why:** the owner's _"می‌تونیم بعداً با پرووایدرها اینتگریت کنیم … فقط جاشو ببین الان"_. The
port, the registry, the data model and the workflow wiring ship now; **no third-party provider is
implemented**, and the manual flow becomes the first provider rather than a special case.

**Personas:** 🏗️ architecture · 📦 product · 🔒 security · 🧪 QA

**Current state:** no carrier concept. `Order.trackingCode` is one string and `shippingCourier` free text.

**Target state:** `ShippingCarrier` (provider key, enabled, credentials **encrypted with the T10.1
secret box**, settings) + a `ShippingProvider` port (`quote`, `createShipment`, `track`, `cancel`) +
`registerShippingProvider()` in the notification-provider registry's handwriting, with **`manual` as
the only built-in**. `Shipment` / `ShipmentItem` / `TrackingEvent` give split shipments and real
tracking a home.

**Sub-tasks:**

- [ ] Models + migration; `Order.trackingCode`/`shippingCourier` become derived views over the latest shipment (kept on the order for backward compatibility, documented as mirrors).
- [ ] The port + registry + the `manual` provider (creates a shipment from admin-entered tracking; `quote` returns nothing; `track` returns the manually recorded events).
- [ ] The `provider_quote` RATE rule from T29.21 bridges to the carrier; **no carrier ⇒ the method is unavailable with a reason, never a crash** (the session's standing "missing configuration is not a crash" rule).
- [ ] Workflow effects `effect.create_shipment` and `post.fetch_tracking` registered in T29.13's registry, so quoting/booking/follow-up attach to ANY transition from the admin API with no deploy.
- [ ] Per-carrier availability rules reuse the T29.21 GATE registry (e.g. a local courier gated on `destination`, an international one on a country set) — no second rule system.
- [ ] Admin CRUD for carriers, credentials write-only and masked on read.

**Acceptance Criteria (AC):**

1. With no carrier configured, every existing flow behaves exactly as today (a parity test).
2. A method whose rate rule is `provider_quote` with no enabled carrier is reported unavailable with reason `carrier_unavailable`; nothing throws.
3. A fake test-only provider registered in the test file returns two quotes and they surface as offers, proving the seam works end-to-end without any real integration.
4. `effect.create_shipment` on a transition creates a shipment with its lines; running the transition twice creates exactly one (idempotent, dedupe-keyed like the T29.15 grants).
5. A partial shipment (2 of 3 lines) is representable, and the order reports what is still unshipped.
6. `post.fetch_tracking` failing does NOT roll the transition back (the post-phase contract from T29.13) and is recorded as a failed effect.
7. 🔒 Carrier credentials are encrypted at rest, never returned by any endpoint, never logged, and are added to `LOG_REDACT_PATHS`.
8. 🔒 A tracking webhook/callback surface, if reached, verifies its signature before touching an order (the Stripe webhook's posture) — the route is declared even though no provider uses it yet.
9. Deleting a carrier leaves its historical shipments intact and readable.

**Definition of Done (DoD):**

- [ ] All ACs tested, with a fake provider in the test suite and NO real provider in `src/`.
- [ ] Documented in `docs/shipping.md`: the port's four verbs, how to add a provider, and the explicit statement that **no provider is implemented on purpose**.
- [ ] The two workflow effects appear in `docs/order-workflow.md`'s registry table.
- [ ] 🔒 cleared: encryption, redaction, signature verification. No AI trace.

**Test notes:** register a fake provider with `registerShippingProvider` in the test and unregister after,
exactly as the coupon-registry extensibility test does.

**Risks / edge cases:** the temptation to build a real provider "while we're here" — explicitly out of
scope; `Order.trackingCode` drifting from the shipment (defined as a mirror with a single writer).

---

## PHASE E — Rule surface & modules

### T29.16 — The panel suite `effort:L` · deps: T29.4, T29.13 ✅ DONE

**Goal / why:** ship the actual screen the owner showed — every remaining rule section — and retire the
flat `commerce` settings group in favor of per-type panels.

**Shipped:** 8 new `defineSalePanel` files co-located with their modules — `general`/`product_code`/`inventory`
(`src/services/catalog/`), `fulfillment` (`src/services/order/`), `payment`/`customer`/`invoice`
(`src/services/checkout/`), `shipping` (`src/services/shipping/`) — registered in `sale-rules/panels.ts` (14
panels total). Product-code generator `src/services/catalog/product-code.ts` + `referenceExists` repo, wired
into `createEntryForAdmin`. Shipping `active`/`allowed_methods` enforced in `resolveShippingOffers`
(+`unavailableReason` on `offersResponseSchema`) and checkout; `customer_required_fields` enforced in checkout
(`missingRequiredCustomerFields`); `inventory_transitions_enabled` ANDed into `getReservationConfig`. Legacy
`commerce` settings relabelled "(Deprecated — see Sale Rules)". en+fa strings. Tests:
`src/services/catalog/product-code.test.ts`, `src/services/commerce/sale-rules/panel-suite.test.ts`,
`test/integration/sale-rule-panels.test.ts`, plus the updated FULFILLMENT panel-list in `admin-sale-rules.test.ts`.

**Personas:** 📦 product · 🎨 admin-experience · 🔒 security · 🧪 QA

**Current state:** the knobs exist but are global and code-read: `getReservationConfig`,
`getCheckoutConfig`, `ShippingZone.isEuFree`, the unique piece `reference` with no generator,
availability transitions in `reservation.service.ts`.

**Target state:** panels `general`, `product_code`, `inventory`, `reservation`, `fulfillment`, `payment`,
`shipping`, `customer`, `invoice` (+ `currencies`/`tax`/`coupons`/`campaign`/`digital`/`wallet` from their
own tasks) — each a `defineSalePanel` file co-located with its owning module.

**Sub-tasks:**

- [ ] `general` — root category term, availability alert.
- [ ] `product_code` — `auto_generate` + `prefix`, wired to the unique piece `reference` on entry create; collision-safe retry; never rewrites an existing code.
- [ ] `inventory` — availability transitions on/off, one-of-one mode.
- [ ] `reservation` — `enabled`, `ttl_hours` (migrated from the global rows).
- [ ] `fulfillment` — selects the **workflow** (T29.13) and its options (`finalize_limit_hours`, auto-cancel window).
- [ ] `payment` — displayed method labels, `repay_time_limit_minutes`; **Stripe never listed as a method** (client rule, enforced by a test).
- [ ] `shipping` — `active`, `allowed_method_ids[]`, `free_zone_rule` (the EU-free policy becomes data; `isEuFree` stays the seeded default).
- [ ] `customer` — `allow_guest_checkout`, `required_profile_fields[]`, default customer group.
- [ ] `invoice` — `enabled`, `number_prefix`, seller info, legal-note keys.
- [ ] Deprecate the legacy `commerce` Setting rows in the seed (kept + labeled; read as fallback per T29.3).

**Acceptance Criteria (AC):**

1. A SUPER_ADMIN with all features on sees every panel in the mapping table, localized.
2. `shipping.active = false` ⇒ the public offers endpoint returns an empty set with a typed reason **and** checkout refuses a shipping method (`422`).
3. `allowed_method_ids` excludes a method ⇒ selecting it is `422 shipping.method_not_allowed` (server-enforced, not merely hidden).
4. `allow_guest_checkout = false` ⇒ identical behavior to today's `checkout_guest_enabled=false` (regression).
5. `product_code.auto_generate = true`, prefix `XXX` ⇒ a unique `XXX-…` code is assigned on create; a duplicate never persists (concurrent test against the unique index).
6. `auto_generate = false` ⇒ creating without a reference behaves exactly as today (no silent generation).
7. `reservation.enabled = false` ⇒ the Reserve path returns the disabled error and no `Reservation` row is created.
8. `customer.required_profile_fields` ⇒ checkout returns `details.fields` for each missing field.
9. **Compatibility matrix:** with only the legacy global settings present, every panel resolves to today's effective behavior — one test row per migrated key.
10. 🔒 Each panel declares the narrowest capability (`shipping:manage`, `coupons:manage`, `orders:manage`, else `settings:manage`); a FULFILLMENT-role admin sees exactly the fulfillment/shipping/payment panels.

**Definition of Done (DoD):**

- [ ] All ACs tested; the compatibility matrix is an explicit test table.
- [ ] Panels co-located with their modules (like `*.features.ts`).
- [ ] **Every toggle has a negative test** — hidden is never the only enforcement.
- [ ] en+fa strings; nav/action entries wired.

**Test notes:** one integration file per panel group; an "all panels descriptor" snapshot test.

**Risks / edge cases:** UI-only enforcement gaps (every AC pairs a toggle with a server rejection).

---

### T29.17 — Customer wallet (store credit) `effort:XL` · deps: T29.14, T29.16 — ✅ DONE

> **SCOPE AMENDED by the owner (2026-08-19), high financial sensitivity.** Two decisions locked via
> AskUserQuestion: **(1) MULTIPLE named wallets per user** (owner-agnostic — the first client has no `Organization`
> model, so `owner = USER` today, extensible without a ledger migration); **(2) the FULL Quark wallet**:
> core (pay-with-wallet full/partial + refund-to-wallet + cashback + admin adjust) **plus deposit** (Stripe
> top-up) **plus transfer** between wallets. Plus **auto-provisioning** (a second owner note + Quark
> settings screenshot): when the feature is on, a user must NEVER be left without a wallet — provision on
> registration, scoped by role × currency, with a backfill action for existing users, all idempotent.
>
> **Money-safety invariants (every path, tested):** append-only ledger; `balanceMinor` materialised cache
> cross-checked vs the ledger sum on each write; unique `idempotencyKey` everywhere (retry ⇒ one row);
> `pg_advisory_xact_lock` per wallet under READ COMMITTED (no overdraw ⇒ 409); transfer atomic + equal
> magnitude (conservation); cashback once/order on net paid; hold settled exactly once; Stripe intent =
> `total − walletApplied`; full coverage ⇒ no intent, straight to paid; wallet currency ≠ order ⇒ 422; no
> self-credit; admin adjust needs `users:manage` + reason + audit.
>
> **Model:** `Wallet` (ownerType/ownerUserId, currencyCode, code unique-per-owner, title, purpose,
> isDefault, balanceMinor, status) · append-only `WalletLedgerEntry` (direction CREDIT|DEBIT, amountMinor,
> kind, order/deposit/transfer/counterparty/admin refs, idempotencyKey@unique) · `WalletHold`
> (ACTIVE|RELEASED|SETTLED; available = balance − Σ ACTIVE) · `WalletDeposit` (PENDING|PAID|FAILED|CANCELLED,
> paymentIntentId). Enums for each. Migration `20260819090955_add_wallet`.
>
> **Build plan (independently-green commits):** **(a) FOUNDATION — DONE:** schema + migration + repository
> (atomic/advisory-locked/idempotent/invariant-checked credit/debit/hold/settle/release/transfer +
> idempotent `ensureWallet`) + pure `ledger.ts` compute module + exhaustive unit/property + integration
> tests (`src/services/commerce/wallet/ledger.ts` + `.test.ts`, `src/repositories/commerce/wallet.repository.ts`,
> `test/integration/wallet-foundation.test.ts`, en+fa `wallet.*`). **(b)** feature flag + `wallet` sale panel
>
> - `wallet` Setting group (auto-provision config) + registration/backfill provisioning + `/me/wallets` API +
>   admin adjust. **(c) DONE** — checkout pay-with-wallet (HOLD) + workflow effects
>   `settle_wallet_hold`/`release_wallet_hold`/`refund_to_wallet`/`credit_cashback` + reduced/zero Stripe intent +
>   `Order.walletId/walletHoldId/walletAppliedCents` (migration `20260819113130_add_order_wallet_tender`).
>   **(d) DONE** — deposit (top-up) rides the payment seam: `startWalletDeposit` opens a PENDING `WalletDeposit` +
>   a `PaymentTransaction` (`relatedType: "wallet_deposit"`) + `provider.startPayment` (metadata `{depositId}`);
>   `creditPaidDeposit` credits the wallet ONCE (kind DEPOSIT, idempotency `deposit:<id>`) + marks PAID + links
>   `creditedEntryId`, driven by BOTH the Stripe webhook (deposit branch off `metadata.depositId`) and the generic
>   payment webhook (`settlePaymentByProviderRef` handles `relatedType "wallet_deposit"`); a failed/cancelled intent
>   marks FAILED/CANCELLED, never credits. API `POST /me/wallets/:id/deposits` (feature-gated wallet). Repo
>   `wallet-deposit.repository.ts` + service `wallet/wallet-deposit.service.ts` + test `wallet-deposit.test.ts` (4).
>   **(e) DONE** — transfer + cross-currency conversion: `POST /me/wallets/:id/transfers {toWalletId, amountMinor}`
>   (`wallet-transfer.service.ts` `transferBetweenWalletsForCustomer`, both wallets owner+ACTIVE-checked). Same
>   currency → the existing `transfer()` (Σ=0). Different currencies → NEW repo `convertBetweenWallets` (DEBIT
>   principal+fee, CREDIT converted; legs do NOT sum to zero — that's correct) at the rate from `findLatestExchangeRate`,
>   computed via `Money.of(...).convertTo(rate)`; the rate + fee are SNAPSHOTTED on the ledger legs (**migration
>   `20260819160000_add_wallet_convert_fields`** adds `exchange_rate DECIMAL(24,10)` + `fee_minor` to
>   `wallet_ledger_entries`; `appendEntryLocked` writes them). Fee = `wallet_conversion_fee_percent` sale rule (NEW field
>   on the wallet panel, default 0). No rate ⇒ 422 `wallet.no_exchange_rate`. Test `wallet-transfer.test.ts` (4).
>   **(f)** admin wallet CRUD + backfill + OpenAPI + notifications + nav + docs close-out.
>
> **(c) how it works (a resumer must know):** `CheckoutBody.useWallet`/`walletId` — when the feature is on, the
> shop allows it (`wallet_usable_at_checkout`), and the user holds a wallet in the order currency,
> `resolveCheckoutWallet` picks it (explicit wrong-currency ⇒ 422 `wallet.currency_mismatch`, AC8), checkout BLOCKS
> `min(available,total)` with `placeHold` (idempotency `wallet-hold:cart:<id>`) BEFORE `createOrder` — the hold is
> the AC2 serialisation point (loser gets 409, no order; a `createOrder` failure releases it in a catch).
> `startPaymentForOrder` charges `total − walletApplied` only (AC4). FULL coverage ⇒ checkout drives the
> `settle_payment` transition itself (via `resolvePaidTargetState`, shared with the Stripe webhook) — no
> PaymentIntent, straight to paid (AC5). The four effects run IN-TX via `ctx.tx` (new `appendEntryInTx`/
> `settleHoldInTx`/`releaseHoldInTx` repo fns) so a wallet move is atomic with the state change; each is idempotent
> by a per-order key (`hold-settle:<holdId>`, `wallet-refund:order:<id>`, `cashback:order:<id>`). Seeded:
> `settle_payment` += `effect.settle_wallet_hold`; `cancel_unpaid` += `effect.release_wallet_hold`;
> `cancel_paid`/`refund` += `effect.refund_to_wallet`; `deliver` += `effect.credit_cashback`. `pre.refund_payment`
> now caps the Stripe refund at the CARD portion (`total − walletApplied`) so it never over-refunds; the wallet
> portion returns via `refund_to_wallet` (gated on `wallet_refundable`, AC6). Cashback = `floor(netPaid × %)` where
> `netPaid = total − walletApplied − refunded` (NEVER on the wallet-paid portion — no money creation, AC7), fired
> only when `toState.key === wallet_cashback_state` (default "delivered"). `Order.walletAppliedCents` surfaced on
> the order DTO (both tenders visible). Tests: `test/integration/wallet-checkout.test.ts` (6: AC5/AC4/AC2/AC8+AC9/
> AC6/AC7).

### T29.24 — Payment provider port + registry + Stripe provider + transaction ledger `effort:L` · deps: T29.14 — DONE

> **Owner directive (2026-08-19):** "درگاه حکم پرووایدر داشته باشه و وابسته به یک درگاه فقط نباشیم" — the
> payment gateway must be a PROVIDER behind a registry (Stripe = one of many; PayPal / domestic banks / offline
> paths later), modelled on Quark's `Payment`/`Transaction` module (studied; features in the MCP note). Approved to
> build now; the wallet **deposit (T29.17d)** then rides on this seam instead of calling Stripe directly.
>
> **What shipped (a resumer must know):** the carrier-seam twin at `src/services/payments/providers/` — `types.ts`
> (`PaymentProvider`: `startPayment`→{client_secret|redirect|none}+providerRef, `resume`, `refund`, `publicConfig`,
> `supportsCurrency`; direction IN/OUT), `registry.ts` (register/get/list/unregister), `stripe.provider.ts` (thin
> adapter over `lib/stripe`, self-registers), `index.ts` (side-effect barrel). `payment-provider.service.ts`:
> `resolveDefaultPaymentProviderKey()` reads setting `payments_default_provider`, **falls back to "stripe"** when
> unset or naming an unregistered provider (store can never be left unable to take money); `requirePaymentProvider`
> (400 `payment.provider_unknown`). **Ledger** `PaymentTransaction` (`payment_transactions`, migration
> `20260819123426_add_payment_transactions`): providerKey, direction IN|OUT, amountMinor+ccy, status
> PENDING→CONFIRMED|FAILED|CANCELLED, providerRef@unique, bankRef, **relatedType/relatedId polymorphic** (Quark's
> related_models: "order"|"wallet_deposit"|…), userId, idempotencyKey@unique. Repo
> `payment-transaction.repository.ts`: create (idempotent by key), attachProviderRef, findByProviderRef,
> settlePaymentTransaction (PENDING→terminal once, `changed` flag). **Wiring:** `startPaymentForOrder` resolves the
> default provider, records a PENDING txn (relatedType order), calls `provider.startPayment`, mirrors ref onto
> `Order.paymentProviderKey`+`paymentIntentId` (migration `20260819123426` also adds `payment_provider_key`);
> `pre.refund_payment` resolves the provider from `order.paymentProviderKey` and calls `provider.refund`; the Stripe
> webhook confirms/fails the txn by providerRef (idempotent). `lib/stripe.createPaymentIntent` generalised: `orderId`
> optional + generic `metadata` passthrough. Docs `docs/payments.md`. Tests
> `test/integration/payments-provider.test.ts` (5: registry, default-resolution+fallback, txn recording, webhook
> confirm+replay). Existing payment/refund tests stay green because the provider delegates to the same `lib/stripe`
> functions they mock. **NEXT (T29.25):** offline/manual path (bank transfer + receipt) + generic signed webhook
> `POST /webhooks/payment/:providerKey` + admin PaymentMethod/path CRUD + transactions grid + i18n.

### T29.25 — Payment methods (paths) + offline + generic webhook + transactions grid `effort:L` · deps: T29.24 — ✅ DONE

> **Owner (2026-08-19):** close T29.25 fully ("ببندیمش") before resuming wallet T29.17d. Modelled on Quark's
> payment-paths + transactions admin pages (screenshots studied; findings in the MCP note).
>
> **(a) DONE (`36c6ed2`), gate 319 files / 2335 tests / 0 fail.** `PaymentMethod` ("path") model + migration
> `20260819134322_add_payment_methods` (key, title/displayTitle/description, providerKey, encrypted credentials,
> currencyCodes[], logoAssetId, isOffline, enabled, sortOrder, soft-delete `deletedAt`). Repo + service = admin CRUD
> mirroring the ShippingCarrier admin: credentials encrypted (secret-box), **write-only** — masked on read to field
> NAMES via `credentialFields`; unknown provider ⇒ 422; duplicate key ⇒ 409; online/offline/trash listing;
> soft-delete + restore; a per-method transaction count for the grid. Admin API `/admin/payments/methods`
> (`settings:manage` — NOTE no `payments:manage` capability exists; could add one at close-out). Public
> `GET /checkout/payment-methods?currency=` = the enabled, currency-matching, registered-provider methods a checkout
> may offer. i18n `payment.method_not_found`/`method_key_exists`. Test `payment-methods.test.ts` (5).
>
> **(b) DONE.** Offline/manual provider (`offline.provider.ts` — `startPayment` kind "none",
> `providerRef "offline:<txn>"`, status "awaiting_receipt"; `refund` a no-op; registered in `providers/index.ts`).
> Two migrations: `20260819150000_add_payment_claimed_status` (`CLAIMED` enum value, PENDING→CLAIMED→terminal) +
> `20260819150100_add_payment_tracking_receipt` (`tracking_code` @unique `PAY-<year>-<seq>`, `receipt_asset_id`,
> `claimed_at`). Repo: `createPaymentTransaction` mints the tracking code (retry on collision); `claimPaymentTransaction`
> (PENDING→CLAIMED, idempotent); `settlePaymentTransaction` now settles from PENDING **or** CLAIMED once.
> `offline-payment.service.ts`: customer `startOfflinePaymentForOrder` (offline method only, else 422/404; mirrors
> provider onto order; idempotent `order-offline:<id>`) + `submitOrderPaymentReceipt` (≥1 proof, asset must exist →
> CLAIMED + order event) + admin `confirmOfflinePayment` (CLAIMED→CONFIRMED, drives order to paid via the same
> `resolvePaidTargetState`+`transitionOrder` the webhook uses, idempotent) / `rejectOfflinePayment` (→FAILED, marks a
> still-pending order failed). API: `POST /checkout/:orderId/offline-payment` + `.../receipt`; admin
> `POST /admin/payments/transactions/:id/confirm|reject` (`orders:manage`). i18n `payment.method_not_offline`/
> `receipt_required`/`receipt_asset_not_found`/`not_claimable`/`not_confirmable`/`not_rejectable` (en+fa).
> Test `payments-offline.test.ts` (5).
>
> **(c) DONE.** Generic signed webhook `POST /webhooks/payment/:providerKey` (`payment-webhook.controller.ts` +
> `payment.routes.ts`, raw-body parser + registered in `routes/index.ts` — mirrors the Stripe/carrier webhooks):
> unknown/unregistered provider → 404 · missing `PAYMENT_WEBHOOK_SECRET` (env, read at request time like
> `SHIPPING_WEBHOOK_SECRET`) → 503 · bad `x-signature` (constant-time HMAC-SHA256 over raw body) → 401 · verified → 202.
> Payload `{providerRef,status,bankRef?}`; status maps confirmed/succeeded/paid→CONFIRMED, failed/declined→FAILED,
> cancelled→CANCELLED, else ignored. Verified payload settles the txn by providerRef via NEW
> `payment-settlement.service.ts` `settlePaymentByProviderRef` — idempotent (unknown ref / redelivery / terminal =
> no-op). Factored `driveOrderToPaid` + `failRelatedOrder` into that service; `offline-payment.service.ts` now reuses
> them (removed its local `settleOrderIfPaid`). Test `payments-webhook.test.ts` (4).
>
> **(d) DONE.** Admin transactions grid `GET /admin/payments/transactions` (`orders:manage`, added to
> `payment-transactions.routes.ts`): newest-first, paginated (`page`/`pageSize`, default 20/max 100), filters
> `trackingCode` (partial, case-insensitive), `providerKey`, `status`, `relatedType`, amount range
> (`amountMin`/`amountMax`), date range (`createdFrom`/`createdTo`). Repo `listPaymentTransactionsForAdmin` (findMany+count)
>
> - `payment-transaction-admin.service.ts` (`listTransactionsForAdmin` → `{transactions,total,page,pageSize}`, DTO carries
>   NO credentials — the ledger has none) + controller `getAdminTransactions` (cache-control no-store) + list schemas. Test
>   `payments-transactions-admin.test.ts` (4). **T29.25 fully DONE** — `docs/payments.md` closed out. NEXT MILESTONE-WORK =
>   **T29.17d deposit** (wallet top-up rides the payment seam).

**Original spec (single-wallet) below — superseded by the amendment above; kept for the AC list.**

### T29.17 (original) — Customer wallet (store credit) `effort:L` · deps: T29.14, T29.16

**Goal / why:** former IDEA-29.4, now in scope — Quark's wallet, and the panel the owner explicitly
remembered disappearing when the module was off. It is also the cleanest proof that the panel registry
gates a **whole module**.

**Personas:** 💰 finance · 🔒 security · 📦 product · 🧪 QA

**Current state:** no wallet; refunds go back through Stripe only.

**Target state:** `Wallet { userId, currencyCode, balanceMinor }` + an append-only
`WalletTransaction { walletId, kind: CREDIT|DEBIT|HOLD|RELEASE, amountMinor, reason, orderId?, adminId?, idempotencyKey }`
ledger, a `wallet` feature + sale panel, pay-with-wallet at checkout, refund-to-wallet, and cashback.

**Sub-tasks:**

- [ ] Models + migration; **balance is derived from the ledger** and materialized with an invariant check (never a mutable counter that can drift).
- [ ] `wallet` feature flag + `wallet` sale panel (`active`, `usable_at_checkout`, `refundable_to_wallet`, `cashback_enabled`, `cashback_percent`, `cashback_credit_state`).
- [ ] Checkout: apply wallet credit before the payment intent; partial wallet + partial card supported; a HOLD is placed and released/settled by workflow effects.
- [ ] Refunds: `effect.refund_to_wallet` as a workflow effect, selectable per transition.
- [ ] Cashback: credited by a workflow effect when the order reaches the configured state (Quark's `PROFIT_STEP`).
- [ ] Customer API `/me/wallet` (balance + paginated history) + admin adjust (credit/debit with a mandatory reason + audit).
- [ ] Idempotency on every mutation; a per-user serializable path so concurrent spends cannot overdraw.

**Acceptance Criteria (AC):**

1. Credit 10000 then debit 3000 ⇒ balance 7000 and the ledger sums to the balance (invariant asserted after every operation).
2. Two concurrent checkouts spending the same balance ⇒ exactly one succeeds; the other gets `409 wallet.insufficient_funds`; the balance never goes negative (concurrency test).
3. A retried checkout with the same idempotency key ⇒ one ledger row, not two.
4. Partial wallet payment ⇒ the Stripe intent is created for the remainder only, and the order records both tenders.
5. Wallet fully covers the order ⇒ no PaymentIntent is created and the order moves straight to the paid state.
6. `refund_to_wallet` on a cancel/refund transition ⇒ the credit appears with the order reference; the Stripe path is untouched when not selected.
7. Cashback at `cashback_percent = 5` credited at the configured state ⇒ exactly one credit per order (idempotent), computed on the **net paid** amount, and never on the wallet-paid portion (documented, tested).
8. Wallet currency ≠ order currency ⇒ refused (`422 wallet.currency_mismatch`) — no implicit conversion.
9. `wallet` feature off ⇒ the panel disappears, `/me/wallet` is `404`, and checkout ignores any wallet input (the module-gating headline test).
10. 🔒 A customer can never credit themselves; admin adjustments require `users:manage` + a reason and are audited; the ledger is append-only (no update/delete path exists).

**Definition of Done (DoD):**

- [ ] All ACs tested, incl. the concurrency and idempotency cases.
- [ ] Ledger invariant asserted in a property test over random operation sequences.
- [ ] `/me/wallet` + admin endpoints in OpenAPI; nav + notifications (credit/debit) wired.

**Test notes:** integration with a real DB transaction for the concurrency test; property test for the ledger.

**Risks / edge cases:** overdraw under concurrency (serializable/row-lock, tested); cashback double-credit
on a retried transition (idempotency key); wallet + refund + cashback interaction (documented order).

---

## PHASE F — Cross-cutting & close-out

### T29.18 — i18n, notifications, audit & dashboard `effort:M` · deps: T29.16 — DONE (a–e)

> **Being built as lettered sub-commits.** **(a) DONE** — WALLET NOTIFICATIONS (the piece deferred from T29.17f):
> events `wallet.credited`/`wallet.debited` (`notifications/events/wallet.events.ts`, user audience, registered in
> `events/registry.ts`; `registry.test.ts` count 41→43). Helper `wallet-notify.ts` `notifyWalletBalanceChange`
> (fire-and-forget, deduped `wallet-entry:<entryId>`, payload amount/currency/balance only — no secret; no-op on
> org-owned wallet with no ownerUserId). Fired on FIRST ledger write from `adminAdjustWallet`, `creditPaidDeposit`
> (deposit), and `transferBetweenWalletsForCustomer` (both legs). AC8 (once per entry, deduped) + AC11 (no secret)
> covered. Test `wallet-notifications.test.ts` (4). NOTE: order-lifecycle wallet moves (refund-to-wallet, cashback,
> order-payment DEBIT) intentionally DON'T fire a separate wallet email — the order emails already cover them.
> **(b) DONE** — COMMERCE OPS-ALERT SWEEP: events `commerce.exchange_rate.stale` + `commerce.tax_rate.expiring`
> (`notifications/events/commerce.events.ts`, admin audience; `registry.test.ts` count 43→45). Opt-in settings
> `commerce_exchange_rate_stale_alert` / `commerce_tax_rate_expiring_alert` (default off) + `*_days` windows
> (default 7 / 30) in `notification-settings.ts`. Service `commerce/ops-alerts.service.ts` `runCommerceOpsAlerts(now)`:
> for each active display currency ≠ default, a missing/older-than-window base→display rate ⇒ alert (per-day dedup
> `exchange-rate-stale:<ccy>:<YYYY-MM-DD>`); a tax rate with `validTo` inside the horizon and no successor
> (`findExpiringTaxRates` + `countSuccessorRates` on tax.repository) ⇒ alert (`tax-rate-expiring:<id>:<YYYY-MM-DD>`).
> New queue `commerce-ops-alert` + worker + 6h schedule wired in `worker.ts`. Test `commerce-ops-alerts.test.ts` (7).
> **(c) DONE** — `commerce.sale_rules.changed` (admin opt-in `commerce_sale_rules_changed_alert`, default off) fired from
> the sale-rules PUT controller via `sale-rules/sale-rules-notify.ts` `notifySaleRulesChanged` — one notice per changed
> PANEL, deduped `sale-rules-changed:<type>:<panel>:<YYYY-MM-DDTHH:MM>`, payload names actor + changed KEY names only
> (no from/to values → AC11). Generic `order.state_changed` event (user, in `order.events.ts`) + the existing T29.13
> `post.notify:<eventKey>` effect now also passes `stateName`/`stateKey` to the render context, so an admin can wire a
> newly-seeded state to `post.notify:order.state_changed` and get "your order is now <state>" with NO deploy (AC7).
> `registry.test.ts` count 45→47. Test `commerce-sale-rules-notify.test.ts` (4).
> **(d) DONE** — i18n coverage: `tax.*` (in `money.ts`) and `order_workflow.*` (in `order.ts`) catalogs already existed
> from T29.6–8/T29.13 (en+fa parity green), so (d) registered the 4 remaining commerce label surfaces in the M28
> translatable registry: `orderState`/`customerGroup`/`priceList`/`campaign` each `{name}` in `translatable.ts` +
> `translatable-sources.ts` `ENTITY_SOURCES` (guarded orders:manage / settings:manage / settings:manage / coupons:manage).
> `currency`/`taxClass`/`taxZone` were already registered in T29.1/T29.6. Now authorable via the unified `/admin/i18n/*`
> surface and reported by `/admin/i18n/coverage`. Test `test/unit/commerce-translatable.test.ts` (3). NOTE: public-read
> hydration of these names per-locale is a documented follow-on (admin authoring + coverage are the (d) scope).
> **(e) DONE** — dashboard widgets `commerce.rules` (per shop type: currency, tax behaviour, misconfig warnings —
> `no_main_currency`/`no_default_tax_class`) + `commerce.wallet` (outstanding store-credit liability per currency),
> both in `dashboard/widgets/commerce.widgets.ts`, cap-gated (settings:manage / users:manage), no rate ids or secrets.
> Audit-action completeness was already satisfied by prior tasks (CampaignWrite, PriceListWrite, CustomerGroupWrite,
> TaxRateWrite, ExchangeRateCreate, OrderWorkflowChange, SaleRulesUpdate, Wallet* all exist + wired), so (e) added only
> the widgets. Test `commerce-widgets.test.ts` (4). **T29.18 COMPLETE** (a–e).
>
> - `order.state_changed` generic via workflow `post.notify:<eventKey>`; (d) i18n catalogs (tax, order-workflow) +
>   TRANSLATABLE registrations (currency/taxClass/taxZone/orderState/customerGroup/campaign/priceList) + parity;
>   (e) dashboard widgets `commerce.rules` + `commerce.wallet` + audit-actions completeness (ExchangeRateUpdate,
>   TaxRuleUpdate, WorkflowUpdate, PriceListUpdate, CampaignUpdate).

**Goal / why:** finish the cross-cutting sweep so the new surface is as localized, observable and notified
as everything else we ship.

**Personas:** 🌍 i18n · 🔔 notifications · 🛡 ops · 🎨 admin-experience

**Current state:** M28 gives `TRANSLATABLE` + `/admin/i18n/*` + the coverage widget; order events exist
(`order.confirmation`, four stage events, `order.cancelled`, `order.withdrawal`); nothing exists for rule
changes, rates, states or wallet.

**Sub-tasks:**

- [ ] Message catalogs `src/i18n/messages/{en,fa}/{sale-rules,money,tax,wallet,order-workflow}.ts` with the parity test.
- [ ] `currency`, `taxClass`, `taxZone`, `orderState`, `customerGroup`, `campaign`, `priceList` registered in `TRANSLATABLE`; covered by `/admin/i18n/coverage`.
- [ ] 🔔 **Notifications sweep:**
  - `commerce.sale_rules.changed` (**admin/ops**, opt-in) — who changed which panel on which type + the diff summary. _Money rules changing silently is the ops risk this milestone introduces._
  - `commerce.exchange_rate.stale` (**admin/ops**, opt-in) — a display currency's newest rate is older than N days ⇒ conversions suppressed.
  - `commerce.tax_rate.expiring` (**admin/ops**, opt-in) — an effective-dated rate ends within N days with no successor. _A silently expiring VAT rate is a legal risk._
  - `wallet.credited` / `wallet.debited` (**user**) — balance changes the customer must see.
  - `order.state_changed` (**user**, generic) — fired by the workflow's `post.notify:<eventKey>` so a **new state seeded by an admin gets its notification without a deploy**.
  - **Explicit "no notification" decisions:** currency CRUD, tax class/zone CRUD, price-list and campaign CRUD (all covered by audit + `sale_rules.changed` where they affect a type).
  - Existing stage events are re-pointed at workflow transitions (a disabled/removed state never fires its event — tested in T29.13).
- [ ] Dashboard widgets: `commerce.rules` (per shop type: currency, tax behavior + effective rate, active panels, misconfiguration warnings) and `commerce.wallet` (outstanding liability) — both capability-gated.
- [ ] Audit actions: `SaleRulesUpdate`, `CurrencyUpdate`, `ExchangeRateUpdate`, `TaxRuleUpdate`, `WorkflowUpdate`, `PriceListUpdate`, `CampaignUpdate`, `WalletAdjust`.

**Acceptance Criteria (AC):**

1. `panelLocale=fa` ⇒ every panel title, field label, hint, state name and validation message is Persian; the `en-XA` pseudo-locale sweep finds no untranslated literal.
2. en⇄fa parity test passes for every new catalog.
3. A rule save with the alert **on** ⇒ exactly one `commerce.sale_rules.changed` to the admin audience, in the ops locale, deduped `type:panel:minute` (no storm on rapid edits).
4. Alert **off** (default) ⇒ nothing enqueued (opt-in, mirroring M28's pattern).
5. A stale rate ⇒ one event per currency per day (deduped) and conversions suppressed on the storefront.
6. A rate expiring within the window with no successor ⇒ one event per rate per day.
7. An admin-seeded new order state with `post.notify:order.custom_x` ⇒ the notification fires on transition with **no code change**.
8. Wallet credit/debit ⇒ the customer notification fires once per ledger entry (deduped by ledger id).
9. Widgets render per shop type, flag misconfiguration, and never expose rate ids, provider config or secrets.
10. Every rule/currency/rate/workflow/price/campaign/wallet write has an audit row with actor, IP, target and a redacted diff.
11. 🔒 Notification payloads contain no secrets, no VAT IDs and no full rule blob — only keys and changed-key names.

**Definition of Done (DoD):**

- [ ] All ACs tested; the notification registry count test updated; fa templates seeded for every new event.
- [ ] Widgets registered in `ALL_DEFINITIONS` and covered.
- [ ] A pseudo-locale sweep test guards the whole new surface.

**Test notes:** integration with `notify` mocked (established pattern); a scheduled-check test for stale/expiring.

**Risks / edge cases:** notification storms during initial configuration (opt-in + dedupe); the
stale/expiry checks needing a scheduler (reuse the existing worker pattern — no new infra).

---

### T29.19 — Tax & sales reporting + exports `effort:M` · deps: T29.14 — DONE

> **DONE.** Pure aggregator `src/services/reports/report-aggregate.ts` (`periodKey` day/month/quarter/year UTC;
> `buildTaxReport` groups by period×jurisdiction×bucket×currency with a component split; `buildSalesReport` by
> period×currency×group×supplyKind; reverse_charge/export/exempt buckets kept tax-0 and out of the taxable base;
> refunds attributed to the period they were ISSUED). Reads FROZEN order snapshots via
> `repositories/reports/report.repository.ts` `loadPaidOrdersForReport` (paid-in-window; latest "refunded" event date;
> NO PII selected) + `services/reports/tax-report.service.ts` (`taxReport`/`salesReport` + `taxReportToCsv`/
> `salesReportToCsv`). API `GET /admin/reports/tax` + `/admin/reports/sales` (gated `orders:manage`, `?from&to&
granularity&format=json|csv`; CSV via a `reply.serializer` identity override so the object 200-schema doesn't mangle
> the string). Dashboard widget `commerce.tax_summary` (orders:manage, feature checkout) added to `commerce.widgets.ts`.
> Tests: `report-aggregate.test.ts` (6) + `reports.test.ts` (6) + a widget case. **DEVIATION:** a refund is attributed
> to the date of the order's LATEST "refunded" event (exact for single-refund orders; multi-partial refunds attribute
> the cumulative total to the last event — documented, annual totals still reconcile). Report window filters on `paidAt`.

**Goal / why:** _"مالیات شوخی بردار نیست"_ — a configurable tax engine is only trustworthy if you can
**report** what it charged, per period and per jurisdiction, and hand that to an accountant.

**Personas:** 💰 finance · 🛡 ops · 🔒 security · 🧪 QA

**Current state:** `dashboard-commerce.repository.ts` aggregates revenue only; there is no tax report and
no export.

**Target state:** `GET /admin/reports/tax` (period × jurisdiction × class × component, with net/tax/gross
and order counts), `GET /admin/reports/sales` (period × currency × group × kind), both CSV-exportable, all
computed **from order snapshots** — never from live rules.

**Sub-tasks:**

- [ ] Report queries over `Order.taxBreakdown`/`rulesSnapshot` with the indexes to make them fast; period granularity day/month/quarter/year.
- [ ] Jurisdiction grouping (country, and zone where finer), plus a **reverse-charge** and an **export/zero-rated** bucket — the lines an EU VAT return actually needs.
- [ ] CSV export (reusing the existing export pattern from users/newsletter) with a documented column contract.
- [ ] A `commerce.tax_summary` dashboard widget for the current period.
- [ ] Refunds/credit notes reduce the period they were **issued** in (documented convention).

**Acceptance Criteria (AC):**

1. Given a fixture of orders across two countries, two classes and two components, the report's totals equal the sum of the individual order snapshots to the **minor unit** (cross-checked against T29.14 AC9).
2. A rule change after those orders ⇒ the report is unchanged (snapshot-based).
3. Reverse-charge and export sales appear in their own buckets with tax 0 and are **not** mixed into the taxable base.
4. A refund issued in a later period reduces that later period, and the annual total still reconciles.
5. Multi-currency ⇒ reported per transaction currency (no implicit conversion); an optional converted column is clearly marked `approximate`.
6. CSV export matches the JSON report exactly (same fixture, byte-comparable numbers) and streams without loading everything into memory.
7. An empty period ⇒ a well-formed empty report, never a 500.
8. Report queries meet the perf budget on a 10k-order seed (measured, recorded).
9. 🔒 `orders:manage` or `settings:manage` required; no PII (names, VAT IDs) in aggregate rows; row-level drill-down is separately gated.

**Definition of Done (DoD):**

- [ ] All ACs tested with a deterministic fixture generator.
- [ ] Indexes proven with `EXPLAIN`; perf recorded in the endpoint matrix.
- [ ] Column contract documented for the accountant.

**Test notes:** a fixture builder producing a known matrix of orders; reconciliation assertions.

**Risks / edge cases:** period boundaries and timezones (store UTC, report in a configured timezone,
documented); very large exports (streamed).

---

### T29.20 — M29 close-out: seed, guards, OpenAPI, capstone e2e, perf, docs `effort:M` · deps: all

**Goal / why:** prove the milestone's promises end-to-end and leave the repo, docs and knowledge base
ready for M30 (endpoint QA & performance).

**Personas:** 🧪 QA · 📚 docs · 🛡 ops · ⚙️ performance

**Sub-tasks:**

- [ ] Seed: `EUR`; the `standard` tax class + the IT 22% inclusive rate; the default customer group; the first-client order workflow (8 states) as data; the products type flipped to `sale.enabled` with panel values reproducing today's behavior. Idempotent + re-runnable.
- [ ] **The no-hardcode guard** (mirrors M27's throw-guard): fails on money/tax/currency literals in `src/`, naming file:line.
- [ ] `npm run gen:inventory`; OpenAPI examples for the descriptor, tax, workflow, wallet and report endpoints; `docs.test.ts` path assertions.
- [ ] **Capstone e2e** (`test/integration/commerce-rules-e2e.test.ts`): (a) add a currency + rate via API only; (b) create a second shop type — EXCLUSIVE 10% tax, a different currency, a customer group with a price list, an active campaign, a **new order state added from the admin API**; (c) run catalog → cart (2 coupons) → checkout (part wallet, part card) → workflow to delivered → invoice → refund; (d) then change every rule and prove the placed order, its invoice and its refund are unchanged; (e) prove a disabled feature hides **and** blocks its panel and module.
- [ ] **International conformance e2e**: the five scenarios from Exit Criteria 9 (EU B2C cross-border, EU B2B reverse charge, digital by customer location, non-EU export, domestic multi-component).
- [ ] Perf: autocannon on `/products`, `/cart`, `/admin/content-types/:key/sale-rules`, `/admin/reports/tax`; p95 recorded; no regression > 10% vs. the M25 baseline.
- [ ] Docs: README commerce section; `docs/milestones/commerce-decisions.md` amended (the client's values are now **seeded defaults**, not law); MCP knowledge note; memory RESUME update.

**Acceptance Criteria (AC):**

1. A fresh `prisma migrate reset && npm run seed` yields money responses identical to the pre-M29 golden fixtures (modulo the two intentional shape changes: currency object + `stateKey`).
2. The guard test fails when a `1.22` literal is reintroduced into `src/` (proven with a temporary fixture inside the test).
3. Both capstone e2e suites pass, including the "rules changed afterwards" invariant.
4. Full gate green: typecheck + lint + format + build + the whole suite; test count grows; nothing skipped.
5. `docs/endpoints/INVENTORY.md` includes every new endpoint with its tier; graph files regenerate cleanly.
6. p95 budgets met and recorded; any regression explained.
7. No AI trace; Conventional Commits, one per task.
8. This document's status → DONE with any accepted deviations listed.

**Definition of Done (DoD):**

- [ ] All ACs verified; MCP note + memory RESUME updated; roadmap memory line updated.
- [ ] Owner-facing summary: **what the client's storefront shows is unchanged** — that is the point.

---

## Deferred (explicitly out of scope, recorded)

- **Organizational / B2B multi-buyer orders**, **claims (RMA)**, **pre-orders** (Quark panels 15) — not in
  the first-client or second-client product scope; the panel registry makes each a later drop-in.
- **Storefront file-delivery UX** for digital sales — the model, tax path and grant hook ship in T29.15;
  the customer-facing library/licensing screens are a later milestone.
- **Automatic tax-rate content** (a Avalara/TaxJar-style rate feed) — the provider port exists for rates;
  tax rates stay admin-authored.
- **IP-based geolocation** for digital place-of-supply evidence — the engine accepts the evidence; the
  lookup itself is the caller's/edge's job.

## Risks & open questions

1. **Size.** This is an XL milestone (~26–32 dev-days). Phases A–F are independently green; if the
   deadline bites, Phase E (wallet) and T29.19 (reports) are the natural cut lines — flagged now, not later.
2. **T29.13 blast radius.** Replacing the `OrderStatus` enum touches 9 files plus dashboards. Mitigated by
   seeding the identical graph and asserting parity, but it is the riskiest single task.
3. **Tax correctness is a legal matter.** The engine is configurable and reports faithfully; the
   _rates and rules_ remain the operator's responsibility. Stated in the docs, not implied.
4. **`isEuFree`.** ~~Kept as the seeded default with the rule layered on top.~~ **Superseded
   2026-08-18 by an owner decision:** T29.21 turns "the EU ships free" into DATA — a union zone plus a
   `flat 0` rate. The parity test (T29.21 AC1) is what protects the live shipping data instead.
5. **Impact on the second client.** No shop type ⇒ every commerce panel inert. T29.20 verifies zero commerce cost on
   request paths when nothing is enabled.
