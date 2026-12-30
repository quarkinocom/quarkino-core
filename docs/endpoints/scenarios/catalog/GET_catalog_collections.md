---
id: GET /catalog/collections
auth: public
feature: "—"
test: test/endpoint/public/catalog.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "An empty catalogue is a 200 with an empty list — the state a new instance is in on its first day."
---

# GET /catalog/collections — scenarios

- **Auth:** public
- **Test:** `test/endpoint/public/catalog.test.ts`

## The empty case is the first-day case

A shop that has not created a single edit yet is not an error, and it is the state every new instance
is in. The scenario asserts the empty answer **first**, then creates a collection and asserts the
same endpoint returns it — so the empty response is proved to be an empty catalogue rather than a
broken query, which is the ambiguity a single empty assertion leaves.

## A card names its id

Each card carries the collection's entry `id` beside its slug: it is what `?collectionId=` on
`GET /catalog/products` takes, so a page with a filter panel and a sort goes from this list straight to
the grid, without reading `GET /catalog/collections/{slug}` first only to learn the id.

## Collections here, and the other kind

This is the _catalogue_ collection — a `collection` content type whose entries are products. It is
not the composed content rail that `GET /collections/{key}` serves, which has its own visibility
rules, its own ordinal contract and its own scenario coverage in
`test/endpoint/public/collections.test.ts`. The two share a word and nothing else, and the
distinction is worth a line here because a reader arriving from the other document will expect member
ordinals and hidden-member gaps, and there are none on this route.

## 🔒 A signed-in caller's answer is never publicly cached (F-057)

A guest keeps the public directive and its validator. A caller who sends a credential gets
`Cache-Control: private, max-age=0, no-store`, because the entitlement filter makes the answer theirs
(members-only entries appear for a member), and a shared cache that stored it would serve it to the
next reader. Both answers carry `Vary: Cookie, Authorization`. Proved in
`test/endpoint/public/catalog.test.ts`.

| #    | Given / When                                                                           | Then                                                                                                          | Class |
| ---- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ----- |
| S27  | an instance with no collections, then one published                                    | 200 empty first, then the published collection                                                                | list  |
| S27a | a collection with one member of two products; the card's `id` sent as `?collectionId=` | the card's `id` is the collection's entry id, and the list holds the member alone                             | happy |
| S27b | a collection under another, and one under a draft                                      | `parentId` is the parent's `id`; null at the root and under the draft                                         | happy |
| S28  | 🔒 the same URL as a guest, then signed in (F-057)                                     | guest: the public directive; signed in: `private, max-age=0, no-store`; `Vary: Cookie, Authorization` on both | happy |

**Not applicable:** `validation` (paging only), `round-trip` (read-only), `unauth` and `forbidden`
(public), `notfound` (takes no id), `conflict`, `ownership`, `feature-gate`, `locale`, `pii`,
`ratelimit` (app default).
