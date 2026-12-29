---
id: PATCH /admin/taxonomies/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/taxonomies-and-terms.test.ts
dependsOn:
  - POST /admin/taxonomies/
settings: []
i18n: error messages only
notes: "The key is immutable — a key change is a 400, not a silent no-op. Deactivating the taxonomy removes it from the public surface immediately, cache included."
---

# PATCH /admin/taxonomies/{id} — scenarios

- **Auth:** admin · **Permission:** `taxonomy.edit`
- **Depends on:** `POST /admin/taxonomies/`
- **Test:** `test/endpoint/admin/taxonomies-and-terms.test.ts`

## Refusing the key change is the interesting behaviour, not accepting the rest

A `key` in the body is a **400**. The alternative most codebases pick — ignore the field and answer
200 — is the one that hurts, because the caller believes the rename happened. The key is the public
address, the Redis key prefix and the target of every `config.taxonomyKey` on a TAXONOMY field; a
rename that half-applied would strand all three. So the scenario asserts the 400 _and_ that the row
is byte-identical afterwards, which is what separates "refused" from "refused after writing the
other fields".

### 🔴 The immutability is the SCHEMA's, not the service's

`updateTaxonomyForAdmin` has no opinion about `key` at all — it hands the body straight to
`updateTaxonomy(id, data)`, and `TaxonomyScalarData` will happily carry one. What produces the 400 is
`updateTaxonomyBodySchema`, which lists five properties and closes the object:

```ts
export const updateTaxonomyBodySchema = {
  type: "object",
  properties: { name, description, hierarchical, contentTypeKeys, isActive },
  additionalProperties: false,
} as const;
```

Sabotaging the **service** to prove this scenario would find nothing to sabotage. Adding
`key: { type: "string" }` to the schema turns it red and the rename lands. So the guarantee lives one
layer above where a reader would look for it, and a refactor that moved validation into the service
"for consistency" would silently make the key mutable while every service-level test stayed green.

Recorded because it is the same shape as the `onRequest`-hook finding from T30.29: the layer that
actually enforces a rule is not always the layer that documents it.

## `isActive: false` is a publication switch, and it must reach the cache

The public read returns `null` for an inactive taxonomy, and the assembled tree is Redis-cached under
the key. Deactivating therefore has to bust it, or the vocabulary stays visible for up to an hour on
a surface that has been told to stop serving it. The scenario reads the public endpoint before and
after in the same test — a 200 then a 404 — because asserting the column alone would pass against a
write that never touched the cache.

## Turning off `hierarchical` does not flatten what exists

A taxonomy switched to flat keeps the nested terms it already has; what changes is that no **new**
parent may be given (`term.taxonomy_flat`, a 400 on create and on reparent). That is a defensible
choice — flattening on the fly would silently rewrite the meaning of every child — and it is worth a
scenario in both halves: the existing tree survives, and the next nested create is refused.

## `pathPattern` says where this vocabulary's term pages live

The instance's `term_path_pattern` (default `/{key}/{slug}`) places every term page. A vocabulary
may say otherwise for its own terms: `/brand/{slug}` for brands, `/c/{key}/{slug}` for categories.
Search's term results and the sitemap read it, and a change asks for a sitemap rebuild. `null` hands
the terms back to the instance's pattern. Absent from the body, it is left alone.

The rule is the setting's, refused the same way, with the same keys: a 422 naming `pathPattern`,
keyed `settings.term_path_not_a_pattern` (no leading `/`, a space, `?` or `#`),
`settings.term_path_needs_slug`, or `settings.term_path_unknown_placeholder` (anything but `{key}`
and `{slug}`). A pattern over 200 characters is the schema's 400.

**Changing a pattern leaves one redirect rule for the whole pattern** (#304), unless
`redirectOldAddresses` is `false`: every old address answers 301 to its term's present one. The instance's
`term_path_pattern` leaves one for every vocabulary that keeps it
(`test/integration/address-redirects.test.ts`).

## Not applicable

- **ownership**, **feature-gate**, **ratelimit**, **list**, **pii** — as for the create.

## Scenarios

| #   | Given / When                                                                                          | Then                                                                                                                                                                                                                                                          | Class                       |
| --- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| S1  | `name` and `description` changed                                                                      | 200; both persist; `key` untouched                                                                                                                                                                                                                            | `happy` · `round-trip`      |
| S2  | `contentTypeKeys` replaced with a different valid list                                                | 200; the stored list is the new one, not a union                                                                                                                                                                                                              | `happy` · `round-trip`      |
| S3  | A body carrying `key`                                                                                 | 400; the row is **unchanged in every field**, not just in `key`                                                                                                                                                                                               | `validation` · `round-trip` |
| S4  | `contentTypeKeys` naming an unknown type                                                              | 400; nothing changed                                                                                                                                                                                                                                          | `validation`                |
| S5  | `isActive: false`                                                                                     | 200; the public read of the same vocabulary answers 404 **immediately**                                                                                                                                                                                       | `round-trip`                |
| S6  | `isActive: true` again                                                                                | 200; the public read is back                                                                                                                                                                                                                                  | `round-trip`                |
| S7  | `hierarchical: false` on a taxonomy with a nested term                                                | 200; the child is still nested, and the next nested create is a 400                                                                                                                                                                                           | `happy` · `validation`      |
| S8  | An id that names nothing                                                                              | 404                                                                                                                                                                                                                                                           | `notfound`                  |
| S9  | No cookie, then a garbage token                                                                       | 401 both; nothing changed                                                                                                                                                                                                                                     | `unauth`                    |
| S10 | An admin holding `media:manage` only                                                                  | 403; nothing changed                                                                                                                                                                                                                                          | `forbidden`                 |
| S11 | An operator of another organisation (a tenant) who holds the permission, writing a vocabulary or term | 403 `FORBIDDEN`, key `taxonomy.vocabularies_are_the_instances`; every row is unchanged. Acting in the root, or holding the permission with `:all_orgs`, succeeds                                                                                              | `forbidden`                 |
| S12 | `pathPattern: "/brand/{slug}"` on one of two vocabularies; then `/c/{key}/{slug}`; then `null`        | 200 each, the pattern echoed; search's term result and the sitemap place the vocabulary's terms at `/brand/<slug>`, then `/c/<key>/<slug>`, then the instance's `/<key>/<slug>`; the other vocabulary stays on the instance's; a sitemap rebuild is asked for | `happy` · `round-trip`      |
| S13 | `pathPattern` with no leading `/`, a space, no `{slug}`, `{locale}`; one over 200 characters          | 422 naming `pathPattern` with `settings.term_path_not_a_pattern`, `…needs_slug`, `…unknown_placeholder`; the long one a 400; the row unchanged, `name` included                                                                                               | `validation`                |
| S14 | `isActive: false`, then `true`, then only a new `name`                                                | a sitemap rebuild is asked for each switch: the rebuilt sitemap leaves the vocabulary's terms out, then has them again; the rename asks for none                                                                                                              | `round-trip`                |
