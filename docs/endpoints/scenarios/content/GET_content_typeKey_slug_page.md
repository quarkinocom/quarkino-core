---
id: GET /content/{typeKey}/{slug}/page
auth: public
feature: "—"
test: test/endpoint/public/content-read.test.ts
dependsOn:
  - GET /content/{typeKey}/{slug}
settings: []
i18n: per-locale
notes: "🔴 A second reader of the same entry — and it enforces the no-fallback rule through its own code path."
---

# GET /content/{typeKey}/{slug}/page — scenarios

- **Auth:** optional
- **Depends on:** `GET /content/{typeKey}/{slug}`
- **Test:** `test/endpoint/public/content-read.test.ts`

## One request instead of four

The composed page is the entry, its breadcrumbs and its reverse relations in a single response, so a
storefront renders above the fold without a waterfall. Authentication is optional and it changes what
the page **contains** — entitlement-gated blocks — which is why the identity and the cache key must
come from the same place. A cache keyed without the identity is the disclosure.

## 🔴 It refuses a missing translation through its own code path

S20 asserts the no-fallback rule here as well as on the detail route, and that is not duplication —
it is a second reader of the same entry, and it was measured to be independent.

Sabotaging the detail route's lookup to fall back to English reddens three of the detail scenarios
and leaves this one **green**: the composed page refuses on its own. Which means the reverse is also
possible, and a fallback introduced here would undo the refusal the detail route makes without any
test on that route noticing.

| #   | Given / When                                | Then                                                                     | Class    |
| --- | ------------------------------------------- | ------------------------------------------------------------------------ | -------- |
| S18 | a published entry                           | 200 with the entry composed                                              | happy    |
| S19 | a draft                                     | 404 — a visitor does not get a composed draft                            | notfound |
| S20 | 🔴 `?locale=fa` with no Persian translation | 404 with `Content-Language: fa`, through this route's own refusal — AC 1 | locale   |

**Not applicable:** `validation` (a type key and a slug), `round-trip` (read-only), `unauth` (the
auth is optional and its absence is an ordinary read), `forbidden` (a gated block is omitted rather
than refused — asserted where the entitlement fixture lives), `conflict`, `ownership`, `list`,
`feature-gate`, `pii` (the entry projection's leak assertion is on the detail route), `ratelimit`
(app default).
