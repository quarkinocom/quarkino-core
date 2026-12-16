---
id: GET /content/singletons/{key}
auth: public
feature: "—"
test: test/endpoint/public/content-read.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "A collection type asked for here is a 404 — answering would give every collection entry a second address."
---

# GET /content/singletons/{key} — scenarios

- **Auth:** public
- **Test:** `test/endpoint/public/content-read.test.ts`

## One of a kind, addressed by its type

A header, a footer, a site-settings block: entries whose type declares there is exactly one. The key
in the path is the **content type's** key, not an entry slug, which is what makes this route
different from every other read here.

That difference is the thing worth guarding. Asking for a `COLLECTION` type on this route is a
category error, and answering it would give every collection entry a second address — one with no
slug in it, and therefore one that no visibility or canonical rule was written against. It is a 404.

## Nothing published is also a 404

Unlike a collection list, a singleton with no published entry has nothing to return: there is no
empty list shape for "the header", only the header or its absence. So the 404 covers both "no such
singleton type" and "this singleton has never been published", and the two are deliberately
indistinguishable — a storefront renders its fallback header either way.

| #   | Given / When                                              | Then                | Class    |
| --- | --------------------------------------------------------- | ------------------- | -------- |
| S14 | a published singleton                                     | 200 with its fields | happy    |
| S15 | a singleton with nothing published, and a COLLECTION type | 404 for both        | notfound |

**Not applicable:** `validation` (a type key; an unmatched one is S15's 404), `round-trip`
(read-only), `unauth` and `forbidden` (public), `conflict`, `ownership`, `list`, `feature-gate`,
`locale` (a singleton is negotiated by the same rule as the detail route, asserted there), `pii`,
`ratelimit` (app default).
