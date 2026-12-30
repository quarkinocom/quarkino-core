import type { BundleDef } from "./bundles.js";

/**
 * The M30 bundle map (T30.7): every endpoint of the surface, cut into units a
 * single session can finish and review.
 *
 * Read this alongside `bundles.ts`, which explains why the claims are rules
 * rather than lists. Three conventions hold throughout:
 *
 *   - **One resource per bundle.** A bundle is "the thing an admin screen or a
 *     storefront page talks to", not "nine endpoints that happened to be
 *     adjacent in the inventory".
 *   - **5–10 endpoints.** Over ten and the bundle quietly becomes a week; the
 *     cap is enforced. Under five is allowed only where the class is genuinely
 *     distinct and there is nothing honest to merge with.
 *   - **`extraAcs` are the scenarios the generic contract would miss.** The
 *     inherited contract already demands happy/validation/unauth/forbidden/
 *     notfound/round-trip/list. What goes here is what is true of *this*
 *     resource and nothing else — the money invariant, the ownership boundary,
 *     the cache header, the thing that silently regressed once before.
 */
export const BUNDLES: BundleDef[] = [
  // -------------------------------------------------------------------------
  // Phase 1 — infrastructure and the public storefront reads (tier 0/1)
  // -------------------------------------------------------------------------
  {
    id: "T30.8",
    title: "Infrastructure, public config & reference data",
    lane: "L1",
    phase: 1,
    effort: "S",
    areas: ["health", "config", "settings", "reference"],
    // `GET /auth/config` is in the `auth` AREA but is not a step in a sign-in:
    // it is public, pre-authentication config a client reads before it knows
    // anything, which is exactly this bundle's subject. Claimed by id, and it
    // lives in its own route file so no lane ends up sharing one with T30.14.
    ids: ["GET /auth/config"],
    // The place tree below the provinces is its own bundle (T30.236): three
    // reads with their own scenario class, and this one is at the cap.
    exclude: ["/reference/divisions"],
    routes: [
      "src/routes/health/health.routes.ts",
      "src/routes/settings/config.routes.ts",
      "src/routes/settings/settings.routes.ts",
      "src/routes/reference/reference.routes.ts",
      "src/routes/auth/config.routes.ts",
    ],
    focus:
      "The endpoints every other surface depends on: liveness, deep readiness, the public feature/branding config, the curated public settings and the country/province reference data. They are also the first bundle executed, so this is where the scenario contract and the QA kit get calibrated against a real, small surface.",
    extraAcs: [
      "`GET /auth/config` describes the sign-in surface and carries NO secret — not the Google client secret, not the OTP pepper, not the CAPTCHA secret that lives in the same settings group — and the password rule it publishes is the one the server enforces, asserted by submitting a password that violates it.",
      "`GET /health/ready` reports unhealthy — not 200 — when Postgres or Redis is unreachable, proved by pointing the probe at a closed port rather than by mocking the probe itself.",
      "`GET /config/` reflects a feature flag flipped through `/admin/features/`, and never exposes a secret, a provider credential or an internal setting key that is not on the public allowlist.",
      "`GET /settings/` returns logo values as `/media` URLs rather than raw asset ids, and an unknown or unpublished setting key is absent rather than `null`.",
      "`GET /reference/countries/{code}/provinces` returns 404 for an unknown country code and the documented empty list for a country that genuinely has no subdivisions — the two cases are distinguishable.",
    ],
  },
  {
    id: "T30.9",
    title: "Catalog: products, collections, brands & facets",
    lane: "L1",
    phase: 1,
    effort: "M",
    areas: ["catalog"],
    routes: [
      "src/routes/catalog/catalog.routes.ts",
      "src/routes/catalog/catalog-collections.routes.ts",
      "src/routes/catalog/catalog-suggest.routes.ts",
    ],
    focus:
      "The storefront's read path: filtering, sorting, pagination, faceting and per-slug detail across products, collections and brands. It is the highest-traffic surface in the product and the one where an N+1 or a missing index is most expensive.",
    extraAcs: [
      "A filter combination that matches nothing returns 200 with an empty list and correct pagination metadata — never 404, never a 500 from an empty facet aggregation.",
      "Facet counts agree with the list results for the same filter set: applying a facet value returns exactly the number of products the facet claimed.",
      "Prices reflect the caller's currency and customer group (M29): the same product read as a guest and as a member of a price-list group returns the two documented prices, asserted against `EntryPrice` rows.",
      "An unpublished or scheduled-in-the-future product is absent from every list and 404s on detail — no draft leaks through a facet, a collection membership or a sort order.",
    ],
  },
  {
    id: "T30.10",
    title: "Public content reads: list, detail, page & URL resolution",
    lane: "L1",
    phase: 1,
    effort: "M",
    areas: ["content"],
    include: [
      "/content/{typeKey}",
      "/content/{typeKey}/{slug}",
      "/content/{typeKey}/{slug}/page",
      "/content/{typeKey}/{slug}/breadcrumb",
      "/content/{typeKey}/{slug}/preview",
      "/content/{typeKey}/by-url/{urlEncode}",
      "/content/singletons/{key}",
    ],
    exclude: [
      "/content/{typeKey}/{slug}/specs",
      "/content/{typeKey}/{slug}/reverse",
      "/content/{typeKey}/{slug}/case-form",
      "/content/{typeKey}/{slug}/ugc-form",
      "/content/{typeKey}/{slug}/albums",
      "/content/{typeKey}/specs",
      // M44 T44.2b — a signed-in WRITE, and this bundle is the read contract.
      // Its scenario class is abuse and configuration, not rendering.
      "/content/{typeKey}/{slug}/react",
      // M44 T44.6d — metadata ABOUT the list rather than a page of it, and a
      // data-exposure boundary: what it must not name is the point.
      "/content/{typeKey}/filters",
    ],
    routes: ["src/routes/content/content.routes.ts"],
    focus:
      "The CMS read contract the storefront renders from — list, detail, composed page, breadcrumb, locale-aware URL resolution and the signed draft preview. The i18n rules from M28 live here and they are the ones most easily broken.",
    extraAcs: [
      "`?locale=fa` returns the fa values with `Content-Language: fa`, and a locale with **no** translation returns the documented not-available response rather than silently falling back to the default locale (M28 T28.5 — the no-fallback rule).",
      "`GET /content/{typeKey}/by-url/{urlEncode}` resolves the same entry as its slug route for every seeded locale, and an unknown url-key 404s.",
      "`GET /content/{typeKey}/{slug}/preview` requires a valid, unexpired HMAC preview token: no token, a tampered token and an expired token each fail with the documented status, and a valid one returns the draft.",
      "A published entry that references an unpublished entry renders with the reference omitted or nulled per contract — never a 500 and never a leaked draft title.",
    ],
  },
  {
    id: "T30.11",
    title: "Public content satellites: specs, comparison, relations & gated albums",
    lane: "L1",
    phase: 1,
    effort: "M",
    areas: ["content"],
    include: [
      "/content/{typeKey}/{slug}/specs",
      "/content/{typeKey}/{slug}/reverse",
      "/content/{typeKey}/{slug}/case-form",
      "/content/{typeKey}/{slug}/ugc-form",
      "/content/{typeKey}/{slug}/albums",
      "/content/{typeKey}/specs",
    ],
    routes: ["src/routes/content/content.routes.ts", "src/routes/content/album.routes.ts"],
    focus:
      "The read surfaces hanging off an entry: the spec sheet and its cached comparison matrix, reverse relations, the case and UGC form descriptors, and the lead-gated album download. The album gate is a security boundary, not a convenience.",
    extraAcs: [
      "The spec sheet honours its ETag: a conditional request with the current `If-None-Match` returns 304, and editing a spec value changes the ETag (M15 T15.5).",
      "`GET /content/{typeKey}/specs/compare` with an over-long id list is rejected at the documented bound rather than fanning out an unbounded query, and comparing entries on different spec forms returns the documented sparse matrix rather than erroring.",
      "A gated album's public read strips asset ids and signed URLs for an unentitled caller, and `.../albums/{fieldKey}/{index}/download` refuses a grant that is expired, already used, or bound to a different IP — each with its own scenario (M18 T18.4/T18.5).",
      "`POST .../albums/{fieldKey}/lead` is round-tripped: the `Lead` row and its single-use grant exist afterwards, and a repeated submission does not mint a second usable grant.",
    ],
  },
  {
    id: "T30.12",
    title: "Cart: lines, gifting, reservation & coupon application",
    lane: "L2",
    phase: 1,
    effort: "L",
    areas: ["cart"],
    routes: ["src/routes/cart/cart.routes.ts"],
    focus:
      "The guest-and-member cart: line management, the `cart_token` cookie, gift options, the 48-hour reservation on one-of-one stock, and multi-coupon application. Every response carries money, so every scenario is also a money assertion.",
    extraAcs: [
      "A guest cart identified only by `cart_token` cannot be read or mutated with another cart's token, and the cookie is issued with the documented `HttpOnly`/`SameSite`/`Secure` attributes.",
      "Totals are recomputed from the persisted lines on every read: a scenario that changes a price behind the cart's back and re-reads it must show the new total, proving nothing is served from a stale materialised figure.",
      "`POST /cart/reserve` on a one-of-one item already reserved by another cart is rejected with the documented conflict, and the loser leaves no `Reservation` row — asserted with two carts, not sequentially.",
      "Applying two coupons whose rules conflict resolves per the documented multi-coupon precedence (M29 T29.12), and removing one by `{code}` leaves the other applied with correct totals.",
      "VAT is derived from the resolved tax rules, not from a literal: the no-hardcode guard stays green and a cart read under a different tax zone returns a different tax component.",
    ],
  },
  {
    id: "T30.13",
    title: "Media delivery, menus, taxonomies & search",
    lane: "L1",
    phase: 1,
    effort: "M",
    areas: ["media", "menus", "taxonomies", "search"],
    routes: [
      "src/routes/media/media.routes.ts",
      "src/routes/menu/menus.routes.ts",
      "src/routes/taxonomy/taxonomies.routes.ts",
      "src/routes/search/search.routes.ts",
    ],
    // The in-process upload endpoint carries the `media` tag and is a WRITE
    // under a signed capability, not one of the cacheable public reads this
    // bundle is about. It is T30.176 (M60 T60.7). Excluded by path rather than
    // left to the area match, which claims by tag and cannot tell the two apart.
    exclude: ["/media/uploads/local"],
    focus:
      "The remaining public reads: asset and variant delivery, navigation menus, taxonomy term trees, unified full-text search, and the robots/sitemap/site SEO surfaces. All are cached or cacheable, so cache-header correctness is the theme.",
    extraAcs: [
      "`GET /media/{assetId}/{variant}` returns 404 for an unknown variant name rather than falling back to the original, and sets the documented long-lived cache headers; the un-variant route agrees on content type.",
      "Search ranks a title match above a body match for the same term, returns the documented snippet, and an empty or whitespace-only `q` is handled per contract rather than scanning the whole table.",
      "A taxonomy term tree returns children in the persisted sort order, and `?locale=fa` returns translated term names with an untranslated term following the documented M28 rule.",
      "`GET /seo/sitemap` excludes drafts, scheduled-future and unpublished entries, and `GET /seo/robots` reflects the current site settings rather than a build-time constant.",
    ],
  },

  // -------------------------------------------------------------------------
  // Phase 2 — auth, account, member services, machine surfaces (tier 2/3)
  // -------------------------------------------------------------------------
  {
    id: "T30.14",
    title: "Sign-in: one-time codes, Google, password & the second factor",
    lane: "L3",
    phase: 2,
    effort: "L",
    areas: ["auth"],
    routes: ["src/routes/auth/auth.routes.ts"],
    // M34 grew the sign-in surface past the cap, so the front door is cut by
    // SUBJECT rather than patched again: this bundle is how a session BEGINS,
    // and T30.70 is what happens to one afterwards. `/auth/impersonate/stop`
    // sits on this route file and belongs with the endpoint that starts a
    // support session (T30.69); `/auth/config` describes the door rather than
    // opening it and belongs with the other public config (T30.8).
    // `/auth/impersonate/stop` belongs with the endpoint that STARTS a support
    // session (T30.69); `/auth/config` describes the door rather than opening
    // it (T30.8); and `/auth/verify-email` is a profile act reached by a
    // browser link, not a sign-in — it moves to T30.17 rather than being
    // wedged in here, which is what kept this bundle inside the cap when M34
    // added password sign-in.
    exclude: ["/auth/impersonate", "/auth/config", "/auth/verify-email"],
    focus:
      "The front door and what happens just inside it: one-time codes, Google federation, password sign-in, the second factor composed on top of every one of them, token rotation, single and global logout, and `GET /auth/me`. Every scenario here is a security scenario, and since M34 T34.4b every password check runs through ONE path — so a check that drifts drifts for everybody at once.",
    extraAcs: [
      "An OTP is single-use and time-bound: replaying a consumed code, using an expired one, and using another account's code each fail with the documented error and none of them issues a token.",
      "Rate limiting and the soft per-account lockout both bite: the documented 429 after the request threshold, and `auth.login.locked` after the configured failed-attempt count, with a `LoginAttempt` row round-tripped for each attempt (M20 T20.2/T20.3).",
      "A method the instance has turned off is refused AT its endpoint, not merely omitted from `GET /auth/config` — and both halves of the one-time-code flow are guarded, so a code issued while the method was on is not still spendable after it was turned off.",
      "A user with 2FA enabled receives the challenge rather than a session from `/auth/otp/verify` and `/auth/google`, and `POST /auth/2fa` refuses a challenge token that belongs to a different login attempt.",
      "No response on any of these ten endpoints contains `passwordHash`, `twoFactorSecret`, recovery codes or a raw token in the body, and error bodies do not distinguish 'no such account' from 'wrong code'.",
    ],
  },
  {
    id: "T30.15",
    title: "Account security: TOTP, recovery codes & passkeys",
    lane: "L3",
    phase: 2,
    effort: "M",
    areas: ["account-security"],
    include: ["/me/security/2fa", "/me/security/webauthn"],
    routes: ["src/routes/auth/me-security.routes.ts"],
    focus:
      "Self-service second factors: TOTP setup/enable/disable, recovery-code regeneration, and WebAuthn registration and removal. The enrolment flows are where a half-completed state locks a customer out of their own account.",
    extraAcs: [
      "Setup does not enable: after `/2fa/setup` the account is still single-factor until `/2fa/enable` succeeds with a valid code, asserted against the `User` row.",
      "Recovery codes are returned exactly once, stored hashed, single-use, and regeneration invalidates every previously issued code — each proved against `RecoveryCode` rows rather than the response body.",
      "Disabling 2FA requires the documented re-authentication or step-up and, when the account's role policy mandates 2FA, is refused entirely (M20 T20.5).",
      "Removing the last passkey while TOTP is off leaves the account with a usable factor per the documented policy rather than silently unauthenticatable, and `/webauthn/register/verify` rejects a challenge that was not issued to this session.",
    ],
  },
  {
    id: "T30.16",
    title: "Account security: sessions, trusted devices, step-up & login history",
    lane: "L3",
    phase: 2,
    effort: "M",
    areas: ["account-security"],
    // The step-up's phone code is T30.246's: this bundle is at the ten-endpoint cap.
    exclude: ["/me/security/2fa", "/me/security/webauthn", "/me/security/step-up/phone-code"],
    routes: ["src/routes/auth/me-security.routes.ts"],
    focus:
      "What a customer can see and revoke: active sessions, remembered browsers, the step-up re-auth used before sensitive actions, and their own login history. Revocation must actually revoke, which only a round-trip proves.",
    extraAcs: [
      "Revoking a session makes that session's token fail on the next request — asserted by using the revoked cookie, not by reading the session list back.",
      "`POST /me/security/sessions/revoke-others` leaves the calling session alive and kills every other one; `revoke-all` on trusted devices forces a fresh second factor on the next login from that browser.",
      "A user cannot revoke another user's session or trusted device by id: the two-actor scenario returns the documented 404/403 and leaves the victim's row intact.",
      "Login history is scoped to the caller, paginated, and shows IP and user-agent per contract without exposing another account's attempts.",
    ],
  },
  {
    id: "T30.17",
    title: "Profile, public profile & the member directory",
    lane: "L3",
    phase: 2,
    effort: "S",
    areas: ["profile"],
    // `/me/preferences` (M34 T34.6a) is the same person answering the same
    // screen: what the account holder chose, next to what they filled in.
    include: ["/me/profile", "/me/preferences"],
    // The two-phase identifier changes sit under this prefix and are NOT here \u2014
    // T30.17b takes them. Note what is NOT excluded: `PATCH /me/profile` stays,
    // because it is where a phone change is REQUESTED, and that half belongs
    // with the form it is submitted from.
    exclude: ["/me/profile/email", "/me/profile/phone"],
    // The email-verification link is a PROFILE act reached by a browser, not a
    // sign-in: it confirms an address the account already claims. Claimed by id
    // out of the `auth` area, which is also what kept T30.14 inside the
    // ten-endpoint cap when M34 added password sign-in.
    ids: ["GET /profiles/{handle}", "GET /auth/verify-email/{token}"],
    routes: [
      "src/routes/account/profile.routes.ts",
      "src/routes/account/preferences.routes.ts",
      "src/routes/ugc/me-profile.routes.ts",
      "src/routes/ugc/profiles.routes.ts",
    ],
    // NOT `auth.routes.ts`, deliberately: the verification endpoint is claimed
    // by id, and listing its file here would put two lanes on one file.

    focus:
      "The customer's own profile, the optional public profile they publish under a handle, and the public directory read of it. The boundary between the two — what is private and what the handle exposes — is the whole point.",
    extraAcs: [
      "`GET /profiles/{handle}` exposes only the fields the public profile declares: email, phone, addresses, order history and any moderation state are absent at every nesting depth.",
      "Handle uniqueness is enforced and case-insensitive; claiming a taken handle returns the documented conflict and does not modify the caller's profile.",
      "A profile hidden or moderated to private 404s on the public route while remaining readable by its owner at `/me/profile/public`.",
      "EU profile validation still bites on `PATCH /me/profile` (phone format, country), with `details.fields` naming the offending field.",
      "With either identifier change pending, `GET /me/profile` reports the CURRENT `email` and `phone` and carries the requested one beside it as `pendingEmail` / `pendingPhone` \u2014 never in the slot a client renders as the value that signs in (#1086).",
    ],
  },
  {
    id: "T30.18",
    title: "Address book",
    lane: "L3",
    phase: 2,
    effort: "S",
    areas: ["profile"],
    include: ["/me/addresses"],
    routes: ["src/routes/account/address.routes.ts"],
    focus:
      "Customer address CRUD and the default-address flag — the input to shipping-zone resolution and to tax place-of-supply, so a wrong address is a wrong tax calculation.",
    extraAcs: [
      "Setting an address default clears the previous default in the same transaction: after the call exactly one of the user's addresses is default, asserted over the rows.",
      "User A cannot read, update or delete user B's address by id, and the failing call leaves B's row byte-identical.",
      "Deleting an address referenced by a placed order does not corrupt that order's snapshot — the order still renders its original address after the deletion.",
      "EU country/postcode validation rejects the documented bad combinations with `details.fields`, and a valid non-EU country behaves per contract.",
    ],
  },
  {
    id: "T30.19",
    title: "Customer wallet & tax profile",
    lane: "L2",
    phase: 2,
    effort: "M",
    areas: ["wallet"],
    ids: ["GET /me/tax-profile/", "PUT /me/tax-profile/"],
    routes: ["src/routes/wallet/wallet.routes.ts", "src/routes/account/tax-profile.routes.ts"],
    focus:
      "Store credit as the customer sees it — wallet list, detail with history, top-up deposit and transfer — plus the VAT-id/tax profile that decides reverse charge. Both carry money; neither may create it.",
    extraAcs: [
      "Every wallet response is owner-scoped: user A reading, depositing to or transferring from user B's wallet id gets the documented 404 and leaves no ledger row.",
      "A same-currency transfer conserves value (the two ledger legs sum to zero) and a cross-currency transfer records the exchange rate and fee on both legs — asserted against `WalletLedgerEntry` rows, not the response.",
      "A repeated deposit confirmation credits the wallet exactly once (idempotency key `deposit:<id>`), and a failed or cancelled intent never credits.",
      "⚠️ This bundle overlaps the wallet concurrency defect tracked as **#119**. Any overdraw scenario written here must be linked to that issue and skipped rather than weakened if it is still open.",
      "Setting a VAT id via `PUT /me/tax-profile/` does not itself grant reverse charge — confirmation is an admin action (T30.45) — and the round-trip proves the unconfirmed state persisted.",
    ],
  },
  {
    id: "T30.20",
    title: "Checkout, payment methods & shipping offers",
    lane: "L2",
    phase: 2,
    effort: "L",
    areas: ["checkout", "shipping"],
    routes: ["src/routes/checkout/checkout.routes.ts", "src/routes/shipping/shipping.routes.ts"],
    focus:
      "Cart to order: the shipping offers a cart qualifies for, the payment methods available for its currency, order creation, the gateway hand-off, and the offline/bank-transfer path with its receipt. The single most consequential write in the product.",
    extraAcs: [
      "Checkout snapshots its rules: after the order exists, changing tax rates, sale rules, prices or shipping rates leaves the order's `rulesSnapshot` and totals unchanged (M29 T29.14).",
      "A double-submitted checkout produces exactly one order — asserted by counting `Order` rows for the cart, not by comparing two 200s.",
      "Partial wallet coverage charges the gateway `total − walletApplied`, and full coverage creates no payment intent and lands the order in the paid state directly.",
      "`POST /checkout/{orderId}/offline-payment/receipt` refuses with no proof, refuses an asset id that does not exist, and on success moves the transaction to `CLAIMED` with an order event round-tripped.",
      "A guest checkout cannot read or pay another guest's order id, and shipping offers exclude methods whose zone does not match the cart's address.",
      "`POST /checkout/pay-link` (M39 T39.5a) is the only PUBLIC bearer capability against money in the codebase. Every refusal must be the SAME refusal — a wrong token, an expired one, a revoked one and one whose amount has moved are indistinguishable in status, body and timing, because 404-for-missing and 410-for-expired together tell an enumerator which orders exist.",
      "Its response is a deliberate disclosure decision, asserted against the declared schema: an order number and an amount, and no address, no line detail and no email — anybody who obtains the URL sees it.",
      "It confers no session and sets no cookie, asserted on the response headers: paying is the only thing the token can do.",
      "It is rate-limited hard, because an unbounded endpoint that takes a bearer token for money is a guessing machine.",
    ],
  },
  {
    id: "T30.21",
    title: "Customer orders, invoices, cancellation & lookup",
    lane: "L2",
    phase: 2,
    effort: "M",
    areas: ["orders"],
    // The stored FISCAL DOCUMENTS are a fourth unit of work (T30.92), on the
    // T30.50 precedent above: this bundle is what a customer does with an
    // order, that one is what a document must still say years later. Same route
    // file, same lane, different scenario class.
    // And the TRACKER is a fifth (T30.132), on the same precedent: this bundle
    // asks what a customer may do with an order, and that one asks what the
    // shop tells them about it — a disclosure boundary, whose whole scenario
    // class is what does NOT appear.
    exclude: ["/me/orders/{id}/documents", "/me/orders/{id}/tracker"],
    routes: ["src/routes/order/order.routes.ts"],
    focus:
      "What a customer can do with an order after paying: read it, download its invoice data, cancel it while the workflow still allows, exercise the 14-day EU withdrawal, and look one up as a guest.",
    extraAcs: [
      "Cancellation is guarded by the order workflow: a cancellable state succeeds and round-trips an `OrderEvent`; a shipped or delivered order is refused with the documented error and no state change.",
      "The 14-day withdrawal window is enforced against the order's own timestamps — inside the window succeeds, one day outside is refused — with no reliance on the current wall clock beyond the test's own control.",
      "`POST /orders/lookup` requires the documented order-number-plus-email pair, is rate-limited, and does not confirm the existence of an order for a mismatched email (no enumeration oracle).",
      "Invoice data reproduces the order's snapshot figures exactly, including tax components and currency, and a customer cannot fetch another customer's invoice by id.",
    ],
  },
  {
    id: "T30.22",
    title: "Signed machine webhooks",
    lane: "L2",
    phase: 2,
    effort: "S",
    areas: ["webhooks"],
    routes: [
      "src/routes/webhooks/carrier.routes.ts",
      "src/routes/webhooks/payment.routes.ts",
      "src/routes/webhooks/stripe.routes.ts",
      // M51 T51.4b — the notification delivery receipt. Appended here rather
      // than given a bundle: its scenario class IS this bundle's, and a second
      // bundle would give two of them a claim on one area.
      "src/routes/webhooks/notification.routes.ts",
      // M81 T81.16 — a messenger's updates for a bot, on its two paths. Here
      // for the reason the receipt is: a secret proved before the body is
      // read, and a delivery that must be safe to make twice.
      "src/routes/webhooks/chat-bots.routes.ts",
    ],
    focus:
      "The inbound machine surfaces — Stripe, the generic payment provider, the carrier, notification delivery receipts, and a messenger's updates for a bot. Their scenario class is the proof a caller that is not a person brings, and replay safety, which shares nothing with any other bundle.",
    extraAcs: [
      "Every route verifies its signature over the **raw** body: a valid signature over modified content fails, and verification is constant-time.",
      "An unknown provider key returns 404 and a missing webhook secret returns 503 — the two are distinguishable and neither leaks whether the payload was well-formed.",
      "Redelivery is idempotent: the same event twice produces one state change, one ledger entry and one notification, asserted over the rows.",
      "A verified event for an unknown reference is accepted (202) and does nothing — an unrelated provider's traffic cannot 500 the endpoint.",
      "The notification receipt callback answers **byte-identically** for a known and an unknown attempt — status, headers and body — asserted as a comparison between two responses rather than as two separate expectations, so a later change adding a reason to one of them reopens the oracle and fails.",
      "A receipt arriving before its attempt commits is PARKED and applied by the sweep, reaching the same state the in-order case reaches; one still unplaceable after 24 hours is terminal and visible rather than retried forever.",
    ],
  },
  {
    id: "T30.23",
    title: "Customer cases: lifecycle & tracking",
    lane: "L4",
    phase: 2,
    effort: "M",
    areas: ["cases"],
    include: ["/me/cases"],
    exclude: ["/me/cases/{id}/documents"],
    ids: ["POST /cases/track"],
    routes: ["src/routes/case/me-cases.routes.ts", "src/routes/case/cases.routes.ts"],
    focus:
      "The customer side of the case CRM: create, read, edit and submit a case, plus the public tracking lookup. Case status is configured per content type, so the status transitions are data, not code.",
    extraAcs: [
      "Editing is allowed only in the documented pre-submission statuses; a submitted case refuses `PATCH` and keeps its persisted values.",
      "Submission is a one-way transition that round-trips a status change and the configured notification, and a second submission is rejected rather than re-firing it.",
      "A case list is scoped to the caller; user A requesting user B's case id gets the documented 404 with no field of B's case in the body.",
      "`POST /cases/track` reveals only the tracking fields the contract allows for an unauthenticated caller, and a wrong reference is indistinguishable from a non-existent one.",
    ],
  },
  {
    id: "T30.24",
    title: "Case documents: upload, signed download & removal",
    lane: "L4",
    phase: 2,
    effort: "M",
    areas: ["cases"],
    include: ["/me/cases/{id}/documents"],
    routes: ["src/routes/case/me-cases.routes.ts"],
    focus:
      "Customer document handling on a case — the hardened upload, the short-lived download token, the streamed download and deletion. These are identity documents; the access boundary is the feature.",
    extraAcs: [
      "The MIME allowlist and size cap are enforced on content, not on the declared extension: a renamed executable is rejected and no `Asset` row survives the attempt.",
      "A download token is short-lived, single-use and bound to the case and the caller — reuse, expiry and use by another user each fail with the documented status.",
      "Deleting a document removes it from the case listing and revokes any outstanding token for it; a document already reviewed by an admin follows the documented rule rather than vanishing silently.",
      "No response exposes a raw storage key or a pre-signed provider URL that outlives the token's lifetime.",
    ],
  },
  {
    id: "T30.25",
    title: "Member dashboard, feed, notifications & saved articles",
    lane: "L4",
    phase: 2,
    effort: "M",
    areas: ["cases"],
    include: ["/me/dashboard", "/me/notifications", "/me/saved-articles", "/me/profile-completion"],
    routes: ["src/routes/account/me-dashboard.routes.ts"],
    focus:
      "The logged-in member's home: the aggregate dashboard, the in-app notification feed and its read-marking, saved articles, and the profile-completion percentage that drives the onboarding prompt.",
    extraAcs: [
      "Marking notifications read is idempotent and scoped: re-posting the same ids changes nothing further, and another user's notification id is ignored rather than marked.",
      "Saving an article twice does not create a second row, and deleting a saved article that was never saved returns the documented status without a 500.",
      "The dashboard aggregate reflects the caller's own cases, orders and notifications only — a second seeded user's data appears nowhere in the payload.",
      "Profile completion is computed from the persisted profile: filling a field and re-reading moves the percentage, so the figure is derived rather than stored stale.",
    ],
  },
  {
    id: "T30.26",
    title: "Public UGC: comments, reviews & attachments",
    lane: "L4",
    phase: 2,
    effort: "M",
    areas: ["ugc"],
    include: ["/content"],
    routes: ["src/routes/ugc/ugc-content.routes.ts"],
    focus:
      "Reading and posting comments and reviews against an entry, plus the attachment upload that rides with them. User-submitted content on a public surface — so moderation state and sanitisation are the load-bearing scenarios.",
    extraAcs: [
      "A pending, rejected or private item is absent from the public listing while remaining visible to its author per contract, asserted with two actors.",
      "Submitted HTML is stored and returned sanitised: a script payload round-trips as inert content, and the stored row is checked, not just the response.",
      "Review posting honours the documented one-per-entry-per-user rule, and posting to an entry whose content type has UGC disabled returns the documented 404/403.",
      "Attachment upload enforces the MIME allowlist and size cap and links the asset to the item it was uploaded for — an orphaned upload cannot be attached to someone else's item.",
    ],
  },
  {
    id: "T30.27",
    title: "My UGC, reactions & abuse reports",
    lane: "L4",
    phase: 2,
    effort: "S",
    areas: ["ugc"],
    include: ["/me/ugc", "/ugc"],
    routes: ["src/routes/ugc/me-ugc.routes.ts", "src/routes/ugc/ugc-actions.routes.ts"],
    focus:
      "What an author can do with their own submissions, plus the two lightweight public actions — reacting and reporting. Both actions are cheap to spam, so idempotency and rate limiting carry the bundle.",
    extraAcs: [
      "Reacting twice with the same reaction is idempotent and switching reactions replaces rather than accumulates — asserted over the reaction rows.",
      "Reporting the same item twice by the same user does not create a second report, and the reporter's identity is never exposed on any public read.",
      "Editing an item after moderation follows the documented rule (re-queue or refuse) rather than silently republishing approved content with new text.",
      "User A cannot edit or delete user B's UGC item by id; the failed call leaves B's row and its moderation state unchanged.",
    ],
  },
  {
    id: "T30.28",
    title: "Public forms & newsletter subscription",
    lane: "L4",
    phase: 2,
    effort: "M",
    areas: ["forms", "newsletter"],
    routes: [
      "src/routes/form/forms.routes.ts",
      "src/modules/engagement/newsletter/routes/newsletter.routes.ts",
    ],
    focus:
      "The lead-capture surfaces: the dynamic form descriptor, submission with file uploads, and double opt-in newsletter subscribe/confirm/unsubscribe. Both are unauthenticated writes, which makes them the most-abused endpoints in the product.",
    extraAcs: [
      "The form validation engine's rules are enforced server-side for every field type in the seeded form, each failure naming its field in `details.fields` — a client-only rule is not a rule.",
      "A submission round-trips a `Submission` row with its field values and any uploaded asset linked, and the acknowledgement notification fires exactly once.",
      "Newsletter confirmation and unsubscribe tokens are single-use and expiring; a replayed confirm does not resubscribe an unsubscribed address, which is a GDPR requirement rather than a nicety.",
      "Subscribing an already-subscribed address does not leak that fact and does not create a second row.",
      "Both surfaces are rate-limited with the documented 429 envelope, and an upload to `{fieldKey}` of a form that has no such field is rejected before the file is stored.",
    ],
  },

  // -------------------------------------------------------------------------
  // Phase 3 — the back office (tier 4)
  // -------------------------------------------------------------------------

  // --- L5 content back office ---
  {
    id: "T30.29",
    title: "Admin content fields",
    lane: "L5",
    phase: 3,
    effort: "S",
    areas: ["admin-content"],
    include: ["/admin/content-fields"],
    routes: ["src/routes/admin/content-fields.routes.ts"],
    focus:
      "The field catalogue every content type draws from: CRUD plus deactivation. A field's type and config decide what the validation engine will accept forever after, so the config validation is the bundle.",
    extraAcs: [
      "Each field type rejects a config that is invalid for it (an enum with no options, a number with min above max) with `details.fields`, and accepts the documented valid shape.",
      "Deactivating a field in use by a content type follows the documented rule and leaves existing entry values readable rather than orphaning them.",
      "Changing a field's key or type after it holds data is refused or migrated per contract — never silently applied, which would strand every stored value.",
      "Only `content:manage` may write; an admin with a different capability gets 403 and the row is unchanged.",
    ],
  },
  {
    id: "T30.30",
    title: "Admin content types & field attachment",
    lane: "L5",
    phase: 3,
    effort: "M",
    areas: ["admin-content"],
    include: ["/admin/content-types"],
    routes: ["src/routes/admin/content-types.routes.ts"],
    focus:
      "Content types and the fields attached to them, including ordering. This is the schema the whole CMS reads through, so an attachment or reorder that half-applies corrupts every entry of that type.",
    extraAcs: [
      "Attaching a field twice is rejected, and detaching one that holds entry values follows the documented rule rather than leaving unreadable JSON behind.",
      "Reorder is atomic and total: a request naming a subset or an unknown field id is rejected, and after a valid reorder the persisted positions are contiguous.",
      "A type's `kind` and `searchable` flags round-trip and take effect — flipping `searchable` changes whether its entries appear in `GET /search/`.",
      "Deleting or renaming a type key that public routes resolve by is refused or cascaded per contract, proved by reading the public route afterwards.",
    ],
  },
  {
    id: "T30.31",
    title: "Admin entries: CRUD, publishing, scheduling & preview",
    lane: "L5",
    phase: 3,
    effort: "L",
    areas: ["admin-content"],
    include: ["/admin/entries"],
    exclude: [
      "/admin/entries/{id}/blocks",
      "/admin/entries/{id}/rows",
      "/admin/entries/{id}/layout",
      "/admin/entries/{id}/preview-token",
      "/admin/entries/{id}/references",
      "/admin/entries/{id}/versions",
      "/admin/entries/{id}/prices",
      "/admin/entries/{id}/specs",
      "/admin/entries/{id}/terms",
      "/admin/entries/{id}/translations",
      // M45 T45.1d / T45.2c — their own bundle (T30.83). Not a variant of
      // create: they MAKE entries out of other entries, one of them through an
      // external vendor, and the scenario class is different in kind.
      "/admin/entries/{id}/duplicate",
      "/admin/entries/{id}/translate",
      // M44 T44.4 / T44.5 — pinning is editorial ORDERING, not publication
      // state, and placing an entry in a tree is STRUCTURE. Both are writes
      // that reach beyond the row they name — a pin to every locale of a
      // piece, a move to a whole subtree — which is a scenario class this
      // bundle's publication-state cases would bury. Their own bundle
      // (T30.116).
      "/admin/entries/{id}/pin",
      "/admin/entries/{id}/parent",
      // M44 T44.6d — the panel asking what the list supports. Metadata about
      // the list rather than a record in it, and a data-exposure boundary
      // whose scenarios are about what the PUBLIC document omits.
      "/admin/entries/filters",
      // #1103 — putting a deleted entry back. T30.116's class rather than a
      // variant of delete: it re-mints names another entry may now hold,
      // re-hangs the entry under its nearest live ancestor and may leave its
      // translation group — the answer is about everything around the row.
      // It would also have taken this bundle past the ten-endpoint cap.
      "/admin/entries/{id}/restore",
    ],
    routes: ["src/routes/admin/content-entries.routes.ts"],
    focus:
      "The editorial core: create, list, read, edit, delete, publish, unpublish, schedule, mint a preview token and read the effective document. Publication state is what the entire public surface keys off.",
    extraAcs: [
      "Publishing makes the entry appear on its public route and unpublishing removes it — asserted through the public endpoint, not the admin one.",
      "A scheduled publish does not take effect before its time and does after the worker sweep, with the entry invisible publicly in between (M16 T16.3).",
      "Field values are validated against the type's field configuration on both create and update, with `details.fields` naming the offending field.",
      "A minted preview token opens exactly one entry's draft, expires, and cannot be replayed against a different entry id.",
      "Deleting an entry that other entries reference follows the documented rule (refuse or null the reference) and never leaves a public read 500ing.",
    ],
  },
  {
    id: "T30.32",
    title: "Admin entries: blocks, incoming references & version history",
    lane: "L5",
    phase: 3,
    effort: "M",
    areas: ["admin-content"],
    include: [
      "/admin/entries/{id}/blocks",
      "/admin/entries/{id}/references",
      "/admin/entries/{id}/versions",
    ],
    routes: [
      "src/routes/admin/content-entry-blocks.routes.ts",
      "src/routes/admin/content-entries.routes.ts",
    ],
    focus:
      "Page composition and its history: block add/edit/remove/reorder, the incoming-reference view that protects deletions, and the version list, read and rollback.",
    extraAcs: [
      "Every write to an entry creates exactly one version, and rollback restores the referenced version's field values byte-for-byte while itself creating a new version (M16 T16.2).",
      "Block reorder is atomic and rejects a payload that omits or invents a block id; after a valid reorder the positions are contiguous.",
      "The incoming-reference list is complete — an entry referencing this one through a block, a relation field and a taxonomy term all appear — because a partial list makes deletion unsafe.",
      "A block referencing a deleted entry renders per the documented rule on the public page rather than 500ing.",
    ],
  },
  {
    id: "T30.33",
    title: "Admin entries: prices, specs, terms & translations",
    lane: "L5",
    phase: 3,
    effort: "L",
    areas: ["admin-content"],
    include: [
      "/admin/entries/{id}/prices",
      "/admin/entries/{id}/specs",
      "/admin/entries/{id}/terms",
      "/admin/entries/{id}/translations",
    ],
    routes: [
      "src/routes/admin/entry-prices.routes.ts",
      "src/routes/admin/content-entries.routes.ts",
    ],
    focus:
      "Everything hung off an entry that another subsystem owns: per-currency prices, the spec sheet values, taxonomy term assignment, and the translation sisterhood (create, link, unlink, list).",
    extraAcs: [
      "A price in an unknown or disabled currency is rejected, and setting a price is reflected by the public catalog read in that currency.",
      "Spec values are validated against the resolved spec form: a value outside an enum or a numeric range is rejected with the offending key named, and a per-entry disabled key is honoured.",
      "Linking two entries as translations is symmetric and idempotent, unlinking removes both directions, and an entry cannot be linked to a second entry in the same locale (M28 T28.3/T28.4).",
      "Assigning terms replaces rather than appends per contract, and a term from a taxonomy the type does not allow is rejected.",
      "Publishing a translation whose default-locale sibling is missing fires `content.published.missing_default_locale` exactly once (M28 T28.11).",
    ],
  },
  {
    id: "T30.34",
    title: "Admin taxonomies & terms",
    lane: "L5",
    phase: 3,
    effort: "M",
    areas: ["admin-taxonomies"],
    routes: ["src/routes/admin/taxonomies.routes.ts"],
    focus:
      "Taxonomy CRUD plus the term tree beneath it: create, edit, delete, reorder and per-locale term translations. The tree is recursive, which is where the interesting failures live.",
    extraAcs: [
      "A term cannot be made its own ancestor: a cycle-forming parent change is rejected and the tree is unchanged.",
      "Deleting a term with children follows the documented rule (refuse, cascade or reparent) and leaves no orphan rows pointing at a missing parent.",
      "Reorder is scoped to one parent's children and is atomic; the public term tree reflects the new order immediately.",
      "A term translation round-trips and the public taxonomy read returns it for `?locale=fa`, with the untranslated case following the documented M28 rule.",
    ],
  },
  {
    id: "T30.35",
    title: "Admin spec forms",
    lane: "L5",
    phase: 3,
    effort: "S",
    areas: ["admin-specs"],
    exclude: ["/admin/spec-forms/{id}/groups"],
    routes: ["src/routes/admin/spec-forms.routes.ts"],
    focus:
      "The spec-form container: CRUD, attachment to content types, and the form-level translation. A form in use by entries cannot be changed carelessly, which is the bundle's theme.",
    extraAcs: [
      "Deleting a spec form attached to a content type with entries holding values is refused or cascaded per contract — never leaving values that resolve to no key.",
      "The `specs:manage` capability is required for every write; an admin without it gets 403 with the row unchanged.",
      "A form-level translation round-trips and appears in the public spec sheet under `?locale=fa`.",
      "Attaching the same form to a type twice is idempotent or rejected per contract rather than creating a duplicate attachment.",
    ],
  },
  {
    id: "T30.36",
    title: "Admin spec groups & keys",
    lane: "L5",
    phase: 3,
    effort: "L",
    areas: ["admin-specs"],
    include: ["/admin/spec-forms/{id}/groups"],
    routes: ["src/routes/admin/spec-forms.routes.ts"],
    focus:
      "The spec form's contents: groups, keys, their ordering and their per-locale labels. Ten endpoints of deeply nested resources, which makes the wrong-parent scenarios the ones that matter.",
    extraAcs: [
      "A group id belonging to a different form, and a key id belonging to a different group, each 404 rather than operating on the wrong row — asserted with two seeded forms.",
      "Changing a key's type or option set after entries hold values is validated against those values or refused per contract, never silently invalidating stored data.",
      "Group and key reorder are each atomic within their parent, and the public spec sheet renders in the new order with its ETag changed.",
      "Key and option labels translate per locale and appear in both the spec sheet and the comparison matrix (M28 T28.7).",
    ],
  },
  {
    id: "T30.37",
    title: "Admin media library & editor uploads",
    lane: "L5",
    phase: 3,
    effort: "M",
    areas: ["admin-media"],
    // The direct-upload surface shares the `/admin/media` prefix and the
    // `admin-media` tag but is a different KIND of endpoint, and it is T30.175
    // (M60). Excluded here rather than claimed by id, so the confirm route this
    // milestone adds next joins its own bundle without a second edit to this one.
    exclude: ["/admin/media/uploads"],
    routes: ["src/routes/admin/media.routes.ts"],
    focus:
      "Asset upload, listing, detail, deletion and the rich-text editor's inline upload. Multipart, image processing and object storage — the endpoints least like the rest of the surface.",
    extraAcs: [
      "Upload derives the WebP and sized variants and round-trips an `Asset` row with them recorded; a corrupt or truncated image is rejected without leaving a partial row.",
      "The MIME allowlist is enforced on content rather than on the declared type or extension, and the configured size cap returns the documented error rather than a generic 500.",
      "Deleting an asset still referenced by an entry field or an album follows the documented rule and never leaves a public page rendering a broken variant URL.",
      "No response exposes bucket credentials, an internal storage path or a pre-signed URL beyond its documented lifetime.",
      "The orphan report (M56 T56.4, #212) does not report an asset referenced by ANY of the six inbound relations \u2014 one case per kind \u2014 nor one referenced only from a content entry's JSON, which is not a foreign key at all and is the same rule the delete guard reads.",
      "The set of references is derived from `schema.prisma` and fails naming a seventh, and a separate case asserts every declared relation actually reaches the query \u2014 a relation in the list and absent from the `where` would be caught by neither the schema guard nor a behavioural case.",
      "An asset created inside the grace period is absent: an upload whose form is still open is not dead weight, and the window moves with `orphan_asset_grace_days`.",
      "The response says WHICH orphan it means \u2014 asset rows, not storage objects with no asset row \u2014 because the transfer engine deliberately writes files that have neither.",
      "No storage key and no URL appear in the response, asserted on the bytes: a report that counts private files must not become a way to fetch them.",
      "The surface offers no way to act on it \u2014 POST, PATCH and DELETE are not routes \u2014 and reading it removes nothing.",
    ],
  },
  {
    id: "T30.38",
    title: "Admin menus & menu items",
    lane: "L5",
    phase: 3,
    effort: "M",
    areas: ["admin-menus"],
    routes: ["src/routes/admin/menus.routes.ts"],
    focus:
      "Navigation management: menu CRUD plus nested items with icons and ordering, feeding the cached public `GET /menus/{slug}`.",
    extraAcs: [
      "An item cannot become its own ancestor and cannot be moved under an item of a different menu; both are rejected with the tree unchanged.",
      "Reorder is atomic within a parent, and the public menu read reflects the change — proving the menu cache is busted on write.",
      "An item pointing at an unpublished or deleted entry renders per the documented rule on the public read rather than 404ing the whole menu.",
      "Deleting a menu removes its items and does not leave the public route serving a stale cached copy.",
    ],
  },
  {
    id: "T30.39",
    title: "Admin cases CRM & document review",
    lane: "L5",
    phase: 3,
    effort: "M",
    areas: ["admin-cases"],
    routes: ["src/routes/admin/cases.routes.ts"],
    focus:
      "The staff side of cases: the queue, detail, assignment, status transitions and document review with signed download. Staff see customer identity documents, so capability scoping is the security boundary.",
    extraAcs: [
      "`cases:manage` is required for every endpoint; an admin without it gets 403 and no assignment, status change or document view occurs.",
      "Status transitions follow the content type's configured status list — an unconfigured status is rejected — and each accepted transition round-trips a case event and its notification.",
      "Assignment round-trips and re-assignment does not lose the previous assignee's history.",
      "An admin download token is bound to the admin and the document, expires, and appears in the audit log; a document from another case 404s.",
    ],
  },
  {
    id: "T30.40",
    title: "Admin UGC & profile moderation",
    lane: "L5",
    phase: 3,
    effort: "M",
    areas: ["admin-ugc"],
    routes: ["src/routes/admin/ugc.routes.ts"],
    focus:
      "The moderation queue: listing, detail, approve/reject, marking private, staff replies and public-profile moderation. Every action here changes what the public can see, so each needs a public-surface assertion.",
    extraAcs: [
      "Approving an item makes it appear on the public read and rejecting removes it — each asserted through the public endpoint, not the moderation one.",
      "A staff reply is attributed as staff and is visible publicly per contract without exposing the replying admin's email or internal id.",
      "Moderating a profile to private 404s `GET /profiles/{handle}` while leaving the owner's own read working.",
      "Every moderation action writes an audit entry naming the acting admin, the item and the decision.",
    ],
  },

  // --- L6 commerce back office ---
  {
    id: "T30.41",
    title: "Admin shipping zones & rates",
    lane: "L6",
    phase: 3,
    effort: "M",
    areas: ["admin-shipping"],
    include: ["/admin/shipping/zones", "/admin/shipping/rates"],
    routes: ["src/routes/admin/shipping.routes.ts"],
    focus:
      "Geographic zones and the rate table resolved against them, including subdivision zones and per-rate currency and tax class (M29 T29.21).",
    extraAcs: [
      "Zone resolution is deterministic when zones overlap: the documented precedence wins, proved by a cart address matching two zones.",
      "A rate in a currency with no exchange rate, or referencing an unknown tax class, is rejected at write time rather than at checkout.",
      "Deleting a zone still referenced by a rate is refused or cascaded per contract, and never leaves `GET /shipping/offers` 500ing.",
      "Changing a rate does not alter any already-placed order's shipping total — asserted against the order snapshot.",
    ],
  },
  {
    id: "T30.42",
    title: "Admin shipping carriers & methods",
    lane: "L6",
    phase: 3,
    effort: "M",
    areas: ["admin-shipping"],
    include: ["/admin/shipping/carriers", "/admin/shipping/methods"],
    exclude: [
      "/admin/shipping/methods/{methodId}/availability",
      "/admin/shipping/methods/{methodId}/slots",
      "/admin/shipping/methods/{methodId}/window",
    ],
    routes: ["src/routes/admin/shipping.routes.ts"],
    focus:
      "Carrier configuration behind the provider seam and the shipping methods customers choose from, including per-method checkout fields.",
    extraAcs: [
      "Carrier credentials are write-only: they round-trip as encrypted storage and are returned masked to field names, never as values (M29 T29.23).",
      "An unknown carrier provider key is rejected with the documented 422 at write time.",
      "Disabling a method removes it from `GET /shipping/offers` without affecting orders already placed with it.",
      "Per-method checkout fields declared here are enforced by checkout: omitting a required one fails checkout with the field named.",
    ],
  },
  {
    id: "T30.43",
    title: "Delivery windows & slots",
    lane: "L6",
    phase: 3,
    effort: "M",
    areas: ["admin-shipping"],
    include: [
      // How full each slot is: the slots' own reading, not the method's.
      "/admin/shipping/methods/{methodId}/availability",
      "/admin/shipping/methods/{methodId}/slots",
      "/admin/shipping/methods/{methodId}/window",
      "/admin/shipping/slots",
      // What the shipping form is built from (#94). T30.41 and T30.42, its two
      // neighbours, stand at the ten endpoints a bundle may hold; this one has room.
      "/admin/shipping/descriptors",
    ],
    routes: ["src/routes/admin/shipping.routes.ts"],
    focus:
      "Delivery windows and the bookable slots inside them (M29 T29.22) — a fixed-capacity resource, which is the same shape as the wallet defect in #119.",
    extraAcs: [
      "⚠️ Slot capacity is a scarce resource booked by a read-then-write. Two concurrent bookings of the last slot must leave exactly one booking; if the guard does not hold, open a `type::bug` issue linked to **#119** rather than weakening the scenario.",
      "Reducing a slot's capacity below its existing bookings is refused or handled per contract, never silently overbooking.",
      "Deleting a window with future bookings follows the documented rule and leaves those orders' delivery data intact.",
      "A slot id belonging to a different method 404s rather than being edited.",
    ],
  },
  {
    id: "T30.44",
    title: "Tax classes, zones, rates & the resolver",
    lane: "L6",
    phase: 3,
    effort: "L",
    areas: ["admin-tax"],
    include: ["/admin/tax/classes", "/admin/tax/zones", "/admin/tax/rates", "/admin/tax/resolve"],
    routes: ["src/routes/admin/tax.routes.ts"],
    focus:
      "The tax configuration the whole commerce engine computes from: classes, jurisdiction zones, effective-dated rates and the resolver that explains which rate applies and why.",
    extraAcs: [
      "Effective dating is honoured: two rates for one class/zone with adjacent windows resolve to the right one on either side of the boundary, and overlapping windows are rejected at write time.",
      "`GET /admin/tax/resolve` returns the same rate and treatment the checkout engine would apply for the same inputs — the two must not be able to disagree.",
      "Deleting or editing a rate leaves every already-placed order's `taxBreakdown` unchanged, asserted against the snapshot.",
      "Reverse-charge and zero-rated treatments surface with their documented reason code rather than as a plain zero rate.",
    ],
  },
  {
    id: "T30.45",
    title: "Customer tax profiles, VAT validation & commerce reports",
    lane: "L6",
    phase: 3,
    effort: "M",
    areas: ["admin-tax", "admin-reports"],
    include: ["/admin/tax/customers", "/admin/tax/vat-id", "/admin/reports"],
    routes: ["src/routes/admin/customer-tax.routes.ts", "src/routes/admin/reports.routes.ts"],
    focus:
      "Per-customer tax status — the VAT id, its validation and its confirmation — and the tax and sales reports computed from order snapshots (M29 T29.19).",
    extraAcs: [
      "Confirming a VAT id is what enables reverse charge: an unconfirmed id does not, and the difference is proved by a checkout on either side of the confirmation.",
      "Reports are computed from `Order.taxBreakdown` and `rulesSnapshot`, never from live rules: changing a tax rate does not change a historical report's figures.",
      "The CSV branch is an EXPORT since M43 T43.3d — no report-specific renderer exists anywhere — so it returns the file with the documented content type (never a JSON-serialised string), its rows sum to the JSON branch\u2019s totals, and its header carries the columns\u2019 LABELS rather than the retired writer\u2019s snake_case keys.",
      "In D42.2\u2019s shape: the request enqueues, waits briefly and returns the file for the sizes this URL has always served, and hands back the export job to poll for the ones it never could \u2014 a heavy report is never built inline.",
      "`POST /admin/reports/{key}/export` gates the personal columns exactly as `/admin/exports/` does: naming one without the report\u2019s personal-column permission is refused rather than dropped, taking one needs a stated reason, and the file is collected through the same requester-bound signed link.",
      "Reports contain no customer PII beyond what the contract lists, and require `orders:manage`.",
    ],
  },
  {
    id: "T30.46",
    title: "Campaigns & coupons",
    lane: "L6",
    phase: 3,
    effort: "M",
    areas: ["admin-commerce", "admin-coupons"],
    include: ["/admin/campaigns", "/admin/coupons"],
    routes: ["src/routes/admin/campaigns.routes.ts", "src/routes/admin/coupons.routes.ts"],
    focus:
      "The two promotion mechanisms: scheduled campaigns and coupon codes with their gate and effect rules. Both reduce what a customer pays, so both need their limits proved rather than assumed.",
    extraAcs: [
      "⚠️ Coupon total-redemption and per-user caps are counters read before an insert — the #119 shape. Two concurrent redemptions of the last use must not both succeed; if they do, open a `type::bug` linked to #119 rather than skipping quietly.",
      "A campaign takes effect only inside its window: a cart read before, during and after returns the three documented prices.",
      "Every gate and effect rule type in the registry has at least one admin-write scenario proving the rule is validated at write time, not only at apply time.",
      "Editing a coupon does not change the discount already snapshotted on a placed order.",
    ],
  },
  {
    id: "T30.47",
    title: "Customer groups & price lists",
    lane: "L6",
    phase: 3,
    effort: "M",
    areas: ["admin-commerce"],
    include: ["/admin/commerce"],
    routes: ["src/routes/admin/customer-groups.routes.ts"],
    focus:
      "Customer segmentation and the price lists attached to it (M29 T29.10) — group CRUD, price-list CRUD and per-customer group assignment.",
    extraAcs: [
      "Assigning a customer to a group changes the price the catalog returns for that customer, asserted through the public catalog read.",
      "A customer in two groups with conflicting price lists resolves by the documented precedence rather than by row order.",
      "Deleting a group in use reassigns or refuses per contract and never leaves a customer pointing at a missing group.",
      "A price list entry in a currency with no exchange rate is rejected at write time.",
    ],
  },
  {
    id: "T30.48",
    title: "Sale-rule panels & currencies",
    lane: "L6",
    phase: 3,
    effort: "M",
    areas: ["admin-sale-rules", "admin-currencies"],
    routes: ["src/routes/admin/sale-rules.routes.ts", "src/routes/admin/currencies.routes.ts"],
    focus:
      "The per-content-type sale-rule panels with their dry-run preview, and the currency and exchange-rate registry they price against (M29 T29.2–T29.5).",
    extraAcs: [
      "The dry-run preview does not persist anything: after a preview the stored rules are byte-identical.",
      "A panel field is validated against its typed descriptor — a percent above its maximum, an unknown enum value — with the field named, and an unknown panel key is rejected.",
      "Disabling a currency removes it from `GET /config/` and from catalog pricing without breaking orders already placed in it.",
      "A rate write is effective-dated and the newest rate wins; conversions fall back to the documented behaviour when the newest rate is stale.",
    ],
  },
  {
    id: "T30.49",
    title: "Payment methods & transactions",
    lane: "L6",
    phase: 3,
    effort: "M",
    areas: ["admin-payments"],
    routes: [
      "src/routes/admin/payment-methods.routes.ts",
      "src/routes/admin/payment-transactions.routes.ts",
    ],
    focus:
      "Payment path configuration behind the provider seam, plus the transaction grid where offline payments are confirmed or rejected. Confirming a transaction moves an order, so this is a money-write dressed as a back-office list.",
    extraAcs: [
      "Provider credentials are write-only: stored encrypted, returned masked to field names, and absent from list, detail and error responses alike.",
      "Confirming a transaction drives its order to paid exactly once — a repeated confirm is idempotent and does not double-settle or re-fire notifications.",
      "Rejecting a transaction fails the order's payment without cancelling an order that has already been paid by another tender.",
      "Restoring a soft-deleted payment method returns it to the public `GET /checkout/payment-methods` for its currencies only.",
    ],
  },
  {
    id: "T30.50",
    title: "Admin orders & the order-workflow engine",
    lane: "L6",
    phase: 3,
    effort: "L",
    areas: ["admin-orders", "admin-order-workflow"],
    // The order DESK shares this route file and is a different unit of work
    // (T30.85): this bundle is an order a customer placed moving through its
    // workflow, that one is an order being composed for someone on the phone.
    // PAYING one that somebody else built is a third (T30.88).
    exclude: [
      "/admin/orders/drafts",
      "/admin/orders/{id}/payment-links",
      "/admin/orders/{id}/payments",
      // Editing an order that already exists is a fourth unit of work (T30.89):
      // this bundle moves a placed order through its workflow, that one changes
      // what a placed order SAYS.
      "/admin/orders/{id}/edit-policy",
      "/admin/orders/{id}/lines",
      "/admin/orders/{id}/address",
      // Closing an order is a FIFTH unit of work (T30.130), on the same
      // reasoning as the four above: this bundle moves a placed order through
      // its workflow, that one declares the order finished with the period it
      // belongs to and reverses that declaration. The scenario class is an
      // accounting boundary, and none of its interesting cases are transitions.
      "/admin/orders/{id}/close",
      "/admin/orders/{id}/reopen",
      "/admin/orders/{id}/reopens",
      // And the handover is a SIXTH (T30.131). Not a judgement call: this
      // bundle is at the ten-endpoint cap, so the choice was a split or a
      // bundle nobody can finish. The split falls where the subject changes —
      // every case here is about the order, and the handover's are about a
      // person who is not the customer appearing on the customer's order.
      "/admin/orders/{id}/handover",
      // The day's round is a SEVENTH (T30.261), at the cap again: its subject is
      // the seats of many orders on a day, and not one order.
      "/admin/orders/deliveries",
    ],
    routes: ["src/routes/admin/orders.routes.ts", "src/routes/admin/order-workflow.routes.ts"],
    focus:
      "Order management — the queue, detail, status transitions and refunds — together with the data-driven workflow that defines which transitions exist at all (M29 T29.13).",
    extraAcs: [
      "A transition not permitted by the configured workflow is refused, and an admin-seeded new state becomes usable with no deploy — the point of the engine.",
      "A refund is capped at the card portion of the tender and never exceeds the amount paid; a repeated refund request does not refund twice.",
      "Every transition round-trips an `OrderEvent` naming the acting admin, and its configured effects (wallet settle/release, cashback, notification) fire exactly once.",
      "Deleting a workflow state or transition still referenced by live orders is refused rather than stranding them in an unreachable state.",
    ],
  },
  {
    id: "T30.51",
    title: "Admin wallets",
    lane: "L6",
    phase: 3,
    effort: "M",
    areas: ["admin"],
    include: ["/admin/wallets"],
    routes: ["src/routes/admin/wallet.routes.ts"],
    focus:
      "Staff wallet operations: create, read with history, freeze/reactivate, manual adjustment and the backfill. Manual adjustment creates money, which is why it is audited and reason-gated.",
    extraAcs: [
      "An adjustment requires a reason and writes an audit entry naming the admin, the wallet and the amount; a self-credit is refused.",
      "A frozen wallet refuses spending at checkout while remaining readable, and reactivating restores it — proved through the checkout path.",
      "Backfill is idempotent: running it twice provisions no duplicate wallets, asserted over the rows.",
      "The whole plugin is feature-gated on `wallet`: with the flag off every endpoint 404s and the admin nav item is absent.",
      "Balances shown here are recomputed from the ledger rather than read from the materialised counter, so a drifted counter is surfaced rather than displayed.",
    ],
  },

  // --- L7 platform back office ---
  {
    id: "T30.52",
    title: "Admin authentication & self",
    lane: "L7",
    phase: 3,
    effort: "S",
    areas: ["admin"],
    include: ["/admin/auth", "/admin/me"],
    routes: ["src/routes/admin/auth.routes.ts", "src/routes/admin/me.routes.ts"],
    focus:
      "Staff login, logout, the self endpoints and the capability set every other admin endpoint is authorised against. If this bundle is wrong, every other back-office bundle is testing the wrong thing.",
    extraAcs: [
      "`GET /admin/me` returns the caller's resolved capability list, and it matches what the authorisation layer actually enforces — a capability listed but not enforced, or enforced but not listed, is a defect.",
      "Login is rate-limited, records a `LoginAttempt` for success and failure alike, and honours the account lockout; the response never distinguishes unknown account from wrong password.",
      "An admin whose account was deactivated mid-session is rejected on the next request rather than riding a valid cookie to expiry (M4 T4.12).",
      "These are the two operations exempted in `docs/endpoints/conformance-allowlist.json`; this bundle must state whether each exemption is still justified.",
    ],
  },
  {
    id: "T30.53",
    title: "Admin form fields",
    lane: "L7",
    phase: 3,
    effort: "S",
    areas: ["admin"],
    include: ["/admin/form-fields"],
    routes: ["src/routes/admin/form-fields.routes.ts"],
    focus:
      "The form-builder's field catalogue. Its configuration is what the public submission validator enforces, so a config accepted here becomes a rule on an unauthenticated endpoint.",
    extraAcs: [
      "Each field type rejects an invalid configuration with the offending property named, and a valid one is enforced by the public `POST /forms/{slug}/submissions`.",
      "Deleting a field used by a published form follows the documented rule and does not break the public form descriptor.",
      "A file-upload field's MIME allowlist and size cap round-trip and are enforced on the public upload route.",
      "Only the documented capability may write; the negative case leaves the row unchanged.",
    ],
  },
  {
    id: "T30.54",
    title: "Admin forms & submission export",
    lane: "L7",
    phase: 3,
    effort: "M",
    areas: ["admin"],
    include: ["/admin/forms"],
    routes: ["src/routes/admin/forms.routes.ts"],
    focus:
      "Form CRUD, field composition and the submissions CSV export — the export being the one endpoint here that hands customer PII to a browser.",
    extraAcs: [
      "The export streams CSV with the documented content type and disposition, escapes separators and newlines inside values, and cannot be coerced into a formula injection.",
      "The export contains exactly the fields the contract lists and no internal ids, and requires the documented capability.",
      "Deleting a form with submissions is refused or soft-deletes per contract — submissions are never orphaned.",
      "Changing a form's fields does not retroactively alter stored submission values.",
    ],
  },
  {
    id: "T30.55",
    title: "Admin submissions, status & replies",
    lane: "L7",
    phase: 3,
    effort: "S",
    areas: ["admin"],
    include: ["/admin/submissions"],
    routes: ["src/routes/admin/submissions.routes.ts"],
    focus:
      "The lead inbox: listing, detail, editing, status transitions and staff replies with their outbound email.",
    extraAcs: [
      "A reply round-trips a reply row and enqueues exactly one notification; a failed send does not lose the reply.",
      "Status transitions follow the documented pipeline and each writes an event attributable to the acting admin.",
      "The listing's filters and pagination hold on an empty result set and on a page beyond the end.",
      "Uploaded submission attachments are served through the documented gated path, not as raw storage URLs.",
    ],
  },
  {
    id: "T30.56",
    title: "Admin users: CRUD & export",
    lane: "L7",
    phase: 3,
    effort: "M",
    areas: ["admin-users"],
    exclude: [
      "/admin/users/{id}/activate",
      "/admin/users/{id}/deactivate",
      "/admin/users/{id}/admin-role",
      "/admin/users/{id}/role",
      "/admin/users/{id}/email",
      "/admin/users/{id}/addresses",
      "/admin/users/{id}/identities",
    ],
    routes: ["src/routes/admin/users.routes.ts"],
    focus:
      "The customer record: list with filters, create, read, edit, GDPR delete and CSV export. Every response carries PII, and the delete is a legal obligation rather than a convenience.",
    extraAcs: [
      "Delete is the documented GDPR soft-delete with PII scrubbed: after it, the row's personal fields are cleared, the user cannot authenticate, and their placed orders remain financially intact (M4 T4.6).",
      "No response at any nesting depth contains `passwordHash`, `twoFactorSecret`, recovery codes or a session token — including the export.",
      "The export escapes CSV separators and formula-leading characters and requires `users:manage`.",
      "Creating a user provisions what registration provisions (wallets when the feature is on) so the two paths cannot diverge.",
    ],
  },
  {
    id: "T30.57",
    title: "Admin users: status, roles, email & address book",
    lane: "L7",
    phase: 3,
    effort: "M",
    areas: ["admin-users"],
    include: [
      "/admin/users/{id}/activate",
      "/admin/users/{id}/deactivate",
      "/admin/users/{id}/admin-role",
      "/admin/users/{id}/role",
      "/admin/users/{id}/email",
      "/admin/users/{id}/addresses",
    ],
    routes: ["src/routes/admin/users.routes.ts"],
    focus:
      "The privileged mutations on a user: activation, role and admin-role changes, the re-verified email change, and staff access to the customer's addresses. Privilege escalation lives here or nowhere.",
    extraAcs: [
      "An admin cannot escalate their own role, and cannot grant a capability they do not themselves hold; both are refused and audited.",
      "Deactivation takes effect on the victim's next request rather than at token expiry, proved by using their existing cookie.",
      "An email change requires re-verification: the address is not usable for login until verified, and the pending state round-trips.",
      "Every action in this bundle writes an audit entry naming the acting admin, the target user and the change.",
    ],
  },
  {
    id: "T30.58",
    title: "Admin settings",
    lane: "L7",
    phase: 3,
    effort: "S",
    areas: ["admin-settings"],
    routes: ["src/routes/admin/settings.routes.ts"],
    focus:
      "The typed setting registry: read, create, update and delete by key. Settings change behaviour everywhere, so the type validation and the public-exposure boundary are the bundle.",
    extraAcs: [
      "A value that does not match its registered type is rejected with the key named; a value that does round-trips and takes effect on the surface that reads it.",
      "A setting not on the public allowlist never appears in `GET /settings/` or `GET /config/`, however it was written.",
      "Deleting a seeded setting restores its registered default rather than leaving readers with `undefined`.",
      "Writes require `settings:manage` and are audited with the old and new values redacted where the registry marks them secret.",
    ],
  },
  {
    id: "T30.59",
    title: "Notification channels",
    lane: "L7",
    phase: 3,
    effort: "M",
    areas: ["admin-notifications"],
    include: ["/admin/notifications/channels"],
    routes: ["src/routes/admin/notification-channels.routes.ts"],
    focus:
      "Provider configuration for notification delivery, including the test-send and verify actions. Credentials live here, which makes it the highest-value target in the back office.",
    extraAcs: [
      "Credentials are write-only: stored encrypted, returned masked to field names, and absent from list, detail, test and error responses.",
      "The test-send does not persist a delivery record for a real event and cannot be used to send arbitrary content to an arbitrary address.",
      "Deleting a channel still routed to by an enabled event is refused or falls back per contract, never silently dropping notifications.",
      "Verification failure returns the documented error without echoing the provider's raw response, which may contain the credential.",
    ],
  },
  {
    id: "T30.60",
    title: "Notification events, routing & templates",
    lane: "L7",
    phase: 3,
    effort: "L",
    areas: ["admin-notifications"],
    include: ["/admin/notifications/events"],
    // The route-ordering endpoints (M41 T41.2a) are T30.95's. This bundle was
    // written for the nine it names and is at its cap; they would take it to
    // twelve, and a bundle over the cap is one nobody finishes in a sitting.
    exclude: [
      "/admin/notifications/events/{key}/channels/{channelKind}/steps",
      "/admin/notifications/events/{key}/channels/{channelKind}/order",
      "/admin/notifications/events/{key}/route-steps",
    ],
    routes: [
      "src/routes/admin/notification-events.routes.ts",
      "src/routes/admin/notification-templates.routes.ts",
    ],
    focus:
      "The event catalogue, per-channel routing toggles, and template editing with preview and reset — nine endpoints, all nested under an event key and a channel KIND (M41 T41.1a renamed the segment: templates and routing attach to the kind, credentials to the provider type).",
    extraAcs: [
      "A template referencing an unknown variable is rejected or renders per the documented fallback, and preview renders with sample context without sending anything or persisting a delivery.",
      "Reset restores the seeded default exactly, and an event whose template was never customised resets to the same content.",
      "Disabling a channel for an event stops that channel's delivery while leaving the others firing, asserted by triggering the event.",
      "An unknown event key or channel type 404s rather than creating a routing row for something that cannot fire.",
      "No template body or preview may echo a channel credential or an internal id that is not in the documented variable set.",
    ],
  },
  {
    id: "T30.61",
    title: "Dashboard layout & admin navigation",
    lane: "L7",
    phase: 3,
    effort: "M",
    areas: ["admin-dashboard", "admin-navigation"],
    routes: ["src/routes/admin/dashboard.routes.ts", "src/routes/admin/navigation.routes.ts"],
    focus:
      "What an admin sees on landing: the widget catalogue, their saved layout and its data, and the capability-filtered navigation tree with its badges.",
    extraAcs: [
      "Both the widget catalogue and the navigation tree are filtered by the caller's capabilities: an admin without `orders:manage` sees neither the orders widget nor the orders nav item.",
      "A widget belonging to a disabled feature is absent from the catalogue and 404s on direct read.",
      "Saving a layout referencing an unknown or unpermitted widget key is rejected rather than persisting a layout that will 404 on load.",
      "Nav badge counts are scoped to what the caller may see and are computed rather than cached stale.",
    ],
  },
  {
    id: "T30.62",
    title: "Saved views",
    lane: "L7",
    phase: 3,
    effort: "S",
    areas: ["admin-saved-views"],
    routes: ["src/routes/admin/saved-views.routes.ts"],
    focus:
      "Per-admin and shared list views with a team default — small, but the private/shared boundary is a real access-control question.",
    extraAcs: [
      "A private view is invisible to another admin, and a shared one is visible; both proved with two seeded admins.",
      "Only the owner or an admin with the documented capability may edit or delete a shared view.",
      "Setting a team default clears the previous default for that resource, leaving exactly one.",
      "A view whose filter references a resource the caller cannot see is rejected or filtered per contract rather than becoming a data-leak side channel.",
    ],
  },
  {
    id: "T30.63",
    title: "Feature flags, the i18n workbench & bulk actions",
    lane: "L7",
    phase: 3,
    effort: "M",
    areas: ["admin-features", "admin-i18n", "admin-bulk"],
    routes: [
      "src/routes/admin/features.routes.ts",
      "src/routes/admin/i18n.routes.ts",
      "src/routes/admin/bulk.routes.ts",
    ],
    focus:
      "Three platform levers: the feature registry that gates whole modules, the translation workbench with its coverage report, and the bulk-action engine that mutates many rows at once.",
    extraAcs: [
      "Toggling a feature off removes its endpoints (404), its nav items and its widgets, and toggling it back restores them — the M23 T23.4 gating contract, asserted end to end.",
      "A feature cannot be enabled while a dependency is off, and disabling a feature with dependents is refused or cascades per contract.",
      "A bulk action is all-or-nothing per the documented semantics: a payload with one invalid id does not half-apply, and the result reports per-id outcomes.",
      "Bulk actions are capability-checked per resource — not just at the route — and every applied action is audited.",
      "The i18n coverage report's counts match the translation rows, and writing a translation for an unknown entity type or field key is rejected.",
    ],
  },
  {
    id: "T30.64",
    title: "Audit log, login attempts, newsletter subscribers & global search",
    lane: "L7",
    phase: 3,
    effort: "S",
    areas: ["admin-audit", "admin-security", "admin-newsletter", "admin-search"],
    routes: [
      "src/routes/admin/audit-logs.routes.ts",
      "src/routes/admin/security.routes.ts",
      "src/modules/engagement/newsletter/routes/admin-newsletter.routes.ts",
      "src/routes/admin/search.routes.ts",
    ],
    // The actions the log can hold (#222) are T30.245's: here they would be the eleventh.
    exclude: ["/admin/audit-logs/actions"],
    focus:
      "The back office's read-only observability surfaces: the audit trail, the login-attempt log, the newsletter subscriber list with its export, and cross-resource global search.",
    extraAcs: [
      "Global search results are filtered by the caller's capabilities — an admin without `users:manage` never sees a user in the results, not even as a title.",
      "The audit log is append-only through the API: there is no write endpoint, and its entries are readable only with the documented capability.",
      "The login-attempt log shows failures without revealing whether the account exists, and is paginated with a bounded page size.",
      "The subscriber export escapes CSV separators and formula-leading characters, and honours unsubscribed state rather than exporting addresses that opted out.",
    ],
  },
  {
    id: "T30.65",
    title: "Roles, grants & assignment",
    lane: "L7",
    phase: 3,
    effort: "M",
    // A bundle claims by OpenAPI TAG, not by route file — `admin-roles` is the
    // tag these routes declare, and it is deliberately its own area rather than
    // part of `admin-users`: who may do what is not the same subject as who a
    // person is.
    areas: ["admin-roles"],
    routes: ["src/routes/admin/roles.routes.ts"],
    // What a person HOLDS is a different subject from what a role IS, and after
    // #150 and #151 the two together were eleven endpoints — over the cap. The
    // cut follows the subject rather than the file: T30.68 takes the vocabulary
    // and the people, this keeps the role's own definition.
    exclude: ["/admin/permissions", "/admin/users"],
    focus:
      "Roles as data (M33 T33.1c): create, edit and delete a role, and replace its grants. This is the surface that decides what every other admin endpoint will allow, so its own authorisation and its cache behaviour are the bundle.",
    extraAcs: [
      "A grant added or revoked reaches every holder on their VERY NEXT request — no TTL is waited out — proved by calling a gated endpoint with the holder's existing cookie before and after.",
      "Deleting a role that people hold is refused with the holder count named, and `?reassignTo=` is the only way to remove one, so nobody's access disappears as a side effect.",
      "A system role cannot be deleted, and no role can be re-keyed: a key is the address code and seeds use, not a label.",
      "An unknown capability is refused at BOTH layers — by the schema enum at the route, and by the service for any caller that bypasses it.",
      "Editing a role is refused when the actor does not outrank it, in BOTH directions — widening it and stripping it.",
    ],
  },
  {
    id: "T30.66",
    title: "Organizations: the company record",
    lane: "L7",
    phase: 3,
    effort: "M",
    // Its own area rather than part of `admin-roles`: a role says what somebody
    // may do, an organisation says WHERE they may do it, and T33.4b made those
    // two different questions with two different answers.
    areas: ["admin-organizations"],
    routes: ["src/routes/admin/organizations.routes.ts"],
    // The people inside a company are a different subject from the company's
    // own record, and they are also eight endpoints — over the cap on their own.
    exclude: ["/admin/organizations/{id}/members", "/admin/organizations/{id}/invitations"],
    focus:
      "Organisations as first-class parties (M33 T33.4c): CRUD for platform administrators. The bundle is the BOUNDARY — every route names an organisation in its path, and the permission gate above it answers a question about the organisation the caller is ACTING in, which may be a different one.",
    extraAcs: [
      "Every route naming an organisation refuses a caller acting elsewhere with a 404, not a 403 — asserted per endpoint, because a caller must not learn an organisation exists by watching the status code change.",
      "Listing and creating are refused to an organisation admin entirely: enumerating the tenant list is the disclosure the acting-organisation refusal exists to prevent, and there is no context to act inside before an organisation exists.",
      "The root organisation cannot be deleted, re-keyed or suspended — the key is an address the code uses, and suspending root would suspend every account on the instance at once.",
      "`isRoot` is never settable through the API: the schema refuses the field outright, and a partial unique index refuses a second root underneath.",
      "An organisation admin who omits `X-Organization` acts at root, holds nothing there, and is refused: the failure mode is closed.",
    ],
  },
  {
    id: "T30.67",
    title: "Memberships & invitations",
    lane: "L7",
    phase: 3,
    effort: "M",
    areas: ["admin-organizations"],
    routes: [
      "src/routes/admin/organizations.routes.ts",
      "src/routes/account/me-organizations.routes.ts",
    ],
    include: ["/admin/organizations/{id}/members", "/admin/organizations/{id}/invitations"],
    // The two self-service routes carry the `profile` tag — belonging to a
    // company is a property of the ACCOUNT — so they are claimed by ID rather
    // than by area. `include` NARROWS an area claim; it does not add to it.
    ids: ["GET /me/organizations", "POST /me/organizations/invitations/{token}/accept"],
    focus:
      "The membership lifecycle and the signed, single-use invitation that starts it (M33 T33.4c). An invitation is a CREDENTIAL, so the bundle is what happens when one is replayed, aimed at somebody else, or used after it expired — not whether the happy path works.",
    extraAcs: [
      "An invitation is single-use, expiring, and bound to BOTH the organisation and the invited address; replaying an accepted one returns 410 and mints no second membership.",
      "No response body ever carries the raw token — it leaves the system once, by email, and only its SHA-256 hash is stored, so a database dump contains nothing usable.",
      "One PENDING invitation per address per organisation: a second is refused, and revoking the first releases the address, so live tokens cannot pile up.",
      "An invitee with no account is invitable and joins once they sign in with that address — acceptance is not an admin act, since the commonest invitee holds no back-office role anywhere.",
      "No change may leave an organisation with no administrator — removal, suspension and demotion alike — and nobody can be removed from the root organisation, where a trigger would re-enrol them anyway.",
      "Every lifecycle event notifies the person whose access changed; invitation-accepted goes to the inviter rather than the ops inbox.",
    ],
  },
  {
    id: "T30.68",
    title: "Permissions: the vocabulary, and who holds it",
    lane: "L7",
    phase: 3,
    effort: "M",
    // Same area as T30.65, cut by subject: a role's DEFINITION versus what a
    // person holds and why. The diagnostic belongs on this side because the
    // question it answers — "why was I denied?" — is about a person, not a role.
    areas: ["admin-roles"],
    include: ["/admin/permissions", "/admin/users"],
    routes: ["src/routes/admin/permissions.routes.ts", "src/routes/admin/roles.routes.ts"],
    focus:
      "The permission catalog the panel renders, the diagnostic that explains a refusal (#151), and the roles a person holds — including the end date a grant may carry (#150). The bundle is one question asked three ways: what may this account do, and why.",
    extraAcs: [
      "The catalog includes a content type created a moment ago, with no restart — it is generated at read time, not from a build-time list.",
      "Developer-tier rows are FLAGGED rather than omitted, so the panel can decide between hiding and disabling them.",
      "The explanation AGREES with the gate: for the same actor and permission, `allowed` matches whether the real route refuses the request — asserted against a route where a coarse grant covers reading and not writing.",
      "The explanation names the subject with the closed actor shape and nothing else, and asking about somebody other than yourself additionally requires `users.view`.",
      "Assignment is wholesale (PUT): roles left out of the body are dropped, an expiry already set on a kept role survives it, and the response carries the resolved capability set.",
      "A grant given an end date stops applying at that instant with no sweep having run, and putting an end date on the last permanent `instance:manage` holder is refused.",
    ],
  },
  {
    id: "T30.69",
    title: "Support sessions: acting as a user",
    // L3 with the rest of the auth surface, not L7 with the admin one: it shares
    // `auth.routes.ts` with T30.14, and two lanes touching one route file cannot
    // run concurrently. The generator refuses the split, which is the check
    // doing its job.
    lane: "L3",
    phase: 3,
    effort: "M",
    // Claimed by ID, because the pair straddles two areas on purpose: starting a
    // support session is an admin act and ending one cannot be, since an
    // impersonated session cannot reach /admin. Two endpoints is under the floor
    // of five and the exemption is the subject itself — this is the highest-risk
    // surface in M34, and padding it with unrelated auth endpoints would bury
    // that rather than test it. T34.1c and T34.1d add to it.
    areas: [],
    ids: [
      "POST /admin/users/{id}/impersonate",
      // M64 T64.1 — the read-only kind of the same visit. Claimed HERE and not
      // by the `admin-users` area, which would sweep it into T30.56 and push
      // that bundle over the cap: the endpoint's subject is the support session,
      // not the customer record, and the refusals it is worth testing are this
      // bundle's.
      "POST /admin/users/{id}/impersonate/readonly",
      "POST /auth/impersonate/stop",
    ],
    routes: ["src/routes/admin/impersonation.routes.ts", "src/routes/auth/auth.routes.ts"],
    focus:
      "Signing in AS somebody, for support (M34 T34.1). The bundle is the REFUSALS: who may start one, against whom, whether they are at the keyboard, and whether stopping really stops.",
    extraAcs: [
      "Starting requires BOTH the permission and a fresh step-up, and each is refused on its own — an operator holding the permission with a stale step-up gets the step-up challenge, not a flat 403, because 're-authenticate' and 'you may not' are different answers.",
      "The privilege guard refuses a target ranked at or ABOVE the operator — equal counts — and always refuses an install-tier account whatever the operator's rank.",
      "The resulting session resolves as the customer, reports itself as impersonated on every `/auth/me`, and cannot reach `/admin` even when the subject is an administrator ranked below the operator.",
      "It cannot be extended: no refresh token is issued, and presenting the operator's own to `POST /auth/refresh` is refused rather than silently ending the visit.",
      "Stopping kills the token itself, not merely the cookie — the same token presented afterwards fails — and hands the operator back their own session in one call.",
      "Start and stop are both audited against the OPERATOR, naming the subject; an unknown or erased subject 404s in the ordinary shape and is not an existence oracle.",
      "A READ-ONLY visit refuses every mutating method on every route — including one the denylist has never heard of — with `POST /auth/impersonate/stop` as the single exemption, and it cannot be widened from inside the session by any header, body or parameter.",
      "The two kinds are separately grantable: `impersonation_readonly:manage` alone starts the read-only visit and is refused the writing one at the gate, while `impersonation:manage` starts either.",
    ],
  },
  {
    id: "T30.70",
    title: "A person's own data export",
    lane: "L3",
    // Phase 3, and not because the work is back-office: the bundle ids are
    // contiguous and phase-ordered, so a NEW phase-2 bundle would renumber
    // every bundle after it and desync the issues cut from them. Appending is
    // the only placement that costs nothing, and a surface added after M30 was
    // planned is genuinely last in its queue.
    phase: 3,
    effort: "S",
    areas: ["profile"],
    include: ["/me/data-export"],
    routes: ["src/routes/account/data-export.routes.ts"],
    focus:
      "The right of access (#547): asking for a copy of everything the instance holds about you, and finding out whether it is ready. Two endpoints, under the floor of five, because there is nothing else in this codebase that belongs beside them — padding it with unrelated routes would make a worse unit of work than a small one.",
    extraAcs: [
      "The request is refused without a recent re-authentication, and refused again for an impersonated session — with the refusal audited under both identities.",
      "A second request while one is pending is refused rather than queued or substituted, and the per-account daily ceiling answers 429 while the address-level limiter is still untouched.",
      "Neither response carries the bundle, the collection token or the object key; the status endpoint answers for the caller alone and there is no id in either route to get wrong.",
      "A job that fails leaves the request in a FAILED state with a short reason, never PENDING forever, and the reason quotes no database error.",
    ],
  },
  {
    id: "T30.71",
    title: "What an instance asks its people",
    lane: "L7",
    // Phase 3, appended, for the reason T30.70 records above it: the ids are
    // contiguous and phase-ordered, so inserting one anywhere else renumbers
    // every bundle after it and desyncs the issues cut from them.
    phase: 3,
    effort: "S",
    areas: ["admin-profile-fields"],
    // The account holder's own read is claimed by ID out of the `profile`
    // area, without listing `profile.routes.ts` here: that file belongs to
    // T30.17, and naming it in two lanes puts two owners on one file. The
    // endpoint belongs beside the definitions it reads, not beside the name
    // and phone number it sits next to on the wire.
    ids: ["GET /me/profile-fields"],
    routes: ["src/routes/admin/profile-fields.routes.ts"],
    focus:
      "Profile field definitions (M35 T34.5a): the SHAPE of every person's record, declared rather than migrated. The bundle is the two promises a definition makes — that a `unique` field is enforced by the database rather than by a check that races, and that a definition cannot be deleted out from under the answers people gave it.",
    extraAcs: [
      "`type` is refused unless the `profile` surface accepts it — a `reference`, a `group` or an `album` cannot become a profile field, whatever the request says.",
      "Declaring a field unique builds a real partial index: two concurrent writes of the same value cannot both succeed, and the flag is refused outright when existing answers already collide.",
      "A key that is not lower-snake never reaches a statement — it names both a JSON path and an index, neither of which takes a bind parameter.",
      "`key` cannot be changed after creation, and deleting a definition anybody still answers is refused with the count, not silently orphaning their values.",
      "Every route is gated on `profile_fields.*` rather than on `users.*`: an operator who may edit a customer may not thereby add a required question to every registration.",
    ],
  },
  {
    id: "T30.72",
    title: "What a resource's fields are",
    lane: "L7",
    // Phase 3, appended, for the reason T30.70 gives: the ids are contiguous
    // and phase-ordered, so inserting one anywhere else renumbers every bundle
    // after it and desyncs the issues cut from them.
    phase: 3,
    effort: "S",
    areas: ["admin-field-metadata"],
    routes: [
      "src/routes/admin/field-metadata.routes.ts",
      "src/routes/admin/content-field-metadata.routes.ts",
      "src/routes/admin/form-field-metadata.routes.ts",
    ],
    focus:
      "The field metadata contract (M35 T35.3a): one shape describing any field, on any of the five surfaces, so a panel generates its editors instead of hardcoding a screen per resource. The bundle is what the shape must NOT do — vary by surface, carry presentation, or claim a permission the surface itself does not require.",
    extraAcs: [
      "All five responses validate against the SAME field schema; a surface-specific key would fail the schema rather than reach a client.",
      "No response at any depth carries presentation — no width, colour, icon, modal size or class name — including inside a definition's stored `config`.",
      "Each route is gated by its own surface's READ permission, and an admin holding one surface's rights is refused the other four.",
      "A content type created through the API a moment ago has metadata immediately, with no restart and no deploy.",
      "`readOnly` reports the acting organisation's view of a setting (#153), and the write path refuses exactly the keys it flags.",
    ],
  },
  {
    id: "T30.73",
    title: "The rules an upload is accepted under",
    lane: "L7",
    // Phase 3, appended, for the reason T30.70 records: the ids are contiguous
    // and phase-ordered, so inserting one anywhere else renumbers every bundle
    // after it and desyncs the issues cut from them.
    phase: 3,
    effort: "S",
    areas: ["admin-upload-policies"],
    routes: ["src/routes/admin/upload-policies.routes.ts"],
    focus:
      "Named upload policies (M36 T36.1d): the counts, byte bounds, allowed types and renditions a field selects by name and the server enforces at the storage boundary. The bundle is what a policy must not allow anybody to do — rename it, delete one something still uses, or loosen it without leaving a trace.",
    extraAcs: [
      "Every route is gated on `media.config` rather than `media.create`: an operator who may add a photo to the library may not thereby decide what any file is allowed to be.",
      "`key` cannot be changed after creation — it is the address every field configuration points at, and the schema refuses the attempt rather than ignoring it.",
      "Deleting a seeded system policy is refused, and so is deleting one a content field, a form field or a UGC context still names — with the references listed, never a silent fall back to the looser default.",
      "Every write records an AuditLog row carrying the limits BEFORE and after, so a loosened bound is traceable rather than merely dated.",
      "Sizes are whole numbers of bytes at every boundary; a fractional or inverted bound is a keyed 422 naming the field, and `kindMaxBytes` accepts only real asset kinds.",
      "The simulation (M56 T56.3, #213) answers with the SAME functions the real upload composes, in the same order — asserted by a parity table run through both paths per row, with each row's own expected verdict asserted first so a table that stopped exercising a rule fails rather than agreeing with itself on the wrong answer.",
      'A refusal carries the real refusal\'s message key AND its parameters, so a client renders one sentence for both paths and "the file is too large" never arrives with a blank where the limit should be.',
      "`checksNotEvaluated` names the byte-content check on EVERY answer including an accepted one — a simulation has no file, so `accepted: true` means accepted by every rule decidable without it, and an unnamed omission would be read as a guarantee.",
      "A descriptor that violates several rules reports the one the upload would give FIRST, asserted with a file that breaks the ceiling, the type list, the extension list and the kind list at once.",
      "A negative or fractional size, an empty filename and a value that is not a media type are each refused rather than coerced — a negative size compared against a ceiling silently answers yes.",
    ],
  },
  {
    id: "T30.74",
    title: "A record's change history",
    lane: "L7",
    // Phase 3, appended, for the reason T30.70 and T30.72 give: the ids are
    // contiguous and phase-ordered, so inserting one anywhere else renumbers
    // every bundle after it and desyncs the issues cut from them.
    phase: 3,
    effort: "S",
    areas: ["admin-history"],
    routes: ["src/routes/admin/history.routes.ts"],
    focus:
      "The field-level change history (M37 T37.1c): one route addressed by target type, over the table that deliberately holds VALUES where the audit log deliberately does not. The bundle is the two things that keep that reversal safe — the gate follows the target, and a field's sensitivity decides what a reader may see. Three endpoints, under the floor of five, and deliberately so: the routes are polymorphic, so the scenario class is eight target types against one handler rather than eight handlers, and padding it with unrelated routes would make a worse unit of work than a small one. M56 T56.6 (#226) adds the REVERSE read, which is the same table asked the opposite question and needs its own gate.",
    extraAcs: [
      "The capability required is the TARGET's own: an admin who may read settings and not users is refused a user's history and served a setting's, on the same route.",
      "A field whose sensitivity withholds its values returns `valuesRecorded: false` with both values null, which is a different answer from a field that changed to null — and the withheld value appears nowhere in the payload at any depth.",
      "A target the caller cannot see answers 404, never 403: a 403 would confirm the id is real.",
      "An untracked target type answers 404 rather than an empty page, so 'no history' and 'no such history' are distinguishable.",
      "Field labels are localised through the message catalog for the negotiated locale, and a column with no entry renders as its own name rather than blank.",
      "M56 T56.6 (#226) \u2014 the reverse read needs BOTH `history:search` and the target type's own capability, asserted in each direction: search-only is 403, target-only is 403, both is 200. One capability would make this endpoint a way around every gate the forward read preserves.",
      "A search whose matches all lie outside the caller's organisation returns the SAME response as one that matched nothing \u2014 status, body and pagination metadata compared between two actual responses, not two expectations that happen to agree. The total counts visible rows only, or it is an oracle.",
      "A field recorded without its values, an excluded field and a field the registry does not list are refused IDENTICALLY, so the endpoint cannot be used to map the columns of a table the caller may not read.",
      "The search value travels in a BODY, never a query string: it can be personal data, and a query string reaches the access log, the `Referer` header, browser history and every proxy between.",
      "Every search is itself audited, naming the caller, the target type and the field \u2014 and never the value, because an audit log holding a forensic tool's search terms is a second copy of what is being investigated.",
      "An operator can actually HOLD the capability: the test BUILDS one granted `history:search` plus the target capability and passes the gate, rather than asserting the string is in a catalog.",
    ],
  },
  {
    id: "T30.75",
    title: "A record's timeline",
    lane: "L7",
    // Phase 3, appended — the ids are contiguous and phase-ordered.
    phase: 3,
    effort: "S",
    areas: ["admin-timeline"],
    routes: ["src/routes/admin/timeline.routes.ts"],
    focus:
      "The generalised timeline (M37 T37.2): what the WORK did, as opposed to what the data did. The bundle is the scope guard — the order workflow is ADAPTED, never migrated — and the confirmation semantics, where who attested and when is the fact being recorded. Three endpoints, under the floor of five, because there is nothing else that belongs beside them: padding it with unrelated routes would make a worse unit of work than a small one.",
    extraAcs: [
      "An undeclared `(kind, type)` for a target type is refused at the write; the vocabulary is declared per target, never a free string.",
      "An order's existing `order_events` rows appear in its timeline through the adapter, and the order suites pass unmodified — `order_events` and `order_transitions` are not migrated away.",
      "A node carries its actor, and a node written with no request in scope carries the system sentinel rather than null.",
      "`confirmable` and `confirmedAt` are both explicit in the read shape: a client cannot render a not-confirmable node as an unconfirmed one.",
      "Confirming is gated on the target's confirm PERMISSION rather than its read capability, a second confirmation is refused 409, and a non-confirmable kind is refused 409.",
    ],
  },
  {
    id: "T30.76",
    title: "Internal remarks",
    lane: "L7",
    // Phase 3, appended — the ids are contiguous and phase-ordered.
    phase: 3,
    effort: "S",
    areas: ["admin-remarks"],
    routes: ["src/routes/admin/remarks.routes.ts"],
    focus:
      "The back office's working memory (M37 T37.3): a note against a record, attributed, and never visible to a customer. The bundle is the one risk this feature has — an internal remark reaching a customer payload — plus the authorship rules and the thread read that must stay one query.",
    extraAcs: [
      "Every route is reached through a TARGET and gated on that target's own capability; remarks on a record the caller may not read are unreachable, and the answer is 404 rather than a 403 that would confirm the record exists.",
      "A reply carries the FIRST remark's id as its thread root, so a whole thread is one indexed query and never a recursive walk up `parentId`.",
      "A pinned remark sorts first regardless of age, and the sort is served by the index rather than applied after the read.",
      "Only the author may edit or delete; another operator holding the same capability is refused.",
      "The model carries NO contact columns, asserted against the schema — the precedent's table grew five of them in one migration and became a CRM record.",
    ],
  },
  {
    id: "T30.77",
    title: "Cross-entity labels",
    lane: "L7",
    // Phase 3, appended — the ids are contiguous and phase-ordered.
    phase: 3,
    effort: "S",
    areas: ["admin-labels"],
    routes: ["src/routes/admin/labels.routes.ts"],
    focus:
      "Operational labels across entity types (M37 T37.4): the cheapest way to let a team model a process the software has not formalised. The bundle is what keeps a label from becoming something else — it is not taxonomy, it is never in a customer payload, and it cannot be stuck on a record type nobody declared it for.",
    extraAcs: [
      "Applying a label to an owner type it was not declared for is refused 422; an empty declaration means every declared type, a non-empty one is a closed list.",
      "Applying a label that is already there is idempotent, not an error — a bulk apply over a selection that already includes labelled rows is the normal case.",
      "Assignment is gated on the OWNER's capability, not the label's: putting a mark on an order requires the right to manage orders.",
      "Deleting a label removes its assignments and audits how many, because that count cannot be recovered afterwards.",
      "No label appears in any customer-facing response schema — covered by the T37.3b sweep rather than by a per-endpoint assertion.",
      "M56 T56.7 (#227) \u2014 a label restricted to particular operators is ABSENT from another operator's list AND refused at the assignment endpoint when they name its key directly. The second half is the feature: the precedent this comes from stores the list and enforces nothing, which is a filtered dropdown rather than a control.",
      "An empty operator list means EVERYONE, asserted on an untouched instance: the feature is off until somebody uses it, and no migration made an existing label invisible.",
      "Removing an operator from a label does not remove the marks they already applied \u2014 a label assignment is a historical claim with an author, and revoking the right to apply one is not revoking what was applied.",
      "Managing the operator list needs the same gate as editing the label, and the change is audited: who may use a label is a grant.",
      "The operator list carries IDS and never names or addresses \u2014 a label screen is a permission surface, not a way to enumerate colleagues.",
    ],
  },
  {
    id: "T30.78",
    title: "The retention report and the purge dry-run",
    lane: "L7",
    // Phase 3, appended — the ids are contiguous and phase-ordered.
    phase: 3,
    effort: "S",
    areas: ["admin-retention"],
    routes: ["src/routes/admin/retention.routes.ts"],
    focus:
      "What may be purged, what purges it, what the last run took (M37 T37.5b) and what the NEXT run would take (M56 T56.2, #231). Two endpoints, under the floor of five, and deliberately so: both are reports rather than list views, and the pair is one subject — a scheduled delete loop over production data, answerable before it runs and after it ran. The thing the first exists to show is which purgeable tables have NO job, so that 'nobody has decided about this one' is a visible state instead of an absence; the thing the second exists to show is that its counts come from the same predicate the delete uses.",
    extraAcs: [
      "A purgeable table with no registered job appears with a null job — reported as unpurged rather than omitted.",
      "The window shown is the policy's, clamped to its floor, not a literal from the job.",
      "The last run's count comes from the audit trail, so it survives log rotation.",
      "Gated on `settings:manage`: what the instance deletes on a schedule is operator configuration.",
      "No retained table ever appears, because a job targeting one cannot be registered — the boot guard refuses it.",
      "The dry-run's count for a job EQUALS what running that job then deletes, asserted per job over one seeded fixture set at one pinned instant — a dry-run computed from a second definition of 'purgeable' is worse than no dry-run at all, because the reassurance is what an operator acts on.",
      "The sample carries identifiers and nothing else, asserted on the serialised response bytes against a fixture whose address and user-agent are sentinels — `LoginAttempt` alone holds both, and a report naming rows about to be deleted must not become a copy of them.",
      "`notCovered` names every deletion path the report cannot see — the export-file sweep, count-bounded tables, and cascades — because a complete-looking report of a delete loop will be read as complete.",
      "A table with no job reports a NULL count and a reason, never 0: 'no sweep looks at this' and 'the sweep would take nothing' are different answers and an operator acts differently on each.",
      "The call writes nothing, asserted over the specific audit rows a purge would have written rather than over a global count.",
    ],
  },
  {
    id: "T30.79",
    title: "Entry layout: rows, shapes, columns and rearrangement",
    lane: "L5",
    // Phase 3, appended — the ids are contiguous and phase-ordered.
    phase: 3,
    effort: "M",
    areas: ["admin-content"],
    include: ["/admin/entries/{id}/rows", "/admin/entries/{id}/layout"],
    routes: ["src/routes/admin/content-entry-layout.routes.ts"],
    focus:
      "The structure a composed page has (M46 T46.1a): rows taking a shape from a closed allow-list, and columns derived from that shape. Its own bundle rather than part of the entries one, because what it guards is different — the entries bundle is about publication state, this is about whether a page can be made to render badly.",
    extraAcs: [
      "A shape outside the allow-list is refused naming it, and a combination that merely sums to twelve (`5-7`) is refused too — what is closed is the list of shapes, not the arithmetic.",
      "Layout is opt-in per content type: every route 400s for a type nobody turned it on for, and that type's page payload is unchanged.",
      "A reshape that would drop a column still holding a block is refused naming how many, and nothing moves — the same refuse-then-force shape as deleting an attached asset.",
      "Deleting a row that holds blocks is refused without `force`; with it, the cascade leaves no orphan block, asserted by a direct query.",
      "A presentational property on a row is rejected rather than stored — layout carries widths and ordering, never colour, spacing or typography.",
      "A rearrangement is one request and one transaction: a reorder of eight blocks that dies partway leaves the page byte-identical, asserted with a failure injected into the transaction's own client.",
      "Two editors arranging from the same version interleave never — the second is refused 409 and the winner's arrangement stands whole.",
    ],
  },
  {
    id: "T30.80",
    title: "Layout templates: create, capture and apply",
    lane: "L5",
    // Phase 3, appended — the ids are contiguous and phase-ordered.
    phase: 3,
    effort: "M",
    areas: ["admin-content"],
    include: ["/admin/layout-templates"],
    routes: ["src/routes/admin/layout-templates.routes.ts"],
    focus:
      "Reusable page structures (M46 T46.2). The property the whole bundle exists to pin is that applying a template is a ONE-TIME COPY: a live-linked implementation passes every other assertion here and fails only that one, and the failure it causes in production is a published page restructuring itself because somebody renamed a template.",
    extraAcs: [
      "Editing — or deleting — a template after it was applied leaves pages built from it byte-identical. This is the assertion a live-linked implementation fails.",
      "Applying over a page that already has blocks with no `mode` is REFUSED, naming how many rows and blocks are in the way; `append` never renumbers what is there, and `replace` writes an audit row carrying what it destroyed.",
      "A template's default block data is validated against its block type at SAVE, not at apply — the person who finds the mistake must be the person who made it.",
      "Capture takes structure only unless asked: a template is a shape, and copying a real page's words into a reusable artefact is rarely what the editor meant.",
      "Its own permission resource, not a verb on content types: composing a page is an editorial right and deciding which layouts the instance offers is configuration.",
      "A capture round-trips — capture, apply to a fresh entry, and the structure matches the source exactly, with the source unmodified.",
    ],
  },
  {
    id: "T30.81",
    title: "Preview links: mint, revoke and audit",
    lane: "L5",
    // Phase 3, appended — the ids are contiguous and phase-ordered.
    phase: 3,
    effort: "S",
    areas: ["admin-content"],
    include: ["/admin/entries/{id}/preview-token"],
    routes: ["src/routes/admin/content-entries.routes.ts"],
    focus:
      "Handing out, and taking back, the ability to read unpublished content (M16 T16.4, M46 T46.3c). Split out of the entries bundle because the scenario class is different in kind: the entries bundle is about publication state, and this is about a credential that travels by itself — a preview URL ends up in a chat window, and what makes that survivable is a short expiry, a per-entry binding and a revocation that works on the next request.",
    extraAcs: [
      "A minted token is bound to ONE entry: presenting it for another entry's slug is refused, and editing the entry id inside it breaks the signature rather than reaching the other entry.",
      "Revocation stops an outstanding link on the NEXT request, not when it expires, and leaves every other entry's links working.",
      "Revoking twice moves the generation twice, so two operators revoking at the same moment cannot cancel each other out.",
      "Minting is audited as a delegation of access — and the audit row never carries the token, because the audit log has a wider readership than the people who may mint one.",
      "Every preview response carries `no-store` AND `noindex`; the published page next door is still publicly cacheable, so this is a per-route override rather than a blanket one.",
    ],
  },
  {
    id: "T30.82",
    title: "The stock vocabulary",
    lane: "L7",
    // Phase 3, appended — the ids are contiguous and phase-ordered. Appended
    // rather than inserted, because inserting renumbers every bundle after it
    // and desyncs the issues cut from them.
    phase: 3,
    effort: "S",
    areas: ["admin-inventory", "inventory"],
    // A product's units and their thresholds (#1280) are T30.205's: they share
    // the file and not the scenario class, and would take this to twelve.
    // `/items/{serial}/warranty` (#8: F-215) is T30.205's: this bundle sits at the
    // ten-endpoint cap, and the registration read shares the file, not the class.
    exclude: [
      "/admin/inventory/products",
      "/admin/inventory/units",
      "/admin/inventory/stocktakes",
      "/admin/inventory/transfers",
      "/admin/inventory/items/{serial}/warranty",
    ],
    routes: ["src/routes/admin/inventory.routes.ts", "src/routes/inventory/verification.routes.ts"],
    focus:
      "The kinds and reasons every stock movement is filed under (M38 T38.3a). The bundle exists to hold one distinction to its word: kinds are CODE and reasons are DATA. An operator must be able to tell 'damaged' from 'lost' without a deploy, and must not be able to invent a seventh kind — because an unbounded kind vocabulary makes 'how much did we write off this quarter' unanswerable.",
    extraAcs: [
      "The kinds endpoint is read-only and there is no way to add one: a seventh kind is a code change and the conversation that comes with it.",
      "A reason belongs to exactly one kind; creating one under a kind nobody declared is refused 422.",
      "A reason's kind and key are immutable once written — movements are already filed under them, and re-filing them retrospectively rewrites history rather than editing it.",
      "Deleting a reason any movement gives is refused 409, with deactivation as the answer: the movements citing it have to keep explaining themselves.",
      "A system reason — one a write path names in code — may be renamed but never deleted or deactivated, or checkout fails at the point of sale.",
      "Everything is gated on `inventory.config` rather than `settings.manage`: the reason list is the shape of every stock report.",
      "The PUBLIC serial verification endpoint is an enumeration oracle unless it is built not to be: an unknown serial and one the instance declines to describe must give the byte-identical 404, from the same branch, with no field and no timing that separates them.",
      "Verification is closed by default and each disclosable field is opted into separately — an allow-list, so a field added to the model later is invisible until somebody decides otherwise.",
      "`acquisitionCostMinor` can never be disclosed publicly, by configuration or otherwise: what a shop paid is not a fact about authenticity, and no setting should be one mis-click from publishing a margin.",
      "The operator lookup and the public verification are separate FUNCTIONS, not one function with a flag — a flag is one wrong argument away from publishing everything.",
    ],
  },
  {
    id: "T30.83",
    title: "Admin entries: duplication and machine translation",
    lane: "L5",
    // Phase 3, appended — the ids are contiguous and phase-ordered. Appended
    // rather than inserted, because inserting renumbers every bundle after it
    // and desyncs the issues cut from them.
    phase: 3,
    effort: "M",
    areas: ["admin-content"],
    include: ["/admin/entries/{id}/duplicate", "/admin/entries/{id}/translate"],
    routes: ["src/routes/admin/content-entries.routes.ts"],
    focus:
      "Making an entry out of another entry (M45 T45.1) and out of an external model (M45 T45.2). Split from the entries bundle because the scenario class is different in kind: the entries bundle is about publication state, and these two are about DERIVATION — what a copy silently drops, and what leaves the system to a vendor. Three endpoints rather than five, and deliberately so: a bundle padded out with unrelated routes to reach a floor is a bundle nobody reviews as one thing.",
    extraAcs: [
      "A duplicate carries every concern the scope names and NONE that it excludes — asserted per concern against a populated fixture, because 'the duplicate looks right' is how a missing feature hides.",
      "A duplication that fails partway leaves no entry behind at all, asserted with an injected failure after the blocks are written.",
      "A copy is always a DRAFT and takes a fresh slug and url key, whatever the source's status was.",
      "A source the operator may not read — another organisation's, or one restricted to roles they lack — is a 404, and no copy of it exists afterwards.",
      "A subtree deeper than the documented bound is refused NAMING the depth rather than truncated: a truncated copy looks complete and is not.",
      "A `never_send` field's content is absent from the outgoing provider payload — asserted by inspecting the payload, never by trusting the caller.",
      "A translated sister is written COMPLETE or not at all: a provider failure on one field leaves no half-written sister, asserted by checking the sister does not exist.",
      "Machine output is always a draft and nothing on this path can publish it, asserted by attempting it (D45.1).",
      "The kill switch stops every invocation immediately, asserted by invocation count against a faked provider and not by observation.",
      "Every invocation is recorded in the usage ledger with its actor, volume, provider and cost — including the ones refused, because a refusal is as much a fact about the month as a spend.",
    ],
  },
  {
    id: "T30.84",
    title: "The assist actions",
    lane: "L5",
    // Phase 3, appended — the ids are contiguous and phase-ordered.
    phase: 3,
    effort: "M",
    areas: ["admin-assist", "admin-automation"],
    include: ["/admin/assist", "/admin/automation"],
    routes: [
      "src/routes/admin/assist.routes.ts",
      "src/routes/admin/automation-providers.routes.ts",
    ],
    focus:
      "A closed set of declared actions that SUGGEST and never write (M45 T45.3). The bundle exists to hold three refusals to their word: there is no endpoint through which a caller supplies prompt text, no action sends a field it did not declare, and nothing here writes or publishes. Its scenario class is EGRESS — what leaves the system to an external vendor — which nothing else in the codebase shares.",
    extraAcs: [
      "Enumerate the routes: there is no endpoint accepting caller-supplied prompt text, and a body carrying one is REFUSED rather than ignored.",
      "Each action's outgoing payload contains exactly its declared fields and nothing else — asserted per action against an entry populated with recognisable extra data.",
      "An entry carrying an internal remark, a customer's details or a secret-looking string sends none of them, asserted by scanning the payload rather than by reading the code.",
      "A `never_send` field is absent from every action's payload, and the declaration is the field's own — one declaration serving both the translator and the assist boundary.",
      "An oversized input is truncated per the documented rule and per FIELD, never sent unbounded and never with one long field crowding the others out.",
      "Invoking an action writes NOTHING — asserted against a row-count snapshot of every table the action could reach, not against the entry alone.",
      "An accepted suggestion goes through the ordinary validated write path and fails validation exactly as a typed value would.",
      "An accepted suggestion marks the field machine-assisted and is audited as an acceptance, separately from the invocation — 'a model proposed this' and 'a person chose it' are different facts.",
      "An unknown action key is a 404, and an action the operator lacks the capability for is a 403 — checked per action rather than by one blanket gate.",
      "The kill switch stops every action at once, asserted by invocation count; the per-actor rate limit refuses one operator and leaves another working.",
      "A source in another organisation, or restricted to roles the operator lacks, never reaches a vendor at all.",
    ],
  },
  {
    id: "T30.85",
    title: "The order desk",
    lane: "L6",
    // Phase 3, appended — the ids are contiguous and phase-ordered. Appended
    // rather than inserted, because inserting renumbers every bundle after it
    // and desyncs the issues cut from them.
    phase: 3,
    effort: "L",
    areas: ["admin-orders"],
    // Shares a route FILE with T30.50 and is claimed path by path, because the
    // scenario class is different in kind: T30.50 is about an order a customer
    // placed moving through its workflow, and this is about an order that does
    // not exist yet being composed for someone who is on the phone.
    // One prefix, deliberately: every desk endpoint this milestone adds lives
    // under `/admin/orders/drafts`, so the claim does not have to be extended
    // route by route as the desk grows. The LOOKUPS are handed to T30.86 —
    // finding a piece and composing an order with it are different scenario
    // classes, and together they overran the ten-endpoint cap.
    include: ["/admin/orders/drafts"],
    // The LOOKUPS go to T30.86 and the DISCRETIONARY MONEY to T30.87 — finding
    // a piece, composing an order with it, and deciding what it costs are three
    // different scenario classes, and together they overran the ten-endpoint cap.
    exclude: [
      "/admin/orders/drafts/lookup",
      "/admin/orders/drafts/{id}/coupons",
      "/admin/orders/drafts/{id}/free-lines",
      "/admin/orders/drafts/{id}/adjustment",
      "/admin/orders/drafts/{id}/lines/{lineId}/price",
      "/admin/orders/drafts/{id}/provenance",
      "/admin/orders/drafts/{id}/suppression",
      "/admin/orders/drafts/{id}/price-lock",
    ],
    routes: ["src/routes/admin/orders.routes.ts"],
    focus:
      "Building an order from the back office (M39). A draft is a real order in a non-customer-visible state, priced by the SAME composition pipeline the storefront is priced by, holding its pieces through the same reservation machinery, and dying — by the operator's hand or by the expiry sweep — releasing everything it held.",
    extraAcs: [
      "A draft is invisible on every customer-facing order surface — list, detail, invoice, cancel, withdraw and the guest lookup — because they all compose one `customerVisible` predicate rather than each excluding drafts by name.",
      "Opening a draft is all-or-nothing: a piece taken by someone else a moment earlier rolls the order row back with it, leaving no half-built draft holding half a basket.",
      "A draft carries a `DRAFT-` number, never one from the shop's own sequence — an abandoned draft must not leave a permanent gap an accountant reads as a deleted order.",
      "Abandoning a draft releases every hold through the workflow's own edge, so the release is the same effect a cancelled checkout runs rather than a second implementation of it.",
      "The expiry sweep is idempotent and takes drafts BEFORE raw holds: sweeping holds first would free the pieces and leave the draft still standing, holding nothing.",
      "The desk is its own permission resource: reading and fulfilling an order a customer placed is one right, composing one at a price nobody has published is another.",
    ],
  },
  {
    id: "T30.86",
    title: "The order desk's lookups",
    lane: "L6",
    // Phase 3, appended — the ids are contiguous and phase-ordered.
    phase: 3,
    effort: "M",
    areas: ["admin-orders", "admin-reservations"],
    // The hold list is the third lookup in everything but name (M39 T39.4a):
    // an operator asking "who has REF-114" reaches for it in the same breath as
    // the piece search, and it has the same leak to avoid — the guest cart
    // token is a bearer credential and must never reach an admin payload.
    include: ["/admin/orders/drafts/lookup", "/admin/reservations/"],
    routes: ["src/routes/admin/orders.routes.ts", "src/routes/admin/reservations.routes.ts"],
    focus:
      "Finding a piece, a customer and that customer's addresses from the desk (M39 T39.1d). Split from T30.85 because the scenario class is different in kind and because the two together overran the cap: composing an order is about money and stock, and this is about a PII search surface — bounded, thin, logged, and rate-limited.",
    extraAcs: [
      "A one-character query is refused rather than answered: below a minimum length a search is a table scan with extra steps, and an unbounded customer search is an export tool.",
      "The customer response carries the declared fields and nothing else — asserted by relaxing `additionalProperties` and watching a leaked field appear by name, so the SCHEMA is proved to be the control rather than the select list.",
      "Every customer search is audited with the actor and the query, unconditionally and before the reply: a search that returned nothing is still a search of the customer database, and it leaves no other trace.",
      "A piece that cannot be sold comes back MARKED, never hidden — hiding it answers the operator's question with silence — and never silently addable.",
      "An unpublished entry is ABSENT rather than refused without `order_desk.unpublished.create`: an operator who may not sell it has no business knowing it exists.",
      "The address list answers identically for a customer with no addresses and one who does not exist, so it cannot be used to ask whether an account exists.",
      "Both searches are rate-limited per operator, the customer one more tightly than the piece one.",
      "The hold list never carries the guest cart TOKEN, which is a bearer credential for that cart: the holder is named by who they are — a customer, a guest, or the draft an operator is building — and the holder shape is closed so a future `cart` object cannot arrive by accident.",
      "A hold whose cart was deleted still lists, marked orphaned: its `cartId` is nulled by design and it still expires, so dropping it would leave a held piece nobody can explain.",
      '"Active" means active AND not past its time — a hold whose expiry has passed but whose sweep has not run is not something an operator should be told is still held.',
    ],
  },
  {
    id: "T30.87",
    title: "Operator judgement at the order desk",
    lane: "L6",
    // Phase 3, appended — the ids are contiguous and phase-ordered.
    phase: 3,
    effort: "L",
    areas: ["admin-orders"],
    include: [
      "/admin/orders/drafts/{id}/coupons",
      "/admin/orders/drafts/{id}/free-lines",
      "/admin/orders/drafts/{id}/adjustment",
      "/admin/orders/drafts/{id}/lines/{lineId}/price",
      // Not money, but the same class of act: an operator's judgement written
      // onto an order, each one capability-gated, reasoned and attributed.
      // Backdating moves revenue between periods and suppression makes a
      // receipt not arrive — both belong with discounting rather than with
      // "which pieces are on this order".
      "/admin/orders/drafts/{id}/provenance",
      "/admin/orders/drafts/{id}/suppression",
      "/admin/orders/drafts/{id}/price-lock",
    ],
    routes: ["src/routes/admin/orders.routes.ts"],
    focus:
      "Everything at the desk where an OPERATOR'S JUDGEMENT is written onto an order, as opposed to what is on it (M39 T39.2, T39.3, T39.1h, T39.1i): a code, a line typed in at an amount they chose, a discount nobody published, a price frozen against the catalogue, a date that is not today, a customer who will hear nothing. Split from T30.85 because the scenario class is different — every endpoint here replaces something the shop published with something a person decided, and every one of them is capability-gated, reasoned and attributed or it is a fraud path.",
    extraAcs: [
      "A free line's tax class is MANDATORY, with no default and no fallback: the refused precedent is a `has_tax` boolean, which cannot express a reduced rate, an exemption, a reverse charge or an export.",
      "A tax class that exists but has no rate where the order is taxed is refused — it would otherwise compose without complaint and charge the default rate, which is exactly the shape of #550.",
      "A NEGATIVE free line is refused. A minus line as a discount complicates refunds, credit notes and every report that sums a column; the order-level adjustment is the right instrument.",
      "A free line creates no stock movement, no reservation, no shipment item and no fulfilment obligation — asserted by inspecting each, not by reasoning about it.",
      "A free line is taxed by the same place-of-supply rules as a catalogue line of the same `kind`, asserted per treatment rather than on a representative sample.",
      'Every free line carries a reason, and one above the shop\'s configured bound additionally requires a distinct capability and records who exceeded it — so "what did we wave through this month" is a query.',
      'The bounds are never absent: a shop that has never opened the panel is still bounded, because the code default is the floor rather than "no limit".',
      "A code applied at the desk takes off exactly what it takes off a cart, because both go through one evaluator over a `CouponSubject` rather than two implementations that agree today.",
      "Backdating is bounded by a setting, refused outright for a FUTURE date, and audited with the from AND the to — `created_at` never moves, and a report keyed on the effective date has to agree with the paperwork it supports.",
      'Suppression silences the CUSTOMER and not the ops copies, and is enforced in the notify effect rather than at each caller — the promise made was "this customer hears nothing about this order", which has to hold for a transition somebody adds next year.',
      "The price lock freezes the PRICES, not the arithmetic: tax, shipping and the totals still recompute against the frozen figures, and a NEW line still takes the current catalogue price.",
    ],
  },
  {
    id: "T30.88",
    title: "Paying an order somebody else built",
    lane: "L6",
    // Phase 3, appended — the ids are contiguous and phase-ordered.
    phase: 3,
    effort: "L",
    areas: ["admin-orders"],
    include: ["/admin/orders/{id}/payment-links", "/admin/orders/{id}/payments"],
    // The PUBLIC landing (`POST /checkout/pay-link`) is deliberately NOT here:
    // `checkout.routes.ts` belongs to lane L2 (T30.20), and two lanes sharing a
    // route file cannot run concurrently. Its scenario class travels instead as
    // extra ACs on that bundle, where the person testing the file will read it.
    routes: ["src/routes/admin/orders.routes.ts"],
    focus:
      "Assisted-sale payment (M39 T39.5): a link the customer pays through, and money an operator received by other means. The only PUBLIC endpoint in the milestone and the only bearer capability against money in the codebase, so its scenario class is enumeration and disclosure rather than composition — what a stranger with the URL can see, what a stranger without it can learn, and whether either can be told apart from the other.",
    extraAcs: [
      "Only a HASH of the token is stored, and the token is returned exactly once: the database never holds anything a person could pay with.",
      "Every refusal is the SAME refusal — a wrong token, an expired one, a revoked one and one whose amount has moved are indistinguishable, because 404-for-missing and 410-for-expired together tell an enumerator which orders exist.",
      "A link-paid order settles identically to a storefront one — same transition, same effects, same event sequence — because the link's only job was to prove the bearer may pay THIS order.",
      "The amount binding is a COMPARISON at use, not an invalidation call every amount-changing path must remember: a path nobody has written yet cannot forget to call something that is never called. Asserted per amount-changing path.",
      "Recording a payment is idempotent by a unique key, refuses more than is owed, and settles through the same `driveOrderToPaid` a webhook drives rather than writing `payment_status`.",
      "`order_desk.payments.create` is held by no seeded role that builds drafts: the person who composes an order must not also be the person whose word marks it paid.",
      "`paid_cents` is DERIVED from the confirmed transactions and recomputed, never incremented — and a reconciliation command reports drift rather than silently repairing it.",
      "No card data is accepted, transmitted or stored on any path here.",
    ],
  },
  {
    id: "T30.89",
    title: "Editing an order that already exists",
    lane: "L6",
    // Phase 3, appended — the ids are contiguous and phase-ordered.
    phase: 3,
    effort: "L",
    areas: ["admin-orders"],
    include: [
      "/admin/orders/{id}/edit-policy",
      "/admin/orders/{id}/lines",
      "/admin/orders/{id}/address",
    ],
    routes: ["src/routes/admin/orders.routes.ts"],
    focus:
      'Changing an order after it was placed (M39 T39.1j) — the hard half of "create and edit". Its own bundle because it is the only surface in the milestone that edits a SETTLED financial record, and the scenario class is what an edit is allowed to touch and what it must never do on its own.',
    extraAcs: [
      "The policy is derived from the state's FLAGS (`paid`, `fulfilled`, `stockCommitted`), never from its key — proved by inventing a state in a test and watching the policy follow its flags, because a switch on keys silently has no opinion about a shop's own state.",
      "NO EDIT EVER MOVES MONEY. What is owed and what is refundable are both DERIVED from the totals and what has been received; there is no column either could be written to, so an implicit refund is not something a future path could do by accident.",
      "An amount-changing edit is REFUSED once an invoice has been issued, and the refusal is explicit rather than an omission: the credit-note path is M40's, and a blocked operator is better than an invoice that no longer matches its order.",
      "Lines are frozen once the state says the goods are fulfilled — an order whose lines disagree with what was shipped is a dispute waiting to be had.",
      "Adding a line to a stock-committed order marks the piece sold through the same movement path a settled order uses, and removing one returns it; stock reconciles either way.",
      "Every edit notifies the customer unless the order was suppressed (T39.1h), and the audit row carries the field-level diff plus what the change left owing in each direction.",
      "An order in a state the workflow no longer knows is not editable at all: the flags that would decide are gone, and guessing would be worse than refusing.",
    ],
  },
  {
    id: "T30.100",
    title: "The broken-link queue and redirects",
    lane: "L7",
    // Phase 3, appended — the ids are contiguous and phase-ordered. The number
    // is ASSIGNED by the coordinator (T30.100) rather than counted forward from
    // the highest on `main`: three lanes are in flight, each would count to the
    // same value, and a collision is invisible from inside a lane.
    phase: 3,
    effort: "M",
    areas: ["admin-links"],
    include: ["/admin/links/not-found", "/admin/links/redirects"],
    routes: ["src/routes/admin/links.routes.ts"],
    focus:
      "The collected 404s an operator works through, and the redirects they become (M47 T47.1a, T47.1b). Two halves of one job, in one bundle because the action that joins them — turn this collected 404 into a redirect — crosses both. The scenario class is not CRUD: for the collector it is what it REFUSES to do (aggregate rather than log, store nothing about the visitor, stay bounded, never make the 404 wait), and for redirects it is the OPEN-REDIRECT surface, the highest-risk thing in this milestone.",
    extraAcs: [
      "One row per NORMALISED path with a counter — a thousand requests to one dead URL are one row that says a thousand, never a thousand rows.",
      "No address and no user agent is stored, asserted against a request carrying both AND against the schema, so a column added later fails rather than leaks. The referrer IS kept: it is a page, not a person.",
      "The table stays bounded under a flood of distinct paths, and eviction takes the least-hit rows first, so the broken link an operator actually wants survives a scanner's output.",
      "A dismissal is never evicted ahead of an ordinary row — it is an operator decision, and losing it would let the path return as fresh on the scanner's next pass.",
      "The 404 is answered without waiting for the write, proved by making the write slow rather than by reading the code; and a collector that cannot write still serves a well-formed 404 rather than a 500.",
      "A dismissed path stays out of the queue on its next hit, and comes back only when the instance has configured it to.",
      "The full open-redirect evasion corpus is refused at SAVE — protocol-relative, backslash, userinfo, tab/newline, percent-encoded and non-navigable schemes — driven through the ROUTE rather than only through the validator: a validator nothing calls does nothing. The same corpus is refused on UPDATE, which is the path people forget.",
      "An external host is refused unless it is on the allow-list, and the allow-list is a SETTING rather than a field on this form: extending it is the actual open-redirect lever and belongs with settings administration, not with the person who edits pages.",
      "A status code other than 301 or 302 is refused at three layers — the schema, the service and a database CHECK — so an out-of-band write cannot invent a 307 that would change the request method on every hit.",
      "The source is normalised by the SAME function the collector keys on, which is what makes turning a collected 404 into a redirect match the traffic that was actually arriving.",
      "Building a redirect from a collected URL dismisses that URL in the same action — and does NOT dismiss it when the redirect is refused, because a path that leaves the queue without being fixed is the worst outcome here.",
    ],
  },
  {
    id: "T30.101",
    title: "Short links, and measuring them without tracking",
    lane: "L7",
    // Phase 3, appended. The id is ASSIGNED by the coordinator (M47's block
    // starts at T30.100) rather than counted forward, because three lanes are
    // in flight and each would otherwise count to the same number.
    phase: 3,
    effort: "M",
    areas: ["admin-links", "short-links"],
    include: ["/admin/links/short-links", "/s/"],
    routes: ["src/routes/admin/links.routes.ts", "src/routes/seo/short-link.routes.ts"],
    focus:
      "Short links (M47 T47.2a, T47.2b) — the admin surface and the public follow. Its own bundle rather than part of T30.100 because the scenario class is different in kind: for redirects it is the open-redirect corpus, and here it is ENUMERATION and DISCLOSURE. A short link to something unpublished is a bearer capability, and the two questions are what a key's length tells a stranger about the target, and what the system records about the person who followed it.",
    extraAcs: [
      "The key's ENTROPY follows the target's visibility: a published page gets a short, printable key and anything else gets 130 bits. This is the classic short-link leak — a six-character code in front of a draft is a walkable directory of everything the business is about to announce.",
      "An operator cannot hand-pick a short key for a non-public target, so the entropy rule is not one form field away from being switched off by somebody who does not know that is what they are doing.",
      "Every refusal is the SAME refusal — a disabled link, an expired one, a deleted target and a key that never existed are byte-identical, because telling them apart is how a key space gets enumerated.",
      "The URL target is validated by the SAME function and the SAME allow-list a redirect uses, and the test drives the SAME evasion corpus: if a short link needed a different corpus, the constraint had been implemented twice.",
      "An operator-chosen key can never shadow a route. The reserved list is asserted against the ACTUAL routing table, so a route added next year cannot be shadowed by a link made this year.",
      "Measurement is a lifetime total and a per-DAY bucket, and NOTHING per visitor: no address, no user agent, no browser, no OS — asserted against a request carrying all four AND against the schema, so a column added later fails rather than leaks. A thousand clicks are one row that says a thousand.",
      "The redirect is served without waiting for the count, and it is a 302 rather than a 301: a cached permanent redirect would make an expiry unenforceable and would stop the count counting after each browser's first visit.",
      "A deleted target makes the link stop RESOLVING rather than disappear — somebody printed that code on a box and needs to see that it is broken.",
    ],
  },
  {
    id: "T30.102",
    title: "The sitemap and robots",
    lane: "L1",
    // Phase 3, appended. Coordinator-assigned id (M47's block starts at
    // T30.100). It TAKES the SEO endpoints from T30.13, which kept them
    // while SEO was three read-only reads — M47 makes it a surface with an
    // index, shards, two formats and a contributor registry, and leaving it
    // there put that bundle over the ten-endpoint cap.
    phase: 3,
    effort: "M",
    areas: ["seo", "sitemap"],
    routes: ["src/routes/seo/seo.routes.ts", "src/routes/seo/sitemap-documents.routes.ts"],
    focus:
      "Everything the site tells a crawler (M47 T47.4a\u2013c, plus the pre-existing SEO reads). The scenario class is DISCLOSURE and AGREEMENT: a sitemap that lists a restricted URL discloses it permanently to everyone, and two formats that can disagree will eventually disagree about exactly that.",
    extraAcs: [
      "A restricted URL is absent from BOTH formats, proved by driving ONE corpus through each against ONE shared exclusion predicate. Two filters that agree today are two filters that drift, and the one that drifts is the one nobody reads.",
      "The XML and the HTML contain the SAME URL set, compared as sets and parsed back out of the RENDERED documents — comparing two derivations of one array would be trivially equal and would prove nothing.",
      "The entitlement hook (M48 T48.2) EXISTS and excludes, even though M48 has not landed: an absent hook is one M48 has to remember to add, and forgetting it is the disclosure.",
      "The sitemap is served from materialised shards, and a MISS builds exactly the one missing shard rather than the whole site \u2014 a cold instance answers correctly instead of 404ing until a job has run.",
      "A hundred content changes inside the debounce window produce ONE regeneration, counted by counting rebuilds rather than by timing anything.",
      "Splitting happens at the protocol's 50,000 limit, no URL is lost or duplicated at a shard boundary, and every shard the index names is one the server actually serves.",
      "A locale with no sister emits NO alternate link rather than a guessed one \u2014 a broken alternate is worse than an absent one, because a crawler follows it.",
      "A routable content type publishing entries that no contributor covers is DETECTED, because the failure being fixed is that nothing says so.",
    ],
  },
  {
    id: "T30.95",
    title: "Notification route ordering",
    lane: "L7",
    // Phase 3, appended — the ids are contiguous and phase-ordered. Its own
    // bundle rather than three more endpoints on T30.60, which was already at
    // the nine it was written for; adding them would have taken it to twelve.
    phase: 3,
    effort: "M",
    areas: ["admin-notifications"],
    include: [
      "/admin/notifications/events/{key}/channels/{channelKind}/steps",
      "/admin/notifications/events/{key}/channels/{channelKind}/order",
      "/admin/notifications/events/{key}/route-steps/{stepId}",
    ],
    routes: ["src/routes/admin/notification-events.routes.ts"],
    focus:
      "A route is a LIST since M41 T41.2a — a primary and its fallbacks, each an existing configured channel — so it needs an append, a remove and a reorder. The scenario class is ORDER: what the list means, what a partial write does to it, and whether two operators reordering at once can leave it inconsistent.",
    extraAcs: [
      "The order is stable across reads and decides which gateway is attempted first — asserted by triggering the event with both orderings and counting provider invocations, never by reading the rows back.",
      "A reorder supplies the WHOLE list; a partial one is refused rather than guessed at, because a guess about the steps an operator did not mention is wrong the first time two people reorder at once.",
      "Position 0 is the primary and is not removable — a route whose first step is at position 1 reads as a fallback with nothing in front of it. Disabling it is the operation, and it is a different endpoint.",
      "A step bound to a channel of the WRONG KIND is refused at save: routing chooses the kind, and a route step naming an SMS gateway under an email route could only fail at send.",
      "Every mutation is audited with the resulting order, because the next message uses it without a restart — there is no deploy record to read instead, and a routing change decides what a message costs.",
      "Adding the same channel twice is refused: a duplicate step is a message offered to one gateway twice before it reaches the fallback that would have worked.",
    ],
  },
  {
    id: "T30.96",
    title: "The in-app inbox and push devices",
    lane: "L7",
    // Phase 3, appended — the ids are contiguous and phase-ordered.
    phase: 3,
    effort: "M",
    areas: ["profile"],
    include: ["/me/inbox", "/me/push-devices"],
    routes: ["src/routes/account/inbox.routes.ts"],
    focus:
      "A person's own notifications, and the browsers they may be pushed to (M41 T41.3c, T41.1f). The scenario class is OWNERSHIP: every read is scoped by the authenticated user in the query rather than filtered after it, and there is deliberately no route parameter naming a person. The push half adds a second class — a registration whose keys are a capability to reach a device.",
    extraAcs: [
      "A second account's session sees none of the first's notifications and cannot mark one read — asserted with a real second user, not by inspecting the where clause.",
      "The unread count is served by the existing `(user_id, read_at, created_at)` index, asserted against the query plan rather than by timing it.",
      "Mark-one and mark-all are idempotent, and mark-all touches only the caller's rows: a second account's unread count is unchanged after the first marks everything read.",
      "Marking a notification that belongs to somebody else answers 404 and not 403 — telling a caller an id exists but is not theirs is how an inbox is enumerated.",
      "No endpoint returns a push endpoint URL or either browser key: they are secret-boxed at rest and the device list serves a label and two dates. Asserted by scanning the response payload.",
      "A subscription already registered to another account is REFUSED rather than reassigned — silently moving it would send the first person's notifications to the second.",
      "Registration is rate-limited: the endpoint is a client-supplied string and each distinct one is a row, so without a ceiling a loop is an unbounded table.",
    ],
  },
  // --- M40: returns, claims and fiscal documents ----------------------------
  //
  // Bundle ids T30.90-T30.92, assigned by the coordinator. Three bundles rather
  // than one because the scenario classes are genuinely different: what a
  // CUSTOMER may raise and see, what an OPERATOR may decide, and what a fiscal
  // document must still say years later.
  {
    id: "T30.90",
    title: "Customer returns — raising, following and withdrawing one",
    lane: "L6",
    phase: 3,
    effort: "M",
    areas: ["returns"],
    include: ["/me/orders/{id}/claims", "/me/returns"],
    routes: ["src/routes/order/claim.routes.ts"],
    focus:
      "What a customer may do about a return (M40 T40.1c). The scenario class is OWNERSHIP and ELIGIBILITY: whose order this is, whether the reason's window is open, whether the reason demands evidence, and whether the same item is already coming back on another claim. Every refusal is keyed and carries the deadline as a parameter, because the storefront renders it.",
    extraAcs: [
      "Another customer's order is a 404 on every endpoint here — never a 403, which would confirm the order exists.",
      "The window is computed from the DELIVERY EVENT and frozen onto the claim at raise time, so an owner shortening the reason's window afterwards cannot re-litigate a claim already accepted.",
      "A reason with no deadline (authenticity) is accepted whether or not the order was ever delivered; a reason with one is refused before delivery with its own key.",
      "A reason that requires evidence refuses a claim carrying none, before anything is written.",
      "Claiming the same line twice is a keyed conflict naming the item; a claim cancelled earlier does not block a new one.",
      "Claiming more than the ordered quantity of a line is refused.",
      "Cancelling is possible only while the claim is still raised, and the refusal names the state it has moved to.",
    ],
  },
  {
    id: "T30.91",
    title: "The operator return queue — receive, inspect, decide, finalise",
    lane: "L6",
    phase: 3,
    effort: "M",
    areas: ["admin-claims"],
    include: ["/admin/claims"],
    routes: ["src/routes/admin/claims.routes.ts"],
    focus:
      "Working a return (M40 T40.1d). The scenario class is DECISION INTEGRITY: three statements kept apart, a decision that cannot be made twice, and a finalisation that cannot happen while any item is undecided. Gated on `claims.*` rather than `orders.*` — dispatching a parcel and deciding to refund one are different jobs.",
    extraAcs: [
      "The customer's claimed reason, the inspector's finding and the rejection reason are three separate fields, and all three are readable after finalisation.",
      "A decision on an already-decided item is REFUSED rather than overwritten — re-deciding after the effects have run would restock or refund twice.",
      "Finalising is refused while any item is PENDING, and the refusal NAMES the undecided item rather than saying that one exists.",
      "Rejecting an item without a reason is refused: the reason travels to the customer, and a refusal without one is the worst message to receive.",
      "An operator without `claims.process` gets a 403 on the queue and on every decision endpoint.",
      "The queue filters by state, reason and AGE, and is paginated with a total that describes the same set as the page.",
      "Every inspection and every decision writes a change record naming the actor, the item and what moved — captured in the same transaction as the write, so a rolled-back decision leaves no history claiming it happened.",
      "A claim an operator opens (D6 of #1470) holds the customer's own rules less the evidence, is the customer's, and is never opened on another organisation's order.",
      "A reason's rules are the owner's: a reference-data sync does not put them back, and one a claim names or the core ships is refused deletion.",
    ],
  },
  {
    id: "T30.92",
    title: "Customer fiscal documents — invoices and their credit notes",
    // L2, not L6: `order.routes.ts` is already claimed by T30.21 in that lane,
    // and two lanes sharing a route file cannot run concurrently. The bundle
    // follows the file rather than the milestone.
    lane: "L2",
    phase: 3,
    effort: "S",
    areas: ["orders"],
    // ONE endpoint, deliberately under the five-endpoint floor. It is here
    // rather than folded into T30.21 because its scenario class is different in
    // kind: T30.21 asks what a customer may DO with an order, and this asks
    // whether a document still says what it said — which is exercised by
    // mutating the settings, the rates and the catalogue and re-reading, and
    // has nothing to do with the other four endpoints in that bundle.
    include: ["/me/orders/{id}/documents"],
    routes: ["src/routes/order/order.routes.ts"],
    focus:
      "What a customer can retrieve of their own fiscal record (M40 T40.2e, T40.3a). The scenario class is IMMUTABILITY OVER TIME: the endpoint returns what was ISSUED, not what today's code would compute, and a credit note appears beside the invoice it corrects.",
    extraAcs: [
      "Another customer's order is a 404, asserted with a second customer's id.",
      "Changing the legal entity, the tax rates, the customer's address and the product titles leaves every stored document unmoved.",
      "A credit note names the invoice it reverses by NUMBER, so a customer can see which document was corrected.",
      "An order with no stored document still answers — that is the backfill's insufficiency list and any instance that has not backfilled — rather than 500ing.",
      "The seller's registration numbers are NOT in the customer's copy: they are the instance's own detail and serve no purpose the customer has.",
    ],
  },
  {
    id: "T30.110",
    title: "The export engine: what may be taken, and by whom",
    lane: "L7",
    // Phase 3, appended. The id is ASSIGNED by the coordinator (M42's block
    // starts at T30.110) rather than counted forward from the highest on main:
    // three lanes are in flight this round and each would otherwise count to
    // the same number, which is how round 1 collided three times.
    phase: 3,
    effort: "M",
    areas: ["admin-exports"],
    routes: ["src/routes/admin/exports.routes.ts"],
    focus:
      "The generic export surface (M42 T42.1c\u2013T42.1e): the catalogue of what this operator may take, requesting one, polling it, stopping it, and collecting the file. The scenario class is DISCLOSURE \u2014 an export is the largest thing this system can hand out in one action \u2014 and every interesting case is a SILENT failure: a file with more rows than the requester could have listed, a file with fewer columns than they asked for, and a link that works for the wrong person.",
    extraAcs: [
      "The exported rows are exactly the rows the requester could have LISTED, asserted BY ROW COUNT for record-level and organisation scope \u2014 not by content sampling, because an over-broad export looks entirely correct until somebody counts it.",
      "The scope comes from the LIST permission rather than the export one: an operator holding `users.list:own` and a broader `users.export` gets their own rows, not everybody's.",
      "Naming a column that identifies a person without the second capability is REFUSED, never silently dropped \u2014 an operator who believes they exported addresses and did not will act on incomplete data.",
      "Omitting `columns` is not a request for the personal ones: the default yields what the caller may take, so the ordinary export still works for the majority who hold only the base permission.",
      "Taking a personal column requires a stated reason and records it in its own audit entry; supplying a reason where none is required is refused rather than stored and ignored.",
      "The download link is bound to the REQUESTER: the same link presented by another operator is refused, which is the whole difference between a signed link and a long one.",
      "The token is stored HASHED, so a leaked row \u2014 a database backup, or an export of the transfer table itself \u2014 cannot fetch anybody's file.",
      "An expired link says the file EXPIRED rather than that it never existed, while every other refusal \u2014 wrong operator, failed job, token that never was \u2014 is byte-identical, because telling those apart is how a token space gets probed.",
      "A failed or cancelled export leaves NOTHING downloadable: no object is written until the file is complete, so there is no partial file for a token check to serve.",
      "Cancelling stops the job within one batch and answers 200 with `cancelled: false` for a job that had already finished \u2014 an idempotent retry is not an error.",
      "Progress is bounded in frequency, asserted by counting writes over a large job rather than by watching the number move: per-row progress turns an export into a write storm against its own row.",
      "The audit carries the row count and the personal-column flag and NO exported values, asserted against an export of a recognisably unique value.",
      "M56 T56.5 (#379) \u2014 the quota read answers the CALLER's own figure with no extra permission, and another operator's only for a caller holding `supervision.list`; naming somebody else without it is a 403, never a quiet substitution of the caller's own number.",
      "The quota figure is CUMULATIVE across the period's completed exports, so ten exports of 1,100 rows cross a 10,000 threshold and one of 900 does not — the per-export reading is the one an extraction walks around.",
      "Only READY jobs count: a cancelled or failed export disclosed nothing, and a run that produced no file must not push anybody over a threshold.",
      "The window is ROLLING back from now rather than a calendar month, asserted at the boundary \u2014 a calendar reset is a date somebody can wait for.",
      "Crossing the threshold does NOT refuse the export: the job still reaches READY, the file is still written and the operator still collects it. This is the owner's ruling and it is the assertion a later 'improvement' would break.",
      "The organisation reach still applies under the supervision gate: a supervisor with an own-org grant asking about an operator in another company gets zero, which is the same answer as an id that does not exist.",
    ],
  },
  // ---------------------------------------------------------------------------
  // M42 import half — block T30.111–114, pre-assigned to this lane by the
  // coordinator. Not counted forward from the highest id on main: three lanes
  // are in flight and each would otherwise arrive at the same number.
  // ---------------------------------------------------------------------------
  {
    id: "T30.111",
    // ONE bundle for the whole import route file, not one per task. A second
    // bundle over `imports.routes.ts` would give two work units a claim on the
    // same file, which is the mistake T30.125 names about `/admin/reports`.
    title: "The import surface: what a file will do, and what it did",
    lane: "L7",
    phase: 3,
    effort: "S",
    areas: ["admin-imports"],
    routes: ["src/routes/admin/imports.routes.ts"],
    focus:
      "The generic import surface (M42 T42.2b\u2013T42.2f), beginning with the touched-record " +
      "ledger: which records one import created or changed, and " +
      "which line of the operator's file caused each. The scenario class is AFTER THE FACT \u2014 " +
      "every other import surface is asked before or during, and this one is asked when something " +
      "already looks wrong. Its failures are quiet by nature: a ledger that over-reports makes a " +
      "clean import look destructive, and one that under-reports makes a destructive one look clean.",
    extraAcs: [
      "A row the import SKIPPED \u2014 matched a record already holding the same values \u2014 is absent from the ledger, because recording it would record an intent to change rather than a change; asserted by re-uploading an unmodified file and expecting an empty ledger rather than a full one.",
      "Create and update are distinguished, because reversal differs: undoing a create deletes a row, and undoing an update needs values only the change history holds.",
      "The ledger of somebody else\u2019s job is a 404 on the JOB, not an empty page \u2014 an empty page tells the caller the id was real.",
      "Pagination is keyset and the cursor is opaque: an offset page over the twenty thousand rows a large import produces is the first thing that stops being answerable, and a `total` here would be a count(*) over that table on every page.",
      "The ledger survives the seven-day purge of the row errors beside it, because it holds a model name and a record id rather than any line of the uploaded file \u2014 asserted, so the two retention classes cannot be quietly unified later.",
      "The upload is bounded by the `import_file` policy BEFORE anything parses it, and a rejection writes no object anywhere \u2014 asserted by counting stored objects after each refusal, not by reading the error.",
      "A decompression bomb is refused WITHOUT being expanded, proven by making the ratio limit the only thing that changes between a refusal and a successful read of the same archive.",
      "The upload endpoint is rate-limited per operator: it is the one route that takes a file from a human and writes production data, and an unbounded one is a parser fed malformed archives in a loop.",
      "A preview token confirms exactly ONE apply: presenting it twice is refused, so a retry cannot re-run a file against data the preview no longer describes.",
      "Omitting `mode` on apply gives all-or-nothing rather than the faster option \u2014 the safer of the two is what an operator who did not think about it gets.",
      "The template (M57 T57.2) is GENERATED from the importer definition, so the case that matters is a template an importer PARSES \u2014 no extra column, no missing one \u2014 rather than two header arrays agreeing; and an importer the caller may not run is a 404 identical to an unknown key, because the catalogue answers by omission and a 403 beside that absence would confirm what was kept from them.",
    ],
  },
  // ---------------------------------------------------------------------------
  // M44 — content engagement & statistics (block T30.115–119)
  // ---------------------------------------------------------------------------
  {
    id: "T30.115",
    title: "Public content engagement: reacting to an entry",
    lane: "L1",
    phase: 3,
    effort: "S",
    areas: ["content"],
    // Deliberately under the five-endpoint floor. It is here rather than folded
    // into T30.10 because its class is different in kind: T30.10 asks what the
    // storefront RENDERS, and this asks what a signed-in visitor may DO — a
    // configured surface, an abuse budget and a body that varies by caller.
    include: ["/content/{typeKey}/{slug}/react", "/content/{typeKey}/filters"],
    routes: ["src/routes/content/content.routes.ts"],
    focus:
      "What a signed-in visitor may DO to a content list, and what the list will TELL an anonymous one about itself (M44 T44.2b, T44.6d). The scenario class is CONFIGURED SURFACE + AUDIENCE: whether the endpoint exists at all is a per-content-type decision, whether a negative value exists is a second one, every action needs an account (D44.4) — and the discovery document must not name a filter it would refuse.",
    extraAcs: [
      "A content type with reactions disabled answers 404 rather than 403 — a 403 would confirm the surface exists, which is a configuration a caller has no business enumerating.",
      "A negative value against a type that does not offer one is refused with its own key and writes NOTHING — asserted by reading the table back, because a silent clamp to zero would look identical from the status code.",
      "An anonymous caller is 401 whatever the body, including a missing one (D44.4: engagement is an action of an account).",
      "Reacting twice replaces rather than duplicates, and the aggregate on the entry agrees with the rows it summarises after concurrent writes — the cached-counter race is the defect this milestone exists to not repeat.",
      "A signed-in read of the same entry carries `engagement.reactions.mine` and `Cache-Control: private`; an anonymous one carries `mine: null` and `public, max-age=60`. Serving one visitor's own reaction to the next is the failure the header prevents.",
      "Exceeding the configured per-account rate limit is a 429, and the limit comes from the setting rather than a constant — asserted by changing it.",
      "`GET /content/{typeKey}/filters` lists ONLY public filters — asserted per admin-only filter by name, since a single spot-check would pass while one leaked — and its shape is M35 T35.3's metadata envelope so a client reads one shape for fields and for filters.",
      "A surface a public caller may not ask about is refused rather than answered with an empty list, which would still confirm the surface exists.",
      "A filter registered as public appears in discovery with no route change, which is what makes the registry worth having.",
    ],
  },
  {
    id: "T30.116",
    title: "Editorial structure: pinning a piece, placing it in a tree, and restoring it",
    lane: "L5",
    phase: 3,
    effort: "S",
    areas: ["admin-content"],
    // Two endpoints, under the floor, and separate from T30.31 for the reason
    // recorded there: pinning is ORDERING rather than publication state, and it
    // is the only entry write that applies to every locale of a piece at once.
    include: [
      "/admin/entries/{id}/pin",
      "/admin/entries/{id}/parent",
      "/admin/entries/filters",
      "/admin/entries/{id}/restore",
    ],
    routes: ["src/routes/admin/content-entries.routes.ts"],
    focus:
      "Pinning, unpinning and placing an entry in its type's tree (M44 T44.4a, T44.5a), and putting a deleted one back (#1103). The scenario class is WRITES THAT REACH BEYOND THE ROW THEY NAME: a pin applies to every locale of a piece, a move applies to a whole subtree, a restore takes names and a place in the tree back from whatever holds them now — and every response says what went with it.",
    extraAcs: [
      "Pinning an article that exists in three locales pins all three — asserted by reading the sisters back, and the response's `affected` says three.",
      "The response and the change history both name the actor, the time and the pin's own order, which is separate from `sortOrder` and does not disturb it.",
      "An expiry in the past is refused, and one beyond the documented cap is refused naming the cap — a pin nobody meant to set for a century.",
      "A content type with pinning disabled refuses the endpoint, so an instance that does not want editorial ordering does not quietly have it.",
      "An operator without `content.*.publish` is 403 on both endpoints.",
      "After the schedule sweep runs past a pin's expiry the entry returns to ordinary ordering, and running the sweep again changes nothing.",
      "A parent that would close a loop is refused at ANY chain length, not only at two nodes — the length that passes a naive implementation.",
      "A parent in another content type or another language is refused, and so is one that would take the tree past the type's depth cap, which names the cap.",
      "Moving a hub moves its whole subtree: every descendant's path is right afterwards, the response says how many rows moved, and it is ONE statement rather than one per node.",
      "Where the type composes URLs, moving a parent writes redirects for every descendant whose URL changed — through M47's machinery (D47.3), so chains collapse and no rule shadows the new path.",
      "A type without a hierarchy refuses a parent outright, so a flat type cannot acquire a tree by accident.",
      "`GET /admin/entries/filters` lists BOTH public and admin-only filters, each marked, so the panel renders the distinction rather than inferring it — and using an admin-only one on the public list is REFUSED with its own key rather than ignored.",
      "Restoring a deleted entry whose slug was taken meanwhile brings it back under `<slug>-2` as a DRAFT, and the answer names the name it came back under; a live entry is a 409 and another organisation's is a 404 (#1103).",
    ],
  },
  // -------------------------------------------------------------------------
  // M48 — memberships and gated content. Ids from the T30.120 block, which is
  // pre-assigned to this milestone's lane rather than counted forward from the
  // last id: three milestones write this file in parallel, and counting forward
  // is how two of them pick the same number.
  // -------------------------------------------------------------------------
  {
    id: "T30.120",
    title: "Membership plans — what is sold, and what it unlocks",
    lane: "L6",
    phase: 3,
    effort: "M",
    areas: ["admin-membership-plans", "membership"],
    // The public shelf joins the plan bundle rather than the customer's own
    // account one (#1043): what is FOR SALE and what a customer HOLDS are two
    // different questions, and the invite-only distinction this bundle exists
    // to police is only observable with both halves of it in one place.
    routes: [
      "src/routes/admin/membership-plans.routes.ts",
      "src/routes/membership/public-plans.routes.ts",
    ],
    focus:
      "The plan catalogue (M48 T48.1a). The scenario class is DECLARATION INTEGRITY: a plan is a promise about access and about money, and every way of writing one that would make the promise unkeepable is refused at the edge, in the service and in the database. The three volume models are the axis — each is asserted with the columns it FORBIDS as well as the ones it requires, because inferring the mode from nullability is the shortcut that passes a happy-path test and fails every later query.",
    extraAcs: [
      "Each of TIME, QUOTA and BOTH is expressible, and a plan carrying columns its mode forbids is refused — a quota on a TIME plan is a 422 naming the field, not a silently dropped column.",
      "The same contradiction is refused by the DATABASE when written around the service, because a seed, an import and a fixture do not come through this route.",
      "An allowance is a whole number in a declared unit: a fractional amount and an amount with no unit are both refused.",
      "A plan naming an entitlement no read path checks is refused, and the response NAMES the offending key rather than saying the set is invalid.",
      "There is no price, currency or discount column on a plan — asserted over the table's columns, so it keeps holding when somebody later adds one “just for display”.",
      "An invite-only plan is absent from the public list and present for an operator; an inactive one is absent from both.",
      "The public shelf (`GET /membership/plans`, #1043) serves the SHOPPER's projection and not the operator's: the shop's entitlement keys, its customer-group id and its category ids are absent from the body. The narrowing is asserted where it happens — on the rows the query handed back — because an assertion on the response alone passes a post-filter, which is a different system: an unlisted plan's name in this process is a name a log can leak.",
      "A category with plans on it cannot be deleted — the one-active-membership-per-category rule is checked against it.",
      "A plan pointing at another organisation's category is a 404, never a 403 that would confirm the category exists.",
    ],
  },
  {
    id: "T30.121",
    title: "The customer's own membership — state, renewal and the stored card",
    // L2, the customer-facing lane: these hang off `/me`, and the account
    // surface is already that lane's route territory.
    lane: "L2",
    phase: 3,
    effort: "M",
    areas: ["profile"],
    // Both prefixes: the membership itself and the cards that renew it are one
    // customer's view of one arrangement, and splitting them would put "what
    // will you charge me" and "with what" behind different bundles.
    include: ["/me/memberships", "/me/payment-cards"],
    routes: ["src/routes/account/me-memberships.routes.ts"],
    focus:
      "What a member can see and control of their own membership (M48 T48.1b AC4, T48.4c). The scenario class is OWNERSHIP ON A MONEY SURFACE: every endpoint here is addressed by a subscription id, and every one of them must refuse another customer's id identically to one that does not exist. Automatic billing a customer cannot see or stop is what generates chargebacks, so the read side is as load-bearing as the write side.",
    extraAcs: [
      "Another customer's subscription id is a 404 on EVERY endpoint here, asserted per endpoint rather than once — ownership on a money surface is not a thing to assume from one example.",
      "A 404 for another customer's subscription is byte-identical to the 404 for an id that does not exist, or the endpoint is an enumeration oracle.",
      "Being in grace is visible and distinct from being fully active, with the date grace ends — a member must never be unable to tell which state they are in.",
      "Turning auto-renewal off is NOT a cancellation: the membership runs to its paid end date and simply does not renew.",
      "Turning auto-renewal off and on again before the end date produces neither a duplicate charge nor a lost period.",
      "The stored card is described only as the provider describes it — brand and last four as returned, never assembled here — and no card number, expiry or security code appears in any response.",
      "Replacing the mandate revokes the old provider-side token rather than merely forgetting it locally.",
    ],
  },
  // -------------------------------------------------------------------------
  // M43's deferred tail — scheduled report delivery. The id comes from the
  // T30.125 block, pre-assigned to this lane by the coordinator rather than
  // counted forward from the last id on main: several lanes write this file in
  // parallel and counting forward is how two of them pick the same number.
  //
  // T43.3d's `POST /admin/reports/{key}/export` is deliberately NOT here. It
  // falls under T30.45, which already claims `/admin/reports` — a second bundle
  // for one endpoint on a route file another bundle owns would give two lanes a
  // claim on the same file.
  // -------------------------------------------------------------------------
  {
    id: "T30.125",
    title: "Scheduled report delivery — a standing disclosure with a clock on it",
    lane: "L7",
    phase: 3,
    effort: "M",
    areas: ["admin-report-schedules"],
    routes: ["src/routes/admin/report-schedules.routes.ts"],
    focus:
      "Binding a report to a cadence and an audience (M43 T43.3c). The scenario class is " +
      "STANDING AUTHORITY: every other admin surface answers \u201cmay this operator do this " +
      "now\u201d, and this one answers \u201cmay this still be happening in six months\u201d. " +
      "The interesting cases are all about time passing \u2014 a creator demoted, a recipient " +
      "moved, a report retired \u2014 and every one of them fails SILENTLY, by continuing to " +
      "deliver a correctly-shaped file to somebody who should no longer receive it.",
    extraAcs: [
      "A schedule stores NOTHING about what its creator was allowed to do \u2014 asserted over the table\u2019s columns, because a snapshotted grant is the defect this surface exists to avoid and it would look like a harmless denormalisation.",
      "A creator whose report permission is removed after creation has the schedule DISABLED on its next firing, with the reason on the row and a notice sent \u2014 it does not silently keep delivering, and it does not silently stop either.",
      "A recipient whose own access narrows receives nothing rather than an aggregate they could not have run themselves, and the firing records them as refused rather than reporting success.",
      "A recipient is an ACCOUNT: there is no address field anywhere on this surface, asserted by attempting one, and an account that cannot run the report is refused as a recipient.",
      "A firing that reaches nobody is a row with its reason and an ops notice, and the schedule keeps its cadence \u2014 a failed run must not quietly become a stopped schedule.",
      "Two sweeps over the same due schedule produce ONE firing, asserted by running the sweep twice, because the claim is an insert against a unique key rather than a check-then-write.",
      "Creating a schedule that delivers exactly what an existing one delivers, to exactly the same people, is refused NAMING that schedule \u2014 the same audience in a different order is the same audience.",
      "The delivery LINKS an M42 export and embeds no figures, and the link works only for the recipient it was addressed to.",
      "The send time is minutes past midnight in the reporting timezone, not UTC \u2014 asserted by changing `reports_timezone` and reading the next firing, since an hour\u2019s drift is exactly what nobody attributes to the right cause.",
      "A schedule for a report the caller may not run is a 404 on every endpoint here, byte-identical to the 404 for an id that does not exist.",
    ],
  },
  {
    id: "T30.130",
    title: "Closing an order, and reopening one",
    lane: "L6",
    phase: 3,
    effort: "M",
    areas: ["admin-orders"],
    include: [
      "/admin/orders/{id}/close",
      "/admin/orders/{id}/reopen",
      "/admin/orders/{id}/reopens",
    ],
    routes: ["src/routes/admin/orders.routes.ts"],
    focus:
      "The accounting boundary (M50 T50.5a, #278). Its own bundle rather than more cases on " +
      "T30.50, on the precedent that bundle already sets four times over: that one is an order " +
      "MOVING, this one is an order being declared finished with the period it belongs to. The " +
      "scenario class is a boundary that is deliberately porous in one direction \u2014 shut to " +
      "editing, open to money \u2014 and the expensive mistake is to test only the shut half " +
      "and read a passing suite as proof the boundary is right.",
    extraAcs: [
      "A closed order refuses every ordinary mutation \u2014 add a line, remove a line, change the address \u2014 with an error NAMING the closure rather than a generic conflict, and each path is exercised separately because the claim is that every route reaches the same chokepoint.",
      "A closed order still accepts a refund and a credit note, asserted through the refund service and through the claim path, because closing is an editing boundary and not a money one and one path passing does not prove the other.",
      "Reopening requires `orders.reopen.create`: an operator holding `orders:manage` and nothing else is refused at the route gate, and an operator holding the reopen grant succeeds \u2014 both halves, since a permission nobody can hold is indistinguishable from one that works.",
      "A reopen with a blank or whitespace-only reason is a 422 naming the field, and no history row is written.",
      "An order closed, reopened, closed and reopened again has TWO history rows, asserted over that order\u2019s own rows rather than a global count, and the earlier row is unchanged \u2014 the history is append-only.",
      "A non-terminal order cannot be closed and the refusal names its state; a cancelled or refunded one can, since a finished order is finished whatever finished it.",
      "A closed order\u2019s figures do not move: seeding a closed order, attempting a mutation and re-running the report produces byte-identical output.",
    ],
  },
  {
    id: "T30.131",
    title: "Recording who received the goods",
    lane: "L6",
    phase: 3,
    effort: "S",
    areas: ["admin-orders"],
    include: ["/admin/orders/{id}/handover"],
    routes: ["src/routes/admin/orders.routes.ts"],
    focus:
      "The chain of custody for a sale handed over by hand (M50 T50.7, #280). One endpoint, and " +
      "its own bundle because T30.50 is at the ten-endpoint cap and because the scenario class " +
      "is not an order moving: it is a THIRD PARTY's name arriving on a record the customer can " +
      "read. Everything interesting here is a disclosure question or an attribution question, " +
      "and the expensive mistake is to test that the field round-trips and stop.",
    extraAcs: [
      "The customer's own read of a handed-over order carries `handedOverAt` and NOT `handedOverTo`, asserted on the response body in both directions — the presence of one and the absence of the other — because a projection that drops both would pass a one-sided test.",
      "The recording operator comes from the session: a body naming a different `handedOverByUserId` is rejected by the schema rather than honoured, since an attribution the caller chooses is not an attribution.",
      "Recording a handover twice AMENDS it and leaves both readings in the order's change history, asserted over that order's own change records rather than a global count.",
      "A backdate beyond the shop's window is refused NAMING `handedOverAt`, and the window is the desk's existing `order_backdate_max_days` — asserted by changing that one setting and watching this endpoint's answer move.",
      "A future handover is refused outright rather than bounded, on the same reasoning `effectiveAt` uses: it is not a correction of when something happened.",
      "A draft order refuses the handover, since an order that has not been placed cannot have been given to anybody.",
      "The audit entry records that a handover was set and by whom, and does NOT copy the recipient's name into it — asserted over the entry's metadata, because the audit log is readable by more operators than hold the order's personal-data capability.",
      "The recipient's name reaches a person's own data export and is erased with the order's other personal columns, and it never reaches an external provider's payload.",
    ],
  },
  {
    id: "T30.132",
    title: "The customer's order tracker",
    // L2, not L6, for T30.92's reason: `order.routes.ts` is claimed by T30.21
    // in that lane, and two lanes sharing a route file cannot run at once.
    lane: "L2",
    phase: 3,
    effort: "S",
    areas: ["orders"],
    include: ["/me/orders/{id}/tracker"],
    routes: ["src/routes/order/order.routes.ts"],
    focus:
      "What the shop tells a customer about their own order (M50 T50.8, #229). One endpoint, " +
      "and its scenario class is almost entirely ABSENCE: the tracker is an allow-listed " +
      "projection of the timeline an operator reads, so the interesting cases are the entries " +
      "that must not appear and the words that must not travel. A suite that checks the happy " +
      "path renders would pass against a projection that leaks every internal note.",
    extraAcs: [
      "An event kind that has never existed — registered by the test itself — does not surface. This is the test that can tell an allow-list from a denylist, and a denylist passes every other case here.",
      "An operator's free-text `OrderEvent.message` never reaches the response, asserted over the raw body: the projection renders from the catalogue key and there is no field on the shape that could carry it.",
      "An internal note recorded on the order's timeline (`note.recorded`) is absent while the fulfilment nodes beside it are present — the two are the same table, so a filter that fired on the source rather than the kind would pass one and fail the other.",
      "A caller who does not own the order gets a 404 byte-identical to the 404 for an id that never existed, and the guest lookup answers a mismatched email the same way — no enumeration oracle either side.",
      "An order carrying two returns labels each entry with its own claim number, since \u201cReturn received\u201d twice with nothing to tell them apart is worse than not showing it.",
      "An order with nothing but its creation event renders as a one-entry tracker rather than erroring or returning an empty envelope.",
      "The customer's order read no longer carries `events` and the operator's still does, asserted on both bodies in one test — the pair is what proves the removal was a filter and not a deletion.",
      "Entries are oldest-first and the label is in the caller's locale, asserted in both catalogues, because a tracker read newest-first tells the story backwards.",
    ],
  },
  // -------------------------------------------------------------------------
  // M51's block is T30.135-139, assigned by the coordinator. The round's first
  // allocation put this lane on 130-134 and was corrected before anything was
  // written: 120/121 were M48's, 122-124 permanently skipped and 125 M43's, so
  // the whole round shifted up. The id comes from the block rather than from
  // counting forward past the highest id on main, which is how two lanes in
  // parallel pick the same number.
  // -------------------------------------------------------------------------
  {
    id: "T30.135",
    title: "A person's own notification preferences",
    lane: "L2",
    phase: 3,
    effort: "M",
    areas: ["profile"],
    include: ["/me/notification-preferences"],
    routes: ["src/routes/account/notification-preferences.routes.ts"],
    focus:
      "What a recipient has decided reaches them, per notification group and per channel kind " +
      "(M51 T51.2b, #341). The scenario class is A CLOSED VOCABULARY OVER SOMEBODY'S OWN ROWS: " +
      "the group keys and channel kinds come from code registries, not from the request, and the " +
      "surface must refuse an unknown one rather than storing it. The security edge is narrow and " +
      "sharp \u2014 a preference that suppresses a security alert is the failure this whole " +
      "surface is shaped to prevent, so the refusal of a mandatory group is the load-bearing test " +
      "and it must refuse rather than accept-and-ignore.",
    extraAcs: [
      "There is NO route parameter naming a person on either endpoint, asserted by the absence: every read and write is scoped by the authenticated session, so there is no ownership check to forget.",
      "Switching off a MANDATORY group is refused with the offending group and channel named, never accepted and silently ignored \u2014 a person who believes they switched off a security alert is worse off than one who was told they could not.",
      "A group classified as marketing reads as OFF for somebody who has never answered, and a PATCH that does not name it does not switch it on \u2014 asserted over the stored rows, not only the response.",
      "A person with no stored rows gets every group at its declared default and no row is created by READING, so the absence of a preference is never mistaken for the absence of a notification.",
      "An unknown group key, an unknown channel kind and an unknown cadence are each refused NAMING the offending entry by its index, because a 422 saying \u201cinvalid\u201d leaves a client guessing which of eighteen switches it got wrong.",
      "A channel a group's events never route to is absent from that group rather than present-and-inert, and writing to it is refused \u2014 a switch that stores a value nothing reads is the settings-table failure one level down.",
      "A cadence other than realtime is refused for a group that is never digested, rather than stored and ignored.",
      "The operator-audience groups do not appear on this surface at all: an ops notice goes to a recipient list an organisation names (#153), not to a person who may leave it.",
      "Labels and descriptions come back resolved in the caller's negotiated locale, and a group's `mandatoryReason` is present exactly when `mandatory` is true.",
      "A guest is 401 on both endpoints.",
    ],
  },
  {
    id: "T30.136",
    title: "Open and click tracking \u2014 two public endpoints that must never answer a question",
    lane: "L2",
    phase: 3,
    effort: "S",
    areas: ["notifications"],
    include: ["/notifications/track"],
    routes: ["src/routes/notifications/tracking.routes.ts"],
    focus:
      "The pixel and the click redirector (M51 T51.4c, #342, D51.3). The scenario class is AN " +
      "ORACLE THAT MUST NOT EXIST: both endpoints are public, unauthenticated and fetched by " +
      "software nobody controls, and the only thing an attacker wants from either is confirmation " +
      "that a particular message reached a particular person. Every interesting case is therefore " +
      "about SAMENESS \u2014 a forged token must produce the same bytes as a real one \u2014 " +
      "rather than about correctness of the happy path. The second class is OPEN REDIRECT: a " +
      "redirector is a redirector, and the defence here is that there is nowhere to put a target.",
    extraAcs: [
      "A forged, malformed or unknown token returns the SAME response as a valid one \u2014 status, headers and body \u2014 asserted as a comparison between two responses rather than as two expectations that happen to agree, so a later change adding a reason to one of them fails here.",
      "The click redirector resolves ONLY to a destination stored on the delivery when the message was sent: a target supplied as a query parameter, a fragment or an extra path segment reaches nothing, asserted per shape.",
      "A token names a delivery and a link INDEX and never a URL or a person, and the index is parsed as decimal digits only \u2014 \u201c1e3\u201d, \u201c 1\u201d and \u201c0x1\u201d index nothing.",
      "An open is recorded ONCE per delivery however many times the pixel is fetched, enforced by a unique constraint rather than a prior read, because a pixel is fetched concurrently by every proxy in the chain.",
      "A recipient excluded from tracking receives a body with NO pixel and UNREWRITTEN links, asserted over the rendered bytes rather than over a flag.",
      "A tracking event is personal data: it appears in that person's own export and is deleted on erasure, with a retention window shorter than the message it describes.",
      "Both endpoints carry the public-unauthenticated rate-limit tier, and neither returns JSON \u2014 one is an image and one is a 302, so the response envelope and the pagination contract do not apply to either.",
    ],
  },
  // ---------------------------------------------------------------------------
  // M57 — import/export follow-ups. Block T30.155–T30.159, pre-assigned to
  // this lane by the coordinator at dispatch rather than counted forward from
  // the highest id on main: five lanes are in flight this round and each would
  // otherwise arrive at the same number.
  // ---------------------------------------------------------------------------
  {
    id: "T30.155",
    title: "Saved export column sets: a private record that confers nothing",
    lane: "L7",
    phase: 3,
    effort: "S",
    areas: ["admin-export-presets"],
    routes: ["src/routes/admin/export-presets.routes.ts"],
    focus:
      "Five CRUD routes over a preset an operator saves for one exporter (M57 T57.7, #376). The scenario class is A PRIVATE RECORD THAT MUST CONFER NOTHING, and it has two halves that fail in opposite directions. The first is ORDINARY OWNERSHIP: no route names an owner, so the interesting cases are about somebody else's id — and the answer must be a 404 that cannot be told apart from an id which never existed, because the content being protected is a list of which columns another operator finds interesting. The second is the one worth the bundle: a preset is a SHORTHAND, never a permission (D57.7), so the test that matters is not on this surface at all — it is that citing a preset naming a personal column is refused for an operator without the capability, exactly as naming that column by hand would be.",
    extraAcs: [
      "Citing a preset that names a personal column is REFUSED for an operator who lacks the personal-column capability — asserted as producing the identical status and error code as naming that column by hand, so a preset can never become a stored bypass created once by somebody who held the capability.",
      "An operator who DOES hold the capability and cites the same preset with no `reason` is still refused: a preset is not a way to skip the reason a disclosure requires.",
      "A preset owned by another operator is 404 on read, on edit, on delete and on citation — asserted as a COMPARISON against an id that never existed, so a later change adding a reason to one of them fails here.",
      "A preset naming a column the exporter has since dropped is refused AT CITATION naming the stale column, rather than silently narrowed to the columns that still exist — an operator handed a file missing what they asked for will act on it.",
      "`presetId` and `columns` in one request is refused rather than merged or silently resolved to one of them.",
      "A preset belonging to exporter A cited on an export of exporter B is refused, and the refusal names the exporter it actually belongs to.",
      "The file carries the columns in the EXPORTER's order, not the preset's — one file order whatever the caller supplied, asserted by saving a preset whose keys are in a deliberately different order from the definition's.",
      "The recorded job holds the RESOLVED column list and never the preset id, so deleting the preset afterwards leaves the job explainable — asserted by deleting it and re-reading the job.",
      "An empty column list is refused at CREATION rather than at citation: a preset that can only ever be refused is one an operator has to discover by trying to use it.",
      "Two presets with the same name for one exporter are refused by the unique index rather than by a prior read, and the same name under a DIFFERENT exporter, or by a different owner, is accepted.",
      "A preset for an exporter this operator may not run is the same 404 as an exporter key that does not exist — the catalogue answers by omission and this surface must not confirm what it withheld.",
      "The preset is that operator's own personal data: it appears in their export bundle beside their saved views, and it goes when their account does.",
      "A guest is 401 on all five, and no endpoint is metered — it reads and writes one small private row.",
    ],
  },
  {
    id: "T30.156",
    title: "Export delivery destinations: a credential that goes in and never comes out",
    lane: "L7",
    phase: 3,
    effort: "M",
    areas: ["admin-export-destinations"],
    routes: ["src/routes/admin/export-destinations.routes.ts"],
    focus:
      "Five CRUD routes over somewhere files may be sent, outside this system (M57 T57.10, #370). The scenario class is A WRITE-ONLY SECRET ON AN SSRF SURFACE, and the two halves fail in different directions. The first is DISCLOSURE: the credential arrives, is sealed, and no endpoint returns it in any shape — so the cases worth writing are the ones that would catch a widened `select` or a spread DTO, asserted over the RESPONSE BYTES rather than over a field name. The second is EGRESS: a scheduled export runs unattended with a file of real data, so an endpoint that is plaintext, or that resolves inside the private network, is refused at write time and the refusal cannot be waived by any flag. What makes the audit cases worth the bundle is that changing a bucket silently redirects a standing disclosure and looks identical from every screen.",
    extraAcs: [
      "No response from any of the five contains the secret access key or the sealed blob — asserted by searching the SERIALISED body for the secret the test supplied, so a widened repository select or a spread DTO fails here rather than shipping.",
      "The fingerprint is derived from the ACCESS KEY ID and not from the secret: two destinations sharing an id share a fingerprint, and changing only the secret leaves it unchanged.",
      "An `http://` endpoint is refused, and there is no request shape, flag or header that accepts one — asserted as an absence, not as a default.",
      "An endpoint whose host is a literal private, loopback or link-local address is refused, including the IPv4-mapped IPv6 form and the cloud metadata address.",
      "An endpoint whose NAME resolves to a private address is refused, with the resolver injected so no case reaches the network; a name that does not resolve at all is refused too, because it cannot be delivered to either.",
      "Changing the endpoint, bucket or path prefix writes an audit entry naming BOTH the old and the new value; a credential change appears in it only as a pair of fingerprints.",
      "An operator without `export_destinations.edit` cannot create, edit or delete one, and an operator holding the permission in another organisation gets a 404 rather than a 403.",
      "Deleting a destination a schedule still points at is refused with the number of schedules named, rather than surfacing the foreign-key violation the database would raise.",
      "Both halves of a credential move together or the update is refused — a new key id with a stale secret fails at the first unattended delivery, hours later, with an authentication error nobody can attribute.",
      "Two destinations with the same label in one organisation are refused by the unique index; the same label in another organisation is accepted.",
      "A guest is 401 on all five, and no endpoint is metered — they read and write one small configuration row.",
    ],
  },
  {
    id: "T30.157",
    title: "Recurring exports: a standing instruction that discloses unattended",
    lane: "L7",
    phase: 3,
    effort: "M",
    areas: ["admin-export-schedules"],
    routes: ["src/routes/admin/export-schedules.routes.ts"],
    focus:
      "Six routes over a cron with a file of real data behind it (M57 T57.10, #370). The scenario class is AUTHORITY THAT OUTLIVES ITS HOLDER: everything the schedule delivers was resolved once, under one operator's grants, and it keeps delivering after those grants change, after that operator leaves, and after the exporter's own column set moves. So the cases worth writing are the ones about the SECOND firing rather than the first — a creator who has lost the exporter's permission, a creator who has lost the personal-column right, a preset edited after the schedule cited it. The refusal that matters is the one that is LOUD: a schedule which quietly narrows what it sends, or quietly stops, is worse than one that fails, because the operator downstream keeps acting on a file they believe is complete.",
    extraAcs: [
      "A schedule stores RESOLVED column keys and no preset reference: editing or deleting the preset it was created from changes nothing about what it delivers, asserted on a later firing rather than on the stored row alone.",
      "When the creator loses the exporter's base permission, the next firing does not run: the schedule is disabled, `disabledReason` says why, and an admin notification goes out — the schedule does not merely go quiet.",
      "When the creator loses the personal-column right while the schedule includes personal columns, the same: it is DISABLED, never silently narrowed to the impersonal subset — asserted on the absence of those columns from a delivered file, not on a flag.",
      "A schedule whose resolved columns identify people cannot be created without a stated reason, and that reason reaches both the audit entry and every `TransferJob` the schedule produces.",
      "Two schedules delivering the same file to the same destination are refused naming the first, and the same signature in another organisation is accepted.",
      "A firing is claimed by INSERTING against `(scheduleId, dueAt)`: a sweep that runs twice delivers once, proven with the second insert racing a held transaction rather than with a prior read.",
      "A destination that cannot be reached leaves the run `FAILED` with a readable reason and the schedule STILL ENABLED, retried on the next firing; several consecutive failures raise a notification.",
      "With the kill switch off nothing fires and the sweep says so — a switch whose effect is indistinguishable from `nothing was due` is one nobody can tell is on.",
      "Firing times are minutes past midnight in the REPORTING timezone, so a schedule set for two in the morning does not drift by an hour when the clocks change.",
      "A schedule naming a destination in another organisation is a 404 at creation, and a schedule for an exporter the caller may not run is a 404 on every read — the surface does not confirm what the catalogue withheld.",
      "A guest is 401 on all six, and no endpoint is metered: there is no `run now`, so nothing here triggers a file on demand.",
    ],
  },

  // -------------------------------------------------------------------------
  // M55's block is T30.140-144, assigned by the coordinator on 2026-09-02. The
  // round's blocks continue from M51's 135-139; 137-139 are already permanent
  // skips, so 140 is the next contiguous id.
  // -------------------------------------------------------------------------
  {
    id: "T30.140",
    title: "Coupon rulebooks \u2014 draft, preview, publish",
    lane: "L6",
    phase: 3,
    effort: "M",
    areas: ["admin-coupons"],
    include: ["/admin/coupon-rulebooks"],
    routes: ["src/routes/admin/coupon-rulebooks.routes.ts"],
    focus:
      "The promotion behind the codes (M55 T55.4c, #555, #687). The scenario class is A DRAFT " +
      "THAT REDEEMS NOTHING AND A PUBLISH THAT CHANGES EVERYTHING AT ONCE: editing is free and " +
      "invisible to every customer, and one act then moves what every code backed by the " +
      "rulebook is worth, including codes already in customers' hands. Every interesting case " +
      "is therefore about the BOUNDARY between the two \u2014 that a draft edit reaches no " +
      "redemption, that a publish is atomic, and that the two are different permissions. The " +
      "second class is CONCURRENCY WITH A LOSER: two publishes must not both succeed, because " +
      "the second would be publishing a draft its operator never read.",
    extraAcs: [
      "Editing a draft leaves the money on an existing cart's coupon unchanged, asserted by evaluating the same cart before and after the edit and comparing the figures \u2014 not by asserting that the draft column changed.",
      "A publish writes the version row and moves the pointer in ONE transaction: a forced failure of either leaves NEITHER, asserted over the specific rows rather than over a count.",
      "Two concurrent publishes of one rulebook produce exactly ONE version and the loser is refused NAMING the version that won, staged with an open transaction holding the number rather than with two requests that would serialise and prove nothing.",
      "A draft naming an unknown rule type SAVES and REFUSES TO PUBLISH, with the refusal naming the offending index and type \u2014 a draft is allowed to be half-written, a published version is not.",
      "The preview evaluates the DRAFT against a caller-supplied cart and writes nothing at all, asserted with a row-and-version snapshot over the coupon tables taken either side of the call.",
      "An operator holding `coupons.edit` but not `coupons.publish.create` edits the draft and is 403 on publish; the publish permission is proved HOLDABLE by building an operator who holds it and passing the gate.",
      "A rulebook in another organisation is 404 on every one of the six endpoints \u2014 the same answer a made-up id gives, so no caller learns that an id exists elsewhere.",
      "A publish appears in the audit log with the rulebook, the version NUMBER and the actor; a preview appears nowhere, because it is a read.",
    ],
  },
  // -------------------------------------------------------------------------
  // M68's block is T30.150-154, assigned by the coordinator. ONE id is used:
  // the refund-attempt desk is a single new resource with two endpoints, and
  // the queue is not a separate unit of work from the resolution — the queue
  // exists so the resolution can be reached, and testing either without the
  // other tests nothing an operator does.
  //
  // The area `admin-refund-attempts` is new and no existing bundle declares it,
  // checked against this file rather than inferred from the path: a bundle
  // claims by AREA — the endpoint's first OpenAPI tag — and `routes` below is
  // documentation that claims nothing.
  // -------------------------------------------------------------------------
  {
    id: "T30.150",
    title: "The refund-attempt desk \u2014 settling money that left with no answer",
    lane: "L2",
    phase: 3,
    effort: "M",
    areas: ["admin-refund-attempts"],
    routes: [
      "src/routes/admin/refund-attempts.routes.ts",
      "src/services/order/refund-resolution.service.ts",
    ],
    focus:
      "M68 T68.2 (#678). The scenario class is A DECISION THE SYSTEM COULD NOT TAKE: an " +
      "`ERROR` attempt means the gateway never answered, so the claim is deliberately NOT " +
      "released (D50.15) and the amount sits outside the refundable total until a person " +
      "reconciles against the provider's statement. Every interesting case is therefore about " +
      "the DIFFERENCE between what a gateway said and what a person established \u2014 " +
      "`answeredAt` against `resolvedAt` \u2014 rather than about the happy path, which is two " +
      "column writes. The second class is SEPARATION OF DUTIES: issuing a refund and settling " +
      "what became of it are different grants, and the endpoint is where that is enforced.",
    extraAcs: [
      "An `ERROR` attempt resolved as FAILED releases the claim and `Order.refundedCents` falls by exactly the attempt's amount; resolved as SUCCEEDED it does not move at all \u2014 asserted as two cases, because \u201cthe operator confirmed it\u201d reads like something that ought to change a number.",
      "A resolved row carries the actor, the timestamp and the evidence note, and `answeredAt` stays NULL \u2014 asserted together, since a human decision that reads as the gateway's own answer is the defect and not merely an omission.",
      "Resolving an attempt already SUCCEEDED or FAILED is refused by MESSAGE KEY, not merely by status: `refund_resolution.already_terminal` is what a second operator sees, and a 409 alone cannot be told from \u201cno such attempt\u201d.",
      "Two operators resolving the same attempt concurrently release the claim ONCE, raced at the service rather than through two injections \u2014 two requests serialise on the pool and pass against any implementation.",
      "The queue returns every `ERROR` and a `PENDING` only when older than `stalePendingMinutes`; with the parameter absent PENDING is EXCLUDED, asserted with a freshly claimed attempt that must not appear.",
      "\ud83d\udd12 An operator holding `orders:manage` \u2014 which issues refunds \u2014 is refused the resolution, and one holding `order_refund_resolve:manage` is allowed: the separation is asserted by BUILDING both operators, never by reading a catalogue.",
      "\ud83d\udd12 An attempt belonging to another organisation is absent from the queue and 404 on resolution, with the test asserting its own corpus first \u2014 that two organisations and two attempts really exist \u2014 because a leak test whose fixture built one organisation returns the same green forever. `OrderRefundAttempt` is scoped through its parent, so neither organisation registry examines it (#688) and this case is the only thing that does.",
      "The gateway reference an operator enters by hand is recorded as `OPERATOR`, never as `GATEWAY` (#677 AC6), and the payment's own `providerRef` and idempotency key are absent from both responses.",
    ],
  },
  // -------------------------------------------------------------------------
  // M61's block is T30.165-169, assigned by the coordinator. The area
  // `admin-translation-memory` is new — the workbench file
  // (src/routes/admin/i18n.routes.ts) stays T30.63's, which is why the memory
  // reads live in their own route file with their own tag.
  // -------------------------------------------------------------------------
  {
    id: "T30.165",
    title: "The translation memory — reading what was learned and what it saved",
    lane: "L7",
    phase: 3,
    effort: "S",
    areas: ["admin-translation-memory"],
    routes: [
      "src/routes/admin/translation-memory.routes.ts",
      "src/services/content/translation-memory.service.ts",
    ],
    focus:
      "M61 T61.1 (#451). Two reads over an asset that is written only by APPROVALS — a " +
      "person correcting a machine field — so the interesting cases are about what the " +
      "surface must NOT do: no write endpoint exists at all, the list is the operator's own " +
      "organisation with no parameter that widens it, and the savings figure comes from the " +
      "ledger's frozen MEMORY_HIT rows rather than being recomputed at today's price. The " +
      "second class is HONESTY OF THE ECONOMICS: a serve that never reached a written sister " +
      "must not appear as a saving.",
    extraAcs: [
      "The unit list is the caller's organisation only, asserted with units in TWO organisations and an operator in each — same source string, different approved target — because a leak here serves one tenant the other's phrasing.",
      "The savings response's `avoidedCostMinor` equals the SUM of the window's MEMORY_HIT ledger rows, asserted after changing the provider's price between two serves — the figure must reflect each serve's own day, not today's list.",
      "A `days` outside 1–365 and an unknown query key are 400 by schema, not clamped or ignored (#530).",
      "Neither endpoint is metered and neither can cause a provider call — the savings read works with every provider disabled and every breaker open.",
    ],
  },
  {
    id: "T30.166",
    title: "The glossary — terms that survive translation, and what changing one costs",
    lane: "L7",
    phase: 3,
    effort: "S",
    areas: ["admin-glossary"],
    routes: ["src/routes/admin/glossary.routes.ts", "src/services/content/glossary.service.ts"],
    focus:
      "M61 T61.2 (#452). Five endpoints over a tenant's brand vocabulary. The scenario classes " +
      "are two: TENANCY (a glossary is one organisation's, the same term coexists in two with " +
      "different fixed targets, and neither reads the other's — AC 6), and THE COST OF A CHANGE " +
      "(every write, delete and import advances the glossary revision, which is what makes " +
      "T61.1's memory stop serving units approved under the old vocabulary — AC 5, the " +
      "interaction the breakdown flags as the one nobody plans for). The protection mechanics " +
      "themselves — longest match, boundaries, placeholder round-trips, verification of the " +
      "returned text — are service-level and tested where they live.",
    extraAcs: [
      "Every write path advances the revision exactly once — including a 500-row import, which is ONE change somebody made, not five hundred.",
      "A delete advances the revision too, asserted separately: max(updatedAt) could never see it, which is why the counter exists.",
      "Reads are `content.*.view` and writes `content.*.edit`, asserted by building both operators — the glossary is editorial power, not platform power.",
      "A term of another organisation is 404 on PATCH and DELETE — the same answer a made-up id gives.",
      "An import above 500 rows and an unknown body key are 400 by schema (#530); a duplicate term within one import resolves last-row-wins rather than by chance.",
    ],
  },
  {
    id: "T30.167",
    title: "Bulk translation — the estimate before the spend",
    lane: "L7",
    phase: 3,
    effort: "S",
    areas: ["admin-bulk-translate"],
    routes: [
      "src/routes/admin/bulk-translate.routes.ts",
      "src/services/content/bulk-translate.service.ts",
    ],
    focus:
      "M61 T61.6 (#454). Three endpoints in a deliberate order: estimate, start, read. The " +
      "scenario class is SPEND VISIBILITY — this is the first single act in the product that can " +
      "spend real money in one click, in a system with a deliberate absence of a hard spend " +
      "ceiling. The estimate calls no provider and is unmetered; the START is metered and " +
      "freezes the figures the operator confirmed on the run row; progress derives from the " +
      "per-entry child jobs so one entry's failure never rolls back another.",
    extraAcs: [
      "The start recomputes the estimate server-side and freezes it — the stored figures are what the operator was told, not what the price later became.",
      "With every provider's breaker open the start is ONE 400, and no run row, no child job and no queue entry exists afterwards.",
      "A repeated identical request creates no second spend: fully-translated entries are skipped with the reason on the run, and an all-skipped selection refuses to start.",
      "The selection ceiling comes from the `bulk_translate_max_entries` setting at request time, not from the schema bound.",
      "A run of another organisation is 404 on read — the estimate a tenant confirmed is its own spend record.",
    ],
  },
  {
    id: "T30.168",
    title: "Translation review — the queue, the sheet, and the two verbs",
    lane: "L7",
    phase: 3,
    effort: "S",
    areas: ["admin-translation-review"],
    routes: [
      "src/routes/admin/translation-review.routes.ts",
      "src/services/content/translation-review.service.ts",
    ],
    focus:
      "M61 T61.7 (#453). Four endpoints over a DERIVED state: a DRAFT carrying machine-origin " +
      "rows IS the review queue (AC 1) — no status field exists to drift. The scenario classes " +
      "are AUTHORITY (the two verbs carry `translation_review.process`, a grant no `content.*` " +
      "wildcard reaches — the person who spends is not the person who approves, AC 6) and " +
      "CONSEQUENCE (approve derives the T61.4 verdict, teaches the memory `review`-approved " +
      "units, and releases the publish gate; reject records discarded and releases nothing).",
    extraAcs: [
      "An operator holding content:manage can request a translation and is 403 on approve — the distinct-grant assertion, both directions.",
      "Approve on an entry with no machine fields is 400, not a silent no-op — re-approving nothing is a claim.",
      "The queue and sheet never store anything; the reviewer's edit goes through the ordinary validated entry update.",
      "With `translation_review_required` off, publish needs only D45.1's named human — the setting only ever tightens.",
      "Another organisation's draft is 404 on every path — the same answer a made-up id gives.",
    ],
  },

  // --- M60, round 8 -------------------------------------------------------
  //
  // Block T30.175–T30.179, coordinator-assigned; this milestone has spent 175
  // and 176 and will report the rest as unused. Appended, never inserted: the
  // ids are contiguous and a renumber desyncs every issue already cut from a
  // later bundle.
  //
  // Lane `L5`, content back office. The letter is not decoration —
  // `bundles.ts` switches the 🔒 / 💰 / 🌍 review lenses on it, so a letter
  // invented for the round rather than for the ownership group would compile
  // and silently opt the bundle out of all three.
  {
    id: "T30.175",
    title: "Direct-to-storage uploads — the grant and the confirm",
    lane: "L5",
    phase: 3,
    effort: "M",
    areas: ["admin-media"],
    // Claimed by PATH, not by id: the confirm route lands next and would
    // otherwise need this list edited again — and an endpoint added to the
    // surface and forgotten here becomes an orphan rather than joining the
    // library's bundle by accident.
    include: ["/admin/media/uploads"],
    routes: ["src/routes/admin/media-uploads.routes.ts"],
    focus:
      "M60 T60.3/T60.4 (#202, #203). Its own bundle rather than more criteria on T30.37, because " +
      "it is a different kind of surface: the library's endpoints carry bytes through this server " +
      "and return a resource, and these mint and redeem a short-lived CAPABILITY whose file never " +
      "touches the server. The scenario classes are AUTHORITY (who may mint, for which policy, " +
      "and whose grant they may redeem) and CONSEQUENCE (a confirmed grant produces the same " +
      "`Asset` row the in-process path would have written, and an unconfirmed one leaves nothing " +
      "behind).",
    extraAcs: [
      "The conditions are enforced by STORAGE and not by us: an over-sized, under-sized, wrong-typed or key-rewritten post is refused by the provider, and a compliant one is accepted — the acceptance asserted beside the refusals, because a broken signing URL refuses everything and would pass a suite of refusals alone.",
      "The client never chooses the key: a post with a modified `key` field writes nothing at either address, asserted against the bucket rather than against the response.",
      "A caller without `media.create` is refused without learning whether the named policy exists — the same answer a made-up policy key gives.",
      "The issuance quota refuses with its own error code rather than the limiter's, and the refusal reaches the log with the actor and the organisation on it.",
      "A declared size above the policy's per-kind cap is refused BEFORE a grant is minted, with the same message key the real upload would have given.",
      "Confirm is idempotent under a concurrent double-call: one asset row, and the loser reads the winner's answer rather than writing a second.",
      "Confirming another organisation's grant is refused, and the object is untouched.",
      "The response carries no storage key and no long-lived credential; the signing key id in the presigned fields is SigV4 working and is asserted present, so nobody tightens the check into one that fails on a correct grant.",
    ],
  },
  {
    id: "T30.176",
    title: "The in-process upload endpoint — this instance standing in for a bucket",
    lane: "L5",
    phase: 3,
    effort: "S",
    areas: ["media"],
    include: ["/media/uploads/local"],
    routes: ["src/routes/media/uploads.routes.ts"],
    focus:
      "M60 T60.7 (#50). Its own bundle rather than criteria on T30.175, because the AUTHORITY " +
      "question is the opposite one: T30.175 asks who may mint a capability, and this asks what " +
      "a holder of one may do with it. There is no session here by design — the signed policy is " +
      "the credential, exactly as it is on S3 — so every scenario is about the document rather " +
      "than about the caller. The second class is EXISTENCE: on an instance running " +
      "direct-to-storage this path is not an endpoint that refuses, it is one that does not " +
      "exist, and it must answer as such.",
    extraAcs: [
      "On an instance running direct-to-storage the path answers 404 — not 400 and not 503, because either would tell an unauthenticated caller which shape this deployment runs.",
      "A post satisfying every condition is accepted and the bytes are asserted ON DISK, not from the response: a 204 says the handler returned, and only the file says the upload happened.",
      "A tampered `key` field writes nothing at either address, and a policy document edited to widen its own byte range is refused on the signature it was minted with.",
      "The refusal names the CONDITION and nothing about the bytes — the conditions came from this server and were handed to this caller, and describing the file would make an upload endpoint a file-inspection oracle for anybody holding one spent grant.",
      "The route re-implements no condition: it calls the driver's own accept function, so a rule changed in one shape cannot pass in the other.",
    ],
  },

  // -------------------------------------------------------------------------
  // M62b (Instance Readiness) — ids T30.170–T30.174, assigned to this lane by
  // the round-8 coordinator so five parallel lanes cannot pick the same number
  // by counting forward from the highest id on main.
  // -------------------------------------------------------------------------
  {
    id: "T30.170",
    title: "The first-run tour, and the progress that must survive re-authoring",
    lane: "L4",
    phase: 3,
    effort: "S",
    areas: ["profile"],
    include: ["/me/onboarding"],
    routes: [
      "src/routes/content/me-onboarding.routes.ts",
      "src/services/content/onboarding/onboarding.service.ts",
    ],
    focus:
      "M62b T62.7 (#8). Two endpoints over a tour that is CONTENT: its steps are entries of the " +
      "`tour` content type, authored and translated in the panel. The scenario class is A " +
      "CONTRACT ACROSS TIME \u2014 the tour is edited after people have walked it, and progress " +
      "is recorded against the authored step KEY rather than an entry id precisely so that " +
      "re-authoring, re-creating or translating a step does not silently reset everybody. The " +
      "second class is INSTANCE SHAPE: a step naming a feature this instance has switched off is " +
      "omitted, which is what makes the tour white-label rather than merely translated.",
    extraAcs: [
      "An instance with no tour authored answers 200 with an empty tour on both endpoints \u2014 never a 404, and never an error a first-run panel has to special-case.",
      "Completing an already-complete step succeeds and keeps the ORIGINAL completion time; the timestamp is a fact about the person, not about their last click.",
      "A step re-created under the same key keeps its progress, and a step added after somebody finished the tour is incomplete for them \u2014 asserted over the stored rows, not only the response.",
      "A step whose feature flag is off is absent from the tour AND excluded from `totalCount`, so a tour can always reach completion; a step naming an unknown feature is absent too.",
      "There is NO field naming a user on either endpoint, asserted by the absence: progress is read and written from the session, so there is no ownership check to forget.",
      "A step key no authored step carries is a 404 on complete, rather than a row nothing can ever read.",
      "A step with no translation falls back to the default locale and REPORTS that locale, so a fallback is visible rather than looking translated.",
      "A guest is 401 on both endpoints.",
    ],
  },
  {
    id: "T30.171",
    title: "The buyer's library \u2014 a list in front of a capability mint",
    lane: "L4",
    phase: 3,
    effort: "M",
    areas: ["profile"],
    include: ["/me/downloads"],
    routes: [
      "src/routes/account/me-downloads.routes.ts",
      "src/services/order/download-library.service.ts",
    ],
    focus:
      "M62b T62.8 (#1). Two endpoints of very different risk behind one prefix. The list is an " +
      "ordinary authenticated read; the link is a CAPABILITY MINT \u2014 it returns an " +
      "unforgeable token that opens a purchased file and outlives the request, which is why it " +
      "is `metered` and the list is not. The scenario classes are OWNERSHIP WITHOUT DISCLOSURE " +
      "(another buyer's entitlement id and an invented one must be the same 404) and AN " +
      "ALLOWANCE THAT SURVIVES RE-ISSUE (a new link must never reset the purchase's download " +
      "limit, or the limit is unenforceable by anyone willing to click twice).",
    extraAcs: [
      "Another buyer's entitlement id and a made-up one produce the identical 404 body \u2014 asserted against each other, not merely against 404.",
      "Minting a link kills the previous one at that instant: the old token is refused afterwards, and there is never a second live token for one purchase.",
      "The purchase's download allowance is NOT reset by a re-issue \u2014 asserted over the stored row \u2014 and a spent allowance answers 409 rather than another link.",
      "An EXPIRED link is re-mintable from the library: expiry is not a dead end, and the row stays listed with `expired: true` rather than disappearing.",
      "A refunded or cancelled order's entitlements vanish from the list and refuse a mint; a PARTIALLY refunded order's do not, and the rule is written down rather than emergent.",
      "The same file bought on two orders appears TWICE, each naming its own order and carrying its own allowance.",
      "A guest's order (no `userId`) is unreachable from any library \u2014 the entitlement is scoped to the ACCOUNT, never to the email snapshot.",
      "The mint is declared `metered` and keyed by actor, and the list beside it is not \u2014 asserted from the generated spec.",
    ],
  },
  // -------------------------------------------------------------------------
  // M52's block is T30.180-184, assigned by the coordinator. The area
  // `admin-collections` is new: a collection holds entries, terms and users at
  // once, so it belongs to no existing area's route file.
  //
  // The lane is `L5` because a lane is a SEMANTIC ownership group and this is
  // content back-office work — not a round marker. The letter is load-bearing:
  // `personaEmoji` derives 🔒/💰/🌍 from it, so a lane invented for a cohort
  // would compile and silently opt the bundle out of the lenses it most needs.
  // `L5` earns 🌍, which is right — a rail renders per locale, and T52.7 is the
  // whole reason it does.
  // -------------------------------------------------------------------------
  {
    id: "T30.180",
    title: "Curated collections — administering a rail, its members and their order",
    lane: "L5",
    phase: 3,
    effort: "M",
    areas: ["admin-collections"],
    routes: [
      "src/routes/admin/collections.routes.ts",
      "src/services/content/collection-admin.service.ts",
      "src/repositories/content/collection.repository.ts",
    ],
    focus:
      "M52 T52.3-T52.5 (#714, #715, #716). The whole admin surface over an editorial object " +
      "whose guarantees are DATABASE constraints rather than service rules. Three scenario " +
      "classes. AUTHORITY: `collections` is its own resource reached by `content:manage`, and " +
      "the positive half of every verb is asserted by BUILDING a holder \u2014 a resource " +
      "declared and expanded to by nothing answers 403 to everybody including a super-admin, " +
      "and every negative test passes (#691). TENANCY: another organisation's collection is " +
      "NOT FOUND rather than forbidden, and a member from another organisation is refused " +
      "without disclosing whether it exists \u2014 two different rules, checked on the " +
      "collection and on the member separately. ATOMICITY: a reorder is one request carrying " +
      "the whole arrangement, applied under an optimistic version claim, and a partial " +
      "arrangement is refused rather than silently dropping what it omitted.",
    extraAcs: [
      "A reorder of twenty items is achieved by ONE request and a test asserts the request count, not merely the resulting order \u2014 the failing design (N position updates) produces the right order too.",
      "Two editors reordering concurrently with the same read version: one succeeds, the other gets a conflict, and the stored order is one of the two submitted and never a blend. Genuinely concurrent \u2014 two overlapping transactions, not two sequential calls.",
      "An arrangement that omits a member, names one twice, or names a member of another collection is refused; the positions afterwards are read back and are contiguous from zero.",
      "Adding the same member twice is refused with a specific message key \u2014 never silently deduplicated and never accepted as a second row \u2014 asserted once per member type, because the constraint is three separate indexes.",
      "\ud83d\udd12 A member belonging to another organisation is refused and the refusal is INDISTINGUISHABLE from the one a made-up id gets: same status, same message. Asserted with a two-organisation fixture, which is the only way to tell the two answers apart.",
      "Removing from the middle re-contiguates the remaining positions, asserted by reading the positions back rather than by counting rows \u2014 a gap is not untidiness, it tells a public reader something was removed (T52.6).",
      "A duplicate `key` within one organisation is a 409 naming the key, and the SAME key in two organisations is accepted \u2014 both asserted, because the per-organisation uniqueness is the half a global index would break silently.",
      "`key` is not editable: a PATCH carrying one is refused by schema rather than ignored, because a surface addresses the collection by it and changing it breaks the render with nothing on the server knowing which surfaces those were.",
    ],
  },
  // -------------------------------------------------------------------------
  // The public read is its own bundle and NOT part of T30.180, because it is a
  // different actor and a different failure set: the admin surface fails by
  // letting the wrong operator write, this one fails by describing what it
  // refused to show. `L1` public-read is the lane that owns that actor.
  //
  // `personas` is set explicitly because the derivation would get this bundle
  // exactly backwards — it adds 🔒 for a GUARDED endpoint, and every
  // endpoint here is public while the entire specification is a security
  // requirement.
  // -------------------------------------------------------------------------
  {
    id: "T30.181",
    title: "Curated collections — the public read that must not describe what it hid",
    lane: "L1",
    phase: 3,
    effort: "M",
    areas: ["collections"],
    routes: [
      "src/routes/public/collections.routes.ts",
      "src/services/content/collection-read.service.ts",
      "src/repositories/content/collection-read.repository.ts",
    ],
    personas: ["🔒"],
    focus:
      "M52 T52.6 (#717). One endpoint, and every scenario is a way of asking the same forbidden " +
      "question: how many things are in this rail that you cannot see. The visibility filter is " +
      "COMPOSED from the rules that already exist — the entry read's published/not-deleted/" +
      "`sqlFor` triple, `entitlementSql`, the term/taxonomy active pair, and the profile's " +
      "`isPublic AND APPROVED` — rather than restated, and it runs INSIDE the query ahead of " +
      "`LIMIT`/`OFFSET`. The scenario classes are DISCLOSURE (the total, the rendered order and " +
      "the empty cases each answer the question in a different currency) and PAGINATION (a " +
      "filter after the page cut repeats and skips rows at every boundary).",
    extraAcs: [
      "🔒 A collection holding a published entry, an unpublished one and a published one returns exactly two, in that relative order, and reports a total of 2 rather than 3.",
      "🔒 The rendered order carries no gap where a hidden member was: the ordinal is 1-based, contiguous, and continues across pages rather than restarting — the stored `position` is never exposed.",
      "🔒 A collection whose members are ALL invisible reads as an empty collection, indistinguishable from a genuinely empty one: 200, no items, total 0 — never a 403, and never an empty page with a non-zero total.",
      "An empty collection is an empty ordered set rather than a 404; only an unknown key is a 404.",
      "🔒 With a thousand members and half hidden, INTERLEAVED rather than trailing, page 2 neither repeats nor skips a visible member. A hidden tail passes a filter-after-pagination implementation, which is why the fixture interleaves.",
      "🔒 A user member is present only when their profile is both public and approved, and is projected through the shared public actor shape — never a wider field list, and never an anonymous placeholder standing in for somebody whose `isPublic` is false.",
      "A member entry belonging to another organisation is absent from the public read even if a row for it exists, because the query restates the organisation narrowing rather than trusting the write path.",
      "The admin read of the same collection returns the hidden members and marks them, and the mark is computed with the same predicate the public read pages by — asserted against the same fixture, so the badge and the storefront cannot disagree.",
    ],
  },
  // -------------------------------------------------------------------------
  // M54's block is T30.185-189, assigned by the coordinator for round 8.
  //
  // The lane is L3 (`identity`) and NOT a new L8. The coordinator allocated the
  // block with "lane letter L8, this round's cohort marker"; `LANES` in
  // `bundles.ts` is a map of SEMANTIC ownership groups — `public-read`,
  // `identity`, `platform-back-office` — and carries no round dimension, so an
  // L8 would need a domain name that does not exist. M61 used L7 because its
  // bundles really were platform back office, not because L7 marked its round.
  // Contact numbers belong where the address book already is: L3, beside
  // T30.18, same actor and same question.
  //
  // `profile` is an EXISTING area for the same reason, and the `include` prefix
  // is what separates the two bundles inside it.
  // -------------------------------------------------------------------------
  {
    id: "T30.185",
    title: "Contact numbers — as many as a person has, and the identity column left alone",
    lane: "L3",
    phase: 3,
    effort: "S",
    areas: ["profile"],
    include: ["/me/phones"],
    routes: [
      "src/routes/account/user-phone.routes.ts",
      "src/services/account/user-phone.service.ts",
    ],
    focus:
      "M54 T54.1 (#557). The scenario class is IDENTITY vs CONTACT: `User.phone` is the " +
      "instance-unique OTP login identifier and `UserPhone.number` is contact data that MAY " +
      "repeat across accounts, and the whole risk of the task is the two being merged. Two " +
      "people sharing a household landline is the motivating case and the first test. The " +
      "second class is OWNERSHIP — every verb is scoped by `userId`, and an address may name " +
      "one of the caller's own numbers and nobody else's.",
    extraAcs: [
      "Two different users store the SAME number and both rows exist — the uniqueness is `(userId, number)` and never global.",
      "Adding a contact number leaves `users.phone` and `users.phone_verified_at` byte-identical, and the instance-wide uniqueness of the login identifier still holds.",
      'A number is stored E.164-normalised whichever punctuation was typed, and one with no country code is refused with a message naming the format rather than "invalid".',
      "The primary swap leaves exactly one row primary for THIS user and touches no other user's rows; deleting the primary promotes another rather than leaving a list with none.",
      "Deleting a contact number an address references leaves the address standing with a null reference — never a cascading delete.",
      "A person with no numbers reads an empty list, not a 404; and user A gets 404, never 403, on user B's number id.",
    ],
  },
  {
    id: "T30.186",
    title: "The place tree — the only way a gazetteer ever gains a city",
    // L7 (`platform-back-office`), not L3: the actor is an operator
    // administering instance reference data, the same person and the same
    // question as currencies and tax zones.
    lane: "L7",
    phase: 3,
    effort: "M",
    areas: ["admin-divisions"],
    routes: [
      "src/routes/admin/divisions.routes.ts",
      "src/services/geo/division-admin.service.ts",
      "src/services/geo/division-validation.ts",
    ],
    focus:
      "M54 T54.4 (#721). The scenario class is DERIVED STATE: `path` and `depth` are computed " +
      "from the parent and appear in no request body, so the first question is what happens " +
      "when a caller sends one \u2014 and the second is whether a move rewrites the WHOLE " +
      "subtree or only the node somebody looked at. The seed stops at PROVINCE, so this surface " +
      "is the only mechanism by which the tree grows: a test that never creates a city below a " +
      "seeded province has not exercised the reason the task exists. The third class is " +
      "OVERLAPPING REFUSALS \u2014 cycle, level and depth answer one request shape with one " +
      "status code, so every assertion reads the message rather than the 400.",
    extraAcs: [
      "A body carrying `path` or `depth` is refused, and a created node's path names exactly its ancestors in order.",
      "A city is created under a province, a neighbourhood under a city, and a city DIRECTLY under a country \u2014 the three shapes the seed cannot produce.",
      "Moving a node with children rewrites every descendant's path and depth in one transaction; a partial move leaves no rows behind.",
      "The three refusals a move can hit are told apart by their messages, not by the status code they share.",
      "An operator without `settings:manage` is refused on every write AND a super-admin reaches every one \u2014 both directions, because the first half passes on its own when a resource is unreachable (#691).",
      "Search matches a per-locale name and returns each hit with its ancestor path; two same-named places under different parents come back distinguishable.",
      "Deleting a place that still contains others is refused by name, and the sibling reorder touches only that set.",
    ],
  },
  // ---------------------------------------------------------------------------
  // M59 (reporting depth) — coordinator-assigned block T30.190–T30.194.
  //
  // These endpoints claim their rows by `ids` rather than by an `include` rule.
  // They sit under `/admin/reports`, which T30.45 already claims by prefix, and
  // a second rule-claim on one endpoint is a duplicate conflict rather than a
  // more specific match — only an explicit `ids` claim overrides an area rule.
  // Moving them here also puts T30.45 back under the ten-endpoint cap, which
  // the four of them had pushed it over.
  // ---------------------------------------------------------------------------
  {
    id: "T30.190",
    title: "Report drill-through & period annotations",
    // L6 — commerce back office, which is where these belong on subject and on
    // ownership alike. `reports.routes.ts` is already claimed by T30.45 in that
    // lane, and two lanes sharing a route file cannot run concurrently, so the
    // bundle follows the file rather than the milestone (T30.88, T30.92). The
    // letter is a semantic ownership group and never a round marker; taking L6
    // is also what gives these bundles the 💰 lens, which reports about revenue,
    // returns and memberships need more than most.
    lane: "L6",
    phase: 3,
    effort: "M",
    // No AREA claim, deliberately: `admin-reports` belongs to T30.45, and a
    // second rule-claim over it would make every report endpoint a duplicate
    // rather than a more specific match. The four rows below are claimed by ID,
    // which is the only thing that overrides an area rule.
    areas: [],
    ids: [
      "GET /admin/reports/{key}/drill-through",
      "POST /admin/reports/{key}/annotations",
      "PATCH /admin/reports/annotations/{id}",
      "DELETE /admin/reports/annotations/{id}",
    ],
    routes: [
      "src/routes/admin/reports.routes.ts",
      "src/services/reports/drill-through.ts",
      "src/services/reports/annotations.ts",
    ],
    focus:
      "M59 T59.2 (#399) and T59.4 (#402). The scenario class is TRUST: a drill-through must " +
      "never contradict the number it was opened from, so it binds to the cached answer the " +
      "caller names and REFUSES — 200, `reconstructed: false`, with a reason — rather than " +
      "answering as at now. The record permission is separate from the report permission " +
      "because a report right is granted widely precisely for being an aggregate. Annotations " +
      "hang off a report period rather than a row, and are read alongside the figures without " +
      "entering the cached result.",
    extraAcs: [
      "An operator who may run the report but not read its records is 403 on the drill-through — asserted by the MESSAGE, with an actor who fails only that check.",
      "A stale or absent `at` is a refusal with `reconstructed: false` and no records, never a fresh answer under an old number.",
      "A report declaring no drill-through is 404 on the path, not 400 — absence is the default and needs no field to say so.",
      "Annotating requires the report's own permission; a period key is composed in one place and a key naming another report's period is refused.",
      "Editing or deleting another organisation's annotation is 404 — the same answer a made-up id gives.",
    ],
  },
  {
    id: "T30.195",
    title: "A field list worth naming",
    lane: "L7",
    // Phase 3, appended, for the reason T30.70 gives: the ids are contiguous
    // and phase-ordered, so inserting one anywhere else renumbers every bundle
    // after it and desyncs the issues cut from them. L7 is also where its
    // neighbours sit — T30.71 and T30.72 own the other two halves of what a
    // resource's fields ARE, and a set is read through the same registry.
    phase: 3,
    effort: "S",
    areas: ["admin-field-sets"],
    routes: ["src/routes/admin/field-sets.routes.ts"],
    focus:
      "Named field sets (M58 T58.4, #191): the same list of sub-fields — an address, a price, a " +
      "contact — declared once and applied to every group field and spec key that needs it, " +
      "instead of retyped per resource and drifting. The bundle is what a shared declaration " +
      "owes the answers already given under it: a set is applied by COPY into each owner's item " +
      "slot, so the copies must be re-applied inside one transaction or not at all, and every " +
      "refusal must land BEFORE the first write rather than half-way through the owners.",
    extraAcs: [
      "Retyping a member is refused outright, with no `force` path: the stored values stay reachable and mean something else, which nothing downstream would report.",
      "Removing a member anybody has answered is refused with the owning field and the count; forced, the values are RETAINED and unreachable, and the force is audited.",
      "A set carrying a member the `spec` surface will not accept is refused for every spec key already using it — the surface check runs against the set's real reach, not against `content` alone.",
      "Renaming a set's key re-points every content field definition and spec key in the same transaction; a failure part-way leaves no owner pointing at a key that no longer exists.",
      "A set still in use cannot be deleted, and the refusal names how many owners hold it rather than reporting a foreign-key error.",
      "A member may carry a condition and deliberately carries NO permission: a per-member read gate would have to walk into array items, which the field-permission bundle forbids.",
    ],
  },
  {
    id: "T30.200",
    title: "Support-visit review",
    lane: "L7",
    // Phase 3, appended, for the reason T30.70 and T30.195 both give: the ids
    // are contiguous and phase-ordered, so inserting one anywhere else
    // renumbers every bundle after it and desyncs the issues already cut.
    //
    // Claimed by ID rather than by the `admin-audit` AREA, which is what these
    // two endpoints would otherwise fall into — and that would push T30.64 to
    // twelve, over the cap. The area is right and the bundle is not: T30.64 is
    // "read-only observability surfaces" in general, and the subject here is
    // one specific claim about what a support session did.
    phase: 3,
    effort: "S",
    areas: [],
    ids: ["GET /admin/support-visits/", "GET /admin/support-visits/{visitId}"],
    routes: ["src/routes/admin/support-visits.routes.ts"],
    focus:
      "What support DID in one visit (M64 T64.2, #171). There is no new table behind this — a " +
      "visit is its own audit rows, grouped by an id minted with the token — so the bundle is " +
      "about the two claims the view makes and the one it must not: that a visit is the unit, " +
      "that an act outside a visit never appears, and that an empty list means NO ACTION WAS " +
      "RECORDED rather than that nothing happened.",
    extraAcs: [
      "Two visits by the same operator to the same customer five minutes apart do not merge: the boundary is the minted visit id, never a time window.",
      "🔴 A visit with no actions returns `actionCount: 0` beside a `recording` object stating that reads are not recorded — the response must never let a client conclude that nothing happened.",
      "An act taken by the same operator OUTSIDE any visit carries no visit id and is absent, and an act taken inside a DIFFERENT visit is absent too.",
      "A visit with no stop row reports `live: true` and a null `endedAt`, rather than being omitted or reported as ended.",
      "The read is bounded by the `(impersonation_visit_id, created_at)` index, and the detail's action list is paginated with real page metadata rather than truncated.",
      "Both routes require the audit grant; `supervision:read` does not open them, because that would be a second and weaker door into the audit table.",
    ],
  },
  {
    id: "T30.201",
    title: "The outbound link check",
    lane: "L7",
    // Phase 3, appended, for the reason T30.195 and T30.200 give: the ids are
    // contiguous and phase-ordered.
    //
    // Its own bundle rather than three more endpoints on T30.100, and the cap
    // is what surfaced that — T30.100 would have gone to twelve. The cap was
    // right for a reason beyond arithmetic: T30.100 is "404s coming in and the
    // redirects they become", and this is the only surface in the system that
    // makes this server connect to an address somebody outside chose. That is a
    // different scenario class, and folding it in would have buried it.
    phase: 3,
    effort: "M",
    areas: [],
    ids: [
      "POST /admin/links/checks",
      "GET /admin/links/checks",
      "GET /admin/links/checks/{id}",
      "GET /admin/links/checks/{id}/results",
    ],
    routes: ["src/routes/admin/links.routes.ts"],
    focus:
      "\uD83D\uDD12 Server-side request forgery (M65 T65.5, #503). The feature is small — check " +
      "the outbound links in entry bodies, once, on request — and the surface is not: a feature " +
      "that fetches a URL somebody else wrote will, on request, fetch the cloud metadata service. " +
      "The bundle is about the boundary rather than the report: what the check is on, when it " +
      "runs, and the two facts an operator must never see merged.",
    extraAcs: [
      "\uD83D\uDD34 The refusal is on the RESOLVED ADDRESS and never on the URL string, and it happens inside the connection's own DNS lookup — so there is no second resolution that could answer differently between the check and the socket.",
      "\uD83D\uDD34 A URL whose host is already an IP literal never reaches that lookup at all, so it is judged before the request. This is not a theoretical hole: it was the first version of this code, and `http://169.254.169.254/` walked through the whole boundary untouched.",
      "\uD83D\uDD34 A public URL that redirects into a refused range is refused ON THAT HOP. One check before the first request would follow the 302 straight into the metadata service.",
      "\uD83D\uDD34 A link refused by policy is reported as REFUSED, never as BROKEN. They are different facts: one sends an operator to fix a link that is fine, and hides that a page here points at the internal network.",
      "\uD83D\uDD12 The results hold a URL, an outcome and a status code — never the fetched content. The model has no column that could hold it, and a test asserts the whole serialised row against a body the target actually sent.",
      "Requests are sequential with a fixed delay and the worker is `concurrency: 1`: two hundred links to one domain arriving at once is indistinguishable from an attack.",
      "The report states what it covered — entry bodies only, and the instance's single storefront address — because a surface silently omitted reads as a surface with no broken links.",
      "No raw `fetch` to a variable host exists anywhere in `src/`, asserted structurally against an exemptions registry that names every existing call site with the reason its host cannot be steered.",
    ],
  },
  {
    id: "T30.202",
    title: "A visitor's saved searches",
    lane: "L7",
    // Phase 3, appended — contiguous integers, for the reason T30.201 gives.
    //
    // Its own bundle rather than joining an account bundle, and the reason is
    // the scenario class: every other /me surface is about what this person
    // HAS — their addresses, their orders, their downloads. This is the only
    // one that stores a QUESTION and answers it later, which makes its whole
    // review about a moment nothing else here has: the gap between when it was
    // saved and when it runs.
    phase: 3,
    effort: "M",
    areas: [],
    ids: [
      "GET /me/saved-searches/",
      "POST /me/saved-searches/",
      "GET /me/saved-searches/{id}/run",
      "DELETE /me/saved-searches/{id}",
    ],
    routes: ["src/routes/account/saved-searches.routes.ts"],
    focus:
      "A stored query, re-authorised at execution (M66 T66.4, #433). The scenario class is " +
      "TIME: a saved search outlives the state it was saved in, and the only interesting " +
      "question is what it does when the world has moved. Everything worth reviewing here " +
      "happens between the save and the run.",
    extraAcs: [
      "\uD83D\uDD34 No permission snapshot and no cached result set. A search saved in March returns what the viewer may see in September \u2014 asserted by unpublishing an entry BETWEEN the save and the run, because a test that saves and runs in the same second has not examined the claim at all.",
      "\uD83D\uDD34 A filter that has since been retired or made admin-only REFUSES with that filter's key. It is never dropped: dropping a clause is how a saved search silently WIDENS, and a query returning more than it did is the one failure this must not have.",
      '\uD83D\uDD12 Another visitor gets a 404, not a 403 \u2014 the narrowing is in the WHERE rather than a check afterwards, because "this exists but is not yours" is an enumeration oracle.',
      "\uD83D\uDD12 An account is required. There is no anonymous variant: a durable identifier for somebody not signed in is a tracking surface this product does not have, and a guest's saved list vanishes with their cookies.",
      "The filters are structured data validated against the filter registry, never a raw query string \u2014 a stored query string is a stored parser.",
      "A declared per-user limit, refused with the limit named. Editing an existing search at the limit still works: the ceiling is on how many are kept.",
    ],
  },
  {
    id: "T30.203",
    title: "Changing a sign-in identifier, in two phases",
    lane: "L3",
    // Phase 3, APPENDED — bundle ids are contiguous integers and the issues are
    // cut from them, so slotting this in beside T30.17 where it belongs by
    // subject would renumber every bundle after it and desync the lot. T30.70
    // made the same trade for the same reason.
    phase: 3,
    effort: "S",
    areas: ["profile"],
    // \u{1F534} Split out of T30.17 when #1086 gave the phone the same shape the
    // email already had and put that bundle at twelve endpoints, two over the
    // cap. Padding was never the choice here: these four are ONE rule seen
    // twice, and the rule is the thing under test \u2014 an identifier is held
    // PENDING until a secret sent to it comes back, and a taken one is answered
    // exactly as a free one. The rest of T30.17 is a person filling in a form.
    //
    // Two prefixes, and they claim exactly four endpoints: both methods on
    // `/me/profile/email`, and `DELETE /me/profile/phone` plus the `/confirm`
    // below it. T30.17 excludes the same two, which is the whole of the split.
    // `/me/profile/public` is under neither and stays where it was.
    include: ["/me/profile/email", "/me/profile/phone"],
    routes: [
      "src/routes/account/email-change.routes.ts",
      "src/routes/account/phone-change.routes.ts",
    ],
    focus:
      "The two endpoints that complete or abandon a change to an identifier the account signs in with. What is asserted is the same sentence twice: nothing moves until the secret sent to the new address or number comes back, and the answer is the same whether or not somebody else already holds it.",
    extraAcs: [
      "The two-phase email change (M34 T34.6b) never moves the address early: with a change pending, sign-in still works with the current one, and only following the confirmation link swaps them. A request naming an address that already has an account is answered exactly as one naming a free address.",
      "The two-phase phone change (#1086) commits `User.phone` and stamps `phoneVerifiedAt` only when the code sent by SMS to the new number is submitted \u2014 and that is the ONLY write in the tree that sets that column.",
      "`POST /me/profile/phone/confirm` answers 200 with an `outcome` of `changed`, `expired` or `unavailable`, and 422 for a code that names no pending change OR another account's \u2014 the two refusals being indistinguishable.",
      "Both DELETEs are idempotent: cancelling when nothing is pending is a 200, never a 404, because a 404 would report whether a change was in flight.",
      "Neither endpoint takes an identifier, so a two-actor scenario is the only thing that can catch a handler cancelling or confirming by pending VALUE rather than by session.",
    ],
  },
  {
    id: "T30.204",
    title: "Granting a customer a membership, and taking it back",
    lane: "L6",
    // Phase 3, APPENDED, as T30.203 was: the routes are #1279's, written after
    // the bundles were cut, and an id slotted in beside T30.120 would renumber
    // every bundle after it.
    phase: 3,
    effort: "S",
    areas: ["admin-memberships"],
    routes: ["src/routes/admin/customer-memberships.routes.ts"],
    focus:
      "The operator grant and revoke (M48 T48.1d, #1279). The scenario class is SEPARATION OF POWERS: a grant moves value with no money behind it, so the plans' own permission must not reach it, and each scenario ends at what the customer can then reach rather than at the row written.",
    extraAcs: [
      "An operator holding `settings:manage`, which edits the membership price list, is refused the grant with 403, and nothing is written.",
      "A grant is active at once, marked GRANTED with its reason and its operator, audited, and the customer's entitlements include the plan's before the response is read.",
      "A reason of only spaces is a 422 naming `reason`, for the grant and the revoke alike.",
      "A revoke is CANCELLED and kept, audited, and the entitlements stop at once.",
      "A membership named under another customer's path is a 404, and is not revoked.",
    ],
  },
  {
    id: "T30.205",
    title: "A product's units, and the thresholds that arm the stock alerts",
    lane: "L7",
    // Phase 3, APPENDED by number (#1280). Split from T30.82 by prefix: the
    // file is the inventory routes, the subject is a unit's stock policy.
    phase: 3,
    effort: "S",
    areas: ["admin-inventory"],
    include: [
      "/admin/inventory/products",
      "/admin/inventory/units",
      "/admin/inventory/items/{serial}/warranty",
    ],
    // Moving stock, and the list of what moved it (#93), are T30.220's: with the
    // count, they are what explains a figure, and here they would make eleven.
    // What each location holds of a unit (#172) is T30.233's, with the locations.
    exclude: ["/admin/inventory/units/{id}/movements", "/admin/inventory/units/{id}/locations"],
    // The confirmation of the waitlist's leave link (F-454) is claimed here by id:
    // T30.82 sits at the ten-endpoint cap, and a leave is a write to a
    // person's own place on a list, which is what a unit's policy arms for others.
    ids: ["POST /inventory/waitlist/unsubscribe/{token}"],
    routes: [
      "src/routes/admin/inventory.routes.ts",
      "src/routes/admin/stocktakes.routes.ts",
      "src/routes/inventory/verification.routes.ts",
    ],
    focus:
      "A unit's low-stock and stop-sell thresholds (M38 T38.4a, #1280). The scenario class is A NUMBER THAT ARMS SOMETHING: each write is asserted at what it arms — the low-stock alert fires, the sale is refused — because a stored number nothing reads is the state the issue was.",
    extraAcs: [
      "A threshold set is read by the operations alert and by the stop-sell rule: the alert counts the unit, and a hold at the stop line is refused.",
      "A stop-sell threshold above the low-stock one is a 422 naming `stopSellThreshold`, measured against the value the unit will hold after the write, not the body alone.",
      "`null` clears either threshold; an empty body, a negative, a fraction and an unknown field are 400.",
      "The write is audited with both sides of the change.",
      "The list answers the same through any translation of the product: stock belongs to the product, not to one language's row.",
      "Across products (D5 of #1470), `stock=low` lists what the low-stock alert counts, and another organisation's units are never listed.",
    ],
  },
  {
    id: "T30.206",
    title: "What the instance is running, and what it composed",
    lane: "L7",
    // Phase 3, APPENDED by number (M74 T74.5): the developer's version surface.
    phase: 3,
    effort: "S",
    areas: ["admin-system"],
    routes: ["src/routes/admin/system.routes.ts"],
    focus:
      "The developer's answer to 'what is this instance running?' without SSH (M74 T74.5, #1149 D7). Five endpoints: two reports, and the background queues with their failed jobs (D9 of #1470). What they show: the build (version, commit, build date), the schema against it, the modules with their feature keys, and every extension point with what this app composed into it (IDEA-70.1, IDEA-72.1). The scenario class is A SURFACE THAT FINGERPRINTS: each assertion is about who may read it, and what the public surfaces must not say.",
    extraAcs: [
      "Only `instance:manage` reaches any of them: a guest is 401, an ordinary admin and a super_admin are 403.",
      "The version, commit and build date are the image's, read in one place (`src/version.ts`); a development checkout reports `0.0.0-development` and its own commit, and never fails.",
      "`/health` names the version only when `EXPOSE_VERSION=true`, and never the commit; `/docs/json` carries neither.",
      "An app with a module disabled lists every catalogue slot and none of that module's entries.",
      "A failed job is described by its name, its attempts and its error's first line: its data and its stack are never served, and its retry is audited.",
    ],
  },
  {
    id: "T30.207",
    title: "An account's one-click way out of marketing",
    lane: "L2",
    // Phase 3, APPENDED by number (#1330): the link a soft opt-in message carries.
    phase: 3,
    effort: "S",
    areas: ["notifications"],
    include: ["/notifications/opt-out"],
    routes: ["src/routes/notifications/opt-out.routes.ts"],
    focus:
      "The link in a marketing reminder sent to a previous customer who never subscribed " +
      "(#1330). One endpoint, under the floor of five, and deliberately so: it is the whole of " +
      "the surface. The scenario class is A TOKEN THAT IS THE WHOLE OF ITS AUTHORITY: it is " +
      "opened from an email by somebody who may not be signed in, so what it names and what it " +
      "can do must both be narrow, and following it twice must do what following it once did.",
    extraAcs: [
      "A valid token switches the account's marketing group off on every channel kind and touches no other group; the account's own preferences read it back.",
      "Following the link a second time answers the same and writes the same rows.",
      "A forged signature, another account's signature, a string that is no token and a token for an account that is gone each redirect with `status=invalid` and write nothing.",
      "The answer is a 302 to the storefront, never JSON, for a valid and an invalid token alike; the endpoint takes the public-unauthenticated rate-limit tier.",
      "The next marketing message to that account is recorded SKIPPED with the reason, and its reminder occurrence says the same (`reminder-delivery.test.ts`).",
    ],
  },
  {
    id: "T30.208",
    title: "The scheduled reminders an operator switches and times",
    lane: "L7",
    // Phase 3, APPENDED by number (#1333): the reminders had rows and no route.
    phase: 3,
    effort: "S",
    areas: ["admin-notifications"],
    // The provider catalogue (#135) is the notification desk's other read-only
    // list the code declares, and the channels bundle is at its ten.
    include: ["/admin/notifications/reminders", "/admin/notifications/providers"],
    routes: [
      "src/routes/admin/notification-reminders.routes.ts",
      "src/routes/admin/notification-providers.routes.ts",
    ],
    focus:
      "The four reminders ship switched off, and nothing but the database could switch one on " +
      "(#1333). Four endpoints, under the floor of five: the list, one, the write and the " +
      "occurrences are the whole of the surface. The scenario class is A SETTING THE NEXT SCAN " +
      "READS: each write ends at `scanDueReminders`, since a switch that is stored and not " +
      "obeyed is the defect these routes exist to end. The occurrences name subjects of every " +
      "organisation and are the platform's to read.",
    extraAcs: [
      "A reminder switched on is claimed for by the next scan, and one left off is not, for the same overdue subject.",
      "Offsets are stored ascending and each once; a repeated offset is refused, and the scan reads the offsets as stored.",
      "A reminder that is on has an offset to fire at, refused in one request and across two; one that keeps its own timing is switched and takes no offsets.",
      "Every write is audited with the three settings before and after.",
      "A reminder whose scanner no enabled unit runs is not listed, and reading or setting it is the 404 of a key nobody defined.",
      "The occurrences are paged, narrowed by status, carry the reason of a skipped or cancelled one, and are refused to an operator of one organisation.",
    ],
  },
  {
    id: "T30.209",
    title: "Documents a person accepts, and the record that they did",
    lane: "L7",
    // Phase 3, APPENDED by number (M80 T80.15): the documents, their versions
    // and the acceptances arrived as one surface.
    phase: 3,
    effort: "M",
    areas: ["documents", "admin-documents"],
    routes: [
      "src/routes/documents/documents.routes.ts",
      "src/routes/account/me-documents.routes.ts",
      "src/routes/admin/documents.routes.ts",
    ],
    focus:
      "The texts an instance asks its users to accept (M80 T80.15): the panel's documents and " +
      "versions, the public read of the current text, a person's own standing and their " +
      "acceptance. The scenario class is A RECORD THAT MUST STAY TRUE: a published version is " +
      "what somebody accepted, so the tests that matter are refusals: a published text edited, " +
      "a version accepted that is not the one in force, a draft served as current, an acceptance " +
      "written for somebody else.",
    extraAcs: [
      "A published version cannot be edited, in its text or its date, and the stored row is unchanged after the refusal.",
      "The current version is the published one whose effective date passed last: not the newest, never a draft, and a scheduled one only from its date.",
      "An acceptance is of the current version only; an older, a future or an unknown version is refused and writes nothing.",
      "A newer version taking effect shows the old acceptance and owes the new one.",
      "An unknown document, a draft and a scheduled version answer the public read with one identical 404.",
      "Nobody accepts for somebody else: the body cannot name a person, and a support session is refused.",
    ],
  },
  {
    id: "T30.210",
    title: "Wallet top-up products, and the receipt that confirms one",
    lane: "L6",
    // Phase 3, APPENDED by number (M80 T80.5): the products, their list and
    // the confirm arrived as one surface.
    phase: 3,
    effort: "M",
    // Claimed by ID. The wallet's own bundles (T30.19, T30.51) claim their
    // areas by rule and sit at the ten-endpoint cap; a second rule-claim would
    // be a duplicate, and only an explicit `ids` claim overrides an area rule.
    areas: [],
    ids: [
      "POST /me/wallets/{id}/deposits/{depositId}/confirm",
      "GET /wallet/top-up-products",
      "GET /admin/wallet/top-up-products/",
      "POST /admin/wallet/top-up-products/",
      "GET /admin/wallet/top-up-products/{key}",
      "PATCH /admin/wallet/top-up-products/{key}",
    ],
    routes: [
      "src/routes/wallet/wallet-top-up-products.routes.ts",
      "src/routes/admin/wallet-top-up-products.routes.ts",
    ],
    focus:
      "A top-up bought as a product somewhere the server does not control (M80 T80.5): the " +
      "panel's products, the public list of what is on sale, and the confirm that takes a " +
      "store's receipt. The scenario class is A CLIENT'S WORD IS NOT A PAYMENT: the receipt " +
      "goes to the product's receipt provider and the store's answer decides, so the tests that " +
      "matter are the ones where the client is wrong or lying, and each asserts the balance.",
    extraAcs: [
      "A receipt the store does not know, or a store that cannot be asked, credits nothing and leaves the deposit open for another try.",
      "A receipt for another product, or carrying another person's payload, is refused and credits nothing.",
      "One purchase credits one deposit: the same receipt again answers the same deposit and writes no second entry, and on a second deposit it is refused.",
      "The receipt is never stored: the row keeps a hash of the purchase and the store's purchase id.",
      "A product is switched on only while a composed module declares its receipt provider, on create and on every later change, and is listed publicly only under the same condition.",
      "A refund the store reports later debits the credit again, or freezes the wallet where it was already spent; nothing goes below zero and an operator is told once.",
    ],
  },
  {
    id: "T30.211",
    title: "The real-time transports",
    lane: "L7",
    // Phase 3, APPENDED by number (M81 T81.3): the stream and the read of its
    // log arrived as one surface.
    phase: 3,
    effort: "M",
    // M81 T81.4: the operator's view of the same layer is this bundle's too.
    areas: ["realtime", "admin-realtime"],
    routes: ["src/routes/realtime/realtime.routes.ts", "src/routes/admin/realtime.routes.ts"],
    focus:
      "What happens as it happens (M81 T81.3): the Server-Sent Events stream and the same log " +
      "read by HTTP. The scenario class is A STREAM FAILS SILENTLY: a missed event, a repeated " +
      "one and another person's topic all answer 200, so the tests that matter read a real " +
      "response from a listening app and count what arrived. With M81 T81.5, the same over a " +
      "WebSocket and the ticket that opens one: there the quiet failure is a handshake that " +
      "trusts a cookie whatever page sent it, and a credential in a URL that outlives its use. " +
      "With M81 T81.4, the ceilings and the shutdown: there the quiet failure is a count that " +
      "holds in one process and not across two, and a deploy that waits on a client.",
    extraAcs: [
      "A person's connections are counted across processes: openings at once through two apps let in exactly the ceiling, and a process that died stops counting within three heartbeats.",
      "A stopping process tells every connection `rt.shutdown` with a retry of its own between one and five seconds, ends it, and `close()` returns without waiting on any client.",
      "Without `realtime:view` the operator's view refuses; with it the answering process's counts equal its hub's, and no topic or person is in the answer.",
      "A reader that reconnects with the last id it saw is handed what it missed once each, per topic, then what is live.",
      "An event published between the subscription and the backlog read arrives exactly once.",
      "A topic that may not be read and one that does not exist are the same answer, byte for byte but for the name, on the stream and by HTTP.",
      "A reader that stops reading is disconnected, and what waited for it never passed the queue's limit.",
      "A connection ends when its access token does, and within one recheck of its account being deactivated.",
      "A hub holds two Redis connections whatever the number of clients.",
      "A socket is sent what an event stream of the same topic is sent, with an equal cursor, and a topic subscribed later resumes from its cursor without disturbing the others.",
      "A browser's handshake from an origin that is not allowed is refused before the upgrade, whatever credential came with it.",
      "A ticket opens one connection as the person it was issued to; spent, lapsed and unknown are one 401, and no log line holds one.",
    ],
  },
  {
    id: "T30.212",
    title: "A payment for any module's record",
    lane: "L6",
    // Phase 3, APPENDED by number (M81 T81.8): the payer's routes arrived as
    // one surface.
    phase: 3,
    effort: "M",
    // Claimed by ID: `/me/payments` and `/payments` are two prefixes of one
    // subject, and the checkout's own payment routes keep their bundles.
    areas: [],
    ids: [
      "GET /payments/methods",
      "GET /payments/return/{providerKey}",
      "POST /payments/return/{providerKey}",
      "GET /payments/redirect/{providerKey}",
      "POST /me/payments/",
      "GET /me/payments/",
      "GET /me/payments/{id}",
      "POST /me/payments/{id}/receipt/upload",
      "POST /me/payments/{id}/receipt",
      "POST /me/payments/{id}/cancel",
    ],
    routes: ["src/routes/payments/payments.routes.ts", "src/routes/payments/me-payments.routes.ts"],
    focus:
      "Paying for a record a module declared payable (M81 T81.8): the methods, the start, the " +
      "person's own payments, an offline receipt, and the browser's return from a gateway. The " +
      "scenario class is NOBODY'S WORD IS A PAYMENT: the client names a record and never an " +
      "amount, a return's query is checked with the gateway, a receipt is a claim an operator " +
      "decides, and every confirmation is compared with what the attempt was opened for.",
    extraAcs: [
      "The amount of an attempt is what the record owes, read from the module that owns it; the request carries none.",
      "A confirmation naming another amount, another currency or no amount settles nothing, flags the attempt and tells ops once, on every path a confirmation arrives by.",
      "One attempt is settled once: a repeated return, webhook or approval tells the record's module exactly once.",
      "Another person's record, and another person's payment, are the documented 404 and write nothing.",
      "A receipt is stored privately, bound to the payment it was uploaded for, and cannot be claimed on another payment, by another person, or twice.",
      "With the `payments` feature off every route of the bundle answers 404 and writes nothing.",
    ],
  },
  {
    id: "T30.213",
    title: "What a person bought: a wallet's deposits, read back",
    lane: "L6",
    // Phase 3, APPENDED by number (M81 T81.10): the four reads arrived as one
    // surface.
    phase: 3,
    effort: "S",
    // Claimed by ID. The wallet's own bundles (T30.19, T30.51) claim their
    // areas by rule and sit at the ten-endpoint cap, and T30.210 would reach
    // it with these four.
    areas: [],
    ids: [
      "GET /me/wallets/{id}/deposits",
      "GET /me/wallets/{id}/deposits/{depositId}",
      "GET /admin/wallet/deposits/",
      "GET /admin/wallet/deposits/count",
      "GET /admin/wallet/deposits/{id}",
    ],
    // `wallet.routes.ts` holds the person's two reads and is T30.19's file, in
    // another lane: named here it would bar the two lanes from running together.
    routes: ["src/routes/admin/wallet-deposits.routes.ts"],
    focus:
      "The purchase history (M81 T81.10): a person's deposits into one wallet and the staff's " +
      "list of every wallet's, by cursor, and one deposit at each door. The scenario class is " +
      "A HISTORY SAYS WHAT HAPPENED THEN: the product is named and priced as it was when the " +
      "deposit was opened, the payment's tracking code, status and refusal are another " +
      "module's rows asked once a page, and a deposit is found inside the wallet the path names.",
    extraAcs: [
      "The four states a purchase ends in are each reached through the product's own door, and read back with both amounts: what is credited and what was paid.",
      "The list is newest first by a total order and pages by cursor without a repeat, across deposits opened at one instant and one opened between two pages.",
      "A product renamed or repriced after a purchase does not change what the history says was bought.",
      "Where no module takes payments the same rows are read, with what the wallet itself holds and no payment.",
      "Another person's wallet, and a deposit named under a wallet it is not in, are the documented 404, whichever of the two ids is the caller's own.",
      "Every staff filter is shown with rows on both sides of it; without `wallet_deposits.list` the list is 403, and the narrow grant opens no account.",
    ],
  },
  {
    id: "T30.214",
    title: "Outside identities: the hand-off door and a person's own identities",
    lane: "L6",
    // Phase 3, APPENDED by number (M81 T81.11): the three routes arrived as
    // one surface.
    phase: 3,
    effort: "S",
    // Claimed by ID. The auth and profile bundles claim their areas by rule,
    // and their files are other lanes'.
    areas: [],
    ids: [
      "POST /auth/handoff",
      "GET /me/identities",
      "DELETE /me/identities/{provider}",
      "DELETE /admin/users/{id}/identities/{provider}",
    ],
    // `auth.routes.ts` holds the hand-off and is the auth bundle's file, in
    // another lane: named here it would bar the two lanes from running together.
    routes: ["src/routes/account/identity.routes.ts", "src/routes/admin/user-identities.routes.ts"],
    focus:
      "A person as another system knows them (M81 T81.11): the single-use code a module was " +
      "issued for a person it verified, exchanged for a session, and the person's own list of " +
      "identities with the way to remove one. The scenario class is A CREDENTIAL THAT TRAVELS " +
      "THROUGH A CHAT: it is spent by one conditional write, worth nothing at rest, answered " +
      "one way for every reason it is refused, and never stands in for a second factor.",
    extraAcs: [
      "A code is exchanged once: the second exchange is the documented 401 and issues no session, and the statement that spends it spends nothing the second time.",
      "A spent, an expired and an unknown code, and a good code for an account that may not sign in, are one answer, byte for byte.",
      "No column of the hand-off's row or of the audit log holds the code.",
      "An account with a second factor is answered the challenge and holds no session.",
      "A person reads their own identities and nobody's subject, and cannot remove an identity that is another person's.",
      "The last thing an account is reached by is not removed, and is removed once the account has an email address or a phone number.",
    ],
  },
  {
    id: "T30.215",
    title: "One account from two: an operator's merge",
    lane: "L6",
    // Phase 3, APPENDED by number (M81 T81.12).
    phase: 3,
    effort: "S",
    // Claimed by ID, as the support session is: the `admin-users` area would
    // sweep it into T30.56, which is at the cap, and its subject is not the
    // customer record but the one act on it that is never undone.
    areas: [],
    // F-277 joins it by ID for the same reason: removing a person's lost second step is the
    // other act on an account that only a named capability and a fresh step-up may do.
    // #252 joins it by ID for the same reason again: putting a number in force for a person who
    // lost their phone is account recovery, behind a named capability and a fresh step-up.
    ids: [
      "POST /admin/users/{id}/absorb",
      "DELETE /admin/users/{id}/second-factor",
      "POST /admin/users/{id}/phone-override",
    ],
    routes: ["src/routes/admin/user-merge.routes.ts", "src/routes/admin/user-sessions.routes.ts"],
    focus:
      "One account absorbing another (M81 T81.12): a person's rows and balance moved, an " +
      "account closed for good, in one transaction and on an operator's judgement. The scenario " +
      "class is AN ACT THAT IS NOT UNDONE: every refusal is shown to have written nothing, table " +
      "by table, and the merge that succeeds is read back row by row.",
    extraAcs: [
      "Without `users:merge`, and with it but without a fresh step-up, the route refuses and no table changed; `users:manage` alone does not reach it.",
      "The operator's own account, an administrator on either side, a closed account and an account already absorbed elsewhere are the documented 403, and no table changed.",
      "A hold on the absorbed account's balance is the documented 409 naming its reason, and no table changed.",
      "A merge that succeeds is read back: the balance through the ledger's two entries, the tombstone that names its survivor, the ended sessions, and one audit entry with both ids, the operator and the reason.",
      "Asked again for the same pair it answers `absorbed: false` and no table changed.",
    ],
  },
  {
    id: "T30.216",
    title: "Service clients at the desk: a caller that is not a person, and its keys",
    lane: "L6",
    // Phase 3, APPENDED by number (M81 T81.13): the six routes arrived as one
    // surface.
    phase: 3,
    effort: "M",
    areas: ["admin-service-clients"],
    routes: ["src/routes/admin/service-clients.routes.ts"],
    focus:
      "The outside services that call this API with a key of their own (M81 T81.13), as an " +
      "operator manages them: a client, what it may do, and the keys it is issued and loses. " +
      "The scenario class is A SECRET ANSWERED ONCE: the whole key is in the response that " +
      "issued it and nowhere else, which is asserted in the table, in the audit log and in " +
      "every later read, by value and by property name.",
    extraAcs: [
      "Without `service_clients:manage` all six refuse; with it and without a fresh step-up the four writes refuse and the two reads are served; in both cases no table changed.",
      "The response that issues a key is the only place its secret appears: the table holds its hash, the audit entry its prefix, and no later read of the client or of the list holds either, by value or by property name.",
      "A client holds at most two live keys: the third is the documented 409, three requests at once leave two rows, and an expired key does not count.",
      "A scope no composed module declares is the documented 422 at creation and by a change, and nothing is written.",
      "A change takes effect on the client's next request: a client disabled at the desk is refused at the door, and none of its keys is revoked.",
      "A revoked key is refused from the next request and its row is kept; asked again the route answers the same body and records nothing; another client's key is a 404.",
    ],
  },
  {
    id: "T30.217",
    title: "Broadcasts at the desk: one message to an audience, and what became of it",
    lane: "L6",
    // Phase 3, APPENDED by number (M81 T81.17): the eight routes arrived as one
    // surface.
    phase: 3,
    effort: "M",
    areas: ["admin-broadcasts"],
    routes: ["src/routes/admin/broadcasts.routes.ts"],
    focus:
      "One message an operator decides to send to many accounts (M81 T81.17): drafted, " +
      "previewed to the operator alone, sent once, stopped, and read back as counts. The " +
      "scenario class is A WRITE WHOSE EFFECT IS ELSEWHERE AND LATER: `send` answers before " +
      "anybody is written to, so its tests read the deliveries, and the counts are asserted " +
      "against those rows and never against the response that reported them.",
    extraAcs: [
      "Without `broadcasts:manage` all eight refuse; with it and without a fresh step-up `send` refuses and the other seven are served; in both cases no table changed.",
      "`send` without an `Idempotency-Key` is refused; twice with one key the second is the first's answer; twice at once one is the documented 409, and in every case one fan-out job is enqueued.",
      "A draft naming an audience no composed module declares, a channel that is not usable, or content the channel's kind does not carry is the documented 422, and nothing is written.",
      "`preview` enqueues exactly one delivery, to the acting operator, marked as a test, and no delivery carries the broadcast's id.",
      "After `cancel` no waiting delivery of the broadcast remains, the status is `CANCELLED`, and the counts read are the rows' own; asked again it answers the same and records nothing.",
      "The counts and the failures list are the deliveries': a failure is listed with the provider's class, and a person is named by account id, never by address.",
    ],
  },
  {
    id: "T30.218",
    title: "A customer's own password: set, replace, remove",
    lane: "L6",
    // Phase 3, APPENDED by number (M81 T81.14): the three routes arrived as one
    // surface.
    phase: 3,
    effort: "S",
    // Claimed by ID. T30.16 claims the rest of the area by rule and sits at
    // the ten-endpoint cap.
    areas: [],
    ids: ["GET /me/security/", "PUT /me/security/password", "DELETE /me/security/password"],
    // `me-security.routes.ts` holds the three and is T30.15's and T30.16's
    // file: named here it would bar the lanes from running together.
    routes: ["src/services/auth/customer-password.service.ts"],
    focus:
      "A password on a customer's account (M81 T81.14): the write that gives one or replaces " +
      "it, the removal, and the one fact a settings screen reads. The scenario class is A " +
      "PROOF THAT DEPENDS ON WHAT THE ACCOUNT ALREADY HAS: the current password where there is " +
      "one, a recent re-authentication where there is none, and neither for an operator.",
    extraAcs: [
      "An account with no password and no step-up is the documented 403 and holds no hash afterwards; another account's step-up is no proof.",
      "A wrong current password is the documented 401, changes neither the hash nor its date, and is a failed attempt in the sign-in ledger; after the instance's limit the right password is refused from that address and accepted from another.",
      "A password the policy refuses is the documented 422 with the rule's own key, and nothing is written.",
      "A change ends every other session of the account at once, asserted by using their tokens, and keeps the acting one; a removal ends none.",
      "Where `password` is not in `auth_methods` the write and the removal are 404, nobody signed in is 401, and the read still answers.",
      "An operator's hash is the same before and after both writes, whatever the request carries.",
      "A removal is the documented 409 where no sign-in code could reach the account, and removes the earlier hashes with the current one where it could.",
      "No audit entry, notification or response holds a password or a hash.",
    ],
  },
  {
    id: "T30.219",
    title: "Outbound webhooks at the desk: a URL subscribed to domain events, and its secret",
    lane: "L6",
    // Phase 3, APPENDED by number (#1246): the routes arrived as one surface.
    phase: 3,
    effort: "M",
    areas: ["admin-webhooks"],
    routes: ["src/routes/admin/webhooks.routes.ts"],
    focus:
      "The URLs this server tells of the instance's events (#1246), as an operator manages " +
      "them. The scenario class is A CHANNEL OUT OF THE INSTANCE: what a URL may be is " +
      "refused at the desk for every private or local host, the secret is answered once, and " +
      "every route is the instance's, refused to an operator acting in an organisation " +
      "before any row is read.",
    extraAcs: [
      "Without `webhooks:manage` every route refuses; with it and without a fresh step-up the writes refuse and the reads are served; in both cases no table changed.",
      "An operator acting in an organisation, holding the capability there, is the documented 403 on every route, for an id that exists and one that does not; holding it `:all_orgs`, served.",
      "A URL that is not https, carries credentials, or names a private, loopback, link-local or local host is the documented 422 at creation and by a change, and nothing is written.",
      "The response that makes a subscription is the only place its secret appears: the table holds it sealed, and no later read or audit entry holds any part of it; the audit entry names the receiver by host.",
      "Switching a subscription on again clears why the system switched it off and since when it failed.",
      "Deleting a subscription deletes its log; a second delete is a 404.",
      "A subscription's deliveries list only its own, newest first, by status and by event, and never their payload.",
      "A re-send puts a delivered or failed delivery back for a new round under a job of its own and the same event id; while it is pending, or its subscription is off, it is the documented 409 and nothing is written or sent.",
      "A rotation answers the new secret once, keeps the one before signing for 24 hours (none with `expirePrevious`), holds neither in the audit entry, and is the documented 409 when another rotation replaced the secret it read.",
      "A test event is a delivery of `webhook.test` naming only the subscription, with an event id of its own; refused while the subscription is off.",
      "The event catalogue lists every event composed here with its payload's schema and the test event, which no subscription may name; the API document's `webhooks` carry the same events, each the envelope around its payload's schema.",
    ],
  },
  {
    id: "T30.220",
    title: "Counting the shelf: a stocktake opened, counted, closed or abandoned",
    lane: "L7",
    // Phase 3, APPENDED by number (D5 of #1470): the service is M67's, the desk is new.
    phase: 3,
    effort: "S",
    areas: ["admin-inventory"],
    include: [
      "/admin/inventory/stocktakes",
      "/admin/inventory/transfers",
      "/admin/inventory/units/{id}/movements",
    ],
    routes: ["src/routes/admin/stocktakes.routes.ts", "src/routes/admin/inventory.routes.ts"],
    focus:
      "Counting what is on the shelf while it is being sold (M67 T67.4, D5 of #1470). The " +
      "scenario class is TWO PEOPLE AND ONE DOCUMENT: whoever counts may not close, and a " +
      "count, a close and a sale may land at once.",
    extraAcs: [
      "A stocktake's counts are recorded whole or not at all, and never after its close; of two closes at once one is the documented 409 and the adjustment is written once.",
      "Whoever may count may not close: `stocktake:manage` is refused the close, and nothing is adjusted.",
      "A close puts found stock on sale and takes an empty shelf off it, and leaves a held unit held.",
      "Every route is refused as if there were no such stocktake to an operator of another organisation, and nothing is written.",
    ],
  },
  {
    id: "T30.221",
    title: "The bots at the desk: what a messenger posted, and where it posts",
    lane: "L6",
    // Phase 3, APPENDED by number (D11 of #1470).
    phase: 3,
    effort: "S",
    areas: ["admin-chat-bots"],
    routes: ["src/routes/admin/chat-bots.routes.ts"],
    focus:
      "What the opt-in `chat_bots` module shows an operator (D11 of #1470): a messenger's updates " +
      "and what became of each, and the webhook a messenger posts them to. The scenario class is " +
      "WHAT IS NOT SAID: no answer holds what a person wrote, the chat, a token or the secret.",
    extraAcs: [
      "The list narrows by channel, by account and by status, with rows on both sides of each, and holds neither the payload nor the chat.",
      "Registering answers the address without the secret, the messenger is told a new secret each time, and the stored one is boxed.",
      "A channel that is not a bot's is the documented 404, and a messenger that refuses leaves the channel's configuration as it was.",
    ],
  },
  {
    id: "T30.222",
    title: "The library's words and folders: alt text, title, caption and a folder",
    lane: "L5",
    // Phase 3, APPENDED by number (#1470): the routes answer gaps the admin panel found.
    phase: 3,
    effort: "S",
    areas: [],
    ids: ["PATCH /admin/media/{id}", "GET /admin/media/folders"],
    routes: ["src/routes/admin/media.routes.ts"],
    focus:
      "What a person writes about a file and where they file it (#1470 D3). The scenario " +
      "classes are A MAP BY LOCALE (a map that is sent replaces the stored one, a locale the " +
      "instance has not enabled is refused whole) and AN ORGANISATION'S OWN LIBRARY (the " +
      "folders, the search and the edit never reach another organisation's asset).",
    extraAcs: [
      "An edit changes the asset's alt text, title, caption and folder and nothing about its bytes, name or renditions; the read-back, the list and the folder list agree.",
      "A text under a locale the instance has not enabled is the documented 422 naming it, and nothing is written, the folder included.",
      "The audit entry names the fields that changed and never a text; a write that changes nothing records none.",
      "The folders list counts the acting organisation's assets only; a word, a folder or a type never finds another organisation's asset.",
    ],
  },
  {
    id: "T30.223",
    title: "Invoices and credit notes at the desk",
    lane: "L6",
    phase: 3,
    effort: "M",
    areas: [],
    ids: [
      "GET /admin/fiscal-documents/",
      "GET /admin/fiscal-documents/{id}",
      "GET /admin/fiscal-documents/{id}/pdf",
      "POST /admin/fiscal-documents/{id}/render",
    ],
    routes: ["src/routes/admin/fiscal-documents.routes.ts"],
    focus:
      "The fiscal documents across orders (#1470 D1). The scenario class is A DOCUMENT HAS NO " +
      "ORGANISATION OF ITS OWN: it belongs to its order's, so every read and the work a request " +
      "starts are narrowed through the order, and another organisation's document is the 404 of an " +
      "unknown id before any render is queued.",
    extraAcs: [
      "The list, the count and the search show the acting organisation's documents only; another organisation's document is the 404 of an unknown id on the read, the PDF and the render, and the PDF and the render start no work for it.",
      "A PDF is sent through the API from private storage, with no address of the file anywhere in the answer; a page not yet rendered is the documented 202 with the state.",
      "A render request queues a FAILED page once, answers a READY one as it is, and records who asked without the failure's text.",
      "The permission is the orders': list and view read, edit asks for work, and a role without orders is refused on all four.",
    ],
  },
  {
    id: "T30.224",
    title: "The delivery log: what the instance sent, to whom, and how it went",
    lane: "L7",
    phase: 3,
    effort: "S",
    areas: [],
    ids: ["GET /admin/notifications/deliveries/", "GET /admin/notifications/deliveries/{id}"],
    routes: ["src/routes/admin/notification-deliveries.routes.ts"],
    focus:
      "The instance's outbox as an operator reads it (#1470 D2). The scenario class is WHAT A LOG " +
      "MUST NOT GIVE BACK: the address is masked, a failure text that quotes it is masked too, " +
      "the message is not there, and the log is the instance's so an operator of another " +
      "organisation is refused before any row is read.",
    extraAcs: [
      "No answer holds an address unmasked, in a row, in an attempt or in a failure text, and none holds a message.",
      "An operator acting in another organisation is the documented 403 for a delivery that exists and one that does not, and the list shows them nothing.",
      "Every filter narrows the rows and the total together; an undeclared sort, an unknown status and a filter by address are refused naming the parameter.",
      "There is no operation that sends a delivery again.",
    ],
  },
  {
    id: "T30.225",
    title: "One audit entry, and the audit log as a file",
    lane: "L7",
    phase: 3,
    effort: "S",
    areas: [],
    ids: ["GET /admin/audit-logs/{id}"],
    routes: ["src/routes/admin/audit-logs.routes.ts"],
    focus:
      "The audit trail by id and by export (#1470 D15). The scenario class is A DOOR NO WIDER THAN " +
      "THE LIST: an entry of another organisation is the 404 of an unknown id, and the exporter " +
      "narrows by the same rule although the engine gives it no organisation predicate.",
    extraAcs: [
      "An entry outside the operator's reach is indistinguishable from an unknown id; the root reads every entry.",
      "The export writes the acting organisation's entries and no other's, and the root's every one.",
      "The actor, the acting operator and the metadata are written only for a holder of the personal-columns permission, and asked for by name without it is refused and writes no job.",
    ],
  },
  {
    id: "T30.226",
    title: "Every customer's memberships in one list",
    lane: "L6",
    phase: 3,
    effort: "S",
    areas: [],
    ids: ["GET /admin/memberships/"],
    routes: ["src/routes/admin/memberships.routes.ts"],
    focus:
      "The memberships across customers (#1470 D8). The scenario class is A ROW WHOSE " +
      "ORGANISATION IS ITS PARENT'S: a subscription belongs to its plan's organisation, so the " +
      "list narrows through the plan, and a plan of another organisation named in a filter " +
      "matches nothing.",
    extraAcs: [
      "The list, its count and every filter show the acting organisation's plans' memberships only; another organisation's plan id matches nothing.",
      "`expiringBefore` selects the memberships that end earlier, never one with no end, and composes with the status filter; a value that is not a date-time is refused naming the parameter.",
      "A row names the customer by id and no more: no address, no grant reason.",
    ],
  },
  {
    id: "T30.227",
    title: "The privacy requests list",
    lane: "L6",
    phase: 3,
    effort: "S",
    areas: [],
    ids: ["GET /admin/privacy/requests"],
    routes: ["src/routes/admin/privacy.routes.ts"],
    focus:
      "The data exports and postponed erasures an operator can see (#1470 D10). The scenario " +
      "class is AN INSTANCE'S TABLE READ FROM AN ORGANISATION: both tables are the instance's, " +
      "so an operator acting in another organisation is refused, and the erasure's subject is masked.",
    extraAcs: [
      "The list merges exports and postponed erasures newest first and counts both; the filters narrow the count.",
      "An operator acting in another organisation is refused with `privacy.requests_instance_only` and sees no row.",
      "An erasure's subject is masked and no full address is in the response.",
    ],
  },
  {
    id: "T30.228",
    title: "Tax rows by id, and a tax zone or rate deleted",
    lane: "L6",
    phase: 3,
    effort: "S",
    areas: [],
    ids: [
      "GET /admin/tax/classes/{id}",
      "GET /admin/tax/zones/{id}",
      "GET /admin/tax/rates/{id}",
      "DELETE /admin/tax/zones/{id}",
      "DELETE /admin/tax/rates/{id}",
      "DELETE /admin/tax/classes/{id}",
    ],
    routes: ["src/routes/admin/tax.routes.ts"],
    focus:
      "The single reads and the deletes the tax desk lacked (#1470 D7, F-213). The scenario class is " +
      "A DELETE THE DATABASE WOULD REFUSE: a zone a rate names is a 409 the service raises first, " +
      "and the default zone is kept.",
    extraAcs: [
      "Each single read equals its list row, and an unknown id is a 404.",
      "A zone no rate names is deleted with a `tax_zone.delete` audit row; one a rate names, or the default, is refused and writes none.",
    ],
  },
  {
    id: "T30.229",
    title: "A campaign, a customer group and a price list by id",
    lane: "L6",
    phase: 3,
    effort: "S",
    areas: [],
    ids: [
      "GET /admin/campaigns/{id}",
      "GET /admin/commerce/groups/{id}",
      "GET /admin/commerce/price-lists/{id}",
    ],
    routes: ["src/routes/admin/campaigns.routes.ts", "src/routes/admin/customer-groups.routes.ts"],
    focus:
      "The single reads the panel needs to open a record from a link (#129). The scenario class " +
      "is A READ OF ONE ROW THAT MUST SAY WHAT ITS LIST SAYS: the item equals the list's, and an " +
      "unknown id is a 404 rather than an empty answer.",
    extraAcs: [
      "Each single read equals its list row, and an unknown id is a 404.",
      "Each is behind the permission of its list, not of the writes beside it.",
    ],
  },
  {
    id: "T30.230",
    title: "A newsletter subscriber by id",
    lane: "L7",
    phase: 3,
    effort: "S",
    areas: [],
    ids: ["GET /admin/newsletter/subscribers/{id}"],
    routes: ["src/modules/engagement/newsletter/routes/admin-newsletter.routes.ts"],
    focus:
      "The single read of one subscriber (#20, 1470 D7). The scenario class is A ROW WITH SECRETS " +
      "BESIDE ITS FACTS: the answer is the list row and never a token hash, under the list's " +
      "permission and the list's reach.",
    extraAcs: [
      "The read equals the list's row for the same subscriber, and no token hash appears in it.",
      "An unknown id is a 404; a caller without the list's permission is refused whatever the id.",
    ],
  },
  {
    id: "T30.231",
    title: "Storage locations: a credential that never comes out, and a bucket that cannot move",
    lane: "L7",
    phase: 3,
    effort: "M",
    areas: [],
    ids: [
      "GET /admin/storage/locations",
      "POST /admin/storage/locations",
      "PATCH /admin/storage/locations/{name}",
      "DELETE /admin/storage/locations/{name}",
      "POST /admin/storage/locations/{name}/test",
      "PUT /admin/storage/private-location",
      "GET /admin/storage/status",
    ],
    routes: ["src/routes/admin/storage.routes.ts"],
    focus:
      "Where the instance's files live (#158, ADR D-010). The scenario class is A LOCATION ROWS " +
      "ALREADY NAME: a stored object's row records its location by name, so a change of bucket " +
      "or endpoint under that name, a removal, or a public flag over private files would strand " +
      "or expose files that the database still says are there. The credential is write-only.",
    extraAcs: [
      "No response contains the secret access key or the sealed blob, asserted over the bytes.",
      "A location that holds objects keeps its endpoint and bucket, and cannot be removed.",
      "A location that holds or receives private files cannot be declared public, and the private location is never a public one.",
      "A company's operator is refused on every route, whatever their role grants there.",
      "Every change and every connection test writes an audit row, with a credential only as its fingerprint.",
    ],
  },
  {
    id: "T30.232",
    title: "Storage migrations: a file moves only when its copy is proven, and the source stays",
    lane: "L7",
    phase: 3,
    effort: "M",
    areas: [],
    ids: [
      "POST /admin/storage/migrations",
      "GET /admin/storage/migrations",
      "GET /admin/storage/migrations/{id}",
      "POST /admin/storage/migrations/{id}/cancel",
      "POST /admin/storage/migrations/{id}/delete-source",
      "PUT /admin/storage/fallback",
      "PUT /admin/storage/mirror",
    ],
    routes: ["src/routes/admin/storage.routes.ts"],
    focus:
      "Moving the instance's files between locations (#158 B and C, ADR D-010). The scenario " +
      "class is A ROW MOVED BEFORE ITS BYTES: a row that names the target while the target lacks " +
      "the object, or holds other bytes, is a file lost while the database says it is there.",
    extraAcs: [
      "A row moves only after every object of it was copied and read back with the same SHA-256.",
      "A different object at the target is never overwritten, and a row that changes mid-copy is taken again.",
      "The source is never deleted by the migration; its removal is a separate, audited step that keeps any key a row there still names.",
      "A private file never reaches a public location, by a migration or by the mirror.",
      "The fallback answers only a missing object, never a refusal, and every use is counted.",
    ],
  },
  {
    id: "T30.233",
    title: "The stock locations",
    lane: "L7",
    phase: 3,
    effort: "S",
    areas: [],
    ids: [
      "GET /admin/inventory/locations",
      "GET /admin/inventory/units/{id}/locations",
      // Adding one, and retiring it (#341).
      "POST /admin/inventory/locations",
      "PATCH /admin/inventory/locations/{id}",
    ],
    routes: ["src/routes/admin/inventory.routes.ts"],
    focus:
      "The list a stock transfer picks its two locations from (#172). The scenario class is A " +
      "PICKER THAT OFFERS ONLY WHAT THE WRITE ACCEPTS: a location of another organisation, which " +
      "the transfer refuses with 404, is never listed.",
    extraAcs: [
      "The default location is first, and every location of the operator's organisations is listed.",
      "A company's operator is shown that company's locations only.",
      "A location that holds stock, is counted or is the default one is not retired, and a retired one takes no stock (#341).",
      "What a location holds of a unit is the figure a transfer checks its source against.",
    ],
  },
  {
    id: "T30.234",
    title: "A person's own private files",
    lane: "L7",
    phase: 3,
    effort: "S",
    areas: [],
    ids: ["POST /me/media/{id}/private-link"],
    routes: ["src/routes/account/me-media.routes.ts"],
    focus:
      "A signed link to a private file the caller owns (#178, ADR D-010). The scenario class is " +
      "OWNERSHIP DECIDED BEFORE ANY OTHER ANSWER: a stranger's file, and one of the caller's " +
      "attached to somebody else's record, are the 404 of a file that does not exist.",
    extraAcs: [
      "Only the uploader, through an upload door, while every record that uses the file is theirs.",
      "Neither the mint nor the download writes an audit row.",
      "A link minted before the file was attached to somebody else's record stops opening.",
    ],
  },
  {
    id: "T30.235",
    title: "The instance's languages",
    lane: "L7",
    phase: 3,
    effort: "S",
    areas: [],
    ids: ["GET /admin/i18n/locales", "PUT /admin/i18n/locales", "GET /admin/i18n/locales/impact"],
    routes: ["src/routes/admin/i18n.routes.ts"],
    focus:
      "Which languages the instance offers and which is the default (#20 D14, ADR D-012 D). The " +
      "scenario class is A PAIR HALF WRITTEN: an enabled set without its default, or a default " +
      "outside the set, at either door that writes them.",
    extraAcs: [
      "The enabled set and the default change together or not at all, and the settings PATCH refuses what the language write refuses.",
      "Disabling a language deletes nothing, and the catalogue coverage of fa is complete.",
      "A company's operator is refused, whatever their role there grants.",
    ],
  },
  {
    id: "T30.236",
    title: "The public place tree",
    lane: "L1",
    phase: 3,
    effort: "S",
    areas: [],
    ids: [
      "GET /reference/divisions",
      "GET /reference/divisions/search",
      "GET /reference/divisions/{id}",
    ],
    routes: ["src/routes/reference/reference.routes.ts"],
    focus:
      "The lists an address form walks below the provinces, and the search a customer types " +
      "into. The scenario class is A PICKER THAT OFFERS ONLY WHAT THE ADDRESS CHECK ACCEPTS: a " +
      "retired place, and everything under it, is neither listed, found nor served by id.",
    extraAcs: [
      "Names, ancestors included, are in the request's language, else the default one, else the base name.",
      "A search needs a scope (a country or a place), and a place outside the country it names is refused.",
    ],
  },
  {
    id: "T30.237",
    title: "The division packs",
    lane: "L7",
    phase: 3,
    effort: "S",
    areas: [],
    ids: [
      "GET /admin/division-packs/",
      "GET /admin/division-packs/{key}",
      "POST /admin/division-packs/{key}/install",
      "POST /admin/division-packs/{key}/uninstall",
    ],
    routes: ["src/routes/admin/division-packs.routes.ts"],
    focus:
      "A country's places, installed, updated and uninstalled a pack at a time by a job. The " +
      "scenario class is AN OPERATOR'S EDIT OUTLIVES THE DATA'S NEXT VERSION: a place renamed, " +
      "translated, moved or deleted in the panel stays so through every update, and an uninstall " +
      "never deletes a place something still names.",
    extraAcs: [
      "The provinces a pack binds by ISO code are never duplicated, and an uninstall leaves them.",
      "A dry run of an uninstall writes nothing and says what would be deleted and retired, and why.",
    ],
  },
  {
    id: "T30.238",
    title: "Departments: an organisation's teams, and who is on them",
    lane: "L6",
    phase: 3,
    effort: "M",
    areas: ["admin-departments"],
    routes: ["src/routes/admin/departments.routes.ts"],
    focus:
      "The teams a desk routes work to (#181, ADR D-011), in the kernel because more than one " +
      "module routes by them. The scenario class is A PLACE THAT OUTLIVES ITS GRANT: a person " +
      "stays on a team while their membership is suspended or expired, and the read every reach " +
      "decision makes must leave them out until it is lifted.",
    extraAcs: [
      "Another organisation's team answers the same 404 body as one that does not exist, on all nine routes.",
      "A team still referred to by a row whose key refuses the delete is the documented 409 naming the count, read off the database's own keys.",
      "Only a person whose membership of the organisation is active and unexpired may be added; a suspended or expired membership makes the place inert, and lifting it restores it.",
      "Removing a person from an organisation removes their places on its teams, and only its.",
    ],
  },
  {
    id: "T30.239",
    title: "The system's messages, overridden",
    lane: "L7",
    phase: 3,
    effort: "M",
    areas: [],
    ids: [
      "GET /admin/i18n/messages",
      "GET /admin/i18n/messages/{locale}/{key}",
      "PUT /admin/i18n/messages/{locale}/{key}",
      "DELETE /admin/i18n/messages/{locale}/{key}",
    ],
    routes: ["src/routes/admin/i18n.routes.ts"],
    focus:
      "An operator's replacement for one sentence of the catalogues (#20 D14, ADR D-012 C and E). " +
      "The scenario class is A SENTENCE THAT LOSES ITS DATA: an override missing a placeholder, " +
      "carrying markup, or kept after an upgrade changed or removed what it replaced.",
    extraAcs: [
      "An override answers in every process: at once in the one that wrote it, within two seconds elsewhere, and within thirty when the stamp is lost.",
      "A placeholder missing or added, markup the base does not have, a key not in en, or a 5,001st override is refused, and nothing is stored.",
      "An outdated override still answers; an orphaned or invalid one answers nowhere, and each is counted at the list's head and by quarkino doctor.",
      "A removal is put back from the history, held to the rules as they stand now, and a company's operator is refused.",
    ],
  },
  {
    id: "T30.240",
    title: "The helpdesk desk's reads: queues, counts, a conversation and its thread",
    lane: "L6",
    phase: 3,
    effort: "M",
    areas: ["admin-helpdesk"],
    routes: ["src/routes/helpdesk/admin-conversations.routes.ts"],
    focus:
      "What an operator reads at the helpdesk (#182 C5a, ADR D-011 §9.1), behind the opt-in " +
      "`helpdesk` module. The scenario class is A ROW THAT EXISTS BESIDE THE ONES RETURNED: " +
      "another organisation's, another team's, an unrouted one under `leads`, and one an `@own` " +
      "grant does not reach must each be absent from the list and the counts, and the same 404 " +
      "as a missing one on every route that names a conversation.",
    extraAcs: [
      "Each count equals the list's open total of the view of the same name.",
      "A receipt only rises, is held at the conversation's last seq, and is read back as `readSeq` and `unread`.",
      "Presence is held in Redis for 30 s and never in the database; `left` is never refused.",
      "A meta-test fails on a handler that reaches a conversation other than through `findVisibleConversation`.",
    ],
  },
  {
    // Over the cap of 10 the writes would be thirteen: follow, unfollow and
    // bulk stay with T30.240's
    // area claim, the caller's own relation to the queue beside receipts and
    // presence.
    id: "T30.241",
    title: "The helpdesk desk's writes: replies and notes, ownership, a ticket's fields",
    lane: "L6",
    phase: 3,
    effort: "M",
    areas: [],
    ids: [
      "POST /admin/helpdesk/conversations/{id}/messages",
      "PATCH /admin/helpdesk/conversations/{id}/messages/{mid}",
      "POST /admin/helpdesk/conversations/{id}/messages/{mid}/redact",
      "POST /admin/helpdesk/conversations/{id}/claim",
      "POST /admin/helpdesk/conversations/{id}/release",
      "POST /admin/helpdesk/conversations/{id}/assign",
      "PATCH /admin/helpdesk/conversations/{id}",
      "POST /admin/helpdesk/conversations/{id}/spam",
      "POST /admin/helpdesk/tickets",
      "PATCH /admin/helpdesk/tickets/{conversationId}",
    ],
    routes: [
      "src/routes/helpdesk/admin-conversations.routes.ts",
      "src/routes/helpdesk/admin-tickets.routes.ts",
    ],
    focus:
      "What an operator writes at the helpdesk (#182 C5b, ADR D-011 §9.1). The scenario class is " +
      "TWO WRITERS ON ONE ROW: two operators claiming at once, a reply behind a requester's newer " +
      "message, an edit against a version somebody else moved, and a status the ticket's machine " +
      "refuses must each leave one consistent row and one record of what happened.",
    extraAcs: [
      "Two claims at once answer one 200 and one 409 `helpdesk.already_claimed`, with one owner and one event, proved by a rendezvous.",
      "A note is never in the requester's copy of the thread, and a public reply never carries an operator's email.",
      "A note is its author's to change for ten minutes and nobody else's; a public reply never is.",
      "A redaction is audited with its reason and cannot be undone.",
      "An assignment names only a person who may work the conversation on the team it ends up with.",
      "A ticket's status moves only as C4's machine allows; `If-Match` refuses a stale write with 409.",
    ],
  },
  {
    id: "T30.242",
    title: "The helpdesk: a signed-in requester's own tickets and files",
    lane: "L7",
    phase: 3,
    effort: "M",
    areas: [],
    ids: [
      "GET /me/helpdesk/tickets",
      "POST /me/helpdesk/tickets",
      "GET /me/helpdesk/tickets/{id}",
      "GET /me/helpdesk/tickets/{id}/messages",
      "POST /me/helpdesk/tickets/{id}/messages",
      "POST /me/helpdesk/tickets/{id}/receipts",
      "POST /me/helpdesk/tickets/{id}/solve",
      "POST /me/helpdesk/tickets/{id}/attachments",
      "GET /me/helpdesk/attachments/{id}/link",
    ],
    routes: ["src/routes/helpdesk/requester.routes.ts"],
    focus:
      "A person's own support tickets (#182 C6, ADR D-011). The scenario class is WHOSE " +
      "CONVERSATION THIS IS: a ticket is reached only through its requester's id, and another " +
      "person's ticket, a note, and a file on a note answer what a missing one answers.",
    extraAcs: [
      "Another requester's ticket, a guest's conversation and a missing one are the same 404 body on every route.",
      "A thread never carries an internal note, an operator's id or address, or a visibility.",
      "A ticket about an order goes to the order's organisation, and another person's order is the 404 of a missing one.",
      "A retry with the same `clientMessageId` stores nothing and never moves the ticket twice; another account's key is 409.",
    ],
  },
  {
    id: "T30.243",
    title: "The helpdesk: a guest's ticket through an emailed link",
    lane: "L7",
    phase: 3,
    effort: "S",
    areas: [],
    ids: [
      "POST /helpdesk/tickets",
      "GET /helpdesk/guest/tickets/current",
      "GET /helpdesk/guest/tickets/current/messages",
      "POST /helpdesk/guest/tickets/current/messages",
      "POST /helpdesk/guest/tickets/current/receipts",
      "GET /helpdesk/guest/attachments/{id}/link",
    ],
    routes: ["src/routes/helpdesk/requester-guest.routes.ts"],
    focus:
      "A person without an account (#182 C6). The scenario class is A LINK IS A CREDENTIAL: " +
      "the token is stored hashed, travels in a fragment and a redacted header, and an " +
      "unknown, revoked and expired link are one 401.",
    extraAcs: [
      "Opening answers 202 with one body whether or not the address has an account.",
      "A revoked guest link closes the file links minted through it.",
    ],
  },
  {
    id: "T30.244",
    title: "The terms of every vocabulary",
    lane: "L5",
    phase: 3,
    effort: "S",
    areas: [],
    ids: ["GET /admin/terms/"],
    routes: ["src/routes/admin/terms.routes.ts"],
    focus:
      "A picker's list (#222): a term found by a part of its name without knowing its vocabulary.",
    extraAcs: [
      "`isActive=true` keeps a term only while its vocabulary is in use too.",
      "`displayName` is in the reader's language and `name` as it was written; only the second is searched.",
    ],
  },
  {
    id: "T30.245",
    title: "The actions the audit log can hold",
    lane: "L7",
    phase: 3,
    effort: "S",
    areas: [],
    ids: ["GET /admin/audit-logs/actions"],
    routes: ["src/routes/admin/audit-logs.routes.ts"],
    focus:
      "What a filter of the log offers (#222): every action a composed module declares, named in the reader's language.",
    extraAcs: [
      "An action of a module that is not composed is not offered.",
      "It answers what the log itself is readable by, and nothing about what was done.",
    ],
  },
  {
    id: "T30.246",
    title:
      "A customer with no password: the step-up's phone code, and their own back-in-stock requests",
    // L3, with T30.16: the phone code is served from the same route file, and
    // that bundle is at the ten-endpoint cap.
    lane: "L3",
    phase: 3,
    effort: "S",
    areas: [],
    ids: [
      "POST /me/security/step-up/phone-code",
      "GET /me/waitlist",
      "DELETE /me/waitlist/{productUnitId}",
    ],
    routes: ["src/routes/auth/me-security.routes.ts", "src/routes/account/me-waitlist.routes.ts"],
    focus:
      "An account made by a phone number, with no password and no address. The scenario class " +
      "is OWNERSHIP BY THE SESSION: nothing in a request names an account or a number, the code " +
      "goes only to the account's own verified phone, and a leave of a unit the account was " +
      "not waiting for is the same 204 as one it was.",
    extraAcs: [
      "A number changed within the cooling-off window refuses the send and the step-up.",
      "Another account's requests are never listed, and a leave never touches them.",
      "An account made by a phone number waits with no address, one row per unit.",
    ],
  },
  {
    // The next id after main's last. Another open branch may take it too;
    // whichever lands second renumbers.
    id: "T30.247",
    title: "Admin gift packaging",
    lane: "L6",
    phase: 3,
    effort: "S",
    areas: ["admin-gift-packaging"],
    routes: ["src/routes/admin/gift-packaging.routes.ts"],
    focus:
      "The wrappings a basket may choose, each priced per currency. The scenario class is MONEY " +
      "THAT MUST AGREE: the basket, the preview and the placed order charge the same sum.",
    extraAcs: [
      "A list of prices sent on an edit replaces the old one, and the answer says the active currencies the option is offered nowhere in.",
      "An option switched off or removed leaves the baskets that chose it on their next read; a placed order keeps its packaging line.",
    ],
  },
  {
    id: "T30.249",
    title: "The helpdesk: an agent's status and heartbeat, and how a team's queue is routed",
    lane: "L6",
    phase: 3,
    effort: "M",
    areas: [],
    ids: [
      "GET /admin/helpdesk/me",
      "PUT /admin/helpdesk/me/status",
      "POST /admin/helpdesk/me/heartbeat",
      "GET /admin/helpdesk/departments/{id}/settings",
      "PUT /admin/helpdesk/departments/{id}/settings",
    ],
    routes: [
      "src/routes/helpdesk/admin-agent.routes.ts",
      "src/routes/helpdesk/admin-settings.routes.ts",
    ],
    focus:
      "Routing a team's queue (#182 C8, ADR D-011 §5.5). The scenario class is ONE CONVERSATION, " +
      "ONE OWNER: two routing passes, a claim by hand and a pass at the same moment, and a member " +
      "who leaves while owning work must each end with one owner who may work it, or none.",
    extraAcs: [
      "Two routing passes on one team at once make one assignment, proved by a rendezvous.",
      "A claim by hand between a pass's pick and its write wins; the pass assigns nothing.",
      "Presence lives in Redis with a 30 s life and never in the database.",
      "A member who may no longer work a conversation has it given back to its team's queue.",
    ],
  },
  {
    id: "T30.248",
    title: "The people of an organisation",
    lane: "L7",
    phase: 3,
    effort: "S",
    areas: ["admin-people"],
    ids: [],
    routes: ["src/routes/admin/people.routes.ts"],
    focus:
      "Who dealt with the acting organisation (#222, D-013), and nothing of the accounts behind them.",
    extraAcs: [
      "The answer is the same for an operator of the organisation and for one of the instance acting in it.",
      "An address that is only on an account answers exactly as one nobody has.",
    ],
  },
  {
    id: "T30.250",
    title: "The helpdesk: canned replies, and a guest's new link",
    lane: "L6",
    phase: 3,
    effort: "M",
    areas: [],
    ids: [
      "GET /admin/helpdesk/canned-replies",
      "POST /admin/helpdesk/canned-replies",
      "PATCH /admin/helpdesk/canned-replies/{id}",
      "DELETE /admin/helpdesk/canned-replies/{id}",
      "POST /admin/helpdesk/tickets/{conversationId}/guest-link",
    ],
    routes: [
      "src/routes/helpdesk/admin-canned-replies.routes.ts",
      "src/routes/helpdesk/admin-guest-link.routes.ts",
    ],
    focus:
      "An organisation's own answers, and a guest's way back in (#182 C11, ADR D-011 §9.1). The " +
      "scenario class is WHOSE IS IT: a personal reply is its owner's alone, a shared one its " +
      "organisation's or its team's, and a new link goes only to the address the conversation holds.",
    extraAcs: [
      "A placeholder is filled from the conversation, never from the requester's account.",
      "A new link that was not emailed is dropped, and the guest's old link keeps working.",
      "No organisation lists, uses or reuses another organisation's canned reply.",
    ],
  },
  {
    id: "T30.251",
    title: "Cart: what goes with a basket",
    lane: "L2",
    phase: 3,
    effort: "S",
    areas: [],
    ids: ["GET /cart/suggestions"],
    routes: ["src/routes/cart/cart.routes.ts"],
    focus:
      "The basket's suggestions: products saved together with its own, then products sharing its " +
      "collections and brands. The scenario class is WHOSE SHOP: every candidate and every card " +
      "is the basket's own organisation's, and the basket's lines are never suggested back.",
    extraAcs: [
      "A product of another organisation is never suggested, however strongly it is paired.",
      "An empty basket answers an empty row, not an error.",
    ],
  },
  {
    id: "T30.252",
    title: "The helpdesk's chat widgets: their sites, their config and their signing secret",
    lane: "L6",
    phase: 3,
    effort: "M",
    areas: [],
    ids: [
      "GET /admin/helpdesk/widgets",
      "POST /admin/helpdesk/widgets",
      "GET /admin/helpdesk/widgets/{id}",
      "PATCH /admin/helpdesk/widgets/{id}",
      "DELETE /admin/helpdesk/widgets/{id}",
      "POST /admin/helpdesk/widgets/{id}/rotate-secret",
    ],
    routes: ["src/routes/helpdesk/admin-widgets.routes.ts"],
    focus:
      "A widget faces the public internet (#183 D2, livechat-technical §2.2). The scenario class " +
      "is THE EXACT ORIGIN AND THE SECRET SEEN ONCE: a lookalike, an http or a wildcard site is " +
      "refused, another organisation's widget or team is the 404 of a missing one, and the signing " +
      "secret appears in one answer only.",
    extraAcs: [
      "A site is stored as a browser sends Origin, so a page is matched by equality alone.",
      "The signing secret is sealed on the row and in no list, read, audit row or log.",
      "Making the secret needs a fresh step-up; the previous one stops verifying at once.",
    ],
  },
  {
    id: "T30.253",
    title: "The helpdesk: a live chat's end, transfer and conversion to a ticket",
    lane: "L6",
    phase: 3,
    effort: "M",
    areas: [],
    ids: [
      "POST /admin/helpdesk/conversations/{id}/end",
      "POST /admin/helpdesk/conversations/{id}/transfer",
      "POST /admin/helpdesk/conversations/{id}/convert-to-ticket",
    ],
    routes: ["src/routes/helpdesk/admin-chat.routes.ts"],
    focus:
      "A chat session's life once an agent has it (#183 D6, livechat-technical §4.5-4.6). The " +
      "scenario class is ONE LIVE SESSION: an end, a transfer, a conversion, a reopen and the " +
      "idle sweep on one conversation queue on its row lock, and each must leave at most one " +
      "session not ended and the conversation with one owner, or none. Three endpoints, under the " +
      "floor of five, because the rest of a chat's life (the visitor's end, the reopen, the idle " +
      "sweep) is services D3's widget routes and the worker call, not routes of their own.",
    extraAcs: [
      "Two transfers of one chat by its agent at once: one moves it, the other is 409, proved by a rendezvous.",
      "A conversion racing an end leaves one ticket and the session ended once.",
      "The idle sweep re-reads under the lock: a visitor's message committed meanwhile keeps the chat going.",
      "A conversion copies no message: the ticket is the same conversation.",
    ],
  },
  {
    id: "T30.254",
    title: "The chat widget's public API: the widget, its visitor, and a chat's thread",
    lane: "L6",
    phase: 3,
    effort: "L",
    areas: [],
    ids: [
      "GET /helpdesk/widgets/{key}",
      "POST /helpdesk/widgets/{key}/visitors",
      "GET /helpdesk/widgets/{key}/conversations",
      "POST /helpdesk/widgets/{key}/conversations",
      "GET /helpdesk/widgets/{key}/conversations/{id}",
      "GET /helpdesk/widgets/{key}/conversations/{id}/messages",
      "POST /helpdesk/widgets/{key}/conversations/{id}/messages",
      "POST /helpdesk/widgets/{key}/conversations/{id}/receipts",
      "POST /helpdesk/widgets/{key}/conversations/{id}/typing",
    ],
    routes: ["src/routes/helpdesk/widget-api.routes.ts"],
    focus:
      "Public, unauthenticated routes a seller's site calls (#183 D3, livechat-technical §3.1). " +
      "The scenario class is THE TOKEN ALONE: a visitor's token opens only that visitor's " +
      "conversations naming no account, at this widget; a session counts only from the " +
      "instance's own origins; the widget's sites get no credentialed CORS answer.",
    extraAcs: [
      "A linked visitor's token alone opens no account conversation, at any door.",
      "A token in the query string or the body is never read.",
      "Linking happens on an act, never on a page load.",
      "A token idle past 90 days is the same 401 as an unknown one.",
      "Two chats opened at once by one visitor make one, proved by a rendezvous.",
    ],
  },
  {
    id: "T30.255",
    title: "The chat widget's public API: a chat's end, rating, transcript, files and live updates",
    lane: "L6",
    phase: 3,
    effort: "M",
    areas: [],
    ids: [
      "POST /helpdesk/widgets/{key}/conversations/{id}/end",
      "POST /helpdesk/widgets/{key}/conversations/{id}/rating",
      "POST /helpdesk/widgets/{key}/conversations/{id}/transcript",
      "POST /helpdesk/widgets/{key}/conversations/{id}/attachments",
      "GET /helpdesk/widgets/{key}/attachments/{id}/link",
      "POST /helpdesk/widgets/{key}/realtime-tickets",
    ],
    routes: ["src/routes/helpdesk/widget-api.routes.ts"],
    focus:
      "What a widget visitor does around a chat (#183 D3). The scenario class is BOUNDED BY THE " +
      "VISITOR: a rating once, after the end; a transcript only to the visitor's own kept address, " +
      "within its limits; a file only in the visitor's own conversation; a realtime ticket naming " +
      "only conversations the token alone may read.",
    extraAcs: [
      "A transcript goes to the address kept on the visitor; another one is 409.",
      "A rating is stored once, on an ended chat, and erased with the requester.",
      "A realtime ticket never names a conversation that names an account.",
    ],
  },
  {
    id: "T30.256",
    title: "The helpdesk's live signals: typing, and who is looking",
    lane: "L6",
    phase: 3,
    effort: "S",
    areas: [],
    ids: ["POST /admin/helpdesk/conversations/{id}/typing"],
    routes: ["src/routes/helpdesk/admin-conversations.routes.ts"],
    focus:
      "Said live and kept nowhere (#183 D7, ADR D-011 K4). The scenario class is WHO IS TOLD: " +
      "the desk by id and target, the requester by display name and only for a reply, and an " +
      "operator out of scope neither told nor able to tell.",
    extraAcs: [
      "A note's typing reaches the desk's live topic and never the requester's.",
      "Nothing is written: no row, no topic log, and a reconnect with a cursor replays none of it.",
      "With the realtime layer off the answer is still 204, nothing is said, and the no-op is counted.",
    ],
  },
  {
    id: "T30.257",
    title: "The helpdesk's visitor bans",
    lane: "L6",
    phase: 3,
    effort: "S",
    areas: [],
    ids: [
      "GET /admin/helpdesk/bans",
      "POST /admin/helpdesk/bans",
      "DELETE /admin/helpdesk/bans/{id}",
    ],
    routes: ["src/routes/helpdesk/admin-bans.routes.ts"],
    focus:
      "An organisation bans a widget visitor, and perhaps its address or the address's /64 " +
      "(#183 D9). The scenario class is NO ORACLE: a banned party is answered exactly as an " +
      "unknown token or a busy address is, no address is ever stored, and another " +
      "organisation's ban or visitor is the 404 of a missing one. Three endpoints, under the " +
      "floor of five, because a ban has nothing else beside it: the widget routes it changes " +
      "are T30.254's and T30.255's.",
    extraAcs: [
      "A ban refuses its visitor's every door with the unknown token's 401, word for word.",
      "An address ban refuses that address only; a bucket ban the whole /64.",
      "A lifted or expired ban lets the visitor back on its next request.",
      "A banned visitor's open connection ends at its next recheck.",
    ],
  },
  {
    // Its own bundle rather than T30.240's area claim, which holds ten, the cap.
    id: "T30.258",
    title: "The helpdesk desk's files: a message's files, the link that opens one, and the upload",
    lane: "L6",
    phase: 3,
    effort: "S",
    areas: [],
    ids: [
      "GET /admin/helpdesk/conversations/{id}/attachments/{attachmentId}/link",
      "POST /admin/helpdesk/conversations/{id}/attachments",
    ],
    routes: ["src/routes/helpdesk/admin-conversations.routes.ts"],
    focus:
      "The operator sees the files a customer sent (ADR D-011 §9.4): every message the desk reads " +
      "carries them, and one opens by the kernel's short-lived signed link, minted through the " +
      "helpdesk's door. The scenario class is A DOOR ASKED TWICE: the link is decided again when " +
      "it is opened, so access withdrawn between the mint and the click closes it; a note's file " +
      "opens for the desk and never for the requester; an unscanned or infected file opens for " +
      "nobody; another conversation's file is the 404 of a missing one. The operator's own file " +
      "(#329) is uploaded to one conversation and sent once, by its uploader, on a reply or a note.",
    extraAcs: [
      "A link minted before the operator left the team is the dead link's 404 when opened.",
      "A file of a sibling conversation the operator may also see does not open on this one.",
      "The desk's realtime message event carries the files through the layer's own schema.",
      "Neither side can send what the other uploaded and did not send.",
    ],
  },
  {
    id: "T30.259",
    title: "Who can take this: the transfer's and the assignment's picker",
    lane: "L6",
    phase: 3,
    effort: "S",
    areas: [],
    ids: ["GET /admin/helpdesk/operators", "GET /admin/helpdesk/departments"],
    routes: ["src/routes/helpdesk/admin-operators.routes.ts"],
    focus:
      "The operators of the acting organisation who may take a conversation or a team's work " +
      "(#183). The scenario class is AGREEMENT: the picker decides nothing of its own, so every " +
      "operator it offers is accepted by the assignment, its `takesChatNow` is the transfer's " +
      "answer, and one it leaves out is refused, proved by sending the action for each.",
    extraAcs: [
      "Every operator listed is accepted by `POST …/assign`; one left out is its 422.",
      "`takesChatNow` equals the transfer's answer, at and under a limit; `team.takesChatNow` the team transfer's.",
      "Another organisation's operator is never listed, even with a row on this organisation's team.",
      "Names only: no address and no phone.",
    ],
  },
  {
    id: "T30.260",
    title: "An operator's own chat limit",
    lane: "L6",
    phase: 3,
    effort: "S",
    areas: [],
    ids: ["PUT /admin/helpdesk/operators/{userId}/chat-limit"],
    routes: ["src/routes/helpdesk/admin-operators.routes.ts"],
    focus:
      "How many live chats one operator serves at once in an organisation (#183), which routing " +
      "has read since D5 and nothing set. The scenario class is THE LIMIT IS WHAT IS COUNTED: a " +
      "value set here is what a claim's 409 counts against, null falls back to the team's, and a " +
      "lead of one organisation reaches no operator of another.",
    extraAcs: [
      "At the limit a claim is 409 `helpdesk.over_capacity`; raised, the claim is taken.",
      "Null falls back to the team's limit, and `GET /admin/helpdesk/me` says which applies.",
      "A lead of one organisation setting it for another's operator is 404, and B's is untouched.",
    ],
  },
  {
    id: "T30.261",
    title: "What goes out on these days",
    lane: "L6",
    phase: 3,
    effort: "S",
    areas: ["admin-orders"],
    include: ["/admin/orders/deliveries"],
    routes: ["src/routes/admin/orders.routes.ts"],
    focus:
      "The delivery seats orders hold over a range of days (#348). Its own bundle because T30.50 is " +
      "at the ten-endpoint cap, and because the subject is a day and not an order. The scenario class " +
      "is WHO IS LEFT OUT: a round that misses somebody is a delivery that does not happen, so a day " +
      "since closed still lists its seats, and a released one is not listed.",
    extraAcs: [
      "Two seats of one day come by hour, a third of the next day after them, and a page cut there continues.",
      "A released seat, and a seat of another organisation's order, are absent.",
      "A day there is none of, a range backwards and one over the limit are the same 422.",
    ],
  },
  {
    id: "T30.262",
    title: "Taking a subscriber off who asks an operator",
    lane: "L7",
    phase: 3,
    effort: "S",
    areas: [],
    ids: ["POST /admin/newsletter/subscribers/{id}/unsubscribe"],
    routes: ["src/modules/engagement/newsletter/routes/admin-newsletter.routes.ts"],
    focus:
      "An operator unsubscribes somebody who asked by phone or letter. The scenario class is ONE END " +
      "STATE BY TWO WAYS: the row and the account's consent end as the person's own link leaves " +
      "them, and nothing here subscribes anybody.",
    extraAcs: [
      "The row is unsubscribed and the account of its address no longer consents, linked or not.",
      "It is audited once, with who and why; a second request changes and records nothing.",
      "An operator who may only read the list is refused.",
    ],
  },
  {
    id: "T30.263",
    title: "A file is checked for malware again",
    lane: "L5",
    phase: 3,
    effort: "S",
    areas: [],
    ids: ["POST /admin/media/{id}/rescan"],
    routes: ["src/routes/admin/media.routes.ts"],
    focus:
      "A file whose check failed, or was never made, is asked for again. The scenario class is WHAT " +
      "IS SERVED MEANWHILE: from the request to the verdict it is served to nobody, and with checking " +
      "off a failed file is never let through as one nobody checked.",
    extraAcs: [
      "A failed and a never checked file wait again and one scan is queued; any other state is a 409.",
      "With scanning off it is a 409, and a failed file stays withheld.",
      "Another organisation's file is a 404.",
    ],
  },
  {
    id: "T30.264",
    title: "An entry's terms, read back",
    lane: "L5",
    phase: 3,
    effort: "S",
    areas: [],
    ids: ["GET /admin/entries/{id}/terms"],
    routes: ["src/routes/admin/content-entries.routes.ts"],
    focus:
      "What the PUT beside it replaces (#368). Its own bundle because T30.33 is at the ten-endpoint " +
      "cap. The scenario class is WHAT IS LEFT OUT: a term of a field the reader may not see is not " +
      "named, and a client that would write the list back is told that there is one.",
    extraAcs: [
      "Both a field's terms and those set directly are in it, a retired one too.",
      "A withheld vocabulary's terms are absent and `hasWithheld` is true.",
      "An entry of another organisation, or pinned to another role, is the 404 of an unknown id.",
    ],
  },
];
