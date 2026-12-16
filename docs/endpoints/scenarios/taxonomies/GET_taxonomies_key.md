---
id: GET /taxonomies/{key}
auth: public
feature: "—"
test: test/endpoint/public/taxonomies.test.ts
dependsOn: []
settings: []
i18n: per-locale
notes: "A term's name falls back attribute by attribute (M28); a content entry does not fall back at all. The two live one directory apart."
---

# GET /taxonomies/{key} — scenarios

- **Auth:** public · **Test:** `test/endpoint/public/taxonomies.test.ts`

## Two localization mechanisms, and this is the one that falls back

A term's `name` is a translatable **column**: the base row holds one string and `Translation` rows
hold the rest, resolved per request as requested locale → default locale → the base column, never
blank. That is M28's attribute-level rule and it is what AC 3's second half is about.

It is **not** how content entries work. An entry is a whole row per locale and does not fall back at
all — a locale nothing is published in is a 404, not the English page. The two behave oppositely and
sit one directory apart in the codebase, which is why S3 asserts the untranslated term explicitly
instead of leaving it to be inferred: a reader who knows the entry rule will guess wrong here.

🔴 The fallback is also implemented **twice**. `resolveField` ends in `?? base`, and `mergeRecord`
then restores the base again when the resolution came back empty. Breaking either one alone leaves
S3 green; breaking both turns it red. Recorded because a sabotage that comes back green against
redundant guards is not the same thing as a scenario that asserts nothing, and the difference is only
visible if somebody writes it down.

## AC 3's first half needs a fixture that can be wrong

The tree is assembled from a `sortOrder` sort, so a test whose fixture was created in sort order
would pass against a handler that returned creation order. The seed writes **Bravo before Alpha** and
gives Alpha the lower `sortOrder`, so the two orders disagree and the assertion can fail.

## 🔴 A fixture that sets only `parentId` builds a tree the product would never write

`Term.path` and `Term.depth` are **materialized**, and the reads use them: `ancestorsOf` parses the
breadcrumb out of `path` and `descendantsOf` matches on its prefix. The tree read walks `parentId`,
so a fixture that set only that column still nests correctly here — and then the term page's
breadcrumb and `includeSubtree` come back empty for a reason nothing in the test names. The fixtures
maintain both columns for the same reason `reparentTerm` does.

## Each locale is its own representation

The tree is cached by `(key, locale)` and its ETag is over the localized body, so two languages
cannot share one validator. S8 asserts that directly: a shared validator is how a cache serves the
wrong language, and it would be invisible in a single-locale test run.

## Not applicable

`validation` — the route declares `params` and no `querystring`, so the only query parameter that
reaches it is the `locale` the validation plugin injects into every schema; there is no field to name
in a 400. `round-trip` (a read), `conflict`, `unauth`/`forbidden`/`ownership` (public facets),
`list` (the tree is not paginated — the paginated surface is the term page), `feature-gate`,
`ratelimit` (the public tier's).

| #   | Given / When                                                      | Then                                                                                        | Class    |
| --- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | -------- |
| S1  | 🔴 children written in reverse of their `sortOrder`               | 200 with the children in the PERSISTED order                                                | happy    |
| S2  | a flat vocabulary                                                 | 200 with `hierarchical: false` and its terms as roots                                       | happy    |
| S3  | 🔴 one term translated to `fa`, one not, read as `en` and as `fa` | the translated name in `fa`, the untranslated one as its base name, and the slugs unchanged | locale   |
| S4  | the same tree asked for with `Accept-Language: fa`                | the same localized tree — the query and the header are one negotiation                      | locale   |
| S5  | a disabled term with an ACTIVE child                              | neither appears — the child is hidden with its ancestor, not promoted                       | happy    |
| S6  | one published and one draft entry under a term                    | the facet count is 1 — the badge counts what a reader can open                              | happy    |
| S7  | an unknown key and an INACTIVE taxonomy                           | two identical 404s, and the hidden taxonomy's term names appear nowhere                     | notfound |
| S8  | the current ETag, then the `fa` representation                    | 304; `public, max-age=300`; a different locale is a different validator                     | happy    |
| S9  | 🔴 every node, by key set                                         | exactly seven fields at every depth, and no taxonomy or term row id anywhere                | pii      |

## Coverage referenced rather than repeated

`test/integration/taxonomy-cache.test.ts` owns the cache pair (an admin write busts the tree and the
term pages, and the ETag moves with it). `test/integration/taxonomy-public.test.ts` owns #742 — that
a restricted entry reaches none of the public term surfaces, including the facet badge and the page
window.

## Sabotage

Anchors asserted unique, restored with `git checkout --` on the explicit path:

- the `sortOrder` comparator reversed → S1 red;
- 🔴 `resolveField`'s `?? base` removed → S3 **green**; `mergeRecord`'s restore removed as well →
  S3 red. Recorded above.
