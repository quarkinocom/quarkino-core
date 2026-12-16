# Backend — Standalone Build Milestones

> **Context.** The client dropped Shopify. The backend has been reset to a lean
> standalone foundation (see the `refactor/standalone-reset` merge). This is the
> post-pivot program roadmap: build a first-party CMS + commerce backend that
> feeds the Next.js storefront's fixed **data contracts** (the frontend keeps its
> transformer output shape; we just supply that JSON).
>
> **Source of truth for requirements:** the frontend audit
> `docs/product-spec.md` in the first client's repository (17 content-block types,
> entity shapes) and `roadmap.md`, plus this backend's MCP knowledge server.
>
> **These milestones supersede the retired Shopify-era M1–M9.** Numbering restarts.

---

## Governing principles

1. **Contract boundary.** Each endpoint returns exactly the JSON shape the frontend
   transformer already expects. Backend is free to model internally however is
   cleanest; the wire contract is the fixed part.
2. **Clean core, no forking.** New domains are _siblings_ of existing ones, never
   forks. The Content engine reuses the **form-builder design** (typed field
   definitions + join-with-overrides + JSON values + validation engine) as a
   parallel, decoupled set of tables — not by extending the form tables.
3. **Layered + tested.** Routes → Controllers → Services → Repositories → Prisma.
   Every milestone follows the `milestone-workflow`, `testing`, and
   `definition-of-done` skills. Maximum _meaningful_ coverage.
4. **Foundation before features.** A milestone never starts before its
   dependencies are done and green.
5. **Panel-toggled features.** Content types, catalog, coupons, etc. are
   data-driven and switchable — the admin panel drives them, the core stays thin.

---

## Milestone map

| ID      | Name                                  | Goal (one line)                                                                                                | Depends on      |
| ------- | ------------------------------------- | -------------------------------------------------------------------------------------------------------------- | --------------- |
| **M1**  | Content Engine (CMS core)             | Data-driven content types, entries, and landing block-composition + public read                                | reset           |
| **M2**  | Catalog (Products / Collections)      | One-of-one products, collections, brands, server filter/sort/search                                            | M1              |
| **M3**  | Media & Content Hardening             | S3 uploads (featured/gallery/video + editor) with WebP; content list AND/OR filter; form-builder gaps          | M1, M2          |
| **M4**  | Admin User Management & Site Settings | Admin user CRUD (list/detail/edit/activate/delete + addresses) + typed extensible settings store               | M1, M3          |
| **M5**  | Cart + Coupons                        | Server cart, Reserve-48h holds, VAT-inclusive totals, gift packaging, rule-based coupons                       | M2, M3          |
| **M6**  | Checkout + Shipping + Stripe + Orders | Shipping zones/offers, Stripe payment, orders, 4-stage manual tracking, cancellation, invoice                  | M5              |
| **M7**  | Leads & Newsletter completion         | Concierge Lead capture (reuse form-builder) + journal newsletter source                                        | M1, M3          |
| **M8**  | SEO data layer                        | Per-entry/product metadata / OG / JSON-LD fields, sitemap + robots data                                        | M1, M2          |
| **M9**  | Ops & Hardening                       | Backups + tested restore, RBAC, admin notifications, audit, coverage gate, repo handoff                        | M5, M6          |
| **M10** | Notifications Engine                  | Provider registry + `notify()` core, encrypted configs, delivery worker, silent migration of 14 emails         | M4, M9          |
| **M11** | Notifications Admin & Governance      | Provider-config CRUD + test-send, event routing/toggles, editable templates, new admin events (T9.3)           | M10             |
| **M12** | Menu / Navigation Management          | Admin-managed header/footer/mega-menus (nested items, links, icons, reorder) + public fetch-by-slug + cache    | M3, M4, M9      |
| **M13** | Taxonomy (nested categories + tags)   | Vocabularies + nested term tree (materialized path) + `TAXONOMY` field type + faceted filtering + cached reads | M1, M3, M9, M12 |

> **Binding commerce rules for M5/M6 are in [`commerce-decisions.md`](./commerce-decisions.md)** (tax-inclusive, shipping, Reserve-48h, Stripe, manual tracking, returns, coupons). M4 (admin/settings) is independent of the cart and runs first; M7/M8 can parallel M5/M6 if capacity allows.
>
> **The notifications program ([`M10`](./M10-notifications-engine.md) + [`M11`](./M11-notifications-admin.md))** turns the hardcoded email-only layer into a multi-channel, admin-governed engine (Quark `notifier` + the legacy-platform architecture). M10 is the engine + a behavior-preserving migration; M11 puts admins in control and adds the admin-facing events deferred from M9 (T9.3).

**Status:** **M1 DONE** (merged) · **M2 DONE** (merged) · **M3 DONE** (merged) · **M4 DONE** (merged) · **M5 DONE** (merged) · **M6 DONE** (merged) · **M7 DONE** (merged) · **M8 DONE** (merged) · **M9 DONE** (merged, MR !22) · **M10 DONE** (merged, MR !23 — engine + silent migration) · **M11 DONE** (merged, MR !24 — Notifications Admin: provider-config CRUD + test-send, event routing/toggles, editable templates, new admin events closing T9.3) · **M12 DONE** (Menu management — schema + admin CRUD + reorder/reparent + sanitized SVG icons + public fetch-by-slug + Redis cache + seed; on `feat/menu-management`, all T12.1–T12.9). Deferred from M9: **T9.4** (backups) / **T9.6** (repo handoff), plus the owner's two off-roadmap tasks.

---

## M1 — Content Engine (CMS core) ✅ done

**Goal.** A headless-CMS core so _all_ editorial/marketing content (home, header,
footer, journal, concierge, and later product copy) is admin-managed
instead of hardcoded. Content types are defined by typed fields; landing pages are
composed of ordered, typed **blocks**; entries are published, slugged, localizable,
and referenceable. Public read endpoints serve the frontend's fixed shapes.

**Scope (in).** ContentType/field registry, Entry CRUD (draft/publish/slug/locale),
EntryBlock composition (the 17 block types), a content-field **validation engine**,
reference resolution, admin CRUD, public read API, seed of the first client's real content.

**Scope (out, deferred).** Product/catalog data (M2), versioning/revisions,
multi-locale translation workflow (single default locale for now, but the column
exists), media upload/storage (fields hold URLs; an uploader is a later milestone),
scheduled publishing.

**Exit criteria (Milestone DoD).**

- Admin can define a content type, attach fields, and CRUD entries and blocks.
- Public API returns home/header/footer/journal/concierge in the exact
  frontend-contract shape, entirely from the DB (zero hardcoded copy).
- Validation rejects malformed entry/block data at the write boundary.
- Full green gate (lint + typecheck + build + tests + format) with meaningful
  coverage; OpenAPI documents every route; MCP/roadmap docs updated.

Full breakdown: [`M1-content-engine.md`](./M1-content-engine.md).

---

## M2 — Catalog (Products / Collections / Brands) ✅ done

**Goal.** Model the luxury catalog: **one-of-one** pieces (unique reference,
`quantity=1` ⇒ "Limited availability"), media, the 9 custom specs
(tagline/condition/origin/material/authentication_standard/reference/
authentication_status/origin_record/reviewed_date), brand, and collections. Add
server-side filter/sort/pagination/search (the frontend does this client-side today
and it won't scale). Provide `featured`/`bestSeller` as real data.

**Scope (in).** Product + Collection + Brand entities (may be modeled as Content
types with catalog-specific fields, or dedicated tables — decided at M2 breakdown),
product↔collection relations, inventory/availability, server list API with
filter/sort/paginate/search, single-product read.

**Depends on:** M1 (references, media/field patterns).

---

## M3 — Media & Content Hardening ✅ done

**Delivered (T3.1–T3.10):** S3 storage layer + `Asset` model; `sharp` WebP pipeline
(thumb/card/full); admin media upload API + a public `/media/:assetId/:variant`
**proxy** (no raw bucket URLs); asset-backed **IMAGE/VIDEO/GALLERY** content fields
resolved on public read; rich-text **editor upload**; public content-list **AND/OR
filtering** (parameterized jsonb, injection-safe); seed migration to assets +
catalog card featured-image; form **FILE** field (two-step upload, `RAW` asset for
PDFs) + submissions **CSV export**; **countries/provinces** ISO 3166 reference data
(`isEu` flag) + address validation. Green throughout; full-flow e2e in
`media-e2e.test.ts`. Everything below is the original plan for reference.

**Goal.** Close the biggest content gaps before commerce: (1) **real media uploads
to our S3** — no URL entry — with a product **featured image**, an **image album**,
and a separate **video album**, plus **in-editor** image/video upload, served via
S3 URLs, cacheable, with optimized formats (PNG→**WebP**, sized variants). (2)
**AND/OR filtering** on the public content list. (3) remaining **form-builder**
gaps (file-upload field type on top of the uploader, submission export).

**Scope (in).** An S3 media service (Contabo), an `Asset` model, admin upload
endpoints (direct or presigned), an image pipeline (WebP + thumbnails via `sharp`),
a first-class `IMAGE`/`VIDEO`/`GALLERY` media field bound to assets, editor upload
endpoint, cache-friendly public URLs; a generic content-list filter engine
(field filters combined with AND/OR); a form file-upload field.

**Depends on:** M1 + M2. Full breakdown: [`M3-media-and-content-hardening.md`](./M3-media-and-content-hardening.md).

---

## M4 — Admin User Management & Site Settings ✅ done

**Delivered (T4.1–T4.11):** admin user management — list/search/filter, full
detail (profile + address book + counts), edit profile (email immutable),
activate/deactivate (revokes sessions), view/delete a user's addresses, and GDPR
delete (soft-delete + PII scrub, self/last-admin guards); plus a **dynamic typed
settings registry** (form-builder-style) — `Setting` model + value engine, admin
CRUD, a curated public `GET /settings` (logos → /media URLs), and seeded
defaults. Green throughout; full-flow e2e in `m4-e2e.test.ts`.

**Goal.** Two admin-panel foundations skipped so far and needed **before commerce**:
(A) a real **user-management** back-office — list/search users, view a user's full
detail + address book, edit their profile, activate/deactivate (kills sessions),
and GDPR soft-delete with PII scrub; and (B) a typed, extensible **site-settings**
store (title, logos as M3 assets, contact, social, legal) with admin write + a
curated public read the storefront consumes.

**Depends on:** M1 (patterns), M3 (media assets, reference data). Independent of the
cart. Full breakdown: [`M4-admin-users-and-settings.md`](./M4-admin-users-and-settings.md).

---

## M5 — Cart + Coupons ✅ done

**Delivered (T5.1–T5.8):** server-side `Cart`/`CartLine` (guest via `cart_token`
cookie + user, transactional merge on login); a first-class `Reservation` model
with guarded `in_stock→reserved→sold` transitions, a partial unique index on the
product reference, and a BullMQ repeatable worker that releases expired holds
(TTL + on/off read from admin settings); a pure **VAT-on-total** money
calculator; and a **rule-based coupon engine** (registry of gate + effect
handlers over an injected, M6-defaulted context) with admin CRUD, apply/remove
on the cart, and re-validation on every read. Public cart API at `/cart/*`
(`private, no-store`). Full-flow e2e in `m5-e2e.test.ts`. Everything below is the
original plan.

**Goal.** Server-side cart (guest + user, merge on login) for **one-of-one** pieces
with **VAT-inclusive** money math, the **Reserve-48h hold** lifecycle, **Gift
Packaging**, and a **rule-based, extensible coupon engine** (percentage/fixed/
min-total/scope/window/usage-limits/first-order/free-shipping — Quark as the
product reference). Enforces **unique product reference**.

**Depends on:** M2 (products/price), M3 (media on cards). Rules: [`commerce-decisions.md`](./commerce-decisions.md) §1–4,8–9. Full breakdown: `M5-cart-and-coupons.md`.

---

## M6 — Checkout + Shipping + Stripe + Orders ✅ done

**Goal.** Native checkout: address book (built), **shipping zones + up to 3 courier
offers** (free in EU, admin-set rates outside EU/UK, resolved at checkout),
**Stripe** payment (card data never touches our server, signed webhooks,
idempotency, refunds), **consent capture**, order creation with immutable money
snapshot + **invoice data** (net/VAT), the **4-stage manual tracking** (admin sets
status + tracking code → email + customer view), and **guarded customer
cancellation**. Reserve→pay→acquire completes the 48h hold.

**Delivered (T6.1–T6.10, on `feat/checkout-orders`, 556 tests green).** Shipping
zones/methods/rates + EU-free resolver + admin CRUD + `/shipping/offers`;
`Order`/`OrderLine`/`OrderEvent` immutable snapshot (`<PREFIX>-<year>-<seq>`, holds
only the PaymentIntent id + status); `POST /checkout` (server-side money incl.
shipping + VAT basis, consent, all-or-nothing hold, coupon-port wiring);
**fetch-based Stripe client** + `POST /checkout/:id/pay`; **signed, idempotent
`POST /webhooks/stripe`** (paid → sold + coupon usage + confirmation email);
customer order views + guest lookup; **admin order mgmt + 4-stage tracking
emails + refunds**; **guarded cancellation + 14-day withdrawal**; **invoice data**
(`GET /me/orders/:id/invoice`, net/VAT + legal fields, `INV-<year>-<seq>`).
Three behaviours are admin-configurable (settings group `commerce`):
`checkout_guest_enabled` (default off), `shipping_vat_inclusive` (default on),
`checkout_auto_reserve` (default on). PDF invoice layout deferred (IDEA-6.1).

**Depends on:** M4 (cart totals), existing address book + auth. Rules:
[`commerce-decisions.md`](./commerce-decisions.md) §2–7,10. Full breakdown: `M6-checkout-orders.md`.

---

## M7 — Leads & Newsletter completion ✅ done

**Goal.** Capture the Concierge **Lead** (reuse the form-builder — dynamic
form + submission + admin inbox + email) and wire the journal newsletter with its
own `source`.

**Delivered (T7.1–T7.6, on `feat/leads-and-newsletter`, 581 tests green).** A
completion pass over the already-built form-builder + newsletter: **lead
notifications** to ops on a new submission (per-form `Form.notifyEmails[]` with a
global `lead_notification_emails` fallback) + `FormLeadNotificationEmail`; a
**lead status pipeline** (`FormSubmissionStatus` NEW/IN_PROGRESS/CLOSED/ARCHIVED,
orthogonal to read/unread) with `PATCH /admin/submissions/:id/status` + status
filter; the **`JOURNAL`** newsletter source; **GDPR one-click unsubscribe** (durable
hashed token, `GET /newsletter/unsubscribe/:token`, idempotent, clears linked
account consent, link in the confirmation email); and **admin newsletter
visibility** — `GET /admin/newsletter/subscribers` (filter by source + consent
status) + CSV export (safe columns only). Migrations `add_form_notify_emails`,
`add_submission_status`, `add_journal_newsletter_source`, `add_unsubscribe_token`.

**Depends on:** M1/M3 (concierge copy + any form file-upload); otherwise standalone on the form-builder.

---

## M8 — SEO data layer ✅ done

**Goal.** Per-entry/product SEO metadata (title/description/OG), structured-data
fields (Product/Article/BreadcrumbList/Organization), and sitemap/robots data the
frontend renders.

**Delivered (T8.1–T8.6, on `feat/seo-data-layer`, 614 tests green).** A **typed,
validated `Entry.seo`** (metaTitle/metaDescription/ogImage/ogType/canonicalPath/
noindex/keywords/twitterCard) with read-time fallbacks (title, first text field)
and legacy-blob tolerance; **OG-image assetId → absolute proxied `ogImageUrl`** +
**site-wide `seo_*` defaults** (title template, description, OG image, twitter);
**site-wide JSON-LD** (`GET /seo/site`: Organization + WebSite from settings) and
**per-entry JSON-LD** embedded in `seo.jsonLd` (Product with price/availability/
brand, Article for `blog-post`, BreadcrumbList from collection membership — a
registry keyed by content type, built from resolved fields so figures match the
storefront); **`GET /seo/sitemap`** (published, routable, non-`noindex` URLs +
lastmod, data-driven off `contentType.isRoutable`) and **`GET /seo/robots`**
(rules + sitemap URL from settings). All public/tokenless/cacheable. New settings
group `seo` + `robots_*`; catalog reads inherit everything (they reuse the M1 read).
PDF-less — pure data the Next.js frontend renders. Candidate ideas: served
`sitemap.xml`/`robots.txt` (IDEA-8.1), hreflang (8.2), OG auto-gen (8.3),
redirects map (8.4).

**Depends on:** M1 (entry SEO), M2 (product SEO).

---

## M9 — Ops & Hardening

**Goal.** Production readiness: **off-site daily backups (server + DB) with a tested
restore**, granular **RBAC** beyond ADMIN/CUSTOMER, **admin notifications** (new
order/lead/submission), an **audit trail**, a real **coverage gate** in CI, and the
**repo handoff** to the company org.

**Depends on:** M4–M5 (things to govern/back up).

---

## Working agreement (every milestone)

- Branch per milestone (`feat/<slug>`), MR for review, owner merges.
- Breakdown doc in `docs/milestones/M<x>-<slug>.md` **before** coding; owner approves.
- Conventional Commits, **no AI attribution** anywhere.
- Green gate + meaningful coverage before "done"; update the MCP/roadmap docs so
  context survives `/compact`.
