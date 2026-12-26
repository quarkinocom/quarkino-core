---
id: GET /content/{typeKey}
auth: public
feature: "—"
test: test/endpoint/public/content-read.test.ts
dependsOn: []
settings: []
i18n: per-locale
notes: "A type with nothing published is an empty list, not a 404 — the state every new instance is in."
---

# GET /content/{typeKey} — scenarios

- **Auth:** public
- **Test:** `test/endpoint/public/content-read.test.ts`

## 🔴 A seeded type answered 400 to its own list (#1144)

`typeKey` takes the content type key's grammar, `TYPE_KEY_PATTERN` (`src/models/content/type-key.ts`):
a lowercase letter, then lowercase letters, digits, `-` and `_`. From W7.21 (#961, 2026-09-19) until
#1144 it took `-` only, the write's old rule, while every seed wrote `_` (`demo_program`,
`demo_article`, `case_program`…). Every routable seeded type answered **400** to its own list, and
still answered 200 one entry at a time. The grammar moved rather than nineteen keys; the reasons are
in `type-key.ts`. `test/integration/demo-instance.test.ts` lists every routable type the full seed
writes.

## An empty type is not a missing type

A content type that exists and has nothing published returns `200` with an empty list. A type key
that does not exist returns `404`. The two are different questions and a storefront acts on them
differently: the first renders an empty section, the second is a broken route.

Collapsing them is easy to do and hard to notice, because on a seeded development instance every type
has entries.

## Drafts are counted out of the total, not filtered out of the page

The scenario asserts `total` as well as the array. A list that hides a draft from the page while the
count still includes it tells a client there is another page to fetch, and the client fetches it and
gets nothing — the half of a leak that survives a naive fix.

## 🔒 Withheld fields and role-restricted entries, on every branch (F-053)

A field that names a `readPermission` is withheld from the public payload, as the panel withholds it
from an operator without the permission. The branch of the list that is filtered, searched, termed or
pinned used to skip the role rules: a role-restricted entry and a template were listed there, and
with a storefront key it answered 500. All branches now leave both out and let the storefront
narrow. Proved in `test/endpoint/public/content-read.test.ts`.

The `?q=` search was the one place the withheld field still answered (F-654): the predicate reads
`entries.search_vector`, which was built from every string in `data`. Absent from the payload, the
field still decided whether the entry was listed, so a reader could test a guess one word at a time.
The vector is now built from the fields the public may read, the same rule as the payload (see
[`GET /search/`](../search/GET_search.md) for how the two definitions are kept equal). S6 writes the
word into the withheld field only, and asserts the readable field still finds the entry.

| #   | Given / When                                                                                                                                                                          | Then                                                                                                                                  | Class    |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| S1  | two published entries and one draft                                                                                                                                                   | 200; only the published two, and `total: 2`                                                                                           | list     |
| S2  | an unknown type key                                                                                                                                                                   | 404 in the standard envelope                                                                                                          | notfound |
| S3  | a real type with nothing published                                                                                                                                                    | 200 with an empty list — not a 404                                                                                                    | list     |
| S4  | 🔒 a role-restricted entry and a template, read with a filter, a term and a search, with and without a storefront key (F-053)                                                         | 200 on every branch; neither entry is listed; no 500                                                                                  | list     |
| S5  | 🔒 an entry carrying a field with a `readPermission` (F-053)                                                                                                                          | 200; the field is absent from `data`                                                                                                  | pii      |
| S6  | 🔴 `?q=` a word that lives only in a field with a `readPermission` (F-654)                                                                                                            | 200, `entries: []`, `total: 0`; the readable field still finds it                                                                     | pii      |
| S7  | 🔒 entries in early access, behind an entitlement, after a lapsed member's term, of another organisation's members and for a role; a guest, an outsider, three kinds of member (#336) | each reader's list and `total` are exactly what their own pages open, plain, sorted and searched; a page is full while there are rows | pii      |

**Not applicable:** `validation` (paging bounds are the shared list contract's, asserted in
`_meta/list-pagination-contract`), `round-trip` (read-only), `unauth` and `forbidden` (public),
`conflict`, `ownership`, `feature-gate`, `pii` (no user in the payload), `ratelimit` (app default).
`locale` is asserted on the detail route, which is where the no-fallback rule bites.
