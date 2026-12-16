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

| #   | Given / When                        | Then                                        | Class    |
| --- | ----------------------------------- | ------------------------------------------- | -------- |
| S1  | two published entries and one draft | 200; only the published two, and `total: 2` | list     |
| S2  | an unknown type key                 | 404 in the standard envelope                | notfound |
| S3  | a real type with nothing published  | 200 with an empty list — not a 404          | list     |

**Not applicable:** `validation` (paging bounds are the shared list contract's, asserted in
`_meta/list-pagination-contract`), `round-trip` (read-only), `unauth` and `forbidden` (public),
`conflict`, `ownership`, `feature-gate`, `pii` (no user in the payload), `ratelimit` (app default).
`locale` is asserted on the detail route, which is where the no-fallback rule bites.
