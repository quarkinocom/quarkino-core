# Milestone M5 — Cart + Coupons (task breakdown)

> **Planning artifact** (per `milestone-breakdown`). No code until owner approval.
> Binding business rules: [`commerce-decisions.md`](./commerce-decisions.md) §1–4, 8–9.

## ✅ DONE 2026-08-09 (T5.1–T5.8, on `feat/cart-and-coupons`)

All 8 tasks shipped per-task green + committed (**493 tests**). Migrations:
`add_cart`, `add_reservation`, `add_coupon`. New settings `reserve_enabled` /
`reserve_ttl_hours` (admin-tunable hold). Public cart API `/cart/*`; admin coupons
`/admin/coupons`. Owner decisions below were all honoured (VAT on the payable
total; full coupon rule set; first-class Reservation). **Next: M6 (Checkout +
Shipping + Stripe + Orders)** — where the M6-defaulted coupon ports
(hasPriorOrders / redemptions / destination-country) and `markProductSold` get
wired for real.

## ⭐ Decisions & refinements — owner-reviewed 2026-08-09 (authoritative; supersede conflicting text below)

Grounded against the real code (products are `Entry` rows with `data.{price_cents,
compare_at_cents, availability(in_stock|reserved|sold), reference}`; BullMQ infra
exists but **no repeatable/cron worker yet**; no `Cart/CartLine/Reservation/Coupon/
Order` models exist).

1. **VAT with a discount → back out from the PAYABLE TOTAL, not the subtotal.**
   Overrides T5.3 AC#2. Money block: `discountedTotal = subtotal − discount`, then
   `net = round(discountedTotal / 1.22)`, `vat = discountedTotal − net`,
   `total = discountedTotal`. (`net + vat == total`, integer cents, round-half-up on
   net.) The invoice (M6) reuses these exact numbers. A pre-discount `subtotalNet/Vat`
   may be shown for display but the charged/invoiced VAT is on the total.

2. **Coupon rules — implement the FULL set now** (not a core subset). Split across two
   tasks so each rule is independently testable:
   - **Gates:** `MIN_TOTAL`, `MIN_ITEMS`, `SCOPE(include/exclude products/collections/
brands)`, `WINDOW`, `USAGE_LIMIT{maxTotal,maxPerCustomer}`, `FIRST_ORDER`/
     `NEW_CUSTOMER`, `CUSTOMER_ALLOWLIST`, `VIP_ONLY`, `ONE_PER_CUSTOMER`, `CURRENCY`,
     `COUNTRY`.
   - **Effects:** `PERCENTAGE`, `FIXED`, `CAP`, `FREE_SHIPPING`, `TIERED`,
     `BUY_X_GET_Y`, `GIFT_WITH_PURCHASE`.
   - **Injected commerce-context port** (clean core): the engine is pure over an
     injected `CouponContext`. Rules needing data that doesn't exist until M6 read it
     through the port, which returns safe M5 defaults and is wired for real in M6:
     - `hasPriorOrders(userId)` → **false in M5** (no Order model) ⇒ `FIRST_ORDER`/
       `NEW_CUSTOMER` pass for everyone for now.
     - `globalRedemptions(couponId)` = `Coupon.timesUsed` (0 until M6 increments on a
       completed order); `customerRedemptions(couponId,userId)` → **0 in M5** ⇒
       `USAGE_LIMIT{maxPerCustomer}` / `ONE_PER_CUSTOMER` don't bite until M6.
     - `destinationCountry` / `currency` are **unknown in the cart** (set at checkout,
       M6): `COUNTRY`/`CURRENCY` gates **pass when no destination context is present**
       and are truly enforced at checkout re-validation (M6).
     - `VIP_ONLY {tag}` reads the tag from `user.metadata` (e.g. `metadata.tags[]`);
       guests are never VIP.
   - **Guests** can't satisfy per-customer gates (`USAGE_LIMIT.maxPerCustomer`,
     `ONE_PER_CUSTOMER`, `CUSTOMER_ALLOWLIST`, `VIP_ONLY`) → those coupons are rejected
     for guests with a clear reason (documented).
   - **Stacking:** all gates must pass; effects then sum, bounded by `CAP`, clamped to
     `[0, eligibleSubtotal]`; **one coupon per cart** in M5.

3. **Reserve-48h → a first-class `Reservation` model** (not `reservedUntil` in
   `Entry.data`): `Reservation { id, productEntryId, cartId, status(active|released|
consumed), expiresAt, createdAt }`. Reserving also flips the product's
   `data.availability` to `reserved` (guarded conditional update); release/expiry flips
   it back to `in_stock`; sale flips to `sold` (terminal). The reference-uniqueness
   index and the availability transitions stay in **raw SQL** (Prisma can't introspect
   the partial/expression index — same treatment as the catalog GIN index).

**Refinements folded into the tasks below:**

- **`CouponContext` port** as above (T5.4).
- **Reservations follow the cart on login-merge** (T5.3 merge reassigns active holds to
  the user cart).
- **Cart line ↔ product:** `CartLine.productEntryId` FKs `entries(id)`; a line whose
  product was soft-deleted or is no longer `PUBLISHED` is **dropped/flagged on read**
  (never a hard failure). `unitPriceCents` is snapshotted at add-time and
  **re-validated at reserve + checkout**.
- **Add ≠ reserve:** adding an `in_stock` piece to a bag does NOT lock it; two bags may
  hold the same piece; the **first `POST /cart/reserve` wins** (guarded update). A piece
  that isn't `in_stock` can't be added (409).
- **Config constants:** `RESERVATION_TTL_HOURS = 48`, a release-worker cadence (e.g.
  every 5–10 min via a BullMQ **repeatable job** — new infra: `QueueName.
ReservationRelease` + a worker in `src/lib/queue/workers/` started from `src/worker.ts`).
- **Cart cookie:** `cart_token` HttpOnly cookie via the existing `cookieBase()` helper.

**Finalized task list = 8 tasks** (the coupon work is split into gates vs effects):
T5.1 cart schema+repo · T5.2 reference-unique + Reservation + transitions + release
worker · T5.3 cart service (money on total, gift, merge+reservation) · **T5.4 coupon
model + engine core + registry + GATE rules** · **T5.5 coupon EFFECT rules** · T5.6
coupon admin CRUD + apply/remove/validate on cart · T5.7 public cart API · T5.8 OpenAPI

- e2e + gate + docs. (The per-task sections below still read as the original 7; T5.4 is
  now two tasks and everything after shifts by one — follow this finalized list.)

## Recap

- **Goal (from → to):** No cart today. Target: a **server-side cart** (guest + user,
  merge on login) for **one-of-one** pieces, with **VAT-inclusive** money math, the
  **Reserve-48h hold** lifecycle, **Gift Packaging**, and a **rule-based, extensible
  coupon engine**. Enforces **unique product reference**.
- **Effort:** ~2.5–3 weeks (7 tasks).
- **Depends on:** M2 (products/price), M3 (media on cards).

## Key rules (from the client Q&A)

- **EUR cents; VAT 22% INCLUSIVE**, same for all countries. The customer sees the
  gross price; net/VAT is a back-out for display/invoice only, never added on top.
- **One-of-one:** every piece qty 1; availability `in_stock → reserved → sold`
  (or back on expiry/cancel). **Unique reference** per piece (enforced).
- **Reserve the Piece:** a **48-hour hold**; a worker releases stale holds.
- **Gift Packaging:** a cart checkbox (attribute).
- **Coupons:** discreet "Have a private code?"; **several rule types**, and **new
  rules must be easy to add** (a registry) — Quark's coupon module is the reference.
- **Shipping is NOT computed in the cart** — it's resolved at checkout by
  destination (M6). The cart total is `subtotal − discounts` (+ shipping later).

## Exit criteria (Milestone DoD)

- [ ] Guest + user carts: add/update/remove one-of-one lines; merge a guest bag into
      the user's on login; a piece can't be added twice or when not `in_stock`.
- [ ] Cart returns **VAT-inclusive** money: subtotal, embedded net + VAT breakdown,
      discount, gift flag, total — all EUR cents, deterministic.
- [ ] **Reserve** places a 48h hold; a **worker** releases expired holds; the
      reference-uniqueness constraint holds.
- [ ] A **coupon** with several rules can be created (admin) and applied/removed on a
      cart; ineligible coupons are rejected with a clear reason; discount is
      snapshotted and **re-validated** (never trust a stale cart discount).
- [ ] Full green gate; `/docs` documents every route; docs/MCP updated.

## Task dependency order

```
T5.1 cart schema + repo ─┬─ T5.3 cart service (money + gift + merge) ─┬─ T5.6 cart API
T5.2 reference-unique + reserve/inventory + worker ─┘                 │
T5.4 coupon model + rule engine ─── T5.5 coupon admin + apply ────────┘
T5.7 OpenAPI + e2e + gate + docs ◀── all
```

## Effort roll-up

| Task | Title                                                    | Effort |
| ---- | -------------------------------------------------------- | ------ |
| T5.1 | Cart + CartLine schema & repository (guest + user)       | M      |
| T5.2 | Reference uniqueness + availability/Reserve-48h + worker | M      |
| T5.3 | Cart service — money (VAT-inclusive), gift, merge        | L      |
| T5.4 | Coupon model + extensible rule engine                    | L      |
| T5.5 | Coupon admin CRUD + apply/remove/validate on cart        | M      |
| T5.6 | Public cart API (DTO, cookie, endpoints)                 | M      |
| T5.7 | OpenAPI + e2e + green gate + docs                        | M      |

---

### T5.1 — Cart + CartLine schema & repository `effort:M` · deps: M2

**Goal / why:** Persist a cart for guests (cookie token) and users, ready to merge on login.
**Personas:** 🗄️ Data · 🔒 Security · 👨‍💻 DX
**Target state:** Prisma `Cart { id, token (guest), userId?, giftPackaging Boolean, note?, couponId?, createdAt, updatedAt }` + `CartLine { id, cartId, productEntryId, unitPriceCents (snapshot), createdAt }`. A `cart_token` HttpOnly cookie identifies a guest cart (reuse the removed cart-cookie pattern). Repository with the usual finders + a transactional `mergeGuestIntoUser`.
**Sub-tasks:**

- [ ] Models + migration; `@@unique` on `(cartId, productEntryId)` (a piece once per cart).
- [ ] Repo: get/create by token or user; add/remove line; set gift/note/coupon; merge.
      **Acceptance Criteria (AC):**

1. A guest cart is created and addressed by the `cart_token` cookie; a user cart by `userId`.
2. The same product can't be added twice to one cart (`@@unique`).
3. `mergeGuestIntoUser` moves guest lines into the user cart transactionally, dropping duplicates and clearing the guest cart.
4. `unitPriceCents` is snapshotted on the line at add-time.
   **DoD:** integration tests (guest create, add/remove, merge dedupe) against real Postgres; green gate.
   **Risks:** merge conflicts (same piece in both) — dedupe by productEntryId.

---

### T5.2 — Reference uniqueness + availability / Reserve-48h + worker `effort:M` · deps: M2

**Goal / why:** Make one-of-one real: unique references, availability transitions, and a timed hold that auto-releases.
**Personas:** 🗄️ Data · ⚙️ DevOps · 🔒 Security · 📊 Product
**Current state:** `availability`/`reference` live in product `data` (JSON); no uniqueness, no hold.
**Target state:** a **unique index** on `(data->>'reference')` for non-deleted entries; a **Reservation** model (or availability + `reservedUntil` on the product) with transitions `in_stock → reserved (48h) → sold`; a **BullMQ worker/cron** that flips expired `reserved` back to `in_stock`; helpers `reserve(productId, cartId, ttl)`, `release`, `markSold`.
**Sub-tasks:**

- [ ] Migration: `CREATE UNIQUE INDEX … ON entries ((data->>'reference')) WHERE data->>'reference' IS NOT NULL AND deleted_at IS NULL`.
- [ ] Reservation model + repo; availability transition service (guarded, idempotent).
- [ ] Worker: releases holds past `reservedUntil` (idempotent, runs every N minutes).
      **Acceptance Criteria (AC):**

1. Two published products can't share a `reference` (DB rejects the second).
2. `reserve` moves an `in_stock` piece to `reserved` with a 48h `reservedUntil`; reserving an already-reserved/sold piece fails.
3. The worker releases a piece whose `reservedUntil` has passed back to `in_stock`; running it twice is a no-op.
4. `markSold` is terminal; a sold piece can't be reserved/added.
   **DoD:** integration tests (unique reference, reserve/expire/release, sold-terminal) against real Postgres + a worker unit test; green gate.
   **Risks:** clock/race — the transition is a guarded conditional update (`WHERE availability='in_stock'`) so concurrent reserves can't both win.

---

### T5.3 — Cart service — money (VAT-inclusive), gift, merge `effort:L` · deps: T5.1, T5.2

**Goal / why:** The orchestration: add/remove with availability guards, compute VAT-inclusive money, gift flag, and login merge.
**Personas:** 🌐 API · 🗄️ Data · 🧪 QA · 📊 Product
**Target state:** `src/services/cart/cart.service.ts`: add line (must be `in_stock`, qty 1), remove, set gift, set note; a pure **money calculator** producing `{ subtotalCents, netCents, vatCents, discountCents, giftPackaging, totalCents, currency:'EUR' }` with **VAT backed out at 22%** (`net = round(sub/1.22)`, `vat = sub − net`); merge on login.
**Acceptance Criteria (AC):**

1. Adding a non-`in_stock` piece → 409; adding a duplicate → 409; qty is always 1.
2. The money calc is VAT-inclusive: `total = subtotal − discount` (no tax added on top); `net + vat == subtotal` exactly (integer cents, deterministic rounding).
3. `giftPackaging` toggles on the cart and appears in the DTO.
4. Merge on login combines carts (dedupe) and re-checks availability (a piece sold since guest-add is dropped with a notice).
5. Removing the last line leaves an empty (not deleted) cart.
   **DoD:** unit tests for the money calculator (rounding edge cases) + integration for add/remove/guards/merge; green gate.
   **Test notes:** table-driven money tests (e.g. €1,200 → net 98361, vat 21639); availability-guard e2e.
   **Risks:** rounding — fix the rule (round-half-up on net) and lock it with tests.

---

### T5.4 — Coupon model + extensible rule engine `effort:L` · deps: M2

**Goal / why:** The heart of coupons — several rule types now, trivially extensible later (Quark as the reference).
**Personas:** 🗄️ Data · 🌐 API · 🧪 QA · 🔒 Security
**Target state:** `Coupon { id, code (unique, case-insensitive), description, isActive, rules Json, timesUsed, createdAt }` where `rules` is an ordered list of `{ type, config }`. A **rule registry** in `src/services/coupon/rules/*`: each rule implements `evaluate(ctx) → { eligible, reason? }` and/or `discount(ctx) → cents` (or a free-shipping flag). The **engine** loads a coupon, runs every rule's gate, and if all pass, sums the discount contributions — capped at the subtotal. Adding a rule = registering a new handler; the engine core never changes.
**Rule types (initial):** `PERCENTAGE {percent}`, `FIXED {cents}`, `MIN_TOTAL {cents}`, `SCOPE {productIds?|collectionIds?|brandIds?}` (limits which lines the discount applies to), `WINDOW {startsAt,endsAt}`, `USAGE_LIMIT {maxTotal?, maxPerCustomer?}`, `FIRST_ORDER {}`, `FREE_SHIPPING {}`.
**Acceptance Criteria (AC):**

1. A `PERCENTAGE` coupon discounts the eligible subtotal by the right cents (rounded), capped at subtotal.
2. `FIXED` subtracts a flat amount, never below 0.
3. `MIN_TOTAL` gates: below the threshold → ineligible with a clear reason.
4. `SCOPE` applies the discount only to matching lines (by product/collection/brand).
5. `WINDOW` gates by time; `USAGE_LIMIT` gates by global + per-customer counts; `FIRST_ORDER` gates non-new customers out.
6. `FREE_SHIPPING` yields a flag the checkout (M6) honors (no cart-level shipping in M4).
7. A new rule type can be added by registering a handler **without editing the engine** (proven by a test rule).
8. All amounts are integer cents; the engine is a **pure** function over an injected cart/customer context (DB access injected).
   **DoD:** many unit tests — one+ per rule type, combinations (gate + discount), the cap, and the registry-extensibility test; green gate.
   **Test notes:** table-driven per rule; a fake context; assert eligibility + discount cents.
   **Risks:** stacking/ordering — define that gate rules must all pass and discount rules sum then cap; document precedence.

---

### T5.5 — Coupon admin CRUD + apply/remove/validate on cart `effort:M` · deps: T5.4, T5.3

**Goal / why:** Admin manages coupons; customers apply a code to a cart.
**Personas:** 🌐 API · 🔒 Security · 📊 Product
**Target state:** `/admin/coupons` CRUD (admin-guarded; code unique; rules validated by the registry). Public `POST /cart/coupon` (apply a code → runs the engine against the current cart/customer → attaches + returns the updated cart, or 422 with the reason) and `DELETE /cart/coupon` (remove). The discount is **re-validated at read and at checkout**; `USAGE_LIMIT` counts increment only on a completed order (M6).
**Acceptance Criteria (AC):**

1. Only ADMIN can CRUD coupons; a duplicate code → 409; invalid rule config → 400.
2. Applying a valid code attaches it and reflects the discount in the cart total.
3. Applying an ineligible code → 422 with the failing rule's reason; nothing attached.
4. Removing the coupon restores the full total.
5. A coupon that becomes ineligible (window/limit) between apply and re-read is dropped/flagged on the next cart read.
   **DoD:** e2e (admin CRUD + apply/remove + each rejection reason) + unit for the config validation; green gate; Swagger.
   **Risks:** per-customer usage for guests — key on user for logged-in; guests can't use per-customer-limited coupons (document).

---

### T5.6 — Public cart API (DTO, cookie, endpoints) `effort:M` · deps: T5.3

**Goal / why:** The storefront cart surface.
**Personas:** 🌐 API · 👨‍💻 DX
**Target state:** `GET /cart`, `POST /cart/lines` (add), `DELETE /cart/lines/:productId`, `POST /cart/gift`, `POST /cart/reserve` (place the 48h hold on the cart's pieces), `POST /cart/coupon` + `DELETE /cart/coupon`. A compact cart DTO (lines with product card + price, money block, gift, coupon summary). `cart_token` cookie for guests; auth-aware for users; `Cache-Control: private, no-store`.
**Acceptance Criteria (AC):**

1. `GET /cart` returns the cart (or an empty cart) with the money block + gift + coupon; guest via cookie, user via auth.
2. Add/remove reflect immediately; availability guarded (409s).
3. `POST /cart/reserve` reserves all in-cart pieces (48h) or fails atomically if any isn't available.
4. No-store, no shared cache; guest cookie is HttpOnly.
   **DoD:** e2e for the full flow (guest add → login merge → coupon → reserve); Swagger; green gate.
   **Risks:** reserve atomicity — reserve all-or-nothing in a transaction.

---

### T5.7 — OpenAPI + e2e + green gate + docs `effort:M` · deps: all

**Target state:** `cart` + `admin-coupons` Swagger tags with examples; a full e2e (add → coupon → reserve → money assertions); docs/MCP updated to "M4 done, M5 next".
**Acceptance Criteria (AC):** `/docs` complete; full-flow e2e green; full gate green; docs updated.
**DoD:** green gate; no AI trace.

---

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-M4.1: Tiered / BUY_X_GET_Y coupon rules** — add via the registry when needed. · later · small–medium.
- **IDEA-M4.2: Cart abandonment reminders** — email a guest/user with an active cart. · M6/notifications · medium.
- **IDEA-M4.3: Waitlist for sold/reserved pieces** — notify when a hold expires. · later · medium.
- **IDEA-M4.4: Coupon per-customer usage for guests** via email fingerprint. · later · small.

## Risks & open questions

1. **Reference uniqueness on JSON.** Enforced via a partial unique index on
   `(data->>'reference')`; confirm no existing duplicates before the migration.
2. **Reserve vs cart.** A piece reserved by cart A must be unavailable to cart B —
   the guarded conditional update + the `reserved` state handle this; the 48h worker
   releases. Confirm the TTL (48h) and the release cadence.
3. **VAT rounding** is fixed (round net half-up) and snapshotted; the invoice (M6)
   uses the same numbers.
4. **Free-shipping coupon** only takes effect at checkout (M6), where shipping exists.

---

## Decisions (owner, 2026-08-06) — full coupon rule set

Bring over **every useful Quark coupon rule** plus rules that fit a luxury house.
The engine stays a **registry** (T5.4): each rule is a small handler; adding one
never touches the engine core. Rules split into **gates** (eligibility) and
**effects** (discount / benefit); a coupon composes any subset.

**Gate rules (eligibility):**

- `MIN_TOTAL {cents}` · `MIN_ITEMS {count}` — minimum cart size.
- `SCOPE { includeProducts?/collections?/brands?, excludeProducts?/collections?/brands? }`
  — restrict which lines qualify.
- `WINDOW { startsAt, endsAt }` — validity period.
- `USAGE_LIMIT { maxTotal?, maxPerCustomer? }` — global + per-customer caps.
- `FIRST_ORDER {}` / `NEW_CUSTOMER {}` — welcome codes.
- `CUSTOMER_ALLOWLIST { userIds[] }` / `VIP_ONLY { tag }` — private / member-exclusive.
- `ONE_PER_CUSTOMER {}` — single redemption per account.
- `CURRENCY {EUR}` / `COUNTRY { in?/notIn? }` — geo/currency gating (future-proof).

**Effect rules (benefit):**

- `PERCENTAGE {percent}` · `FIXED {cents}` — the two core discounts.
- `CAP { maxCents }` — cap the total discount (protects margin on high-value pieces).
- `FREE_SHIPPING {}` — waive the checkout shipping fee (meaningful for the first client since
  international shipping isn't free).
- `TIERED { tiers:[{minCents, percent|cents}] }` — spend-more-save-more.
- `BUY_X_GET_Y { buy, get, discountPercent }` — classic BXGY.
- `GIFT_WITH_PURCHASE { giftProductId, minCents? }` — a complimentary piece/accessory
  above a threshold (a very luxury-appropriate mechanic).

**Ordering & stacking:** all **gate** rules must pass for the coupon to apply; **effect**
rules then contribute and are summed, then bounded by `CAP` and never below 0 or above
the eligible subtotal. Only **one coupon per cart** for M5 (stacking multiple codes is
a later idea). Every rule is independently unit-tested; the registry-extensibility test
proves a brand-new rule needs no engine change.

Reference: the Quark coupon module (studied earlier) — its percentage/fixed/min-cart/
product-scope/date-window/usage-limit/first-purchase/free-shipping rules are all
covered above, extended with CAP / TIERED / BXGY / gift-with-purchase / VIP for the
luxury context.
