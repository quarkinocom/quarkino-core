---
id: GET /taxonomies/{key}/terms/{slug}
auth: public
feature: "—"
test: test/endpoint/public/taxonomies.test.ts
dependsOn:
  - GET /taxonomies/{key}
settings: []
i18n: per-locale
notes: "The page behind every category URL: a term, its trail, its children, and a paginated set of entries that must never count what it cannot show."
---

# GET /taxonomies/{key}/terms/{slug} — scenarios

- **Auth:** public · **Test:** `test/endpoint/public/taxonomies.test.ts`

## What it is for

Everything a category page renders in one call: the term itself, the breadcrumb up to the root, its
active children, and a page of the published entries filed under it — optionally over its whole
subtree.

## `includeSubtree` has two claims and only one of them is obvious

Widening to the descendants is the visible half. The half that can quietly be wrong is that the walk
takes only the **active** ones: a subtree collected from the materialized path without an
`isActive` filter would pull in entries filed under a term an operator has switched off, and the
category page would show them with no way to tell where they came from. S3 puts an entry under a
disabled child and asserts it stays out.

## The total describes the set, not the page

Three ways a list contract goes wrong, and all three are here: a page past the end must be empty
while the total still describes the whole set (S4); two pages must partition the set with nothing
repeated and nothing dropped (S4); and a draft entry must be absent from both the page **and** the
count (S8). A total that counted the draft would be answering how many things the reader cannot see —
the same question `test/integration/taxonomy-public.test.ts` refuses in three other currencies
for #742.

## The whole page is localized, not just its heading

The term, its children and its breadcrumb ancestors are three separate lists hydrated in one batch. A
page that translated its children while leaving its own heading in English would look like a
frontend bug and be a backend one. S7 asks for a term whose ANCESTOR is translated and whose own name
is not, so the two halves cannot both be satisfied by accident.

## Each option is its own representation

The page is cached by `(key, locale:slug:scope:page:size)` and the ETag is over the body, so
`?includeSubtree=true` is a different validator from the plain page. Asserted, because a shared
validator would let a cache answer a widened request with the narrow page.

## Not applicable

`round-trip` (a read), `conflict`, `unauth`/`forbidden`/`ownership` (public category pages),
`feature-gate`, `ratelimit` (the public tier's).

| #   | Given / When                                                        | Then                                                                                           | Class      |
| --- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ---------- |
| S1  | a parent term with children and one entry                           | 200 with the term, its active children in order, its entries, and `total`/`page`/`pageSize`    | happy      |
| S2  | a leaf term                                                         | 200 with an empty `children` and a breadcrumb that climbs to the root without the term itself  | happy      |
| S3  | 🔴 entries on the term, on an active child, and on a DISABLED child | `includeSubtree` adds the active child's entry and not the disabled child's                    | happy      |
| S4  | three entries at `pageSize=2`, then a page past the end             | the pages partition the set; the far page is empty and `total` still describes the set         | list       |
| S5  | `page=0`, `pageSize=101`, `includeSubtree=maybe`, an unknown field  | 400 `REQUEST_VALIDATION` naming each                                                           | validation |
| S6  | an unknown taxonomy, an unknown term, and a DISABLED term           | 404 for all three, and the disabled term's name appears nowhere in the body                    | notfound   |
| S7  | 🔴 a translated ancestor and an untranslated term, read as `fa`     | the breadcrumb in `fa`, the term keeping its base name, the children mixed accordingly         | locale     |
| S8  | one published and one draft entry on the term                       | only the published one, and `total` is 1                                                       | list       |
| S9  | the current ETag, then `?includeSubtree=true`                       | 304; `public, max-age=300`; the widened view is a different validator                          | happy      |
| S10 | 🔴 every entry summary, by key set                                  | exactly `{id, slug, title, type}` — the schema is what keeps `data`/`status`/`publishedAt` out | pii        |

## Sabotage

Anchors asserted unique, restored with `git checkout --` on the explicit path:

- the descendant list's `.filter((d) => d.isActive)` removed → S3 red;
- the M28 fallback pair recorded in the sibling document covers S7's mechanism.
