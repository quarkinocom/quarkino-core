---
id: GET /catalog/suggest
auth: public
feature: "—"
test: test/endpoint/public/catalog-suggest.test.ts
dependsOn:
  - GET /catalog/products
settings: []
i18n: n/a
notes: "Titles only, folded as the grid's search folds: the grid's cards and bound, without its count."
---

# GET /catalog/suggest — scenarios

- **Auth:** public
- **Depends on:** `GET /catalog/products`
- **Test:** `test/endpoint/public/catalog-suggest.test.ts`

## What it is for

The shop's search box, while a person types. It answers `{collections, brands, products, total}`: the
published collections and brands whose title holds the query, each by title, and the newest
products whose title holds it. Each list holds `limit` at most (1 to 10, five when omitted).
`total` is how many products the grid's `search` finds for the same words, for "all N results".

## Titles, and why not the grid's whole search

A suggestion matches a TITLE: a product's, a collection's, a brand's. The grid's `search` also
reads a product's reference and tagline, and that is the answer the box leads to on Enter; a word
deep in a product's text makes a poor suggestion. The title is read as the first part of
`search_text`, the column Postgres keeps with each entry's folded title, reference and tagline
(#297), and found by the grid's own trigram index, so a keystroke folds the query and nothing else.
A title that itself holds a `|`, the sign the parts are joined by, is folded as it is compared.

The comparison folds as the grid's does, on both sides: Arabic and Persian letters typed for one
another, Persian and Arabic-Indic digits, marks, spaces, ZWNJ and punctuation. "كيفچرمي" finds
"کیف چرمی".

The products are the grid's cards, through the grid's own query, so a suggestion is gated, priced
and narrowed to the shop as the card the person lands on, newest first as the grid's default. The page
itself is read without the grid's `COUNT(*)`; `total` is that count, once, over the grid's own search
(title, reference and tagline), so it is the number the results page shows and may be more than the
titles that hold the words. The collections and brands are read
as their own small sets first (materialised), and the title compared for them alone.

A query of one or two letters is answered, as on the grid, by a scan without the index, and carries
the grid's bound: on a catalogue past its 50 000 rows it is the same 400
`content.filter_surface_too_large`. A box that types one letter at a time should start asking at
three letters on a large shop; on a small one the first letter already answers.

## What it costs

Measured on the production build over 2 000 products whose titles all hold `bag`, ten connections:
p95 838 ms as first built (the grid's search, its count, and a collections query that folded every
product), 411 ms without the count and with the collections read first, 181 ms on titles, and 31 ms
(the median of five runs) with the title compared as Postgres keeps it (#297) and the cards reading
what they show (#334). Inside the tier's 50 ms.

`total` adds one statement, the count, run beside the others: 2 ms in the database over 5 000 products
that all match, against the 70 ms that had it left out before the text was stored folded (#297).

## 🔒 Who may see a suggested collection or brand

Only one every visitor may read: published, not a template, not limited to a role, not behind an
entitlement. A members-only collection is absent for everybody, a member included, rather than a
suggestion that sends a guest to a refusal. Its page is still there for the member.

| #   | Given / When                                                                                                                                                                                                        | Then                                                                                                                                                          | Class        |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| S1  | a Persian collection and product, an English lamp, a draft; `q` typed with Arabic letters, then `L`, then nothing like anything                                                                                     | the collection and the published product, the cards equal to the grid's for the same search; `L` finds the lamp; nothing: all three empty, `total` 0          | `happy`      |
| S2  | seven lamps and seven lamp collections; no limit, then `limit=2`                                                                                                                                                    | five of each; two of each, the collections by title                                                                                                           | `happy`      |
| S3  | 🔒 collections behind an entitlement, limited to a role, a draft, and an open one                                                                                                                                   | only the open one                                                                                                                                             | `ownership`  |
| S4  | no `q`, an empty `q`, `limit=0`, `limit=11`, an unknown parameter                                                                                                                                                   | 400 each                                                                                                                                                      | `validation` |
| S5  | a one-letter query on a catalogue estimated past the cap; then three letters                                                                                                                                        | 400 `BAD_REQUEST` naming the bound; three letters answer                                                                                                      | `validation` |
| S6  | a guest                                                                                                                                                                                                             | `public, max-age=60`, varying on the credential, as the grid                                                                                                  | `happy`      |
| S7  | a lamp and a lamp collection; the queries one keystroke runs                                                                                                                                                        | one `COUNT`; the collections read first, materialised; every match on the title, the stored text's first part, and none folded again                          | `happy`      |
| S8  | a lamp whose tagline holds `walnut`; a title with a vertical bar in it; a Persian title queried in Arabic letters with the space dropped; the fixture's brand by name                                               | the grid's search finds `walnut`, the box does not, by six letters or by two; the word after the bar is found; the bag is suggested; the brand is in `brands` | `happy`      |
| S9  | 🔒 entries in early access, behind an entitlement, after a lapsed member's term, of another organisation's members and for a role; a guest, an outsider, three kinds of member (#336); a collection in early access | the products the reader's pages open; the collection is not named                                                                                             | pii          |
| S10 | three lamps and a shade whose tagline says lamp; `limit=2`                                                                                                                                                          | two products, `total` 4, as the grid's `total` for the same search; 0 where nothing matches                                                                   | `happy`      |

**Not applicable:** `round-trip` (read-only), `unauth` and `forbidden` (public), `notfound` (takes no
id), `conflict`, `feature-gate` (the catalogue's switch, as the grid), `pii` (collections, brands and
product cards carry no person), `ratelimit` (app default).
