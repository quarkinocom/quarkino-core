---
id: GET /admin/links/short-links/{id}/clicks
auth: admin
feature: "—"
test: test/endpoint/admin/short-links.test.ts
dependsOn:
  - GET /s/{key}
  - POST /admin/links/short-links
settings: []
i18n: n/a
notes: "Flushes the click buffer before reading. `to` is EXCLUSIVE and `total` is the window's sum since W7.24, with `lifetimeTotal` carrying the other figure (#1011)."
---

# GET /admin/links/short-links/{id}/clicks — scenarios

- **Auth:** admin · **Permission:** `links.view` (expanded from `content:manage`)
- **Test:** `test/endpoint/admin/short-links.test.ts`

## It flushes before it reads, and that is the endpoint's one real behaviour

Clicks are buffered in process and written at 100 entries or every 30 seconds. Without a flush, an
operator who opens this page straight after a campaign email goes out sees a number that is up to half a
minute stale for no reason they could guess — so the controller calls `flushShortLinkClicks()` first.
That is the difference between this endpoint and a plain read of a counter, and it is what S1 exercises
by following the link and reading immediately, touching no test seam in between.

## The series is summed across campaigns, deliberately

Since M65 T65.3 the table holds one row per link per day **per campaign**, and this endpoint groups by
day and sums. Before that it was a `findMany`, which after the new dimension arrived would have returned
the same day several times over, each with a fraction of its clicks. The campaign breakdown is the
report's job (`links.short_link_campaigns`); this endpoint's promise is one point per day, and it keeps
it.

## 🔴 Two things about the window a chart used to get wrong — #1011, repaired in W7.24

Both halves were confirmed against three day-rows, and both are now closed:

- **`to` was `lte`, so it was inclusive**, while the list endpoint on the same resource generates
  `createdTo`/`updatedTo` whose description says "**Exclusive** … half-open ranges tile: two adjacent
  ranges cover everything once and nothing twice." Two adjacent windows both contained the boundary
  day. §6.11 took the convention the resource already publishes: `to` is exclusive, and the parameter
  now carries that sentence — it had **no description at all**, which is why a caller could not have
  known which of the two they had.
- **`total` was `link.clickCount`, the lifetime figure**, in a response whose `series` was filtered,
  so an empty October answered `{ total: 15, series: [] }`. `total` is the window's sum now and
  `lifetimeTotal` carries the other figure under a name that says which it is — renaming rather than
  removing, because both numbers are real and the defect was that one wore the other's name.

🔴 **S5's control is the windowless call.** With no `from`/`to` the two figures agree, which is
exactly why the old behaviour looked right in every test that did not pass a window — so S5 asserts
the empty window and the whole range together.

🔴 **And S4 asserts the days, not the sum.** Two windows tiling to fifteen is necessary and not
sufficient: a window that lost a day and gained a duplicate sums the same. The concatenated days are
"everything once and nothing twice" stated directly.

## 🔒 There is nothing per-visitor for this to return

`shortLinkClicksResponseSchema` is a link id, a key, a total and `{ day, count }` pairs — and the reason
it is that narrow is that the TABLE is that narrow. The existing suite asserts the absence twice over: a
follow carrying an address, a user agent, a referrer and a language leaves none of them anywhere, and a
schema-level check reads `ShortLinkClickDay`'s columns so a visitor-shaped column added later fails
rather than leaks. This endpoint adds the third layer — the response shape — and S8 asserts it over the
raw body rather than key by key.

## Not applicable

`round-trip` at the write level (a read — though S1 is a round-trip in the other direction: it proves a
write that already happened is visible), `conflict`, `list` (a bounded series, not a paginated
collection — it is exempt from the pagination contract for the reason a calendar is: the length IS the
window), `feature-gate`, `locale`, `ratelimit` (tier `authenticated-read`, derived and centrally
asserted; see the list endpoint's note).

`ownership` is asserted in `GET_admin_links_short-links_id.md`'s S5b rather than here: this read goes
through the same `getShortLink`, narrowed by the link's own organisation since #1006, and S5b drives
the link, this series and the QR code from one link in one test.

| #   | Given / When                                                                    | Then                                                                                            | Class              |
| --- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------ |
| S1  | three follows, then this endpoint with no manual flush                          | 200; `total` 3 and one day bucket holding 3 — the endpoint flushed the buffer itself            | happy              |
| S2  | day rows on 1, 7 and 14 September                                               | 200; three points, ascending by day, each `YYYY-MM-DD`                                          | happy              |
| S3  | a link nobody has followed                                                      | 200 `{ total: 0, lifetimeTotal: 0, series: [] }` — an empty series, not a 404                   | happy · edge       |
| S4  | `?from=2026-09-01&to=2026-09-07` then `?from=2026-09-07&to=2026-09-15`          | the 7th belongs to the SECOND window only; the days concatenate to all three, once each (#1011) | edge               |
| S5  | `?from=2026-10-01&to=2026-11-01` on a link with 15 lifetime clicks              | 200 `{ total: 0, lifetimeTotal: 15, series: [] }`; with no window the two agree (#1011)         | edge               |
| S6  | two campaigns on one day                                                        | one point for that day holding the sum — the campaign dimension does not split the series       | happy              |
| S7  | `?from=not-a-date` · `?from=2026-02-30` · `?nope=1`                             | 400 `REQUEST_VALIDATION` naming `from` / `from` / `nope` — the format is validated, not parsed  | validation         |
| S8  | a follow carrying an address, user agent, referrer and language, then this read | 200; the raw body contains none of the four, and no key outside the four declared               | pii                |
| S9  | an id that never existed                                                        | 404 `NOT_FOUND` in the standard envelope, never a 500 and never an empty series                 | notfound           |
| S10 | an admin lacking `content:manage`, then a customer, then no cookie              | 403 `FORBIDDEN`, 403, then 401 `UNAUTHORIZED`                                                   | forbidden · unauth |

## 🔴 S9 is the one that would fail silently

The obvious wrong implementation of this endpoint answers `{ total: 0, series: [] }` for an id that does
not exist — an empty series is a plausible-looking answer, and a panel would render an empty chart
rather than an error. `shortLinkClickSeries` calls `getShortLink(id)` first and throws, which is why S9
asserts the 404 and S3 asserts the empty series **for a link that exists**. Two scenarios that look
similar and are the two halves of one distinction; collapsing them into one is how the distinction gets
lost.
