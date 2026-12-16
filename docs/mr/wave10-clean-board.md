# Wave 10 — the clean board

Branch `wave10/clean-board`, based on `origin/main` at the wave-9 merge (`520d4503`, !288).
Breakdown: [`docs/milestones/wave10-clean-board.md`](../milestones/wave10-clean-board.md). Every open
issue on the tracker was read against the code, verified, completed or closed as not valid — which is
what the wave is for.

**Status:** complete. 47 commits · **26 issues closed** by commit message · 6 migrations ·
`spec:diff`: no breaking changes.

## Summary

The board had **19 open issues**. Reading each one against the code found one whose premise did not
survive execution (#1119, closed), two that cannot be finished inside this repository (#128 upstream,
#535 the owner's), and sixteen to build. Verifying them produced **ten more** — the performance half
of #1134 is a scope, not a task, and measuring every endpoint a person waits on is what turned it
into #1137–#1147. All of them are in this branch.

What the board looks like after this merges: **#128** and **#535**, both blocked outside this
repository, and **#1135**, which closes when main's first pipeline after the merge is green — the
thing it is about.

Two defects were found by measuring rather than by reading, and neither had an issue before this
branch: a rebuilt sitemap wrote **relative** `<loc>`s, so every shard after a content edit was
unusable to a crawler (#1146); and the two dialects of the entitlement gate disagreed about an
explicit `"requires_entitlement": null`, so the same entry was **public on one read path and gated on
another** (fixed inside #1140).

## Commits

| #   | Commit     | Closes | What                                                                                              |
| --- | ---------- | ------ | ------------------------------------------------------------------------------------------------- |
| 1   | `eaf91b6c` | —      | docs(milestones): wave 10 — the clean board, every open issue verified                            |
| 2   | `66bcda1a` | #1131  | fix(openapi): the document declares 3.1.0 and validates for it                                    |
| 3   | `3464f6cb` | #1122  | feat(spec-diff): bounds and nullability are classified, in oasdiff's terms                        |
| 4   | `914e1cfa` | #1136  | perf(seed): the division tree is read once and written in batches                                 |
| 5   | `ac68cc91` | —      | test(meta): the two stored-side rows say why neither lookup can answer                            |
| 6   | `66839dba` | #1120  | feat(ops): an operator hears when a shipping rate can no longer be quoted                         |
| 7   | `00478534` | —      | feat(storefront): a public request names its shop with x-storefront-key                           |
| 8   | `6ec8f51a` | —      | test(notifications): the event registry counts the unquotable-rate alert                          |
| 9   | `b85bd1a5` | #1106  | feat(storefront): a storefront reads, sells and links as its own shop                             |
| 10  | `e4df945f` | #1124  | fix(links): a retired short-link key stays retired                                                |
| 11  | `68d96b0a` | —      | docs(endpoints): the inventory counts the retired-key scenarios                                   |
| 12  | `f588fc3d` | #1130  | fix(catalog): no price index refuses a write, and the importer prices like the editor             |
| 13  | `c06e8b9e` | #1121  | feat(remarks): a pin belongs to the record, so a colleague may lift it                            |
| 14  | `d23bdb38` | #1126  | docs(profile-fields): every answer is the person's to read, and the operator is told              |
| 15  | `1258444e` | #1118  | feat(i18n): a campaign's badge is in the reader's language                                        |
| 16  | `59efaaa5` | #1128  | feat(inventory): a serial-tracked piece arrives and leaves by file, through its lifecycle         |
| 17  | `1c7437e0` | #1129  | feat(media): a video carries a poster the client supplies, with the video's privacy               |
| 18  | `3b11ecbf` | —      | test(media): the poster scenarios read the cached page, not the uncached one                      |
| 19  | `e5497ff1` | #406   | feat(saved-views): a report favourite is a saved view, reachable while its report is              |
| 20  | `6b2e1ccf` | —      | fix(media): a poster id on the request is bounded                                                 |
| 21  | `d37dd8ff` | #1133  | feat(openapi): the repeated shapes are named components                                           |
| 22  | `a1ef5d08` | #1132  | feat(openapi): every operation has a hand-chosen operationId                                      |
| 23  | `379e414f` | —      | docs(milestones): #1136 takes its place in wave 10's order, beside #1135                          |
| 24  | `83869e3c` | —      | fix(perf): the batch runner acts as somebody, and takes a URL from one row                        |
| 25  | `896a85f7` | #1134  | feat(perf): every endpoint a person waits on is measured, or says why not                         |
| 26  | `46861103` | #1137  | fix(cart): reserving what the cart already holds keeps the hold                                   |
| 27  | `1bf1240c` | —      | test(cart): the same basket's race is forced, not hoped for                                       |
| 28  | `a53db9e4` | —      | perf(cart): a repeat reserve is measured, now that it answers 200                                 |
| 29  | `d8f597c9` | #1143  | fix(export): an export URL answers 202 only while its job is running                              |
| 30  | `62104e46` | #1144  | fix(content): a type key may use _ as well as -, so a seeded type lists                           |
| 31  | `3bed74b6` | —      | perf(catalog): the facet counts are one scan, and served from a cache                             |
| 32  | `d2b63f03` | —      | test(catalog): the facets cache key is asserted where it is built                                 |
| 33  | `ffffcca0` | #1138  | perf(catalog): the facets record, measured on the change                                          |
| 34  | `ece7fbf5` | —      | perf(seo): the storefront's sitemap data is stored, not assembled per request                     |
| 35  | `3dc286b0` | #1139  | perf(seo): the sitemap data record, measured on the change                                        |
| 36  | `8677f35d` | #1146  | fix(seo): a rebuilt sitemap carries the instance's address, not a relative one                    |
| 37  | `0f12d8ee` | —      | perf(content): the entitlement gate is a column, and a page costs one query each                  |
| 38  | `6d9d0e16` | #1140  | perf(content): the records for the list read, measured on the change                              |
| 39  | `7858cb2a` | —      | perf(content): one read loads its content type once, not three times                              |
| 40  | `e2020694` | #1141  | perf(catalog): the records for the two detail reads, and what came with them                      |
| 41  | `90be35f3` | —      | perf(cart): a reserve resolves the basket once, and the view reuses it                            |
| 42  | `3d69875a` | #1145  | perf(cart): the reserve record, measured on the change                                            |
| 43  | `de835c0a` | #1142  | perf(reports): the benched path is the report a person opens, not the rebuild                     |
| 44  | `a9d50a22` | —      | fix(content): the listing indexes follow the gate onto its column                                 |
| 45  | `9a0bd8e4` | —      | fix(perf): the catalogue was slow because the rewrite left no statistics, not because of an index |
| 46  | `353f9cc8` | —      | docs(mr): wave 10 — the clean board, its measurements and the correction it carries               |
| 47  | `976a48ff` | —      | perf(app): a route's serializer is given the components it references, not all of them            |

## Key changes

### The OpenAPI document, and the four generators that refused it

Wave 9 left the document invalid for the version it declares and three of four generators refusing
it. This wave finishes that:

| area      | before → after                                                                                                                                                                                                                                                                                                                                              |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **#1131** | The document declares `3.1.0` and now validates for it — `nullable: true` respelled as `type: [<t>, "null"]`, and the `3.0` spellings that survived the declaration bump removed.                                                                                                                                                                           |
| **#1132** | Every operation carries a **hand-chosen** `operationId`. A generated client named 759 functions after their URL path; they are now named after what they do.                                                                                                                                                                                                |
| **#1133** | The repeated shapes are named `components`, so a generated client has one `Money`, one `Paginated…`, one error envelope — not a fresh inline type per operation.                                                                                                                                                                                            |
| **#1122** | `spec:diff` classifies a **tightened request bound**, a **request field that stops admitting `null`**, a **response bound that loosens**, a response field that may now be `null` and a renamed `operationId` — in [oasdiff's vocabulary](https://www.oasdiff.com/docs/breaking-changes), so a failure can be looked up. It had been silent on all of them. |

`docs/api-versioning.md` gains the rule table those five classifications are read from.

### The storefront boundary (#1106)

A public request could not say which shop it was for, so every public read resolved its organisation
from the host. A request now names its shop with **`x-storefront-key`**: a key is a row, it is scoped
to one organisation, and the storefront reads, sells and links as that shop. Migration
`20260922130000_storefront_keys`.

### Operator surfaces

- **#1120** — an operator is told when a shipping rate's currency stops being convertible, instead of
  discovering it as a quote that cannot be produced. The event is in the notification registry, and
  `test/…/event-registry` counts it, so it cannot be added without its copy.
- **#1121** — a pin belongs to the **record**, not to the person who made it: a remark pinned by a
  colleague who has since left can be unpinned.
- **#1126** — an operator-surface profile answer was returned to the person on `GET /me/profile`.
  Every answer is now the person's to read, and the fields an operator fills are marked as such.
- **#406** — a report favourite is a **saved view**, reachable for as long as the report it names is.

### Content, commerce and media

- **#1118** — a campaign's badge is the copy a customer reads, so it is translatable like any other
  customer-facing string.
- **#1144** — a seeded content type whose key contains `_` was refused by `GET /content/{typeKey}`;
  the key rule admits `_` as well as `-`.
- **#1130** — two catalogue indexes refused to save **any** entry whose price was not an integer. The
  index guards its own cast, and the importer prices the way the editor does.
- **#1124** — a deleted short link freed its key, so a printed code could be re-pointed by whoever
  claimed it next. A retired key stays retired (`20260922150000_short_link_key_claims`).
- **#1128** — a serial-tracked piece arrives and leaves **by file**, through the piece's own
  lifecycle rather than beside it.
- **#1129** — a video carries a poster the client supplies, and the poster inherits the **video's**
  privacy (`20260922170000_asset_posters`). The poster id on the request is bounded.
- **#1143** — an export URL answers `202` only while its job is actually running; a failed job no
  longer answers as if it were still working.
- **#1137** — a cart reserving pieces it **already holds** was told they were no longer available.
  Forced as a race against the same basket, not hoped for.

### The performance half of #1134, and what measuring it found

Every endpoint a person waits on is now measured or says why it cannot be, with a per-tier budget and
a record naming the commit it was taken at. The misses that produced were fixed one at a time:

| endpoint                                          |       before |                                                                                                     after |
| ------------------------------------------------- | -----------: | --------------------------------------------------------------------------------------------------------: |
| `GET /catalog/facets` (#1138)                     |       578 ms |                                  **3 ms** — one scan instead of one `GROUP BY` per dimension, then cached |
| `GET /seo/sitemap` (#1139)                        |       594 ms |                        **24 ms** — the data is stored by the regeneration pass, not assembled per request |
| `GET /me/saved-searches/{id}/run` (#1140)         |       253 ms |               **75 ms** — the entitlement gate is a stored column, and a page costs one query per concern |
| `GET /catalog/brands/{slug}` (#1141)              |        75 ms |                                         **47 ms** — one read loads its content type once, not three times |
| `GET /catalog/products/{slug}` (#1141)            |        51 ms |                                                                                                 **40 ms** |
| `GET /content/{typeKey}` · `{slug}` (#1140/#1141) |        45 ms |                                                                                                 **28 ms** |
| `POST /cart/reserve` (#1145)                      |        52 ms |                                  **30–35 ms** — a reserve resolves the basket once and the view reuses it |
| `GET /admin/reports/{key}` (#1142)                |            — | **19 ms** cached; the forced rebuild is recorded beside it as the path an operator waits for deliberately |
| division seed (#1136)                             | timed out CI |                                                                             read once, written in batches |

Three of those changes carry a guard that fails if the shape comes back: the facets cache key is
asserted where it is built **and** at the service, a page of ten entries must cost what a page of two
costs, and a reserve's reads are counted against a cart read's.

### Two defects found by measuring

- **#1146** — the debounced sitemap regeneration wrote **relative** `<loc>`s, so every shard written
  after a content edit was unusable. A rebuilt sitemap carries the instance's address, and a settings
  write that changes that address asks for a rebuild.
- **The gate's two dialects** (inside #1140) — `entitlementSql` asked `data->>'requires_entitlement'`
  and `entitlementWhere` asked `(data #> …)::jsonb`, which disagree about an explicit JSON `null`: the
  same entry was public on the list path and gated on the search path. Both now read one column, and
  a guard asserts the JSON-null row on both paths.

### 🔴 A table rewrite leaves no statistics, and it plans worse than a missing index

`ADD COLUMN … GENERATED ALWAYS … STORED` rewrites every row of `entries`, and a rewrite discards the
table's statistics. The planner then estimated **1** row where there were **504** and chose an Index
Scan — a random heap read per row — over the Bitmap Heap Scan that reads them in physical order. The
brand page's count went 0.3 → **21 ms**.

It is in this document because of how it hid: I concluded **twice**, with a measurement each time,
that an index was at fault, and dropping the index did not hold — the regression came back with that
index already gone. `ANALYZE "entries"` alone restored every plan.
`20260922190000_listing_indexes_on_entitlement_column` therefore ends with `ANALYZE "entries";` and
carries the reason, `docs/performance-budget.md` has a section on it, and the corrections are on
#1140 and #1141 rather than only in the code.

### 🔴 Naming a shape as a component charged every route that never names it

Found by this branch's own CI run, not locally: `retention-dry-run` S12 timed out at 15 s on an
endpoint that has nothing to do with serialization. It builds a second app, so it paid twice for
something every test file pays once.

#1133 took the shared-schema bucket from 6 to 24. Fastify hands the **whole** bucket to every
route's response serializer, and `fast-json-stringify` re-validates and re-indexes each external per
route with no cache between routes — so the work is `routes × shared schemas`, paid whether or not
the route references one. There are **49 `$ref`s in the source tree** and **759 routes**.

|                 | `buildApp()` + `ready()` |
| --------------- | -----------------------: |
| main `520d4503` |                  ~1.70 s |
| with #1133      |              **~3.50 s** |
| with `976a48ff` |              **~1.27 s** |

`schemaController.compilersFactory.buildSerializer` now narrows the externals to the transitive
closure of the route's own `$ref`s before handing them to the stock `SerializerSelector`. It ends up
faster than main because main was paying the same charge for its six. The `3.1.0` declaration
(#1131) was measured separately and costs nothing — it was added to a worktree at `520d4503` and the
build time did not move.

## Testing & verification

**The gate: 11 of 11 commands.** `typecheck` · `lint` · `build` · `licences:check` ·
`format:check` · `gen:inventory:check` · `gen:bundles:check` · `gen:collection:check` ·
`gen:index:check` · `spec:diff` (no breaking changes) · `test`.

**1 163 test files · 15 495 tests passed, 11 skipped.** Wave 9 closed at 15 253 (its recorded
figure), so this branch adds **242**.

The suite also got faster, which is the serializer fix at suite scale: local test time
**4 967 s → 3 400 s** (−32 %) across the two runs of this gate.

The whole migration chain was applied **from zero** on a fresh database for this run: the test
databases were dropped deliberately, because editing a migration after it has been applied changes
its checksum and `prisma migrate deploy` then refuses it. That is the verification that the two new
migrations apply cleanly on an instance that has never seen them.

Beyond the gate:

- **Performance** was measured against a seeded instance (`commerce-2000p-6000o`: 2 006 products,
  6 000 orders) on the built server, ten connections, and every number in this document has a record
  in `docs/endpoints/perf/` naming the commit it was taken at.
- **`GET /catalog/products` had a record and no manifest row**, which is exactly how it silently lost
  its number when the record was deleted to re-bench it — nothing was looking for it. It has a row
  now. 27 ms, unchanged.
- **The brand page sits on tier 1's line**: 47, 48, 52 and 53 ms over four consecutive runs at one
  commit. The record's note says so, rather than letting the fastest run stand as the finding.
- Each fix that claims a guard was **sabotaged after committing** and the guard watched to fail. One
  sabotage found a hole instead: removing the entitlements from the facets cache key broke nothing,
  because the only test exercised the key function. `d2b63f03` adds the service-level test that fails.

## Behaviour / compatibility

`spec:diff` against the merge base: **no breaking changes**. Additive throughout — the storefront key
is a new optional header, every new `operationId` is a name where there was none, and the components
are the same shapes named.

Two behaviour changes worth naming, both fixes:

- An entry written `{"requires_entitlement": null}` is now **public on every path**. It used to be
  public on one and gated on another; public is the raw readers' behaviour and the defensible one —
  declaring nothing is not declaring a gate.
- A short-link key that has been retired is no longer re-claimable. A code already printed cannot be
  re-pointed by the next caller.

## Migrations & ops

| migration                                              | what                                                                                   |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| `20260922130000_storefront_keys`                       | the storefront key rows a public request names its shop with                           |
| `20260922150000_short_link_key_claims`                 | a retired key stays retired                                                            |
| `20260922160000_total_price_keys`                      | the price keys the catalogue's indexes read                                            |
| `20260922170000_asset_posters`                         | a video's poster, carrying the video's privacy                                         |
| `20260922180000_entry_entitlement_column`              | `requires_entitlement`, generated from the document — **rewrites the `entries` table** |
| `20260922190000_listing_indexes_on_entitlement_column` | the four listing indexes follow the gate onto the column, then `ANALYZE "entries"`     |

🔴 **Ops note.** `20260922180000` rewrites `entries`; the deploy must run both migrations, in order.
The second one's `ANALYZE` is what keeps the catalogue's plans correct in the window before
autovacuum returns to the table — on a large instance that window is minutes to hours of bad plans on
the hottest path, and nothing about it looks like a defect.

No new environment variables. No one-off scripts.

## Security 🔒

- **#1106** — a storefront key is scoped to one organisation, and the public read path resolves the
  organisation from the key rather than from the host. A key is a row that can be revoked.
- **#1126** — an operator-surface answer about a person is no longer returned to that person, and
  what an operator fills is marked as an operator field.
- **#1124** — a retired short-link key cannot be claimed, which is what stops a printed code being
  re-pointed at somebody else's destination.
- **#1129** — a poster inherits the video's privacy: a private video cannot be previewed through a
  public poster.
- **#1140** — the entitlement gate is one predicate on one column for every read path. The disagreement
  between the two dialects was a disclosure, and it is guarded on both paths now.

## Reviewer guide

Start with these three:

1. `src/services/membership/content-gate.ts` — one predicate, both dialects, and the comment that
   says why the column is unindexed (and no longer says the wrong thing about why).
2. `prisma/migrations/20260922180000_…` and `…190000_…` read as a pair — the rewrite and the
   `ANALYZE` that has to follow it.
3. `src/services/seo/sitemap/shards.ts` — the stored sitemap data, the address it is written with,
   and `robots-keys.ts`, which exists because the import cycle it broke was silently defeating
   `vi.mock` in the test.

Then `docs/performance-budget.md`, which is where every budget in this branch is stated and argued.

## Refs

Closes #406, #1106, #1118, #1120, #1121, #1122, #1124, #1126, #1128, #1129, #1130, #1131, #1132,
#1133, #1134, #1136, #1137, #1138, #1139, #1140, #1141, #1142, #1143, #1144, #1145, #1146.

Each is closed by its **own** commit, never a shared list. Closed during the wave without a commit:
**#1119** (not valid — both refusals exist only in the static call graph), **#1147** (withdrawn — the
saved-search run came inside tier 2 without the payload work it proposed).

Still open after this merges: **#128** (upstream: TypeScript 7.1 plus a `typescript-eslint` release
that admits it), **#535** (the owner's: a server, DNS and four CI variables), **#1135** (closes when
main's first pipeline after this merge is green).

## Checklist

- [x] All ACs met / DoD passed, per issue
- [x] Green gate: eleven commands
- [x] Docs + OpenAPI + inventory + performance budget updated
- [x] No AI trace
- [x] Every closing issue has its own commit; the `Closes` set was diffed against the board, not counted
