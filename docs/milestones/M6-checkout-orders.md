# Milestone M6 — Checkout + Shipping + Stripe + Orders (task breakdown)

> **Planning artifact** (per `milestone-breakdown`). No feature code until the
> owner approves. Binding business rules: [`commerce-decisions.md`](./commerce-decisions.md)
> §2–7, 10. Builds directly on M5 (cart, Reserve-48h holds, coupons).

## Recap

- **Goal (from → to):** M5 gives a priced cart with holds and coupons but **no
  way to buy**. M6 delivers native checkout: **shipping zones + up to 3 courier
  offers** (free in EU, admin-set rates outside EU/UK, resolved at checkout),
  **Stripe** payment (card data never touches our server; signed, idempotent
  webhooks; refunds), **consent capture**, **order creation with an immutable
  money + address snapshot** (net/VAT for the invoice), the **4-stage manual
  tracking** (admin sets status + tracking code → email + customer view), and
  **guarded customer cancellation**. Reserve → pay → acquire completes the 48h
  hold.
- **Effort:** ~3–3.5 weeks (10 tasks).
- **Depends on:** M5 (cart money, `reserveCart`/`markProductSold`, coupon
  engine + `Coupon.timesUsed`), the address book + `Country.isEu` (M3/profile),
  settings (legal/VAT for the invoice), the transactional-email queue.

## Grounding (verified in code, 2026-08-09)

- **No `Order`, no Stripe dep, no webhook route** — a clean slate. `PUBLIC_APP_URL`
  / `PUBLIC_WEB_URL` exist; env has **no** `STRIPE_*` keys yet.
- **Cart (M5):** `buildCartView(cart)` → `{ lines, money{ subtotal/discount/
total/net/vat, currency, giftPackaging }, coupon, note }`; `CartWithLines`,
  `findCartBy{Token,UserId,Id}`. **VAT is already backed out of the payable
  total** — M6 adds shipping on top of that total (shipping is not VAT-adjusted
  here unless the owner says otherwise — see open question 3).
- **Reserve (M5):** `reserveCart(cart)` (all-or-nothing hold), `markProductSold(
productEntryId)` (terminal, sets availability `sold`), `releaseProduct`,
  `reserveManyAtomic`. Availability lives in the product `Entry.data`.
- **Coupon (M5):** `resolveCartDiscount`, `Coupon.timesUsed`, and the injected
  `CouponContext` ports (`hasPriorOrders`, `couponGlobalRedemptions`,
  `couponCustomerRedemptions`) that **return M5 defaults and must be wired to
  order data here**.
- **Address:** `Address` model is **user-owned** (`userId` not null) — a **guest
  order needs an address snapshot on the order**, not an address-book row.
  `Country.isEu` drives the EU-free shipping zone.
- **Email:** `transactionalEmailQueue` + a template map in `render.tsx`; add the
  order-confirmation + 4 tracking templates. `NewsletterSource.CHECKOUT` exists.
- **Raw body:** `app.ts` JSON-parses all bodies — the **Stripe webhook route
  needs the raw body** for signature verification (route-scoped parser).

## ⭐ Decisions — owner-reviewed 2026-08-09 (authoritative)

Three behaviours are **admin-configurable via the dynamic settings store** (the
M5 `reserve_enabled`/`reserve_ttl_hours` pattern, group `commerce`, seeded), not
hardcoded:

1. **Guest checkout** — a setting `checkout_guest_enabled` (BOOLEAN, **default
   `false`**). When off, `POST /checkout` requires an authenticated user (guests
   get a clear 401/403); when on, a guest checks out with `email` + an address
   snapshot on the order (no address-book write). Logged-in users can always
   check out. (Affects T6.4.)
2. **Shipping VAT** — a setting `shipping_vat_inclusive` (BOOLEAN, **default
   `true`**). When true, the shipping fee is treated as VAT-inclusive like the
   goods and folds into the order's net/VAT back-out (`net+vat` covers
   `total+shipping`); when false, shipping is a separate line **outside** the
   VAT-inclusive back-out (goods net/VAT only). The order snapshot records which
   basis was used. (Affects T6.1 money + T6.3 invariant + T6.4.)
3. **Reserve-at-checkout** — a setting `checkout_auto_reserve` (BOOLEAN,
   **default `true`**). When true, checkout places a hold on any not-yet-reserved
   line (all-or-nothing) so a customer can buy without the explicit "Reserve the
   Piece" step; when false, checkout **requires** every line to be already held
   (else 409) and the reserve CTA is mandatory. (Affects T6.4.)

These join `reserve_enabled` / `reserve_ttl_hours` under `commerce`; add a
`getCheckoutConfig()` reader beside `getReservationConfig()` and seed all three
with the defaults above. The consent doc version (open question 4) similarly
reads from a `legal`/`commerce` setting.

## Entry criteria

- [ ] M5 merged + green (it is — MR !18 @ `d05caea`).
- [ ] A Stripe account with test keys available to the owner (for live smoke;
      tests mock Stripe).

## Exit criteria (Milestone DoD)

- [ ] A customer (guest or user) can check out a reserved cart: choose a courier
      offer (or Private Pickup), enter/confirm a shipping address, accept the
      consent, and pay via Stripe — **card data never hits our server**.
- [ ] An `Order` is created with an **immutable snapshot** (lines, money incl.
      shipping + net/VAT, address, coupon, consent). On paid webhook the pieces
      go **sold**, the coupon usage increments, and a confirmation email is sent.
- [ ] Shipping is **free in the EU**, **charged by destination outside EU/UK**
      from **admin-set rates**, with **up to 3 offers + Private Pickup**, resolved
      at checkout.
- [ ] The webhook is **signature-verified + idempotent**; a replay or a
      double-delivery never double-processes an order.
- [ ] Admin can advance an order through the **4 tracking stages** (each →
      email + customer view) and issue a **refund**; a customer can view their
      orders and **cancel behind a guarded flow**.
- [ ] Full green gate; `/docs` documents every route; docs + MCP updated.

## Task dependency order

```
T6.1 shipping schema + zones/rates + resolver ── T6.2 shipping admin + public offers
                                                        │
T6.3 Order schema + repo + numbering ───────────────────┤
                                                        ▼
T6.4 checkout service (order from cart: snapshot, hold, consent, coupon ports)
                                                        │
T6.5 Stripe client + PaymentIntent ── T6.6 Stripe webhook (paid → sold + email + usage)
                                                        │
T6.7 customer order views + confirmation email
T6.8 admin order mgmt + 4-stage tracking emails + refunds
T6.9 customer cancellation (guarded) + returns/withdrawal
T6.10 invoice data + OpenAPI + full e2e + gate + docs  ◀── all
```

## Effort roll-up

| Task  | Title                                                        | Effort |
| ----- | ------------------------------------------------------------ | ------ |
| T6.1  | Shipping model (zones/methods/rates) + zone resolver + seed  | M      |
| T6.2  | Admin shipping CRUD + public "offers for a destination"      | M      |
| T6.3  | Order / OrderLine / OrderEvent schema + repo + numbering     | M      |
| T6.4  | Checkout service — build an order from a cart                | L      |
| T6.5  | Stripe client + PaymentIntent creation                       | M      |
| T6.6  | Stripe webhook — signed, idempotent; paid → sold/email/usage | L      |
| T6.7  | Customer order views + confirmation email                    | M      |
| T6.8  | Admin order management + 4-stage tracking + refunds          | L      |
| T6.9  | Customer cancellation (guarded) + withdrawal                 | M      |
| T6.10 | Invoice data + OpenAPI + full e2e + green gate + docs        | M      |

---

### T6.1 — Shipping model + zone resolver + seed `effort:M` · deps: M3 (countries)

**Goal / why:** Model destination-based shipping so a cart total can include the
right rate; EU is free, outside-EU/UK is charged by admin-set rates.
**Personas:** 🗄️ Data · 📊 Product · 👨‍💻 DX
**Current state:** none. `Country.isEu` exists; no shipping tables.
**Target state:** Prisma `ShippingZone { id, name, isEuFree Boolean, countryCodes String[], sortOrder }` · `ShippingMethod { id, title, courier, description?, mediaAssetId?, deliveryType (HOME_DELIVERY|PRIVATE_PICKUP), enabled, sortOrder }` · `ShippingRate { id, methodId, zoneId, priceCents } @@unique([methodId, zoneId])` + migration. A pure/injected **resolver** `resolveShippingOffers(countryCode)` → `{ offers: [{ methodId, title, courier, deliveryType, priceCents }], pickup }`: maps the country to its zone (EU → the free zone, price 0; UK + non-EU → the country's zone), returns the enabled methods' rates (**cap at 3 home-delivery offers**, ordered), and **always** includes Private Pickup (price 0, no address). Seed a sensible baseline (EU-free zone + a couple of RoW zones + 1–2 couriers).
**Affected files (likely):** `prisma/schema.prisma`, `src/repositories/shipping.repository.ts` (new), `src/services/shipping/shipping.service.ts` (new), `prisma/seed/shipping.ts` (new) + wire into `prisma/seed.ts`.
**Sub-tasks:**

- [ ] Models + migration; `countryCodes` as `String[]` (ISO alpha-2).
- [ ] Resolver: country → zone (EU-free vs per-country), methods + rates, ≤3 offers + pickup.
- [ ] Idempotent seed.
      **Acceptance Criteria (AC):**

1. An EU destination (`Country.isEu = true`, e.g. `IT`, `NL`) resolves to the free zone → every home-delivery offer is `priceCents = 0`.
2. A non-EU destination (e.g. `US`) resolves to its zone with the admin-set `priceCents > 0`; UK (`GB`) is treated as charged (not free).
3. At most **3** home-delivery offers are returned, ordered by `sortOrder`; disabled methods are excluded.
4. **Private Pickup** is always offered (price 0, `deliveryType = PRIVATE_PICKUP`), independent of destination.
5. An unknown/unsupported country returns no home-delivery offers (only pickup) — never throws.
   **DoD:** unit tests for the resolver (EU-free, RoW charged, UK charged, ≤3 cap, pickup always, unknown country) + a repo/seed integration test; green gate.
   **Risks:** a country in no zone → must degrade to pickup-only, not error.

---

### T6.2 — Admin shipping CRUD + public offers endpoint `effort:M` · deps: T6.1

**Goal / why:** Ops maintains zones/methods/rates; the storefront reads the
offers for a destination at checkout.
**Personas:** 🌐 API · 🔒 Security · 📊 Product
**Target state:** admin-guarded CRUD under `/admin/shipping` (`zones`, `methods`, `rates`) with validation (unique method+zone rate; non-negative cents; enum `deliveryType`). Public `GET /shipping/offers?country=XX` → the resolved offers + pickup (tokenless; short cache). `admin-shipping` + `shipping` Swagger tags. Audited (reuse `recordAudit`).
**Affected files:** `src/routes/admin/shipping.routes.ts`, `src/controllers/{admin-shipping,shipping}.controller.ts`, `src/services/shipping/shipping.service.ts`, `src/models/shipping.{schemas,types,mappers}.ts`, `src/routes/shipping.routes.ts`.
**Acceptance Criteria (AC):**

1. ADMIN-only CRUD (401/403); create/update/delete zones, methods, rates; a duplicate `(method, zone)` rate → 409; a negative price → 400.
2. `GET /shipping/offers?country=IT` returns free EU offers; `?country=US` returns charged offers; both include Private Pickup.
3. A missing/invalid `country` → 400; an unmodelled country → pickup-only (200).
4. Each admin mutation writes one audit row.
   **DoD:** e2e (auth guards, CRUD, rate-uniqueness 409, offers for EU/RoW/unknown, audit) + Swagger; green gate.
   **Risks:** none material.

---

### T6.3 — Order / OrderLine / OrderEvent schema + repo + numbering `effort:M` · deps: M5

**Goal / why:** The immutable record of a sale — money, address, lines, payment,
fulfillment, consent — all snapshotted so later catalog/price/coupon changes
never mutate a placed order.
**Personas:** 🗄️ Data · 🔒 Security · ⚙️ DevOps
**Target state:** Prisma:

- `Order { id, orderNumber @unique, userId? (SetNull), email, status (OrderStatus), currency, subtotalCents, discountCents, shippingCents, totalCents, netCents, vatCents, couponCode?, giftPackaging, deliveryRequest?, deliveryType, shippingMethodTitle?, shippingCourier?, shipTo Json?, paymentIntentId? @unique, paymentStatus (PaymentStatus), paidAt?, trackingCode?, estimatedDeliveryAt?, consentAcceptedAt?, consentDocVersion?, invoiceNumber? @unique, cancelledAt?, cancelReason?, createdAt, updatedAt }`
- `OrderLine { id, orderId, productEntryId? (SetNull), title, reference?, unitPriceCents }` (one-of-one, qty 1).
- `OrderEvent { id, orderId, type, message?, metadata Json?, createdAt }` — the tracking/audit trail (status changes, payment, refund, cancel).
- Enums `OrderStatus { PENDING_PAYMENT, PAID, HANDED_TO_COURIER, SHIPPED, OUT_FOR_DELIVERY, DELIVERED, CANCELLED, REFUNDED }`, `PaymentStatus { PENDING, PAID, FAILED, REFUNDED }`, `DeliveryType { HOME_DELIVERY, PRIVATE_PICKUP }`.
  Repo with create-with-lines-and-event (transactional), finders (by id/number/user/paymentIntentId), status/tracking updates + event append, and a collision-safe **order-number generator** (`<PREFIX>-<year>-<seq>`).
  **Affected files:** `prisma/schema.prisma`, `src/repositories/order.repository.ts` (new), `src/models/order.{types,mappers}.ts`.
  **Acceptance Criteria (AC):**

1. Creating an order persists the money snapshot exactly (subtotal/discount/shipping/total/net/vat) and `net + vat == total` (incl. shipping per the tax decision — open question 3).
2. `orderNumber` and `invoiceNumber` are unique; two concurrent creates never collide (retry/sequence).
3. Lines snapshot title/reference/price; a later product edit or soft-delete doesn't change the order (`productEntryId` SetNull on hard delete).
4. `paymentIntentId` is unique (idempotency anchor for the webhook).
5. An `OrderEvent` is appended for creation; status/payment changes append events.
   **DoD:** integration tests (create+lines+event, snapshot immutability, number uniqueness under concurrency, finders); green gate.
   **Risks:** number generation race — use a transaction + unique retry.

---

### T6.4 — Checkout service: build an order from a cart `effort:L` · deps: T6.1, T6.3, M5

**Goal / why:** Turn a validated, held cart into a `PENDING_PAYMENT` order with
every figure snapshotted — the single source of truth the payment then settles.
**Personas:** 🌐 API · 🔒 Security · 🗄️ Data · 🧪 QA · 📊 Product
**Target state:** `POST /checkout` (authenticateOptional): body = `{ shippingMethodId | deliveryType:'PRIVATE_PICKUP', address?, email?, deliveryRequest?, consentAccepted:true }`. The service, in one transaction: resolves the cart; **re-validates availability and ensures the pieces are held** (reserve any not yet held — all-or-nothing, else 409); recomputes money server-side (never trust the client) = cart `total` + resolved `shippingCents` (0 for EU/pickup); **re-validates the coupon** and snapshots `couponCode`; snapshots the **shipping address** (required for HOME_DELIVERY, forbidden for PRIVATE_PICKUP); requires `consentAccepted` + records `consentAcceptedAt` + the current consent doc version (from settings); creates the `Order` (PENDING_PAYMENT) + lines + event; leaves the cart intact until payment. Also **wire the coupon context ports to real order data** (`hasPriorOrders(userId)` = any prior PAID order; per-customer/global redemptions from PAID orders' `couponCode`).
**Affected files:** `src/services/checkout/checkout.service.ts` (new), `src/controllers/checkout.controller.ts`, `src/routes/checkout.routes.ts`, `src/models/checkout.schemas.ts`, `src/services/coupon/coupon-cart.service.ts` (wire ports).
**Acceptance Criteria (AC):**

1. HOME_DELIVERY without an address → 400; PRIVATE_PICKUP ignores/forbids an address and forces `shippingCents = 0`.
2. Shipping is resolved server-side from the address country (EU → 0; RoW → the admin rate); the order total = cart total + shipping; `consentAccepted !== true` → 400.
3. A piece not available/held → 409 (all-or-nothing); nothing is created.
4. The coupon is re-validated at checkout; an ineligible coupon is dropped (or 409 if it materially changes the total — documented) and `couponCode` reflects what actually applied.
5. A guest checkout captures `email` + address snapshot (no address-book write); a user checkout may pre-fill from the address book but still snapshots onto the order.
6. The created order is `PENDING_PAYMENT` with `paymentStatus = PENDING`; the money snapshot is complete and self-consistent (`net + vat == total`).
   **DoD:** integration + e2e (address-required, pickup, shipping math EU vs RoW, consent required, availability guard, coupon re-validation, guest vs user); green gate.
   **Risks:** trusting client money — **recompute everything server-side**; concurrent checkout of the same piece — the hold + guarded transition serialize it.

---

### T6.5 — Stripe client + PaymentIntent `effort:M` · deps: T6.4

**Goal / why:** Create a Stripe PaymentIntent for the order total so the client
can pay with Stripe Elements — **card data never touches our server**.
**Personas:** 🔒 Security · ⚙️ DevOps · 🌐 API
**Current state:** no `stripe` dep, no env keys.
**Target state:** add `stripe` dep + env `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PUBLISHABLE_KEY` (schema + `.env.example`, never committed real values). A thin `src/lib/stripe/client.ts` (singleton, fail-fast if unconfigured). `POST /checkout/:orderId/pay` (owns the order via user/session or an order token) creates a PaymentIntent for `totalCents` (currency EUR, `automatic_payment_methods` on, `tax_behavior=inclusive`, `metadata.orderId`), stores `paymentIntentId` on the order, and returns **only** the `clientSecret` + publishable key. Idempotent: re-calling returns the existing intent's secret if still `PENDING`.
**Affected files:** `src/lib/stripe/client.ts`, `src/config/env.schema.ts`, `.env.example`, `src/services/checkout/payment.service.ts`, `checkout.controller.ts`, `checkout.routes.ts`.
**Acceptance Criteria (AC):**

1. Creating an intent stores `paymentIntentId` and returns the `clientSecret` + publishable key; **no secret key or card data ever leaves the server**.
2. The intent amount equals the order `totalCents`, currency EUR, `tax_behavior=inclusive`, `metadata.orderId` set.
3. Re-calling pay on a still-`PENDING` order reuses the same intent (idempotent), never creating a second.
4. Paying an already-PAID/CANCELLED order → 409.
5. A missing/invalid Stripe config fails fast at boot, not mid-request.
   **DoD:** unit tests with a **mocked Stripe** (amount/currency/metadata, idempotent reuse, guards); env-schema test for the new keys; green gate. (Live smoke is manual with test keys.)
   **Risks:** amount drift — always read `totalCents` from the persisted order, never the client.

---

### T6.6 — Stripe webhook — signed, idempotent `effort:L` · deps: T6.5

**Goal / why:** Settle the order **only** on Stripe's verified server-to-server
event — the authoritative "paid" signal. Card data never on our server means the
webhook is where payment truth lives.
**Personas:** 🔒 Security · ⚙️ DevOps · 🗄️ Data
**Target state:** `POST /webhooks/stripe` with a **route-scoped raw-body parser** (needed for signature verification); verify `Stripe-Signature` against `STRIPE_WEBHOOK_SECRET` (reject invalid → 400, never process). **Idempotent**: persist processed event ids (or guard on order state) so a replay/redelivery is a no-op. On `payment_intent.succeeded`: mark the order `PAID` + `paidAt`, `markProductSold` every line's piece, **increment `Coupon.timesUsed`** (+ record the per-customer redemption) when a coupon applied, enqueue the confirmation email, append an `OrderEvent`. On `payment_intent.payment_failed`: mark `paymentStatus = FAILED` + event (order stays PENDING_PAYMENT until the hold expires). On `charge.refunded`: mark `REFUNDED` + event.
**Affected files:** `src/routes/webhooks/stripe.routes.ts` (new), `src/services/checkout/stripe-webhook.service.ts`, a raw-body plugin/config, `src/repositories/order.repository.ts`, a `ProcessedWebhookEvent` model (or reuse an idempotency table).
**Acceptance Criteria (AC):**

1. A request with a missing/invalid signature → 400 and **no** state change.
2. A valid `payment_intent.succeeded` marks the order PAID, sets all pieces `sold`, increments the coupon usage once, and enqueues exactly one confirmation email.
3. **Replaying** the same event (same id) is a no-op — the order isn't double-processed, the coupon count doesn't double, no second email.
4. `payment_failed` records the failure without selling the pieces; `charge.refunded` marks REFUNDED.
5. A piece that somehow isn't reservable at settle time is handled gracefully (order flagged for ops, not a 500 to Stripe).
   **DoD:** integration tests with **constructed/mocked Stripe events** (valid sig via the test secret, invalid sig rejected, success path, replay idempotency, failure, refund); green gate.
   **Risks:** raw body vs the global JSON parser — scope the parser to this route only; signature clock skew — use Stripe's tolerance.

---

### T6.7 — Customer order views + confirmation email `effort:M` · deps: T6.6

**Goal / why:** The customer sees their orders and gets the "being prepared in our
signature presentation…" confirmation on payment.
**Personas:** 🌐 API · 📊 Product · 🔒 Security
**Target state:** `GET /me/orders` + `GET /me/orders/:id` (auth; a user sees only their own — ownership-scoped) returning the order DTO (status, lines, money incl. net/VAT, shipping, tracking, events). A **guest order-status** lookup by `orderNumber` + email (tokenless, rate-limited) for guest visibility. An `order-confirmation` email template (order number, pieces, total, 14-day return note) enqueued by T6.6.
**Affected files:** `src/routes/order.routes.ts`, `src/controllers/order.controller.ts`, `src/services/order/order-read.service.ts`, `src/models/order.mappers.ts`, `src/lib/email/templates/OrderConfirmationEmail.tsx` + register in `render.tsx`.
**Acceptance Criteria (AC):**

1. `GET /me/orders` lists only the caller's orders, newest-first; `:id` for another user's order → 404 (no cross-user read).
2. The DTO exposes the money snapshot incl. **net/VAT** and the tracking status + events; no `paymentIntent` secret or card data.
3. The guest status lookup requires `orderNumber` + matching email; a mismatch → 404; rate-limited.
4. The confirmation email is enqueued exactly once on payment (asserted via the queue mock).
   **DoD:** e2e (own-orders, cross-user 404, guest lookup, no-secret assertion) + a render test for the template; green gate.
   **Risks:** leaking another customer's order — scope every read by owner/email.

---

### T6.8 — Admin order management + 4-stage tracking + refunds `effort:L` · deps: T6.6

**Goal / why:** Manual fulfillment — the admin advances the order through the 4
shipment stages (each emails the customer) and can refund.
**Personas:** 🌐 API · 🔒 Security · 📊 Product · ⚙️ DevOps
**Target state:** admin-guarded `GET /admin/orders` (list/filter by status), `GET /admin/orders/:id`, `PATCH /admin/orders/:id/status { status, trackingCode?, estimatedDeliveryAt?, note? }` enforcing the **4-stage progression** (`PAID → HANDED_TO_COURIER → SHIPPED → OUT_FOR_DELIVERY → DELIVERED`), each writing an `OrderEvent` **and firing the matching customer email**; `POST /admin/orders/:id/refund` (Stripe refund → `REFUNDED` + event + release/keep policy). All audited. Add the 4 tracking email templates.
**Affected files:** `src/routes/admin/orders.routes.ts`, `src/controllers/admin-order.controller.ts`, `src/services/order/order-admin.service.ts`, `src/lib/email/templates/OrderStage*.tsx`, `render.tsx`, `src/lib/stripe/client.ts` (refund).
**Acceptance Criteria (AC):**

1. ADMIN-only; list/filter by status; detail shows lines + money + events.
2. A valid stage transition sets the status + optional tracking code, appends an event, and enqueues the stage's email; an **illegal** transition (e.g. DELIVERED → SHIPPED, or skipping to DELIVERED from PAID) → 409.
3. `Shipped` accepts an ETA; the email includes it. Each of the 4 stages sends a distinct template.
4. Refund calls Stripe, marks `REFUNDED`, appends an event, and is idempotent (a second refund → 409/no-op).
5. Every mutation writes an audit row.
   **DoD:** e2e (guards, each stage + email enqueue, illegal transition 409, refund + idempotency, audit); render tests for the 4 templates; green gate.
   **Risks:** transition integrity — encode the allowed graph in one place and test every edge.

---

### T6.9 — Customer cancellation (guarded) + withdrawal `effort:M` · deps: T6.7

**Goal / why:** The client's "depth line": a deliberate, guarded customer
cancellation, plus the 14-day right of withdrawal.
**Personas:** 🔒 Security · 📊 Product · 🌐 API
**Target state:** `POST /me/orders/:id/cancel { confirm:true, reason? }` — a **guarded** flow (explicit confirmation, not one-click). Cancellable only before dispatch (`PENDING_PAYMENT` or `PAID`/pre-`HANDED_TO_COURIER`); a PAID order → Stripe refund + release the holds (pieces back to `in_stock`), status `CANCELLED`. Post-dispatch cancellation is refused with guidance to the returns flow. Capture a **14-day withdrawal request** endpoint (records intent + reason; actual refund/return handled by ops) with the provenance-seal / conformity notes surfaced. Emails on cancel/withdrawal.
**Affected files:** `src/routes/order.routes.ts`, `src/controllers/order.controller.ts`, `src/services/order/order-cancel.service.ts`, templates.
**Acceptance Criteria (AC):**

1. `cancel` without `confirm:true` → 400 (the guarded step); with it, a pre-dispatch order cancels: PAID → refund + release holds + `CANCELLED` + event + email.
2. Cancelling another user's order → 404; cancelling a dispatched/delivered order → 409 with returns guidance.
3. A withdrawal request within 14 days of delivery is recorded (event + ops notification) with the seal/authenticity notes; outside the window → the appropriate response.
4. A cancelled order's pieces return to `in_stock` (unless already shipped).
   **DoD:** e2e (guard step, pre/post-dispatch, refund+release, cross-user 404, withdrawal window); green gate.
   **Risks:** refund vs release ordering — do the Stripe refund first, then release, inside a guarded flow; partial states logged as events.

---

### T6.10 — Invoice data + OpenAPI + full e2e + green gate + docs `effort:M` · deps: all

**Goal / why:** Close the milestone: expose the invoice **data** (PDF layout is
TBD — the client sends the template), document everything, and prove the full
flow end to end.
**Personas:** 🌐 API · 🧪 QA · 📊 Product
**Target state:** an invoice DTO/endpoint (`GET /me/orders/:id/invoice` → the legal invoice **data**: customer name, order number, invoice number, lines, **net/VAT split**, legal entity fields from settings) — **no PDF yet** (candidate idea). Swagger tags (`checkout`, `shipping`, `admin-shipping`, `orders`, `admin-orders`) on every route; a full e2e: resolve offers → checkout → pay (mocked webhook) → sold + confirmation → admin advances stages → delivered → invoice data. Docs (`README`, this doc) + MCP marked done; roadmap → M7 next.
**Acceptance Criteria (AC):**

1. The invoice endpoint returns the net/VAT split + legal fields from settings; owner-scoped.
2. `/docs` lists every M6 route with examples + the error component; the docs test asserts the new tags + key paths.
3. The full-flow e2e passes deterministically (Stripe + webhook mocked).
4. Full green gate; docs + MCP updated; no AI trace.
   **DoD:** green gate; docs/MCP updated.

---

## Delivery notes (2026-08-09) — M6 DONE, T6.1–T6.10 on `feat/checkout-orders`

All ten tasks shipped, per-task committed, **556 tests green** (lint + typecheck +
build + format + tests). Highlights & deviations:

- **Stripe is dependency-free** (`src/lib/stripe/stripe.ts`, direct `fetch` +
  manual HMAC webhook verification) rather than the `stripe` npm SDK — hermetic
  tests, no vendor lock at the client layer. Env `STRIPE_SECRET_KEY` /
  `STRIPE_PUBLISHABLE_KEY` / `STRIPE_WEBHOOK_SECRET` (optional, fail-fast on first
  use). The webhook raw body comes from a **route-scoped** content-type parser.
- **Guest lookup** is `POST /orders/lookup` (number + email in the body, never
  PII in a query string), rate-limited.
- **4-stage tracking** graph lives in one `NEXT_STAGE` map (`order-admin.service`);
  each stage fires its own email. — ⚠️ **Superseded twice.** M29 T29.13 replaced the
  `NEXT_STAGE` map with the data-driven order workflow, so the stages are rows an owner
  can edit rather than a constant; M50 T50.8 (#229) replaced the customer's view of them
  with `GET /me/orders/{id}/tracker`, an allow-listed projection of the timeline, and
  removed `events` from the customer's order response. The rest of this bullet still holds. **Cancellation** refunds-then-restocks
  (`restockSoldProduct` flips `sold → in_stock`); **withdrawal** is gated to a
  DELIVERED order inside 14 days and surfaces the seal/authenticity notes.
- **Invoice** (`GET /me/orders/:id/invoice`) returns the net/VAT split + legal
  entity fields from settings and lazily allocates a stable `INV-<year>-<seq>`;
  **PDF layout deferred** (IDEA-6.1 — client sends the template).
- Migrations added: `add_shipping`, `add_orders`, `add_webhook_events`. New
  settings: `checkout_guest_enabled`, `shipping_vat_inclusive`,
  `checkout_auto_reserve`, `consent_doc_version`, `legal_address`.
- Open questions 4–7 resolved: consent version from `consent_doc_version`
  setting; `<PREFIX>-<year>-<seq>` orders + `INV-<year>-<seq>` invoices; full refund +
  release pre-dispatch; Stripe mocked in CI (live smoke manual).

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-6.1: PDF invoice generation** — render the invoice DTO to a branded PDF once the client sends the template. · M6.5/M7 · medium.
- **IDEA-6.2: Partial / line-level refunds** — M6 does full-order refunds; partial later. · later · medium.
- **IDEA-6.3: Payment-retry / abandoned-checkout emails** — nudge a PENDING_PAYMENT order before the hold expires. · M7 · small–medium.
- **IDEA-6.4: Guest → account conversion** — offer to create an account post-purchase (link the order). · later · small.
- **IDEA-6.5: Weight/size shipping bands** — tier a zone's rate by a band. · later · small.
- **IDEA-6.6: Admin order notifications** (new-order/paid) — belongs to M9 Ops. · M9 · small.
- **IDEA-6.7: Wallets (Apple/Google Pay, Shop Pay)** via Stripe `automatic_payment_methods` — mostly free once Elements is wired; verify display rules. · M6+ · small.
- **IDEA-6.8: Stripe Tax / Radar** — automated tax + fraud; out of scope for flat-inclusive VAT. · later.

## Risks & open questions

1. **Guest checkout** — RESOLVED (owner 2026-08-09): both, gated by
   `checkout_guest_enabled` (default `false`). See Decisions §1.
2. **Reserve timing** — RESOLVED: both, gated by `checkout_auto_reserve`
   (default `true`). See Decisions §3.
3. **Shipping & VAT** — RESOLVED: configurable via `shipping_vat_inclusive`
   (default `true`); the order snapshots which basis it used. See Decisions §2.
4. **Consent doc version.** Where does the accepted Terms/Privacy **version**
   come from — a setting (`legal.terms_version`) or hardcoded? Confirm the source
   to snapshot on the order.
5. **Invoice numbering + PDF.** `<PREFIX>-<year>-<seq>` proposed; PDF layout deferred
   (client sends the template — IDEA-6.1). Confirm the numbering scheme.
6. **Refund policy on cancel.** Full refund + release pre-dispatch; post-dispatch
   → returns flow. Confirm whether a restocking/seal reduction (Art. 57) applies
   at cancel time or only on physical return.
7. **Stripe keys for CI.** Tests mock Stripe (no network); live smoke uses the
   owner's test keys manually. Confirm that's acceptable.
