---
id: GET /content/{typeKey}/{slug}/breadcrumb
auth: public
feature: "—"
test: test/endpoint/public/content-read.test.ts
dependsOn:
  - GET /content/{typeKey}/{slug}
settings: []
i18n: per-locale
notes: "A trail always contains the entry itself — an empty trail would be a page with no name."
---

# GET /content/{typeKey}/{slug}/breadcrumb — scenarios

- **Auth:** public
- **Depends on:** `GET /content/{typeKey}/{slug}`
- **Test:** `test/endpoint/public/content-read.test.ts`

## The trail is never empty

An entry with no parent still returns a one-step trail containing itself. That is worth asserting
because the natural implementation — walk up from the parent, collect what you find — returns an
empty array for a top-level entry, and a storefront rendering an empty breadcrumb shows a page with
no name where its title should be.

The step carries `kind`, the type `key`, the `slug` and the `title`, which is what a client needs
to build a link without a second request per level.

## Climbing, and the alternate path

`?via=<typeKey>:<slug>` climbs an alternate ancestor rather than the default parent — a product
reached through a collection has a different trail from the same product reached through its brand.
The `via` grammar's own validation and the multi-level climb are asserted in the breadcrumb
service's unit coverage; what belongs here is the endpoint's contract: a trail for a real entry, and
a 404 for one a visitor may not see.

## An unpublished entry has no trail

A draft is a 404, not a trail ending at its parent. The breadcrumb walks published nodes only, so a
draft in the middle of a chain shortens the trail rather than exposing itself — the same rule the
detail route applies, reached from a different query.

| #   | Given / When                     | Then                                          | Class    |
| --- | -------------------------------- | --------------------------------------------- | -------- |
| S16 | a published entry with no parent | 200; a one-step trail naming the entry itself | happy    |
| S17 | a draft, and an unknown slug     | 404 for both                                  | notfound |

**Not applicable:** `validation` (`?via` is validated by its own schema and asserted where its
grammar lives; an unmatched slug is S17's 404), `round-trip` (read-only), `unauth` and `forbidden`
(public), `conflict`, `ownership`, `list`, `feature-gate`, `locale` (negotiated by the same rule as
the detail route, asserted there), `pii`, `ratelimit` (app default).
