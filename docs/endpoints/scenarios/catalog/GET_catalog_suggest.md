---
id: GET /catalog/suggest
auth: public
feature: "—"
test: test/endpoint/public/catalog-suggest.test.ts
dependsOn:
  - GET /catalog/products
settings: []
i18n: n/a
notes: "A suggestion is the grid's own answer, cut short: the same search, the same cards, the same bound."
---

# GET /catalog/suggest — scenarios

- **Auth:** public
- **Depends on:** `GET /catalog/products`
- **Test:** `test/endpoint/public/catalog-suggest.test.ts`

## What it is for

The shop's search box, while a person types. It answers `{collections, products}`: the published
collections whose title holds the query, by title, and the first products
`GET /catalog/products?search=<q>` lists, newest first. Each list holds `limit` at most (1 to 10,
five when omitted).

## Why it is the grid's search and not a second one

The products are read through `listProductCards`, the grid's own path, so a suggestion is gated,
priced and narrowed to the shop exactly as the card the person lands on, and its order is the
grid's. A suggestion box with its own matching or ranking would disagree with the page it sends
people to. The collections are matched by the filter registry's `search`, the same predicate:
folded on both sides (Arabic and Persian letters typed for one another, digits, marks, spaces,
ZWNJ, punctuation), off the trigram index from three letters.

A query of one or two letters is answered, as on the grid, by a scan without the index, and carries
the grid's bound: on a catalogue past its 50 000 rows it is the same 400
`content.filter_surface_too_large`. A box that types one letter at a time should start asking at
three letters on a large shop; on a small one the first letter already answers.

## 🔒 Who may see a suggested collection

Only a collection every visitor may read: published, not a template, not limited to a role, not
behind an entitlement. A members-only collection is absent for everybody, a member included,
rather than a suggestion that sends a guest to a refusal. Its page is still there for the member.

| #   | Given / When                                                                                                                    | Then                                                                                                                                       | Class        |
| --- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------ |
| S1  | a Persian collection and product, an English lamp, a draft; `q` typed with Arabic letters, then `L`, then nothing like anything | the collection and the published product, the cards equal to the grid's for the same search; `L` finds the lamp; nothing: both lists empty | `happy`      |
| S2  | seven lamps and seven lamp collections; no limit, then `limit=2`                                                                | five of each; two of each, the collections by title                                                                                        | `happy`      |
| S3  | 🔒 collections behind an entitlement, limited to a role, a draft, and an open one                                               | only the open one                                                                                                                          | `ownership`  |
| S4  | no `q`, an empty `q`, `limit=0`, `limit=11`, an unknown parameter                                                               | 400 each                                                                                                                                   | `validation` |
| S5  | a one-letter query on a catalogue estimated past the cap; then three letters                                                    | 400 `BAD_REQUEST` naming the bound; three letters answer                                                                                   | `validation` |
| S6  | a guest                                                                                                                         | `public, max-age=60`, varying on the credential, as the grid                                                                               | `happy`      |

**Not applicable:** `round-trip` (read-only), `unauth` and `forbidden` (public), `notfound` (takes no
id), `conflict`, `feature-gate` (the catalogue's switch, as the grid), `pii` (collections and product
cards carry no person), `ratelimit` (app default).
