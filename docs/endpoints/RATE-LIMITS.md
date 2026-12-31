# Rate-limit policy

> **Generated** by `npm run gen:inventory`. Do not hand-edit — every cell is derived from the
> OpenAPI document, which is itself derived from the routes as the limiter tiered them at boot.
> `npm run gen:inventory -- --check` fails when this file is stale.
>
> The vocabulary lives in `src/config/rate-limit-tiers.ts`; the gate that a new endpoint cannot
> slip past is `test/endpoint/_meta/rate-limit-policy.test.ts`.

## What was wrong

Before M49, limits were added where somebody had thought of them: **1096 endpoints, every
one keyed by IP, 74 with a limit of their own, and no per-actor
limiting anywhere.**
Per-IP-only is simultaneously too strict and too loose — an office behind one NAT shares a bucket, so
one colleague's bulk edit throttles everybody, while one authenticated account can spend the whole
instance's quota from a handful of addresses.

**What changed for most endpoints is the key, not the number.**

## The five tiers

| Tier | Limit | Keyed by | Endpoints | Why |
| --- | --- | --- | --- | --- |
| `public-unauthenticated` | `RATE_LIMIT_MAX` / 1 minute | ip | 127 | No identity to key against, so the address is all there is. 100/minute is today's ceiling, unchanged. |
| `public-file` | 1500 / 1 minute, or `RATE_LIMIT_MAX` where higher | ip | 3 | A page's own pictures: dozens at once, and the same bytes for everybody. |
| `authenticated-read` | `RATE_LIMIT_MAX` / 1 minute | actor | 384 | Enumeration is the risk and the actor is the right unit for it. Same number as today, keyed per account instead of per address. |
| `authenticated-write` | `RATE_LIMIT_MAX` / 1 minute | actor | 551 | Deliberately equal to the read tier for now: this milestone changes keys, not numbers. Separate so a future tightening is one line here. |
| `metered` | 30 / 1 hour | actor | 25 | Each call spends money or a provider quota. Strict by design: the cost of being wrong here is a bill, not a slow page. |
| `webhook` | `RATE_LIMIT_MAX` / 1 minute | ip | 6 | A provider retries, and dropping a retry loses an event we were paid for. Keyed by address because the signature is not verifiable before the body is parsed. |
| `service` | 300 / 1 minute | client | 0 | A machine calls faster than a person and is one known party. Keyed by the client its key proved; an operator sets a client's own number. |

`RATE_LIMIT_MAX` defaults to 100. `metered` deliberately does **not** follow it: 30/hour is a
statement about money, and a benchmark raising a throughput knob must not also raise how many refunds
an hour an account may issue.

## Endpoints with no tier

None. Every endpoint in the document carries a tier, which is the property the structural gate
asserts — an endpoint cannot be added without one.

## Bespoke limits that survive their tier

A route may set its own `config.rateLimit`. The effective limit is the **stricter** of the two,
compared as a rate rather than as a raw `max` — `5 / 10 minutes` and `10 / minute` cannot be
compared by their first number. These 68 are kept because they are stricter than the
tier they sit in; a tier that overwrote them would silently loosen exactly the endpoints somebody had
already thought hardest about.

| Endpoint | Tier | Bespoke | Per minute |
| --- | --- | --- | --- |
| `GET /content/{typeKey}/{slug}/albums/{fieldKey}/{index}/download` | `public-unauthenticated` | 60 / 1 minute | 60.00 |
| `POST /content/{typeKey}/{slug}/albums/{fieldKey}/lead` | `public-unauthenticated` | 10 / 10 minutes | 1.00 |
| `POST /auth/2fa` | `public-unauthenticated` | 10 / 10 minutes | 1.00 |
| `POST /auth/2fa/webauthn/options` | `public-unauthenticated` | 10 / 10 minutes | 1.00 |
| `GET /auth/config` | `public-unauthenticated` | 60 / 1 minute | 60.00 |
| `POST /auth/google` | `public-unauthenticated` | 20 / 10 minutes | 2.00 |
| `POST /auth/handoff` | `public-unauthenticated` | 10 / 10 minutes | 1.00 |
| `POST /auth/otp/request` | `metered` | 3 / 10 minutes | 0.30 |
| `POST /auth/otp/verify` | `public-unauthenticated` | 10 / 10 minutes | 1.00 |
| `POST /auth/password` | `public-unauthenticated` | 10 / 10 minutes | 1.00 |
| `POST /auth/refresh` | `public-unauthenticated` | 60 / 10 minutes | 6.00 |
| `POST /checkout/` | `public-unauthenticated` | 20 / 1 minute | 20.00 |
| `POST /checkout/{orderId}/offline-payment/receipt/upload` | `public-unauthenticated` | 20 / 10 minutes | 2.00 |
| `POST /checkout/{orderId}/pay` | `public-unauthenticated` | 20 / 1 minute | 20.00 |
| `POST /checkout/pay-link` | `public-unauthenticated` | 30 / 10 minutes | 3.00 |
| `POST /checkout/preview` | `public-unauthenticated` | 20 / 1 minute | 20.00 |
| `POST /content/{typeKey}/{slug}/comments` | `public-unauthenticated` | 10 / 10 minutes | 1.00 |
| `POST /content/{typeKey}/{slug}/reviews` | `public-unauthenticated` | 10 / 10 minutes | 1.00 |
| `POST /content/{typeKey}/{slug}/ugc-attachment` | `public-unauthenticated` | 20 / 10 minutes | 2.00 |
| `POST /forms/{slug}/submissions` | `public-unauthenticated` | 10 / 10 minutes | 1.00 |
| `POST /forms/{slug}/upload/{fieldKey}` | `public-unauthenticated` | 20 / 10 minutes | 2.00 |
| `POST /helpdesk/guest/tickets/current/messages` | `public-unauthenticated` | 30 / 1 minute | 30.00 |
| `POST /helpdesk/tickets` | `public-unauthenticated` | 5 / 10 minutes | 0.50 |
| `GET /inventory/verify/{serial}` | `public-unauthenticated` | 20 / 1 minute | 20.00 |
| `POST /inventory/waitlist` | `public-unauthenticated` | 10 / 1 minute | 10.00 |
| `GET /inventory/waitlist/unsubscribe/{token}` | `public-unauthenticated` | 20 / 1 minute | 20.00 |
| `POST /inventory/waitlist/unsubscribe/{token}` | `public-unauthenticated` | 20 / 1 minute | 20.00 |
| `POST /inventory/warranty/register` | `public-unauthenticated` | 10 / 10 minutes | 1.00 |
| `POST /me/data-export` | `metered` | 5 / 1 hour | 0.08 |
| `GET /me/data-export/{token}/download` | `authenticated-read` | 20 / 1 hour | 0.33 |
| `POST /me/documents/{key}/accept` | `authenticated-write` | 30 / 10 minutes | 3.00 |
| `POST /me/helpdesk/tickets` | `authenticated-write` | 10 / 10 minutes | 1.00 |
| `POST /me/helpdesk/tickets/{id}/attachments` | `authenticated-write` | 20 / 10 minutes | 2.00 |
| `POST /me/helpdesk/tickets/{id}/messages` | `authenticated-write` | 30 / 1 minute | 30.00 |
| `POST /me/memberships/{id}/card` | `authenticated-write` | 20 / 1 minute | 20.00 |
| `GET /me/memberships/{id}/renewals/{cycleNumber}/invoice` | `authenticated-read` | 30 / 10 minutes | 3.00 |
| `POST /me/orders/{id}/claims/evidence` | `authenticated-write` | 20 / 10 minutes | 2.00 |
| `GET /me/orders/{id}/documents/{documentId}/pdf` | `authenticated-read` | 30 / 10 minutes | 3.00 |
| `POST /me/orders/attach` | `authenticated-write` | 10 / 10 minutes | 1.00 |
| `POST /me/payment-cards` | `authenticated-write` | 10 / 1 minute | 10.00 |
| `POST /me/payment-cards/setup` | `authenticated-write` | 10 / 1 minute | 10.00 |
| `POST /me/profile/email` | `metered` | 5 / 1 hour | 0.08 |
| `POST /me/profile/phone/confirm` | `authenticated-write` | 10 / 15 minutes | 0.67 |
| `POST /me/push-devices` | `authenticated-write` | 20 / 1 hour | 0.33 |
| `PUT /me/security/password` | `authenticated-write` | 10 / 10 minutes | 1.00 |
| `POST /me/security/step-up/phone-code` | `authenticated-write` | 10 / 10 minutes | 1.00 |
| `POST /newsletter/subscribe` | `public-unauthenticated` | 5 / 10 minutes | 0.50 |
| `GET /notifications/opt-out/{token}` | `public-unauthenticated` | 30 / 1 minute | 30.00 |
| `GET /notifications/track/click/{token}` | `public-unauthenticated` | 100 / 1 minute | 100.00 |
| `GET /notifications/track/open/{token}` | `public-unauthenticated` | 100 / 1 minute | 100.00 |
| `POST /orders/lookup` | `public-unauthenticated` | 10 / 10 minutes | 1.00 |
| `POST /orders/lookup/phone` | `public-unauthenticated` | 10 / 10 minutes | 1.00 |
| `GET /realtime/probe` | `public-unauthenticated` | 10 / 1 minute | 10.00 |
| `POST /realtime/tickets` | `authenticated-write` | 30 / 1 minute | 30.00 |
| `GET /realtime/ws` | `authenticated-read` | 30 / 1 minute | 30.00 |
| `POST /ugc/{id}/react` | `authenticated-write` | 60 / 1 minute | 60.00 |
| `POST /ugc/{id}/report` | `authenticated-write` | 20 / 10 minutes | 2.00 |
| `POST /admin/auth/login` | `public-unauthenticated` | 10 / 10 minutes | 1.00 |
| `POST /admin/auth/password-reset` | `public-unauthenticated` | 5 / 10 minutes | 0.50 |
| `POST /admin/auth/password-reset/complete` | `public-unauthenticated` | 10 / 10 minutes | 1.00 |
| `PATCH /admin/field-sets/{id}` | `authenticated-write` | 20 / 1 minute | 20.00 |
| `GET /admin/fiscal-documents/{id}/pdf` | `authenticated-read` | 30 / 10 minutes | 3.00 |
| `POST /admin/fiscal-documents/{id}/render` | `authenticated-write` | 30 / 10 minutes | 3.00 |
| `POST /admin/helpdesk/conversations/{id}/attachments` | `authenticated-write` | 60 / 10 minutes | 6.00 |
| `POST /admin/helpdesk/tickets/{conversationId}/guest-link` | `authenticated-write` | 10 / 10 minutes | 1.00 |
| `GET /admin/orders/drafts/lookup/customers` | `authenticated-read` | 30 / 1 minute | 30.00 |
| `GET /admin/orders/drafts/lookup/customers/{userId}/addresses` | `authenticated-read` | 60 / 1 minute | 60.00 |
| `GET /admin/orders/drafts/lookup/pieces` | `authenticated-read` | 60 / 1 minute | 60.00 |

## Dispositions

**None.** The pass over all 1096 endpoints found no unprotected endpoint. The tier is
derived rather than declared, so an endpoint cannot arrive without one; the only routes not tiered are
the ones below, which run a stricter limiter of their own.

`#26`'s definition of done is that a finding without a disposition is not done, so the mechanism
exists and `npm run gen:inventory` refuses to write this file if a gap ever appears without one.

## Routes that run their own limiter

A route may compute its `max` from a setting, or supply its own key. The tier does not touch
those: replacing their configuration would take both away, and take them away silently, because
there is nothing to compare and no test that would notice. They are listed here with the tier they
would otherwise sit in.

- `POST /content/{typeKey}/{slug}/depth` — would be `public-unauthenticated`
- `POST /content/{typeKey}/{slug}/react` — would be `authenticated-write`
- `GET /realtime/sse` — would be `authenticated-read`
- `POST /admin/imports/{key}` — would be `authenticated-write`
- `POST /admin/imports/jobs/{id}/apply` — would be `authenticated-write`
- `POST /admin/notifications/events/{key}/templates/{channelKind}/test-send` — would be `metered`

## Every endpoint

**Enumerates** marks a read that returns a set a caller could walk (#26 AC2). **Metered** marks an
endpoint declared in `METERED_ENDPOINTS` as spending money or a provider quota (#26 AC3) — declared
rather than derived, because nothing in a route's shape says it calls Stripe.

| Endpoint | Auth | Tier | Keyed by | Effective limit | Enumerates | Metered |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /config/` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /health` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /health/ready` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /metrics` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /cart/` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /cart/coupon` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /cart/coupon` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /cart/coupon/{code}` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /cart/gift` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /cart/lines` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /cart/lines/{lineKey}` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /cart/lines/{productId}` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /cart/reserve` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /cart/shipping-quote` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /cart/suggestions` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /catalog/brands` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /catalog/brands/{slug}` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /catalog/collections` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /catalog/collections/{slug}` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /catalog/facets` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /catalog/products` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /catalog/products/{slug}` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /catalog/products/{slug}/variant` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /catalog/suggest` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /content/{typeKey}` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /content/{typeKey}/{slug}` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /content/{typeKey}/{slug}/albums/{fieldKey}/{index}/download` | public | `public-unauthenticated` | ip | 60 / 1 minute (bespoke) | yes |  |
| `POST /content/{typeKey}/{slug}/albums/{fieldKey}/lead` | public | `public-unauthenticated` | ip | 10 / 10 minutes (bespoke) |  |  |
| `GET /content/{typeKey}/{slug}/breadcrumb` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /content/{typeKey}/{slug}/case-form` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /content/{typeKey}/{slug}/depth` | public | `public-unauthenticated` | route | route-managed |  |  |
| `GET /content/{typeKey}/{slug}/page` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /content/{typeKey}/{slug}/preview` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /content/{typeKey}/{slug}/react` | user | `authenticated-write` | route | route-managed |  |  |
| `GET /content/{typeKey}/{slug}/related` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /content/{typeKey}/{slug}/reverse/{relationKey}` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /content/{typeKey}/{slug}/specs` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /content/{typeKey}/{slug}/ugc-form` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /content/{typeKey}/by-url/{urlEncode}` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /content/{typeKey}/filters` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /content/{typeKey}/specs/compare` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /content/singletons/{key}` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /media/{assetId}` | public | `public-file` | ip | 1500 / 1 minute, or `RATE_LIMIT_MAX` where higher | yes |  |
| `GET /media/{assetId}/{variant}` | public | `public-file` | ip | 1500 / 1 minute, or `RATE_LIMIT_MAX` where higher | yes |  |
| `GET /media/{assetId}/{variant}/{name}` | public | `public-file` | ip | 1500 / 1 minute, or `RATE_LIMIT_MAX` where higher | yes |  |
| `GET /media/private/{token}` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /media/uploads/local` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /menus/` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /menus/{slug}` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /search/` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /seo/canonical` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /seo/robots` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /seo/site` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /seo/sitemap` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /taxonomies/{key}` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /taxonomies/{key}/terms/{slug}` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /auth/2fa` | public | `public-unauthenticated` | ip | 10 / 10 minutes (bespoke) |  |  |
| `POST /auth/2fa/webauthn/options` | public | `public-unauthenticated` | ip | 10 / 10 minutes (bespoke) |  |  |
| `GET /auth/config` | public | `public-unauthenticated` | ip | 60 / 1 minute (bespoke) | yes |  |
| `POST /auth/google` | public | `public-unauthenticated` | ip | 20 / 10 minutes (bespoke) |  |  |
| `POST /auth/handoff` | public | `public-unauthenticated` | ip | 10 / 10 minutes (bespoke) |  |  |
| `POST /auth/impersonate/stop` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /auth/logout` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /auth/logout-all` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /auth/me` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /auth/otp/request` | public | `metered` | actor | 3 / 10 minutes (bespoke) |  | yes |
| `POST /auth/otp/verify` | public | `public-unauthenticated` | ip | 10 / 10 minutes (bespoke) |  |  |
| `POST /auth/password` | public | `public-unauthenticated` | ip | 10 / 10 minutes (bespoke) |  |  |
| `POST /auth/refresh` | public | `public-unauthenticated` | ip | 60 / 10 minutes (bespoke) |  |  |
| `GET /auth/verify-email/{token}` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /cases/track` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /checkout/` | public | `public-unauthenticated` | ip | 20 / 1 minute (bespoke) |  |  |
| `POST /checkout/{orderId}/offline-payment` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /checkout/{orderId}/offline-payment/receipt` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /checkout/{orderId}/offline-payment/receipt/upload` | public | `public-unauthenticated` | ip | 20 / 10 minutes (bespoke) |  |  |
| `POST /checkout/{orderId}/pay` | public | `public-unauthenticated` | ip | 20 / 1 minute (bespoke) |  |  |
| `POST /checkout/pay-link` | public | `public-unauthenticated` | ip | 30 / 10 minutes (bespoke) |  |  |
| `GET /checkout/payment-methods` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /checkout/preview` | public | `public-unauthenticated` | ip | 20 / 1 minute (bespoke) |  |  |
| `GET /checkout/return/{providerKey}` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /collections/{key}` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /content/{typeKey}/{slug}/comments` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /content/{typeKey}/{slug}/comments` | public | `public-unauthenticated` | ip | 10 / 10 minutes (bespoke) |  |  |
| `GET /content/{typeKey}/{slug}/reviews` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /content/{typeKey}/{slug}/reviews` | public | `public-unauthenticated` | ip | 10 / 10 minutes (bespoke) |  |  |
| `POST /content/{typeKey}/{slug}/ugc-attachment` | public | `public-unauthenticated` | ip | 20 / 10 minutes (bespoke) |  |  |
| `GET /documents/{key}` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /forms/{slug}` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /forms/{slug}/submissions` | public | `public-unauthenticated` | ip | 10 / 10 minutes (bespoke) |  |  |
| `POST /forms/{slug}/upload/{fieldKey}` | public | `public-unauthenticated` | ip | 20 / 10 minutes (bespoke) |  |  |
| `GET /helpdesk/guest/attachments/{id}/link` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /helpdesk/guest/tickets/current` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /helpdesk/guest/tickets/current/messages` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /helpdesk/guest/tickets/current/messages` | public | `public-unauthenticated` | ip | 30 / 1 minute (bespoke) |  |  |
| `POST /helpdesk/guest/tickets/current/receipts` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /helpdesk/tickets` | public | `public-unauthenticated` | ip | 5 / 10 minutes (bespoke) |  |  |
| `GET /helpdesk/widgets/{key}` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /helpdesk/widgets/{key}/attachments/{id}/link` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /helpdesk/widgets/{key}/conversations` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /helpdesk/widgets/{key}/conversations` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /helpdesk/widgets/{key}/conversations/{id}` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /helpdesk/widgets/{key}/conversations/{id}/attachments` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /helpdesk/widgets/{key}/conversations/{id}/end` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /helpdesk/widgets/{key}/conversations/{id}/messages` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /helpdesk/widgets/{key}/conversations/{id}/messages` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /helpdesk/widgets/{key}/conversations/{id}/rating` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /helpdesk/widgets/{key}/conversations/{id}/receipts` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /helpdesk/widgets/{key}/conversations/{id}/transcript` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /helpdesk/widgets/{key}/conversations/{id}/typing` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /helpdesk/widgets/{key}/realtime-tickets` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /helpdesk/widgets/{key}/visitors` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /inventory/verify/{serial}` | public | `public-unauthenticated` | ip | 20 / 1 minute (bespoke) | yes |  |
| `POST /inventory/waitlist` | public | `public-unauthenticated` | ip | 10 / 1 minute (bespoke) |  |  |
| `GET /inventory/waitlist/unsubscribe/{token}` | public | `public-unauthenticated` | ip | 20 / 1 minute (bespoke) | yes |  |
| `POST /inventory/waitlist/unsubscribe/{token}` | public | `public-unauthenticated` | ip | 20 / 1 minute (bespoke) |  |  |
| `POST /inventory/warranty/register` | public | `public-unauthenticated` | ip | 10 / 10 minutes (bespoke) |  |  |
| `GET /me/addresses/` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /me/addresses/` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /me/addresses/{id}` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /me/addresses/{id}` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /me/addresses/{id}/default` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /me/cases/` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /me/cases/` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /me/cases/{id}` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /me/cases/{id}` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /me/cases/{id}/documents` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /me/cases/{id}/documents` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /me/cases/{id}/documents/{docId}` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /me/cases/{id}/documents/{docId}/download` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /me/cases/{id}/documents/{docId}/download-token` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /me/cases/{id}/submit` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /me/dashboard` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /me/data-export` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /me/data-export` | user | `metered` | actor | 5 / 1 hour (bespoke) |  | yes |
| `GET /me/data-export/{token}/download` | user | `authenticated-read` | actor | 20 / 1 hour (bespoke) | yes |  |
| `GET /me/documents` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /me/documents/{key}/accept` | user | `authenticated-write` | actor | 30 / 10 minutes (bespoke) |  |  |
| `GET /me/downloads` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /me/downloads/{id}/link` | user | `metered` | actor | 30 / 1 hour |  | yes |
| `GET /me/helpdesk/attachments/{id}/link` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /me/helpdesk/tickets` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /me/helpdesk/tickets` | user | `authenticated-write` | actor | 10 / 10 minutes (bespoke) |  |  |
| `GET /me/helpdesk/tickets/{id}` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /me/helpdesk/tickets/{id}/attachments` | user | `authenticated-write` | actor | 20 / 10 minutes (bespoke) |  |  |
| `GET /me/helpdesk/tickets/{id}/messages` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /me/helpdesk/tickets/{id}/messages` | user | `authenticated-write` | actor | 30 / 1 minute (bespoke) |  |  |
| `POST /me/helpdesk/tickets/{id}/receipts` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /me/helpdesk/tickets/{id}/solve` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /me/identities` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `DELETE /me/identities/{provider}` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /me/inbox` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /me/inbox/{id}/read` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /me/inbox/read-all` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /me/inbox/unread-count` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /me/media/{id}/private-link` | user | `metered` | actor | 30 / 1 hour |  | yes |
| `GET /me/memberships` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /me/memberships/{id}` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /me/memberships/{id}/auto-renew` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /me/memberships/{id}/card` | user | `authenticated-write` | actor | 20 / 1 minute (bespoke) |  |  |
| `GET /me/memberships/{id}/next-charge` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /me/memberships/{id}/renewals/{cycleNumber}/invoice` | user | `authenticated-read` | actor | 30 / 10 minutes (bespoke) | yes |  |
| `GET /me/notification-preferences` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /me/notification-preferences` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /me/notifications` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /me/notifications/read` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /me/onboarding` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /me/onboarding/complete` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /me/orders/` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /me/orders/{id}` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /me/orders/{id}/cancel` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /me/orders/{id}/claims` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /me/orders/{id}/claims` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /me/orders/{id}/claims/evidence` | user | `authenticated-write` | actor | 20 / 10 minutes (bespoke) |  |  |
| `GET /me/orders/{id}/documents` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /me/orders/{id}/documents/{documentId}/pdf` | user | `authenticated-read` | actor | 30 / 10 minutes (bespoke) | yes |  |
| `GET /me/orders/{id}/invoice` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /me/orders/{id}/reorder` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /me/orders/{id}/tracker` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /me/orders/{id}/withdraw` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /me/orders/attach` | user | `authenticated-write` | actor | 10 / 10 minutes (bespoke) |  |  |
| `GET /me/orders/counts` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /me/organizations` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /me/organizations/invitations/{token}/accept` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /me/payment-cards` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /me/payment-cards` | user | `authenticated-write` | actor | 10 / 1 minute (bespoke) |  |  |
| `DELETE /me/payment-cards/{id}` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /me/payment-cards/setup` | user | `authenticated-write` | actor | 10 / 1 minute (bespoke) |  |  |
| `GET /me/payments/` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /me/payments/` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /me/payments/{id}` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /me/payments/{id}/cancel` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /me/payments/{id}/receipt` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /me/payments/{id}/receipt/upload` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /me/phones/` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /me/phones/` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /me/phones/{id}` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /me/phones/{id}` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /me/phones/{id}/primary` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /me/preferences` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /me/preferences` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /me/profile` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /me/profile` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /me/profile-completion` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /me/profile-fields` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /me/profile/email` | user | `metered` | actor | 5 / 1 hour (bespoke) |  | yes |
| `DELETE /me/profile/email` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /me/profile/phone` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /me/profile/phone/code` | user | `metered` | actor | 30 / 1 hour |  | yes |
| `POST /me/profile/phone/confirm` | user | `authenticated-write` | actor | 10 / 15 minutes (bespoke) |  |  |
| `GET /me/profile/public` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PUT /me/profile/public` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /me/push-devices` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /me/push-devices` | user | `authenticated-write` | actor | 20 / 1 hour (bespoke) |  |  |
| `DELETE /me/push-devices/{id}` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /me/returns/{id}` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /me/returns/{id}/cancel` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /me/returns/reasons` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /me/saved-articles` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /me/saved-articles` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /me/saved-articles/{entryId}` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /me/saved-searches/` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /me/saved-searches/` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /me/saved-searches/{id}` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /me/saved-searches/{id}/run` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /me/security/` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /me/security/2fa` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /me/security/2fa/disable` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /me/security/2fa/enable` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /me/security/2fa/recovery-codes/regenerate` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /me/security/2fa/setup` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /me/security/activity` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /me/security/login-history` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PUT /me/security/password` | user | `authenticated-write` | actor | 10 / 10 minutes (bespoke) |  |  |
| `DELETE /me/security/password` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /me/security/sessions` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `DELETE /me/security/sessions/{id}` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /me/security/sessions/revoke-others` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /me/security/step-up` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /me/security/step-up/options` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /me/security/step-up/phone-code` | user | `authenticated-write` | actor | 10 / 10 minutes (bespoke) |  |  |
| `GET /me/security/trusted-devices` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `DELETE /me/security/trusted-devices/{id}` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /me/security/trusted-devices/revoke-all` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /me/security/webauthn` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `DELETE /me/security/webauthn/{id}` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /me/security/webauthn/register/options` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /me/security/webauthn/register/verify` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /me/tax-profile/` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PUT /me/tax-profile/` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /me/ugc/` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /me/ugc/{id}` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /me/ugc/{id}` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /me/waitlist` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `DELETE /me/waitlist/{productUnitId}` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /me/wallets/` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /me/wallets/{id}` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /me/wallets/{id}/deposits` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /me/wallets/{id}/deposits` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /me/wallets/{id}/deposits/{depositId}` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /me/wallets/{id}/deposits/{depositId}/confirm` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /me/wallets/{id}/entries` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /me/wallets/{id}/entries/{entryId}` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /me/wallets/{id}/summary` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /me/wallets/{id}/transfers` | user | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /membership/plans` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /newsletter/confirm/{token}` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /newsletter/subscribe` | public | `public-unauthenticated` | ip | 5 / 10 minutes (bespoke) |  |  |
| `GET /newsletter/unsubscribe/{token}` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /notifications/opt-out/{token}` | public | `public-unauthenticated` | ip | 30 / 1 minute (bespoke) | yes |  |
| `GET /notifications/track/click/{token}` | public | `public-unauthenticated` | ip | 100 / 1 minute (bespoke) | yes |  |
| `GET /notifications/track/open/{token}` | public | `public-unauthenticated` | ip | 100 / 1 minute (bespoke) | yes |  |
| `POST /orders/lookup` | public | `public-unauthenticated` | ip | 10 / 10 minutes (bespoke) |  |  |
| `POST /orders/lookup/phone` | public | `public-unauthenticated` | ip | 10 / 10 minutes (bespoke) |  |  |
| `GET /payments/methods` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /payments/redirect/{providerKey}` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /payments/return/{providerKey}` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /payments/return/{providerKey}` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /profiles/{handle}` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /realtime/probe` | public | `public-unauthenticated` | ip | 10 / 1 minute (bespoke) | yes |  |
| `GET /realtime/sse` | user | `authenticated-read` | route | route-managed | yes |  |
| `POST /realtime/tickets` | user | `authenticated-write` | actor | 30 / 1 minute (bespoke) |  |  |
| `GET /realtime/topics/{topic}/events` | user | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /realtime/ws` | user | `authenticated-read` | actor | 30 / 1 minute (bespoke) | yes |  |
| `GET /reference/countries` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /reference/countries/{code}/provinces` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /reference/divisions` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /reference/divisions/{id}` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /reference/divisions/search` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /s/{key}` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /seo/sitemap-{locale}-{index}.xml` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /seo/sitemap.html` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /seo/sitemap.xml` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /settings/` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /shipping/offers` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /ugc/{id}/react` | user | `authenticated-write` | actor | 60 / 1 minute (bespoke) |  |  |
| `POST /ugc/{id}/report` | user | `authenticated-write` | actor | 20 / 10 minutes (bespoke) |  |  |
| `GET /wallet/top-up-products` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /webhooks/carrier/{providerKey}` | machine | `webhook` | ip | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /webhooks/chat/{channelId}` | machine | `webhook` | ip | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /webhooks/chat/{channelId}/{proof}` | machine | `webhook` | ip | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /webhooks/notifications/{providerKey}` | machine | `webhook` | ip | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /webhooks/payment/{providerKey}` | machine | `webhook` | ip | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /webhooks/stripe` | machine | `webhook` | ip | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/assist/actions` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/assist/actions/{action}/accept` | admin | `metered` | actor | 30 / 1 hour |  | yes |
| `POST /admin/assist/actions/{action}/run` | admin | `metered` | actor | 30 / 1 hour |  | yes |
| `POST /admin/assist/suggestions/discard` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/audit-logs/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/audit-logs/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/audit-logs/actions` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/auth/login` | public | `public-unauthenticated` | ip | 10 / 10 minutes (bespoke) |  |  |
| `POST /admin/auth/logout` | public | `public-unauthenticated` | ip | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/auth/me` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/auth/me` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/auth/password-reset` | public | `public-unauthenticated` | ip | 5 / 10 minutes (bespoke) |  |  |
| `POST /admin/auth/password-reset/complete` | public | `public-unauthenticated` | ip | 10 / 10 minutes (bespoke) |  |  |
| `GET /admin/automation/providers` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/automation/providers` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/automation/providers/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/automation/providers/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/automation/providers/{id}/verify` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/automation/suggestion-quality` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/broadcasts/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/broadcasts/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/broadcasts/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/broadcasts/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/broadcasts/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/broadcasts/{id}/cancel` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/broadcasts/{id}/deliveries` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/broadcasts/{id}/message` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/broadcasts/{id}/preview` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/broadcasts/{id}/send` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/bulk/{resource}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/bulk/{resource}/actions` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/campaigns/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/campaigns/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/campaigns/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/campaigns/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/campaigns/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/cases/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/cases/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/cases/{id}/assign` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/cases/{id}/assignees` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/cases/{id}/documents/{docId}/download` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/cases/{id}/documents/{docId}/download-token` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/cases/{id}/documents/{docId}/review` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/cases/{id}/status` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/cases/documents` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/chat-bots/channels/{channelId}/webhook` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/chat-bots/updates` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/chat-bots/updates/{id}/retry` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/chat-bots/updates/{id}/settle` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/claims/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/claims/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/claims/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/claims/{id}/decide` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/claims/{id}/inspect` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/claims/{id}/transition` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/claims/reasons` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/claims/reasons` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/claims/reasons/{key}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/claims/reasons/{key}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/collections/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/collections/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/collections/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/collections/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/collections/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/collections/{id}/items` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/collections/{id}/items` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/collections/{id}/items/{itemId}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/collections/{id}/order` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/commerce/customers/{userId}/groups` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PUT /admin/commerce/customers/{userId}/groups` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/commerce/customers/{userId}/memberships` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/commerce/customers/{userId}/memberships` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/commerce/customers/{userId}/memberships/{subscriptionId}/revoke` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/commerce/customers/{userId}/memberships/{subscriptionId}/usage` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/commerce/groups` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/commerce/groups` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/commerce/groups/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/commerce/groups/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/commerce/groups/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/commerce/price-lists` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/commerce/price-lists` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/commerce/price-lists/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/commerce/price-lists/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/commerce/price-lists/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/content-fields/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/content-fields/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/content-fields/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/content-fields/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/content-fields/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/content-fields/{id}/deactivate` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/content-types/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/content-types/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/content-types/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/content-types/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/content-types/{id}/fields` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/content-types/{id}/fields/{fieldId}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/content-types/{id}/fields/{fieldId}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/content-types/{id}/fields/reorder` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/content-types/{key}/sale-rules` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PUT /admin/content-types/{key}/sale-rules` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/content-types/{key}/sale-rules/preview` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/coupon-rulebooks/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/coupon-rulebooks/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/coupon-rulebooks/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/coupon-rulebooks/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/coupon-rulebooks/{id}/coupons` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/coupon-rulebooks/{id}/preview` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/coupon-rulebooks/{id}/publish` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/coupons/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/coupons/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/coupons/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/coupons/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/coupons/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/coupons/rule-types` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/currencies/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/currencies/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/currencies/{code}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/currencies/{code}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/currencies/{code}/rates` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/currencies/{code}/rates` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/dashboard/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PUT /admin/dashboard/layout` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/dashboard/widgets` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/dashboard/widgets/{key}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/departments/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/departments/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/departments/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/departments/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/departments/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/departments/{id}/members` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/departments/{id}/members` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/departments/{id}/members/{userId}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/departments/{id}/members/{userId}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/division-packs/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/division-packs/{key}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/division-packs/{key}/install` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/division-packs/{key}/uninstall` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/divisions/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/divisions/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/divisions/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/divisions/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/divisions/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/divisions/{id}/move` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PUT /admin/divisions/{id}/translations/{locale}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/divisions/reorder` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/divisions/search` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/documents/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/documents/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/documents/{key}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/documents/{key}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/documents/{key}/versions` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/documents/{key}/versions/{version}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/documents/{key}/versions/{version}/publish` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/entries/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/entries/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/entries/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/entries/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/entries/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/entries/{id}/blocks` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/entries/{id}/blocks/{blockId}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/entries/{id}/blocks/{blockId}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/entries/{id}/blocks/reorder` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/entries/{id}/duplicate` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/entries/{id}/effective` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/entries/{id}/layout/apply` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/entries/{id}/layout/arrange` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PUT /admin/entries/{id}/parent` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/entries/{id}/pin` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/entries/{id}/pin` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/entries/{id}/preview-token` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/entries/{id}/preview-token/revoke` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/entries/{id}/prices` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PUT /admin/entries/{id}/prices` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/entries/{id}/prices/{priceId}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/entries/{id}/publish` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/entries/{id}/references/incoming` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/entries/{id}/restore` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/entries/{id}/rows` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/entries/{id}/rows` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/entries/{id}/rows/{rowId}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/entries/{id}/rows/{rowId}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/entries/{id}/rows/copy` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/entries/{id}/rows/reorder` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/entries/{id}/schedule` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/entries/{id}/specs` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PUT /admin/entries/{id}/specs` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/entries/{id}/terms` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PUT /admin/entries/{id}/terms` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/entries/{id}/translate` | admin | `metered` | actor | 30 / 1 hour |  | yes |
| `GET /admin/entries/{id}/translate/{jobId}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/entries/{id}/translation-coverage` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/entries/{id}/translations` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/entries/{id}/translations` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/entries/{id}/translations/link` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/entries/{id}/translations/link` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/entries/{id}/unpublish` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/entries/{id}/versions` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/entries/{id}/versions/{versionId}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/entries/{id}/versions/{versionId}/rollback` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/entries/filters` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/export-destinations/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/export-destinations/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/export-destinations/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/export-destinations/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/export-destinations/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/export-presets/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/export-presets/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/export-presets/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/export-presets/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/export-presets/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/export-schedules/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/export-schedules/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/export-schedules/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/export-schedules/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/export-schedules/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/export-schedules/{id}/runs` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/exports/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/exports/` | admin | `metered` | actor | 30 / 1 hour |  | yes |
| `GET /admin/exports/download/{token}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/exports/jobs` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/exports/jobs/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/exports/jobs/{id}/cancel` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/exports/jobs/{id}/download` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/exports/quota` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/features/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PUT /admin/features/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/features/{key}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/field-metadata/content/{key}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/field-metadata/form/{key}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/field-metadata/option-sources` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/field-metadata/profile` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/field-metadata/setting/{key}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/field-metadata/spec/{key}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/field-sets/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/field-sets/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/field-sets/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/field-sets/{id}` | admin | `authenticated-write` | actor | 20 / 1 minute (bespoke) |  |  |
| `DELETE /admin/field-sets/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/fiscal-documents/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/fiscal-documents/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/fiscal-documents/{id}/pdf` | admin | `authenticated-read` | actor | 30 / 10 minutes (bespoke) | yes |  |
| `POST /admin/fiscal-documents/{id}/render` | admin | `authenticated-write` | actor | 30 / 10 minutes (bespoke) |  |  |
| `GET /admin/form-fields/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/form-fields/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/form-fields/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/form-fields/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/form-fields/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/form-fields/{id}/forms` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/forms/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/forms/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/forms/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/forms/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/forms/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/forms/{id}/submissions/export` | admin | `metered` | actor | 30 / 1 hour | yes | yes |
| `GET /admin/gift-packaging/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/gift-packaging/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/gift-packaging/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/gift-packaging/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/gift-packaging/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/helpdesk/bans` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/helpdesk/bans` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/helpdesk/bans/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/helpdesk/canned-replies` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/helpdesk/canned-replies` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/helpdesk/canned-replies/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/helpdesk/canned-replies/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/helpdesk/conversations` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/helpdesk/conversations/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/helpdesk/conversations/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/helpdesk/conversations/{id}/assign` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/helpdesk/conversations/{id}/attachments` | admin | `authenticated-write` | actor | 60 / 10 minutes (bespoke) |  |  |
| `GET /admin/helpdesk/conversations/{id}/attachments/{attachmentId}/link` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/helpdesk/conversations/{id}/claim` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/helpdesk/conversations/{id}/convert-to-ticket` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/helpdesk/conversations/{id}/end` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/helpdesk/conversations/{id}/messages` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/helpdesk/conversations/{id}/messages` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/helpdesk/conversations/{id}/messages/{mid}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/helpdesk/conversations/{id}/messages/{mid}/redact` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/helpdesk/conversations/{id}/participants` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/helpdesk/conversations/{id}/participants` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/helpdesk/conversations/{id}/presence` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/helpdesk/conversations/{id}/receipts` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/helpdesk/conversations/{id}/release` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/helpdesk/conversations/{id}/spam` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/helpdesk/conversations/{id}/transfer` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/helpdesk/conversations/{id}/typing` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/helpdesk/conversations/bulk` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/helpdesk/conversations/counts` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/helpdesk/departments` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/helpdesk/departments/{id}/settings` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PUT /admin/helpdesk/departments/{id}/settings` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/helpdesk/me` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/helpdesk/me/heartbeat` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PUT /admin/helpdesk/me/status` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/helpdesk/operators` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PUT /admin/helpdesk/operators/{userId}/chat-limit` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/helpdesk/tickets` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/helpdesk/tickets/{conversationId}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/helpdesk/tickets/{conversationId}/guest-link` | admin | `authenticated-write` | actor | 10 / 10 minutes (bespoke) |  |  |
| `GET /admin/helpdesk/widgets` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/helpdesk/widgets` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/helpdesk/widgets/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/helpdesk/widgets/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/helpdesk/widgets/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/helpdesk/widgets/{id}/rotate-secret` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/history/{targetType}/{targetId}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/history/{targetType}/{targetId}/restore` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/history/search` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/i18n/bulk-translate/` | admin | `metered` | actor | 30 / 1 hour |  | yes |
| `GET /admin/i18n/bulk-translate/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/i18n/bulk-translate/estimate` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/i18n/coverage` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/i18n/glossary/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/i18n/glossary/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/i18n/glossary/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/i18n/glossary/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/i18n/glossary/import` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/i18n/locales` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PUT /admin/i18n/locales` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/i18n/locales/impact` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/i18n/messages` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/i18n/messages/{locale}/{key}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PUT /admin/i18n/messages/{locale}/{key}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/i18n/messages/{locale}/{key}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/i18n/review/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/i18n/review/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/i18n/review/{id}/approve` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/i18n/review/{id}/reject` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/i18n/translatable` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/i18n/translatable/{entityType}/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PUT /admin/i18n/translatable/{entityType}/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/i18n/translation-memory/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/i18n/translation-memory/savings` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/imports/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/imports/{key}` | admin | `authenticated-write` | route | route-managed |  |  |
| `GET /admin/imports/{key}/template` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/imports/jobs/{id}/apply` | admin | `authenticated-write` | route | route-managed |  |  |
| `POST /admin/imports/jobs/{id}/cancel` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/imports/jobs/{id}/failures` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/imports/jobs/{id}/preview` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/imports/jobs/{id}/records` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/inventory/items/{serial}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/inventory/items/{serial}/warranty` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/inventory/kinds` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/inventory/locations` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/inventory/locations` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/inventory/locations/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/inventory/products/{entryId}/option-images` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PUT /admin/inventory/products/{entryId}/option-images` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/inventory/products/{entryId}/units` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/inventory/products/{entryId}/units` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/inventory/reasons` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/inventory/reasons` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/inventory/reasons/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/inventory/reasons/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/inventory/stocktakes` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/inventory/stocktakes` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/inventory/stocktakes/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/inventory/stocktakes/{id}/abandon` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/inventory/stocktakes/{id}/complete` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PUT /admin/inventory/stocktakes/{id}/counts` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/inventory/stocktakes/{id}/lines` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/inventory/transfers` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/inventory/units` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/inventory/units/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/inventory/units/{id}/locations` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/inventory/units/{id}/movements` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/inventory/units/{id}/movements` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/inventory/units/{id}/retire` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/inventory/units/{id}/thresholds` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/labels/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/labels/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/labels/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/labels/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/labels/{id}/operators` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PUT /admin/labels/{id}/operators` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PUT /admin/labels/{key}/on/{ownerType}/{ownerId}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/labels/{key}/on/{ownerType}/{ownerId}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/labels/records/{ownerType}/{ownerId}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/layout-templates/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/layout-templates/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/layout-templates/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/layout-templates/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/layout-templates/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/layout-templates/capture` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/links/checks` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/links/checks` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/links/checks/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/links/checks/{id}/results` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/links/not-found` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/links/not-found/{id}/dismiss` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/links/not-found/{id}/redirect` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/links/not-found/{id}/restore` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/links/redirects` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/links/redirects` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/links/redirects/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/links/redirects/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/links/redirects/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/links/short-links` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/links/short-links` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/links/short-links/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/links/short-links/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/links/short-links/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/links/short-links/{id}/clicks` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/links/short-links/{id}/qr` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/me` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/media/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/media/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/media/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/media/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/media/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PUT /admin/media/{id}/focal-point` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PUT /admin/media/{id}/poster` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/media/{id}/private-link` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/media/{id}/rescan` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/media/{id}/usages` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/media/editor` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/media/folders` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/media/orphans` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/media/uploads` | admin | `metered` | actor | 30 / 1 hour |  | yes |
| `POST /admin/media/uploads/{id}/confirm` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/membership-plans/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/membership-plans/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/membership-plans/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/membership-plans/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/membership-plans/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/membership-plans/categories` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/membership-plans/categories` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/membership-plans/categories/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/membership-plans/entitlements` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/memberships/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/menus/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/menus/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/menus/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/menus/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/menus/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/menus/{id}/items` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/menus/{id}/items/{itemId}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/menus/{id}/items/{itemId}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/menus/{id}/items/reorder` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/navigation/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PUT /admin/navigation/preferences` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/newsletter/subscribers` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/newsletter/subscribers/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/newsletter/subscribers/{id}/unsubscribe` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/newsletter/subscribers/export` | admin | `metered` | actor | 30 / 1 hour | yes | yes |
| `GET /admin/notifications/channels/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/notifications/channels/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/notifications/channels/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/notifications/channels/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/notifications/channels/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/notifications/channels/{id}/patterns` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PUT /admin/notifications/channels/{id}/patterns` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/notifications/channels/{id}/patterns/{patternId}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/notifications/channels/{id}/test` | admin | `metered` | actor | 30 / 1 hour |  | yes |
| `POST /admin/notifications/channels/{id}/verify` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/notifications/deliveries/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/notifications/deliveries/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/notifications/events/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/notifications/events/{key}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/notifications/events/{key}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/notifications/events/{key}/channels/{channelKind}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PUT /admin/notifications/events/{key}/channels/{channelKind}/order` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/notifications/events/{key}/channels/{channelKind}/steps` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/notifications/events/{key}/route-steps/{stepId}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/notifications/events/{key}/templates/{channelKind}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PUT /admin/notifications/events/{key}/templates/{channelKind}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/notifications/events/{key}/templates/{channelKind}/preview` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/notifications/events/{key}/templates/{channelKind}/reset` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/notifications/events/{key}/templates/{channelKind}/test-send` | admin | `metered` | route | route-managed |  | yes |
| `POST /admin/notifications/events/{key}/test` | admin | `metered` | actor | 30 / 1 hour |  | yes |
| `GET /admin/notifications/providers/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/notifications/reminders/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/notifications/reminders/{key}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/notifications/reminders/{key}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/notifications/reminders/{key}/occurrences` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/order-workflow/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PUT /admin/order-workflow/states` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/order-workflow/states/{key}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PUT /admin/order-workflow/transitions` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/order-workflow/transitions/{key}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/orders/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/orders/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PUT /admin/orders/{id}/address` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/orders/{id}/close` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/orders/{id}/coupons/{code}/release` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/orders/{id}/edit-policy` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/orders/{id}/handover` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/orders/{id}/lines` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/orders/{id}/lines/{lineId}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/orders/{id}/payment-links` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/orders/{id}/payment-links` | admin | `metered` | actor | 30 / 1 hour |  | yes |
| `DELETE /admin/orders/{id}/payment-links/{linkId}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/orders/{id}/payments` | admin | `metered` | actor | 30 / 1 hour |  | yes |
| `POST /admin/orders/{id}/payments/excess-refund` | admin | `metered` | actor | 30 / 1 hour |  | yes |
| `POST /admin/orders/{id}/payments/returns` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/orders/{id}/refund` | admin | `metered` | actor | 30 / 1 hour |  | yes |
| `POST /admin/orders/{id}/reopen` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/orders/{id}/reopens` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/orders/{id}/status` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/orders/deliveries` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/orders/drafts` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/orders/drafts/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/orders/drafts/{id}/abandon` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PUT /admin/orders/drafts/{id}/address` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PUT /admin/orders/drafts/{id}/adjustment` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/orders/drafts/{id}/adjustment` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/orders/drafts/{id}/coupons` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/orders/drafts/{id}/coupons/{code}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/orders/drafts/{id}/finalise` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/orders/drafts/{id}/free-lines` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/orders/drafts/{id}/lines` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/orders/drafts/{id}/lines/{lineId}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PUT /admin/orders/drafts/{id}/lines/{lineId}/price` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PUT /admin/orders/drafts/{id}/price-lock` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PUT /admin/orders/drafts/{id}/provenance` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PUT /admin/orders/drafts/{id}/shipping` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/orders/drafts/{id}/shipping-options` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PUT /admin/orders/drafts/{id}/suppression` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/orders/drafts/customers` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/orders/drafts/lookup/customers` | admin | `authenticated-read` | actor | 30 / 1 minute (bespoke) | yes |  |
| `GET /admin/orders/drafts/lookup/customers/{userId}/addresses` | admin | `authenticated-read` | actor | 60 / 1 minute (bespoke) | yes |  |
| `GET /admin/orders/drafts/lookup/pieces` | admin | `authenticated-read` | actor | 60 / 1 minute (bespoke) | yes |  |
| `GET /admin/organizations` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/organizations` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/organizations/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/organizations/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/organizations/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/organizations/{id}/assignable-roles` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/organizations/{id}/invitations` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/organizations/{id}/invitations` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/organizations/{id}/invitations/{invitationId}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/organizations/{id}/members` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/organizations/{id}/members/{userId}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/organizations/{id}/members/{userId}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/organizations/{id}/storefront-keys` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/organizations/{id}/storefront-keys` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/organizations/{id}/storefront-keys/{keyId}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/payments/methods` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/payments/methods` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/payments/methods/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/payments/methods/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/payments/methods/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/payments/methods/{id}/restore` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/payments/transactions` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/payments/transactions/{id}/confirm` | admin | `metered` | actor | 30 / 1 hour |  | yes |
| `GET /admin/payments/transactions/{id}/receipt` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/payments/transactions/{id}/reject` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/people/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/people/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/permissions` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/permissions/explain` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/privacy/requests` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/profile-fields/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/profile-fields/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/profile-fields/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/profile-fields/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/profile-fields/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/profile-fields/{id}/deactivate` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/realtime/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/refund-attempts/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/refund-attempts/{id}/resolve` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/remarks/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/remarks/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/remarks/{targetType}/{targetId}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/remarks/{targetType}/{targetId}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/remarks/threads/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/report-schedules/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/report-schedules/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/report-schedules/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PUT /admin/report-schedules/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/report-schedules/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/report-schedules/{id}/enabled` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/report-schedules/{id}/runs` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/reports/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/reports/{key}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/reports/{key}/annotations` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/reports/{key}/drill-through` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/reports/{key}/export` | admin | `metered` | actor | 30 / 1 hour |  | yes |
| `PATCH /admin/reports/annotations/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/reports/annotations/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/reports/runs/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/reservations/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/reservations/{id}/convert` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/reservations/{id}/extend` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/reservations/{id}/release` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/retention/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/retention/dry-run` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/retention/purge` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/roles` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/roles` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/roles/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/roles/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/roles/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PUT /admin/roles/{id}/capabilities` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/roles/capabilities` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/saved-views/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/saved-views/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/saved-views/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/saved-views/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/saved-views/{id}/default` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/search/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/security/ip-blocks` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/security/ip-blocks` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/security/ip-blocks/{id}/lift` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/security/ip-blocks/overview` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/security/login-attempts` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/security/sensitive-actions` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/service-clients/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/service-clients/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/service-clients/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/service-clients/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/service-clients/{id}/keys` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/service-clients/{id}/keys/{keyId}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/settings/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/settings/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/settings/{key}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/settings/{key}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/settings/{key}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/settings/{key}/override` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/shipping/carriers` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/shipping/carriers` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/shipping/carriers/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/shipping/carriers/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/shipping/carriers/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/shipping/descriptors` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/shipping/methods` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/shipping/methods` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/shipping/methods/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/shipping/methods/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/shipping/methods/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/shipping/methods/{methodId}/availability` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/shipping/methods/{methodId}/slots` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/shipping/methods/{methodId}/slots` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/shipping/methods/{methodId}/window` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PUT /admin/shipping/methods/{methodId}/window` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/shipping/methods/{methodId}/window` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/shipping/rates` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/shipping/rates` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/shipping/rates/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/shipping/rates/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/shipping/rates/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/shipping/slots/{slotId}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/shipping/slots/{slotId}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/shipping/zones` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/shipping/zones` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/shipping/zones/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/shipping/zones/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/shipping/zones/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/spec-forms/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/spec-forms/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/spec-forms/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/spec-forms/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/spec-forms/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/spec-forms/{id}/groups` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/spec-forms/{id}/groups/{groupId}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/spec-forms/{id}/groups/{groupId}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/spec-forms/{id}/groups/{groupId}/keys` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/spec-forms/{id}/groups/{groupId}/keys/{keyId}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/spec-forms/{id}/groups/{groupId}/keys/{keyId}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PUT /admin/spec-forms/{id}/groups/{groupId}/keys/{keyId}/translations/{locale}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/spec-forms/{id}/groups/{groupId}/keys/reorder` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PUT /admin/spec-forms/{id}/groups/{groupId}/translations/{locale}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/spec-forms/{id}/groups/reorder` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PUT /admin/spec-forms/{id}/translations/{locale}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PUT /admin/storage/fallback` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/storage/locations` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/storage/locations` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/storage/locations/{name}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/storage/locations/{name}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/storage/locations/{name}/test` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/storage/migrations` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/storage/migrations` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/storage/migrations/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/storage/migrations/{id}/cancel` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/storage/migrations/{id}/delete-source` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PUT /admin/storage/mirror` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PUT /admin/storage/private-location` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/storage/status` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/submissions/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/submissions/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/submissions/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/submissions/{id}/files/{assetId}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/submissions/{id}/replies` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/submissions/{id}/status` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/support-visits/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/support-visits/{visitId}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/system/extension-points` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/system/info` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/system/queues` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/system/queues/{queue}/failed` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/system/queues/{queue}/failed/{jobId}/retry` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/tax/classes` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/tax/classes` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/tax/classes/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/tax/classes/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/tax/classes/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/tax/customers/{userId}/tax-profile` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PUT /admin/tax/customers/{userId}/tax-profile` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/tax/customers/{userId}/vat-id/confirm` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/tax/rates` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/tax/rates` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/tax/rates/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/tax/rates/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/tax/rates/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/tax/resolve` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/tax/vat-id/validate` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/tax/zones` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/tax/zones` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/tax/zones/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/tax/zones/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/tax/zones/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/taxonomies/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/taxonomies/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/taxonomies/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/taxonomies/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/taxonomies/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/taxonomies/{id}/terms` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/taxonomies/{id}/terms/{termId}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/taxonomies/{id}/terms/{termId}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PUT /admin/taxonomies/{id}/terms/{termId}/translations/{locale}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/taxonomies/{id}/terms/reorder` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/terms/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/timeline/{targetType}/{targetId}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/timeline/{targetType}/{targetId}/nodes` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/timeline/nodes/{nodeId}/confirm` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/ugc/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/ugc/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/ugc/{id}/moderate` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/ugc/{id}/private` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/ugc/{id}/reply` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/ugc/profiles` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/ugc/profiles/{userId}/moderate` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/upload-policies/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/upload-policies/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/upload-policies/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/upload-policies/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/upload-policies/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/upload-policies/{id}/regenerate` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/upload-policies/{id}/simulate` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/users/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/users/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/users/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/users/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/users/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/users/{id}/absorb` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/users/{id}/activate` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/users/{id}/activity` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/users/{id}/addresses` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `DELETE /admin/users/{id}/addresses/{addressId}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/users/{id}/deactivate` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/users/{id}/email` | admin | `metered` | actor | 30 / 1 hour |  | yes |
| `DELETE /admin/users/{id}/identities/{provider}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/users/{id}/impersonate` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/users/{id}/impersonate/readonly` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/users/{id}/phone-override` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/users/{id}/role` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/users/{id}/roles` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PUT /admin/users/{id}/roles` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `PATCH /admin/users/{id}/roles/{roleId}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/users/{id}/second-factor` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/users/{id}/sessions` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `DELETE /admin/users/{id}/sessions/{sessionId}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/users/{id}/sessions/revoke-all` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/users/export` | admin | `metered` | actor | 30 / 1 hour | yes | yes |
| `GET /admin/wallet/deposits/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/wallet/deposits/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/wallet/deposits/count` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/wallet/top-up-products/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/wallet/top-up-products/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/wallet/top-up-products/{key}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/wallet/top-up-products/{key}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/wallets/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/wallets/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/wallets/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/wallets/{id}/adjust` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/wallets/{id}/entries` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `GET /admin/wallets/{id}/entries/{entryId}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/wallets/{id}/status` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/wallets/{id}/summary` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/wallets/backfill` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/webhooks/` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/webhooks/` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/webhooks/{id}` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `PATCH /admin/webhooks/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `DELETE /admin/webhooks/{id}` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/webhooks/{id}/deliveries` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
| `POST /admin/webhooks/{id}/deliveries/{deliveryId}/resend` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/webhooks/{id}/rotate-secret` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `POST /admin/webhooks/{id}/test` | admin | `authenticated-write` | actor | `RATE_LIMIT_MAX` / 1 minute |  |  |
| `GET /admin/webhooks/events` | admin | `authenticated-read` | actor | `RATE_LIMIT_MAX` / 1 minute | yes |  |
