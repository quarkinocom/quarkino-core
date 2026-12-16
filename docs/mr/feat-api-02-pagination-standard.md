## Summary

Every list endpoint in the API now supports pagination and reports how many rows exist, and a
conformance test makes that structural rather than conventional. **37 endpoints migrated; paginated
list schemas went from 19 to 56.**

This closes BUG-API-02 (#531), reported from the separated storefront backend: `GET /catalog/brands`
returned `{ brands: [...] }` built from a hard-coded `pageSize: 100`. A caller with 140 brands
received 100 of them, a `200`, and no way whatsoever to learn that 40 were missing. Silent
truncation is the worst failure mode an API has, because it is indistinguishable from success.

## The contract

A list endpoint accepts `?page` and `?pageSize` and answers with `total`, `page` and `pageSize`
beside its own **named** items key:

```json
{ "brands": [ … ], "total": 140, "page": 1, "pageSize": 20 }
```

- **Offset, not cursor.** Cursor pagination is faster and stabler under concurrent writes, but it
  makes a total expensive — and the total is a stated requirement for the admin grids. Keyset stays
  the documented escape hatch for genuinely large or feed-shaped lists (M37 history, M38 ledger,
  notification deliveries).
- **Over the maximum is a `400`, not a clamp.** A caller who asks for 500 and quietly receives 100
  has been truncated without being told — the same defect in a different costume.
- **The items key stays named.** The fifteen endpoints that already paginated use their own key, and
  renaming them all to `items` would have been a breaking change for no gain.
- `total` is the count of matching rows across all pages, never the length of the page returned, and
  it is present even when the result fits one page.

Shared pieces: `paginationQueryProperties` / `paginationQuerySchema` / `paginationMetaProperties` in
`src/models/common.schemas.ts`, and `resolvePage()` / `pageMeta()` in `src/utils/pagination.ts`.

## Why a test and not just a helper

The reference point was Quark's base class that every list view inherited from. This codebase
composes rather than subclasses, so the direct equivalent does not exist — and a shared helper is
strictly weaker than a base class: **a base class makes conformity structural, a helper only makes
it available.** The thirty-eighth list endpoint would have been written by hand.

`test/endpoint/_meta/list-pagination-contract.test.ts` closes that gap. Every exported schema with a
top-level array must carry `total`/`page`/`pageSize`, or name itself in `EXEMPT` **with a written
reason**. A third assertion verifies that every exemption still matches a real schema, so the
exemption list cannot quietly rot into a hole in the rule.

It was validated against a deliberate regression: removing the metadata from one schema fails the
suite and names the offending file and constant.

Legitimate exemptions fall into three categories, all documented inline:

| Category                                     | Examples                                                 |
| -------------------------------------------- | -------------------------------------------------------- |
| Registries bounded by the build, not by data | admin nav, dashboard widgets, shipping/payment providers |
| Compositions belonging to one parent record  | a form's fields, an order's lines, an entry's blocks     |
| Trees that cannot be sliced and remain trees | public menu, public taxonomy term tree                   |

## Findings that were not the pagination itself

**1. `GET /admin/settings` could leak counts of settings the admin may not see.** Visibility was
applied _after_ the read (`rows.filter(canAccessGroup)`), which cannot be paginated: `skip`/`take`
would slice the unfiltered set so pages arrive short, and `total` would count rows the admin is not
allowed to know exist. The gated groups are a small, code-declared set, so `deniedGroups()` now
feeds a **query-level** exclusion and skip, take and count all operate on exactly the visible set.
The where clause uses `AND` rather than two colliding `group` keys — otherwise naming a forbidden
group returned every _other_ group instead of nothing.

**2. Silent caps removed.** `pageSize: 100` hard-coded in brands and collections; `take = 50` in the
exchange-rate history, which returned no total at all, so a 50-row history and a 5000-row one looked
identical.

**3. Half-paginated is worse than unpaginated.** The wallet ledger accepted `?page`/`?pageSize` and
returned neither `total` nor the page it had actually served — a caller could page forward but never
learn when to stop.

**4. Two querystrings had escaped the strict-validation rule from !58 (#530)** by being written
inline in their route files rather than in `src/models`, so the strictness test never saw them and
neither declared `additionalProperties`. They are now named schemas and strict. Worth noting for
#532: that rule only guards what lives in `src/models`.

## Deliberate trade — the reports

`/admin/reports/tax` and `/admin/reports/sales` now paginate their rows. A report is an aggregate
rather than a table read, so the slice happens after the maths: `totals` remains the grand total
over the whole window while `total` is the number of rows. **`sum(rows) === totals` therefore holds
only when the report fits a single page.** `format=csv` is never paginated, so the export still
reconciles to the minor unit.

For a VAT report that trade is arguable. If it is the wrong call, the reports are the one place to
take the exemption instead — one line in `EXEMPT` reverses it.

## Repository-layer approach

Where a non-list caller still needs every row — currency config, the rate-refresh worker, tax
resolution, checkout wallet selection, delivery-window resolution, the customer dashboard's
counters — the unpaginated reader was kept alongside a new `*Page` variant, with a comment saying
which caller justifies it. Where no such caller remained, the unpaginated reader was **deleted**
rather than left as a tempting alternative someone could reach for later.

## Test changes

Six tests changed. All are consequences of the new behaviour rather than accommodations of it:

- `menu-repo`, `content-repositories`, `order-repo`, `setting-repo` now exercise the `*Page` readers
  and additionally assert that `total` counts the whole filtered set rather than the page length.
- `setting-repo` gains coverage for the visibility fix: a gated group is excluded from both rows and
  `total`, and naming a forbidden group returns an empty page rather than everything else.
- `admin-notification-events` asks for a page large enough to hold all ~47 registered events instead
  of assuming they fit page 1.
- `mapping-i18n-batch` reads the localized name from `.contentTypes` now that the service returns a
  paginated envelope.

## Verification

- `npm run typecheck` — clean
- `npm run lint` — clean, zero warnings
- **349 test files / 2577 tests passing** (up from 348 / 2574)
- Conformance rule verified against a deliberate regression

## Compatibility

Additive for response bodies: existing keys stay, three fields are added. A client reading only
`brands` continues to work. Callers that relied on receiving an entire list in one response now
receive the first 20 rows and must page — the endpoints affected are listed per commit.
