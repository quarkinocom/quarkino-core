# T30.9 — Catalog: products, collections, brands and facets

Closes #578

Seven endpoints, the highest-traffic surface in the product, and the first endpoint-level test file
for any of them. Twenty-nine scenarios and seven scenario documents.

**No defects filed** — and one that I nearly filed, which is the part worth reading.

## What is here

| File                                        |                                                     |
| ------------------------------------------- | --------------------------------------------------- |
| `test/endpoint/public/catalog.test.ts`      | 29 scenarios across the seven endpoints             |
| `test/endpoint/public/_catalog-fixtures.ts` | product, brand, collection and price-list factories |
| `docs/endpoints/scenarios/catalog/`         | seven scenario documents                            |

## 🔴 The fixture that looks like an embargo leak

Criterion 4 asks that "an unpublished or **scheduled-in-the-future** product is absent from every list
and 404s on detail". So I built one the obvious way — `status: "PUBLISHED"`, `publishedAt` set to
tomorrow — and measured this:

```
list        -> ["future-piece", "visible"]      the scheduled piece, served
facets      -> color black count 2              the scheduled piece, counted
brand page  -> future-piece listed              the scheduled piece, under its house
detail      -> 200 with its full price          the scheduled piece, on its own URL
```

For a luxury catalogue that is an unreleased launch — name, price and images — public before its
date. I had the issue half-written.

It is not a defect. Scheduling in this codebase is `scheduledPublishAt` plus a sweep that flips
`status` when the date falls due, so a scheduled product is a **DRAFT** and is correctly invisible.
The state I built is unreachable: `publishedAt` appears in no writable body schema, `publishEntry`
always stamps `new Date()`, and every public predicate in the codebase gates on `status`. What I had
measured was a property of a row only a test could write.

The check that settled it was reading the write path rather than re-running the read. Three
questions, in order: does any body schema accept this field, does any service write it to a future
value, and does anything else in the product treat it as a visibility gate. All three said no.

The reasoning is written into `_catalog-fixtures.ts` beside the factory, not only into the document,
because the next person will reach for the same fixture and get the same alarming result.

## Sabotage runs

Four, each at an anchor asserted unique and restored with `git checkout -- <path>`.

| #   | The break                                       | Went red                                                                            |
| --- | ----------------------------------------------- | ----------------------------------------------------------------------------------- |
| C1  | the catalogue query stops filtering on `status` | S6, S7, S14, S24 — the list, the scheduled case, the facet count and the brand page |
| C2  | the list price forgets the caller's group       | S8                                                                                  |
| C3  | the facet counts ignore the applied filters     | S12, S13                                                                            |
| C4  | every facet count is one too many               | S11, S12, S14                                                                       |

C1 is the one that matters: **one break, four scenarios, three different surfaces.** A draft leaks
into a list, a facet count and a membership page, and the membership page is the one that goes wrong
in practice, because "which products belong to this brand" reads as a different problem from "which
products may a visitor see".

## What the criteria needed beyond the obvious

- **A facet count is a promise about a list**, so S11 takes _every_ value the endpoint returned,
  applies it as a filter, and compares the list's `total` to the count claimed — with a non-vacuity
  check that at least four comparisons happened, since an empty facet set satisfies the loop
  trivially. S12 does it again with a filter already applied, which is the case that catches the
  aggregation and the list drifting apart.
- **The price cannot be asked for.** There is no `groupId`, `priceListId` or `customerGroup`
  parameter, and the query schema is closed, so naming one is a 400 rather than a silently ignored
  value. That is asserted alongside the price itself: a caller cannot ask for somebody else's price
  because there is no way to spell the request, not because a check refuses it.
- **An unpublished slug answers byte-identically to one that never existed.** Slugs are guessable, and
  a scraper that could tell "real but not launched" from "nothing" would have a working launch
  calendar.
- **An empty shelf is a 200 with honest paging**, on the list and on the facets. A 404 would tell a
  storefront the filter was wrong for the most ordinary thing a shopper does, and the facet response
  keeps every family present and empty so the filter panel does not lose its controls at the moment
  somebody wants to widen the search.

## One mistake of my own

`[1_500_000, 900_000].sort()` is not sorted. `Array.prototype.sort` compares as strings by default, so
the first assertion I wrote failed on real data — usefully, since it failed loudly. Worth a line only
because a default that looks right is the same shape as the rest of this bundle's findings.

## The check

```
npm run typecheck                        4 tsconfigs, clean
npx vitest run test/endpoint/public       2 files, 44 tests passed
npx vitest run test/endpoint/_meta/       21 files, 146 tests passed
```

`perf` is omitted from all seven documents' front-matter. These are the endpoints most worth
benchmarking in the whole programme, and that belongs to the coordinator on a quiet machine.
