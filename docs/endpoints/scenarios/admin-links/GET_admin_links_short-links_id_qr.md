---
id: GET /admin/links/short-links/{id}/qr
auth: admin
feature: "—"
test: test/endpoint/admin/short-links.test.ts
dependsOn:
  - POST /admin/links/short-links
settings:
  - storefront_url
i18n: n/a
notes: "The one admin endpoint that answers a file rather than the envelope — and its refusals still use the envelope."
---

# GET /admin/links/short-links/{id}/qr — scenarios

- **Auth:** admin · **Permission:** `links.view` (expanded from `content:manage`)
- **Test:** `test/endpoint/admin/short-links.test.ts`

## It answers a file, and the refusals answer the envelope

Every other admin endpoint returns the JSON envelope. This one returns `image/svg+xml`, because the
caller is a print workflow or a download button and an operator saving the response should get a file a
layout program opens. A base64 payload inside JSON would make every consumer unwrap it first, each of
them slightly differently.

The refusals stay JSON — a 404 and a 409 are answers to a program, not files to save. So the endpoint has
**two** response shapes and the content type is the thing that distinguishes them. S6 asserts the 404 is
`application/json` and not a zero-byte SVG, which is the failure mode a caller would render as a blank
code on a box.

Vector rather than raster for the same class of reason: a code on a box is scaled by whoever lays out the
box, and a resampled raster stops scanning at exactly the size somebody needed. Generated in this process
rather than by an image service, because a third-party service would be told every short link — including
the unguessable ones whose targets are not public.

## 🔒 A code for a dead link is a decision, not an accident

Printed material outlives the link. A code on a box is still on the box after somebody disables the link,
so "may a QR be generated for a disabled or expired link" is a real question and the answer is **yes, but
only when the caller says so**. Refusing outright would be wrong — an operator reprinting packaging needs
the code that is already printed on it. Generating silently would be the more expensive mistake: ten
thousand boxes carrying a URL that answers 404.

So an inactive link is a **409** by default and generated on `includeInactive=true`, and the refusal names
which of the two states it is (`short_link.qr_disabled` / `short_link.qr_expired`) so the operator can
decide. The live/dead fact then travels in the `x-short-link-live` header rather than in the file: an
operator who asked for a dead link's code on purpose still gets a clean SVG, and a download button can
still warn them.

## The URL encoded is the configured storefront, never the request's host

A code generated from a staging hostname is a code that points at staging, printed. `shortLinkPublicUrl`
is built from `storefront_url`, which is declared INSTANCE_ONLY in `setting-overrides.ts` — so the
controller calling `getStorefrontUrl()` with no organisation resolves the same value the create path gets
through `organizationById(...)`. Worth stating because the two call sites look inconsistent and are not:
an override on that key would be a value written and never read, since no public request carries an
organisation to choose with.

## The cache headers are `private`, and that is the interesting half

A QR code is a pure function of the URL and the three options, so it carries a long `max-age` and an
`ETag` built from what actually decides the picture — the key, the error-correction level, the module
size, the margin and the module count. The click count changes constantly and must not bust it.

`private`, though, not `public`: the URL encoded may be an unguessable key for an unpublished target, and
a shared cache in front of an admin surface is a way for one operator's request to be served to another.

## Not applicable

`round-trip` (a read that writes nothing — S5 asserts the click count does not move), `list`,
`feature-gate`, `locale` (an SVG has no language; the refusals' messages are localised by the shared
handler), `pii` (no actor appears in either shape), `ratelimit` (tier `authenticated-read`, derived and
centrally asserted; see the list endpoint's note).

`ownership` is asserted in `GET_admin_links_short-links_id.md`'s S5b: the code is rendered from the row
`getShortLink` returns, narrowed by the link's own organisation since #1006, so another tenant's printed
code answers 404 rather than a file.

| #   | Given / When                                                       | Then                                                                                            | Class              |
| --- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- | ------------------ |
| S1  | a live link                                                        | 200 `image/svg+xml`, an `<svg>` document, `content-disposition` naming `short-link-<key>.svg`   | happy              |
| S2  | `?size=16&margin=0&ecc=H`                                          | 200; a different document from S1's, and the `ETag` differs with it                             | happy              |
| S3  | `?size=0` · `?size=65` · `?margin=17` · `?ecc=Z` · `?bogus=1`      | 400 `REQUEST_VALIDATION` naming each field — the bounds are in the schema, not only the service | validation         |
| S4  | a disabled link, then an expired one                               | 409 each, with distinct codes so the operator knows which state it is                           | conflict           |
| S5  | the same two with `?includeInactive=true`                          | 200 with a clean SVG and `x-short-link-live: false`; the click count unchanged                  | conflict · happy   |
| S6  | an id that never existed                                           | 404 `NOT_FOUND` as `application/json` — an envelope, not a zero-byte file                       | notfound           |
| S7  | two requests for the same link and options                         | byte-identical bodies and equal `ETag`s; `cache-control` is `private`, never `public`           | happy · edge       |
| S8  | a follow between the two requests of S7                            | the `ETag` is unchanged — the click count does not decide the picture                           | edge               |
| S9  | the storefront address is changed in settings                      | the encoded URL follows the setting, not the request's host                                     | happy              |
| S10 | an admin lacking `content:manage`, then a customer, then no cookie | 403 `FORBIDDEN`, 403, then 401 `UNAUTHORIZED`                                                   | forbidden · unauth |

## 🔴 S7's byte-identity needs an outside witness

Two responses being equal to each other proves determinism, not correctness: a generator returning the
same empty string twice passes. So S7 asserts the shape as well — an `<svg>` root, a viewBox, a module
count in the ETag consistent with the document — and S2 asserts that a DIFFERENT option produces a
different document. Determinism plus sensitivity is the pair; either alone is satisfied by something
useless.
