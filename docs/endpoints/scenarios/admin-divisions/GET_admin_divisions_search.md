---
id: GET /admin/divisions/search
auth: admin
feature: "—"
test: test/endpoint/admin/divisions.test.ts
dependsOn:
  - PUT /admin/divisions/{id}/translations/{locale}
settings: []
i18n: matches the per-locale name as well as the base one — the whole reason the endpoint exists
notes: "Every hit carries its ancestor path: `Springfield` alone is not an answer."
---

# GET /admin/divisions/search — scenarios

- **Auth:** admin · **Permission:** `divisions.search` (expanded from `settings:manage`)
- **Test:** `test/endpoint/admin/divisions.test.ts`

## The ancestors are the feature

Two places may legitimately share a name, and in a gazetteer they usually do. A search returning
`Springfield` twice with nothing else has told the operator nothing, so every hit carries its ancestor
path and the response schema requires it.

## It matches a name written in another locale

An operator running a Persian panel searches in Persian. A search that read only the base column would
answer _no such place_ — silently, which is the worst way to be wrong. The localized names live in the
shared `Translation` store, so this endpoint and the panel's own reads see the same text.

## `q` is required, not defaulted

A search endpoint that answered an empty query with the whole gazetteer is a full scan somebody typed by
accident. `minLength: 1` and `maxLength: 200`, and the querystring is closed — the list's `parentId` is
not a parameter here, and sending it is a refusal rather than a silent no-op.

| #   | Given / When                                                                                                | Then                                                                                                             | Class      |
| --- | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ---------- |
| S0  | a place whose ancestors are translated, read in Persian                                                     | `displayName` on it and on each ancestor, `name` as written, and `childCount`                                    | locale     |
| S1  | no `q` · `?q=` · a 201-character `q` · `?q=a&parentId=x`                                                    | 400 each, naming `q` where the schema saw it                                                                     | validation |
| S2  | a query nothing matches                                                                                     | 200 with an empty list and `total` 0, page meta intact                                                           | list       |
| S3  | three matching cities, `?pageSize=2`                                                                        | 2 then 1, `total` 3 on both pages                                                                                | list       |
| S4  | a province and a city both named Tehran, `?level=CITY`                                                      | 200; only the city                                                                                               | list       |
| S5  | two places named `Springfield` under different countries                                                    | 200; each hit carries its ancestor path, root first, so the two are distinguishable                              | happy      |
| S6  | a city whose only Persian name is a translation, queried in Persian                                         | 200; the city is found — a search reading the base column alone would say no such place                          | locale     |
| S7  | a Persian name with a ZWNJ and a Persian digit, queried with Arabic yeh, a space, a tatweel, an ASCII digit | 200; the place is found each time — one normaliser in the database for the stored text and the query             | locale     |
| S8  | `Fārs` queried as `fars` and as `FĀRS`                                                                      | 200; found both ways                                                                                             | locale     |
| S9  | 🔴 `%` · `_` · `%%` · a space · a ZWNJ · `-`                                                                | 200, `total` 0 each — punctuation is stripped, so no wildcard reaches `LIKE`, and an empty query matches nothing | validation |
| S10 | a place named `Rasht` and `رشت`, queried `rashtرشت`                                                         | 200, empty — the names are joined by a separator a query cannot carry                                            | list       |
| S11 | one retired and one active match, `isActive` absent · `false` · `true`                                      | both · the retired one · the active one                                                                          | list       |
| S12 | a place with a Persian name, and one with none, read in English                                             | `translations` is `{ fa: … }`, and `{}`                                                                          | happy      |

Rows S5 and S6 are proved by the blocks this file already carried from M54 T54.4 and are referenced
rather than rewritten.

**Not applicable.** `round-trip` (a read), `conflict`, `notfound` (an empty result is the answer),
`feature-gate`, `pii`, `ratelimit` (a bounded read behind an admin grant; worth revisiting if the
gazetteer ever becomes public).
