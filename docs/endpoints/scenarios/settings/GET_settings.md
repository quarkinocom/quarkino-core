---
id: GET /settings/
auth: public
feature: "—"
test: test/endpoint/config/public-config.test.ts
dependsOn: []
settings:
  - PUBLIC_APP_URL
i18n: n/a
notes: "The curated isPublic subset. A non-public key is ABSENT, never null."
---

# GET /settings/ — scenarios

- **Tier:** 2 (derived by the inventory; it reads settings and resolves media)
- **Auth:** public
- **Depends on:** nothing at request time. `PUBLIC_APP_URL` is what an IMAGE value is prefixed with.
- **Test:** `test/endpoint/config/public-config.test.ts`

## Two decisions this endpoint encodes

**Absent, not null.** A non-public setting is not in the payload at all. Returning `key: null` would
say "this key exists and is unset", which tells a reader the key exists — a small oracle over the
instance's configuration surface. `listPublicSettings()` filters on `isPublic` at the query, so the
row never reaches the projection.

**A URL, not an id.** An `IMAGE` setting stores an asset id and is served as
`${PUBLIC_APP_URL}/media/<id>/webp`. The id appears **inside** that URL, because that is the
addressing scheme — an earlier draft of S2 asserted the id must not appear at all, which would have
been asserting the scheme is broken. What must not happen is the bare id being served, leaving every
client to know how to build a media URL.

**A dangling asset is `null`, not a broken URL.** If the asset behind an IMAGE setting has been
deleted, the value is `null` so a client can hide the element — which it cannot do with a URL that
404s.

| #   | Given / When                                            | Then                                                    | Class     |
| --- | ------------------------------------------------------- | ------------------------------------------------------- | --------- |
| S1  | one public and one non-public setting in the same group | the public one is present; the non-public key is ABSENT | happy 200 |
| S2  | an IMAGE setting pointing at a real asset               | the value is `${PUBLIC_APP_URL}/media/<id>/webp`        | happy 200 |
| S3  | an IMAGE setting pointing at a deleted asset            | `null`, not a URL that 404s                             | edge      |
| S4  | a bare instance with no settings at all                 | 200 with an empty `settings` object, never an error     | list      |
| S5  | any guest                                               | 200, and `cache-control` is public                      | contract  |

**Round-trip:** not applicable — read-only.

**Perf:** benchable, tier 2 — `good: 80ms`, `great: 40ms`.
