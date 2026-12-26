---
id: PUT /admin/entries/{id}/prices
auth: admin
feature: "—"
test: test/endpoint/admin/entry-prices-specs-terms-translations.test.ts
dependsOn:
  - POST /admin/entries/
  - GET /admin/entries/{id}/prices
settings: []
i18n: error messages only
notes: "Idempotent per (entry, currency, price list, unit) — a save button, not a create. The authored row is returned verbatim by the public catalog. #868 closed: both references on the body are resolved before the transaction, and a list in another currency is a 422."
---

# PUT /admin/entries/{id}/prices — scenarios

- **Auth:** admin · **Permission:** `content.*.edit`
- **Depends on:** `POST /admin/entries/`, `GET /admin/entries/{id}/prices`
- **Test:** `test/endpoint/admin/entry-prices-specs-terms-translations.test.ts`
- **Named references (#932):** `test/endpoint/admin/named-reference-refusals.test.ts` — the 422-with-its-field rows, beside the 404 control

## The claim this endpoint makes is about the storefront, so that is where it is asserted

An authored price is _a decision the shop made_: returned verbatim for its currency, never converted,
never flagged approximate. A 200 from this endpoint says a row moved. The claim is what a visitor is
quoted, so the round-trip scenario reads `GET /catalog/products?currency=USD` and asserts
`source: "authored"` — and, after the row is deleted, that the same read falls back to
`source: "base"` in the shop's own currency. Both halves matter: an authored price that does not
reach the catalog and a deleted one that still does are the same bug seen from two sides.

## Both references on this body are resolved, and the resolution is the check

`getCurrency` resolves the code, and that resolution _is_ the existence and active check — an
unknown code and a deactivated one are both 422 naming `currencyCode` (#859; both were 404 before —
the resolution went through `getCurrency`, a lookup, rather than the validator's own refusal),
deliberately the same answer, because "we do not
trade in that" is one fact. `assertPriceAmounts` rejects a fractional or negative amount and a
struck-through price below the price, all 422 with the field named. An inverted validity window is
422 on `validTo`.

`priceListId` is resolved on the line below the currency's (**#868**). It used to go straight into
the write, which cost two things: an unknown id reached the foreign key and came back as a **500**
raised _inside_ the transaction that also owes a history bar, and a real list in another currency was
a **200** — an EUR trade list holding a USD row. The second is the worse one, because a 500 is
noticed and a wrong 200 is not. Now: **404 `price_list.not_found`** for an id naming nothing,
**422 naming `priceListId`** for a list in another currency, and both refusals land before the
transaction opens, so neither leaves a row or a bar.

The mismatch is refused rather than reported because the row it would write is unreachable **for
good**: the resolver picks a list by `(group, currency)`, so no toggle anywhere makes a USD row
inside an EUR list selectable, and the only repairs are deleting the row or changing the currency of
a list other rows depend on.

## A switched-off list is not a wrong list

`isActive`, `validFrom` and `validTo` exist so a list can be prepared before it applies, and pricing
it is exactly what an operator does while it is off — so a price authored into an inactive or
not-yet-open list is **accepted** (S13b), even though that price is not selectable today either. The
line is between unreachable _for now, by design_ and unreachable _for good_. Without that scenario a
guard that refused every list would pass every other row in this table.

## The residual, stated rather than implied

The list is resolved before the transaction, symmetrically with the currency. A `DELETE` of that list
landing between the read and the write still reaches the foreign key — the window is one statement
wide, against an operator deleting a price list at the moment another authors into it, and closing it
would mean a `FOR KEY SHARE` lock on a list row for the duration of every price write. What this
scenario asserts is the deterministic case: a stale or mistyped id, which was a 500 on **every**
request and is now a 404.

## A staged price is not today's price

`validFrom` in the future is accepted and stored, and the catalog keeps quoting the base price until
that moment arrives. The same three conditions decide whether the write feeds the price history
series, so a staged row does not record next week's number as today's close. The scenario asserts
both halves — the catalog and the absence of a second `EntryPriceHistory` bar — because they are one
rule stated in two places.

## Not applicable

- **conflict** — there is no duplicate to collide with; re-sending the same currency **replaces** the
  row, which is asserted as a happy-path scenario rather than a 409.
- **feature-gate**, **ratelimit**, **locale**, **pii** — as for the list read.

## Scenarios

| #    | Given / When                                                                                 | Then                                                                                             | Class                  |
| ---- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ---------------------- |
| S1   | An authored USD price on a product                                                           | 200; the row persists; `/catalog/products?currency=USD` answers with it and `source: "authored"` | `happy` · `round-trip` |
| S2   | A second currency on the same entry                                                          | 200; two rows, neither replacing the other                                                       | `happy`                |
| S3   | The same currency saved twice with different amounts                                         | 200 twice, **one** row, the later amount; an audit row per write                                 | `round-trip`           |
| S4   | `compareAtMinor` below `amountMinor`                                                         | 422 `VALIDATION_FAILED` naming `compareAtMinor`; nothing persisted                               | `validation`           |
| S5   | A negative amount, then a fractional one                                                     | 422 `VALIDATION_FAILED`, then 400 `REQUEST_VALIDATION`; nothing persisted                        | `validation`           |
| S6   | `validTo` at or before `validFrom`                                                           | 422 naming `validTo`                                                                             | `validation`           |
| S7   | Body with no `currencyCode`                                                                  | 400 `REQUEST_VALIDATION` with `details.fields`                                                   | `validation`           |
| S8   | An unknown currency, then an inactive one                                                    | 422 naming `currencyCode` both (#859; was 404)                                                   | `validation`           |
| S9   | `validFrom` a day away                                                                       | 200; the catalog still quotes the base price; no second history bar                              | `happy`                |
| S10  | No cookie, then a garbage token                                                              | 401 both                                                                                         | `unauth`               |
| S11  | An admin holding `media:manage` only                                                         | 403; no row written                                                                              | `forbidden`            |
| S12  | An unknown entry id, and a soft-deleted entry                                                | 404 both                                                                                         | `notfound`             |
| S13  | `priceListId` naming nothing, then a list in another currency, then the same list in its own | 404, then 422 naming `priceListId`, then 200 — and neither refusal leaves a row or a history bar | `validation`           |
| S13b | A list that is inactive, and one whose window opens tomorrow                                 | 200 each; the row carries the list — staging a price is the workflow those columns exist for     | `happy`                |
| S14  | An operator holding none of the entry's `visibleToRoleIds`                                   | should be 404; today 200 — **skipped, #867**                                                     | `ownership`            |
| S20  | `productUnitId` naming one of the product's units, twice; another product's; none            | 200, one override row beside the product's own, which is untouched; 404 both (M79 T79.3)         | `happy`                |

S20 is held by `test/endpoint/admin/product-variants.test.ts`, beside the routes that make the unit
it prices. A unit's override never feeds the price history: the series is the product's public price.
