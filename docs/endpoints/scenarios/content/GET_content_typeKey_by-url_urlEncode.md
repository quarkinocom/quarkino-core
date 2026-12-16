---
id: GET /content/{typeKey}/by-url/{urlEncode}
auth: public
feature: "—"
test: test/endpoint/public/content-read.test.ts
dependsOn:
  - GET /content/{typeKey}/{slug}
settings: []
i18n: per-locale
notes: "🔴 A url-key is unique per (type, LOCALE). A Persian key with no locale hint is a not-available 404, and that is the design."
---

# GET /content/{typeKey}/by-url/{urlEncode} — scenarios

- **Auth:** public
- **Depends on:** `GET /content/{typeKey}/{slug}`
- **Test:** `test/endpoint/public/content-read.test.ts`

## The same entry, a second address

This route and the slug route are one surface with two addresses, and the entitlement gate is applied
to both — a gate on one of them is a gate with a way round it. S11 asserts they resolve to the same
`id` rather than merely both returning 200.

## 🔴 The key is scoped to a locale, and one cell of the matrix reads as a bug

`urlEncode` is unique per **(type, locale)**, and the lookup filters on the negotiated locale. So:

| the request                     | the answer                                   |
| ------------------------------- | -------------------------------------------- |
| English key, no locale hint     | 200, the English entry                       |
| English key, `?locale=en`       | 200, the English entry                       |
| Persian key, `?locale=fa`       | 200, the Persian entry                       |
| Persian key, **no locale hint** | 404 not-available, carrying the alternatives |
| English key, `?locale=fa`       | 404 not-available, carrying the alternatives |

The fourth row looks wrong on its own: the key belongs to exactly one entry, so why must the caller
also say which language it is in? Because the key is only unique _within_ a locale — two entries in
different locales may hold the same key, and a lookup that ignored locale would have to pick one.

It is not a trap in practice, and S13 asserts the reason: `Accept-Language: fa` alone resolves the
Persian key, so a Persian browser following a bare link reaches the Persian page. Only a caller
sending no language hint at all gets the refusal, and the refusal hands back the alternatives.

The whole matrix is asserted in one scenario rather than as separate cases, because the shape is only
visible together — and because the fourth row, tested alone, would look like a defect worth filing.

| #   | Given / When                                         | Then                                                                  | Class    |
| --- | ---------------------------------------------------- | --------------------------------------------------------------------- | -------- |
| S11 | an entry's url-key                                   | 200, the same `id` the slug route returns                             | happy    |
| S12 | an unknown url-key                                   | 404 in the standard envelope — AC 2                                   | notfound |
| S13 | 🔴 the five-row matrix above, plus `Accept-Language` | resolves for every seeded locale once the locale is negotiated — AC 2 | locale   |

**Not applicable:** `validation` (a key that matches nothing is S12's 404), `round-trip` (read-only),
`unauth` and `forbidden` (public — the same entitlement gate as the slug route, asserted where its
fixture lives), `conflict`, `ownership`, `list`, `feature-gate`, `pii` (the projection is the slug
route's, whose leak assertion is there), `ratelimit` (app default).
