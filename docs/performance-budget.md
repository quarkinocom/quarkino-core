# Performance budget

> **New file, and deliberately narrow.** M47's Definition of Done asks three of its tasks to
> record a cost budget here, and the file did not exist. Rather than invent a budget for the
> whole codebase in passing, this starts with M47's entries and the shape they should take.
> Anything added later belongs in the same shape: what the cost IS, what it must not become,
> and **how that is asserted** — because a budget nothing checks is a number in a document.

## How a budget is stated here

A budget is only useful if something fails when it is exceeded. Three of the four entries below
are asserted by **counting** rather than by timing, and that is a deliberate preference:

- A **query count** or a **write count** is deterministic. It fails the same way on a fast
  laptop and a loaded CI runner, and it fails for the right reason.
- A **latency assertion** is a flake waiting for a slow machine, and the usual response to a
  flaky latency test is to loosen it until it asserts nothing.

So where the real claim can be expressed as "this does no query" or "this does not write per
request", it is — and where it genuinely is about wall-clock, the test makes the alternative
_slow on purpose_ and measures the difference, rather than measuring an absolute.

---

## M47 — links, redirects and abuse control

### Redirect resolution (T47.1d)

|                     |                                                                                                                                                                                                                                                                                          |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Budget**          | A request that matches a route costs **zero** additional queries.                                                                                                                                                                                                                        |
| **Why it holds**    | Resolution lives inside the not-found handler. A matched route never reaches that handler, so this is structural rather than an optimisation — an `onRequest` hook would have taxed every request in the system to serve the few that moved.                                             |
| **Asserted by**     | `test/endpoint/admin/redirect-resolution.test.ts` — a spy on `prisma.redirect.findUnique` that must not be called during a successful request.                                                                                                                                           |
| **On the 404 path** | One cached lookup. Both HIT and MISS are cached, because most 404s are not redirects and a scanner asking for `/wp-login.php` a thousand times must not put a thousand queries behind itself.                                                                                            |
| **Hit counting**    | Buffered in memory, flushed every 30s and once on shutdown. **No write per request** — a synchronous increment would put a row lock behind every visit to a popular moved page, which is exactly the traffic a redirect exists to serve. Asserted by a write-count spy over 25 requests. |

### Short-link resolution and measurement (T47.2b)

|                         |                                                                                                                                                                                                                                  |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Budget**              | One indexed read per follow; **no write** on the request path.                                                                                                                                                                   |
| **Click counting**      | Buffered per link per day, flushed every 30s. A thousand clicks produce **one row** that says a thousand, not a thousand rows.                                                                                                   |
| **Asserted by**         | `test/endpoint/admin/short-links.test.ts` — a write-count spy over 20 follows, and a thousand-click test asserting exactly one `short_link_click_days` row.                                                                      |
| **Why 302 and not 301** | A cached permanent redirect would make an expiry unenforceable AND would stop the count counting after each browser's first visit — wrong in the direction nobody checks. The cost of the extra round trip is accepted for that. |

### The abuse gate (T47.3c)

|                    |                                                                                                                                                                                                                                                        |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Budget**         | A **blocked** request costs zero queries; an unblocked one costs an array scan over the cached block set.                                                                                                                                              |
| **Why it matters** | A blocked request that costs work turns the block into the attack's amplifier — an attacker who can make us do work by being refused has found a better attack than the one they were blocked for.                                                     |
| **Cache**          | A snapshot refreshed at most every **10 seconds** (`BLOCK_CACHE_TTL_MS`), with concurrent refreshes sharing one query. Under the flood this is built for, a naive implementation would start a hundred identical queries the moment the cache expired. |
| **Asserted by**    | `test/integration/abuse-control.test.ts` — spies on `prisma.user.findUnique` and `prisma.$queryRaw` that must not be called for a blocked request, and a lift that takes effect within the TTL, measured.                                              |
| **Why 10 seconds** | It is the number that makes a false positive survivable: an operator on the phone to an affected customer can say "try now" and be right.                                                                                                              |

### Sitemap generation (T47.4b, T47.4c)

|                           |                                                                                                                                                                                                                                                                                                                          |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Budget**                | A sitemap request is **one indexed read** of a stored shard. It never walks the content tree.                                                                                                                                                                                                                            |
| **Why materialised**      | D47.1. A sitemap is read by crawlers on their schedule, not by users on theirs, so building it per request spends the site's capacity on somebody else's timetable — and once the index splits at 50,000 URLs, an unmaterialised build is a request that walks the whole tree and gets slower as the site succeeds.      |
| **Cold instance**         | A miss builds exactly **one** shard synchronously and stores it. The worst request is bounded to a shard rather than to the site.                                                                                                                                                                                        |
| **Regeneration**          | Debounced at 30s. A hundred content changes inside the window produce **one** rebuild — asserted by counting rebuilds, not by timing.                                                                                                                                                                                    |
| **Assembly cost**         | One query per contributor per generation. The alternates map is built from the rows already read; at fifty thousand URLs the alternative is the difference between one query and fifty thousand.                                                                                                                         |
| **Three formats**         | `sitemap.xml`, `sitemap.html` and the storefront's JSON (`GET /seo/sitemap`) are written in ONE pass from ONE assembled set, and all three are served from the store. The JSON assembled per request until #1139 — 594 ms p95 — and was the only surface that could disagree with the other two about what is published. |
| **The JSON's paging**     | 50,000 URLs per page, the protocol's own per-file cap, because a storefront renders its `sitemap.xml` from it. `page` is 1-based; `total` is on every page; a page past the end is an empty page, not a walk.                                                                                                            |
| **A document nobody has** | Answered `null` from the store rather than assembled. A miss builds only when the format has NO pages — a cold instance. Otherwise a crawler guessing `sitemap-en-7.xml`, or a client asking for page 9, would walk the whole content tree per request.                                                                  |

---

## #1138: the storefront's facet counts

|                 |                                                                                                                                                                                                                                                                                      |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Budget**      | **One query** per computation, however many dimensions, reading each product document once. Served from a cache between entry writes.                                                                                                                                                |
| **Why**         | It was a `GROUP BY` per dimension, six scans of the same TOASTed documents: 578 ms p95. One `jsonb_to_record` scan is 29 ms of SQL; the same scan through six `->>` expressions is 114 ms, because each detoasts again.                                                              |
| **Asserted by** | `test/integration/product-query.test.ts`: a `$queryRaw` spy counts exactly one query for all dimensions, and every count equals an oracle computed from the rows. `test/integration/catalog-facets-cache.test.ts`: the key separates readers and shops, and an entry write bumps it. |
| **Staleness**   | None after an entry write, which bumps the cache's generation inside `bustContentPagesForEntry`. At most 60 s (the TTL) after a write that busts nothing: a reservation's availability move, an import.                                                                              |

## #1140: what a public list read costs

|                   |                                                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Budget**        | A page costs a **constant** number of queries, whatever its length. One for the rows, one for the count, one for the page's references, one for its assets, one per batched concern (terms, engagement, entitlements, prices).                                                                                                                                                                         |
| **The gate**      | `requires_entitlement` is a stored column Postgres derives from the document. Asking the document instead cost a sequential scan on every public read: 22 ms of a 45 ms page over 2 006 products, and twice per page (the rows and the count). **Not indexed**: 0.67 ms indexed against 0.75 ms without, which is noise beside a write cost on every entry saved.                                      |
| **Why generated** | It decides who may see a row. A gate maintained by the write path can go stale — a write that forgets it, a backfill that misses a row — and a stale gate is a disclosure. The database recomputes it from the document on every write.                                                                                                                                                                |
| **The dates**     | `early_access_until` is a second such column (#336), null for nearly every entry, and `entries_published_listing_idx` carries it with the role restriction and the template mark, so a count of the common list is still answered by the index alone: 2 006 products, 32 buffers and 0.33 ms (28 and 0.20 ms before the dates were asked for). `GET /content/product` counts so too: 293 buffers → 30. |
| **One predicate** | `readableEntrySql` is the whole gate, entitlement and dates, for every list (#336). There used to be two, `entitlementSql` and `entitlementWhere`, which read the document two different ways, and disagreed about an explicit `"requires_entitlement": null` — public on one path, gated on another.                                                                                                  |
| **Asserted by**   | `test/integration/content-gating.test.ts`: a page of ten costs what a page of two costs, and the JSON-null row is present on both the list path and the search path.                                                                                                                                                                                                                                   |
| **Measured**      | `GET /content/product`, page of 20: 90 queries and 80 ms in process → **14 queries and 19 ms**. `GET /me/saved-searches/{id}/run`: 253 → 75 ms p95, and the two catalogue detail reads #1141 named came under their budget with it.                                                                                                                                                                    |

## #1141: one read, one content type

|                 |                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Budget**      | A read loads each content type **once**. A type is three queries — the type, its fields, their definitions — so a type loaded three times is nine.                                                                                                                                                                                                                                                                                      |
| **What it was** | The caller resolved the type by key, `buildPublicEntry` asked a fresh loader for it by id, and the inheritance context kept a third cache. 37 queries for one entry read, nine of them the same type.                                                                                                                                                                                                                                   |
| **Now**         | `typeLoader(type)` is seeded with what the caller already has, and the inheritance context shares it — its own cache is for the parent ENTRIES it walks.                                                                                                                                                                                                                                                                                |
| **Measured**    | The numbers the records carry, re-taken once the table was analysed: `GET /catalog/brands/{slug}` 75 → **47 ms** (47, 48, 52, 53 over four runs — it sits on tier 1's line), `GET /catalog/products/{slug}` 51 → **40 ms**, `GET /content/{typeKey}` 45 → **28 ms**, `GET /content/{typeKey}/{slug}` → **28 ms**, `GET /catalog/products` **27 ms** unchanged. With #1140 the saved-search run is 253 → **75 ms**, against tier 2's 80. |

## #334: what a page of product cards costs the process

|                         |                                                                                                                                                                                                                                                                                                                                               |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Budget**              | Ten statements for a page of cards with no variants, whatever its length: the rows, the count, the variants, the campaigns, the customer group, the price lists, the prices, the product type's row, the brands and the pictures. A page with variants adds the shop's time zone, and a type that names fields for its cards adds two.        |
| **Where the time goes** | In the process, not in PostgreSQL. Profiled on the built server at `v1.0.0-rc.4` (`--cpu-prof`, 2 000 products, pages of 24): about 45 % of the CPU is the Prisma client building statements and turning rows into objects, 4 % the cards and prices, 1 % the serialiser. All thirteen statements together take PostgreSQL about 1.3 ms.      |
| **What it was**         | The type was read with all 24 of its fields and their definitions, 49 wide rows, for the fields its cards name, which by default are none. The campaigns, price lists, prices and pictures came back whole for a few columns of each. The shop's time zone was read, and checked by building a formatter, for a page with no variant to date. |
| **Now**                 | The type's row, then only the fields it names. Each of the other reads selects what the resolver takes. No cache was added, so nothing here can be stale: a field withdrawn from the public is off the next card.                                                                                                                             |
| **Not the cause**       | The reader's gate (#336). The same read with and without it differs by less than the noise (460 and 450 µs of CPU), and by about 0.1 ms of planning in PostgreSQL.                                                                                                                                                                            |
| **Measured**            | Against `v1.0.0-rc.4` on one machine: CPU per request 0.71 [0.68–0.77], p50 0.74 [0.69–0.79] over six rounds. The seed has no variants and names no card field, so this says nothing about what those two cost.                                                                                                                               |
| **Asserted by**         | `test/integration/read-statement-counts.test.ts`, off the wire.                                                                                                                                                                                                                                                                               |

## #348: what an operator's order list says beside the orders

|                        |                                                                                                                                                                                                                                                           |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Budget**             | Two statements for a page: the delivery seats with their bands, and the codes claimed with their names. A third only where an order on the page is a draft that carries a code.                                                                           |
| **What it was**        | Five: a relation in a Prisma read is a statement of its own, and the drafts' codes were asked for with no draft on the page.                                                                                                                              |
| **Raw, so said aloud** | `$queryRaw` names no model, and a support visit records what it read by the model. Both reads call `witnessRawRead`, so a visit still records them, now with the row's id.                                                                                |
| **Measured**           | CPU per request 0.89 [0.86–0.94] against `v1.0.0-rc.4`, p50 0.91 [0.87–1.00].                                                                                                                                                                             |
| **What is left**       | The orders themselves. The list sorts every order of the organisation to show twenty: 5 to 9 ms over 6 000, growing with the shop, where an index on `(organization_id, created_at DESC, id DESC)` answers in 0.06 ms. No migration was made for it here. |
| **Asserted by**        | `test/integration/read-statement-counts.test.ts`, and the visit by `test/integration/support-visit-recording.test.ts`.                                                                                                                                    |

## #297: a search compares a stored text

|                   |                                                                                                                                                                                                                                                                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Budget**        | A catalogue search folds the query and nothing else. The entry's side is `entries.search_text`, a column Postgres computes when the entry is saved.                                                                                                                                                                             |
| **What it was**   | A trigram index says which entries may match, and each is then compared. The text was an expression, so every match folded its title, reference and tagline again, 30 µs each, for the page and again for the count: 61 ms for each of the two over 2 000 products that all hold the word.                                      |
| **Now**           | 0.7 ms for the count, and the page is read off the listing's index. The search box takes the title as the stored text's first part: 5.9 → 1.1 ms.                                                                                                                                                                               |
| **Measured**      | Against `v1.0.0-rc.4` on its own schema, 10 connections, p50 with the CPU per request. `?search=bag`, which every product holds: 162 → 25 ms, 0.17 [0.15–0.18], CPU 0.40. `?search=bag 123`: 0.66 [0.50–0.67], CPU 0.59. `/catalog/suggest?q=bag`: 0.71 [0.57–0.73], CPU 0.74. `suggest?q=bag 123`: 0.75 [0.68–0.82], CPU 0.74. |
| **What it costs** | A rewrite of `entries` at the upgrade (its note has the time), and about 0.04 ms a save while the two indexes on expressions stay for `1.0.0-rc.4` to go back to. Without them that release's narrow search took five times as long (30 → 151 ms), which is why they stay a release.                                            |
| **Asserted by**   | `test/performance/catalog-sort-plan.test.ts` (the index, and the short search's statement) and S7 of `test/endpoint/public/catalog-suggest.test.ts`.                                                                                                                                                                            |

## #1145: a reserve costs the cart read, not twice it

|                 |                                                                                                                                                                                                                       |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Budget**      | `POST /cart/reserve` resolves the basket **once**. Its answer is the cart view, so it costs `GET /cart/` plus the reservation's own work — the config, the holds this cart already has — and nothing else.            |
| **What it was** | `reserveCart` built the price context and resolved the active lines to learn which pieces hold stock, then dropped both; `buildCartView` built and resolved the same again. 32 reads for a repeat reserve against 15. |
| **Asserted by** | `test/endpoint/cart/reserve.test.ts` S14: the reads of a reserve, counted against the reads of a cart read, with the reservation's own work allowed and nothing more. It fails at 10 against 5.                       |
| **Measured**    | 52 → **30–35 ms** p95 over three consecutive runs on the perf cart (five pieces, already held), 10 connections.                                                                                                       |

## #1142: a report has two paths, and only one of them is budgeted

|                          |                                                                                                                                                                                                                                                                    |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **The budgeted path**    | Opening a report: served from its cache. `tax.vat_by_period` over a year of 6 000 orders is **19 ms** p95 at ten connections — tier 4's great. This is what the harness measures.                                                                                  |
| **The other path**       | `refresh=hard`: an explicit request to rebuild a year of orders, which an operator makes deliberately and waits for. **75 ms** p95 on one connection (`3d69875a`), inside tier 4's good; ten simultaneous rebuilds reach 585 ms and are Node-bound.                |
| **The decision**         | No roll-up. A per-day VAT aggregate maintained on order write would put a tax figure in a second place that can drift from the orders it is derived from — for a report an operator refreshes by hand, occasionally. The cache is what makes the common path fast. |
| **Why it is not a warn** | A verdict taken against the forced rebuild measures a request nobody makes ten of at once. The manifest benches the cached read, and its note carries the rebuild's figure — recorded without being a miss nobody will act on.                                     |

## Naming a shape as a component charges every route that never names it

|                     |                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Budget**          | Building the app costs what its own routes cost. Adding a shared schema must not charge a route that does not reference it.                                                                                                                                                                                                                                                          |
| **What it was**     | Fastify hands the whole shared-schema bucket to **every** route's response serializer, and `fast-json-stringify`'s `build()` re-validates and re-indexes each external per route, with no cache between routes. #1133 took the bucket from 6 schemas to 24; there are 49 `$ref`s in the source tree and 759 routes.                                                                  |
| **What it cost**    | `buildApp()` 1.7 s → **3.5 s**. Every test file that builds an app paid it, and CI's test time grew 37 %.                                                                                                                                                                                                                                                                            |
| **How it surfaced** | A 15 s timeout in `retention-dry-run` S12 — a test that builds a second app, on an endpoint with nothing to do with serialization. The file went 25 s → 53 s.                                                                                                                                                                                                                        |
| **Now**             | `schemaController.compilersFactory.buildSerializer` narrows the externals to the **transitive closure** of the route's own `$ref`s. `Order` names `OrderLine` names `Money`, so one level would hand the compiler a reference it cannot resolve.                                                                                                                                     |
| **Measured**        | **1.27 s** — below main's 1.7 s, because main paid the same charge for its six.                                                                                                                                                                                                                                                                                                      |
| **Asserted by**     | `src/lib/schema/serializer-externals.test.ts` (the closure, self-reference, local pointers). Breaking the closure fails the whole endpoint suite at app build: _Cannot resolve ref "Price#"_.                                                                                                                                                                                        |
| **Counted by**      | [`test/contract/boot-cost.test.ts`](../test/contract/boot-cost.test.ts) (#1148, M70 T70.0), in the ordinary suite. Every serializer build must be handed exactly the shared schemas its own schema reaches, and the total stays under a pinned ceiling: 4 735 pairs over 5 490 builds on 2026-09-28, pinned with its members per shared schema, ceiling 4 985. Counted, never timed. |

## A table rewrite leaves no statistics, and that plans worse than a missing index

|                   |                                                                                                                                                                                                                                                                           |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **What happened** | The migration that adds `requires_entitlement` is an `ADD COLUMN … GENERATED ALWAYS … STORED`, which rewrites every row. A rewrite discards the table's statistics until autovacuum returns to it.                                                                        |
| **What it cost**  | The planner estimated **1** row where there were **504**, and chose an Index Scan — a random heap read per row — over the Bitmap Heap Scan that reads them in physical order. `GET /catalog/brands/{slug}`: the count went 0.3 → **21 ms**, the page 46 → **104 ms** p95. |
| **How it hid**    | Nothing was wrong with the data, the rows or their order. Two separate "the index is at fault" conclusions were measured and both were wrong; `ANALYZE entries` alone restored every plan.                                                                                |
| **The rule**      | A migration that rewrites a table ends with `ANALYZE`. `20260922190000_listing_indexes_on_entitlement_column` does, and says why.                                                                                                                                         |

## Latency: who waits, and what each endpoint owes (#1134)

The entries above are **cost-shape** budgets: how many queries, how many writes. The ordinary suite
asserts those. Latency is the other half. It is measured by the benchmark harness against a seeded
volume, on the built server, and it is scoped by **who waits**.

M30 promised a p95 for every endpoint. That was the wrong target. A p95 on each of four hundred
low-traffic back-office writes costs a fixture per endpoint and protects nobody. The SRE practice is
to set latency objectives on the journeys a person actually waits through ([Google SRE workbook,
_Implementing SLOs_](https://sre.google/workbook/implementing-slos/)).

### The scope

`perfScopeOf` (`scripts/endpoint-inventory/perf-scope.ts`) classifies every endpoint from the OpenAPI
document, so an endpoint added tomorrow is classified on the day it is added:

| who waits             | tier | measured                                                                             |
| --------------------- | ---- | ------------------------------------------------------------------------------------ |
| infrastructure probes | 0    | all of it                                                                            |
| the public            | 1    | all of it                                                                            |
| a member              | 2    | every read, and the writes of the flows a person waits in: checkout and sign-in      |
| a provider's callback | 3    | none: nobody waits, and the provider retries                                         |
| an operator           | 4    | the reads that grow with rows: a paged list (`total`), an export, a report, a search |

Every other endpoint is **out of scope**, and its inventory row says so, with the class's reason
(`➖ out of scope: …`). An empty cell cannot tell "not in scope" from "not done".

### The targets

p95, per tier (`TIER_TARGETS`, `scripts/perf/budget.ts`). Up to 1.5× good is a `warn`, and anything
above that is a `fail`.

| tier | good   | great |
| ---- | ------ | ----- |
| 0    | 30 ms  | 15 ms |
| 1    | 50 ms  | 30 ms |
| 2    | 80 ms  | 40 ms |
| 3, 4 | 100 ms | 50 ms |

### Asserted by

`test/endpoint/_meta/perf-coverage.test.ts`, over the document the app builds:

- A **measured** endpoint has a record in `docs/endpoints/perf/`, or a `perf.notBenchable` reason in
  its scenario document.
- A back-office **volume read** has a record. A reason is admitted only when it is named in
  `VOLUME_NOT_BENCHABLE`, with why.
- No reason is a promise. A reason starting "pending" is a missing record, and the scenario-doc parser
  refuses the old `perf: pending` outright.
- No reason sits beside a record. One of the two is wrong.
- Every record over its good (`warn` or `fail`) names the issue that owns it, in `OVER_BUDGET`
  (`perf-scope.ts`). The inventory prints that issue beside the verdict. An owner whose record has
  recovered, or gone, is reported, so the list shrinks as the fixes land.

### Running it

The harness measures the **built** server under `NODE_ENV=production`, one endpoint at a time.
Concurrent benchmarks measure each other, and so does a test run against the same Postgres.

1. **A disposable database.** Create `quarkino_core_perf`, then run `prisma migrate deploy` and
   `npm run prisma:seed` against it. The perf seed refuses any database whose name is not disposable.
2. **The volume.** Run
   `npm run perf:seed -- --products 2000 --orders 6000 --member --back-office`
   with `DATABASE_URL` pointing at that database. `--member` gives `perf-member@perf.test` a
   customer's history and switches the wallet feature on. `--back-office` fills the operator lists
   that grow. See the seed's header for each slice.
3. **The server.** Build (`npm run build`), then start `dist/server.js` with:
   - `NODE_ENV=production`, `PERF_TARGET=dist` and `RATE_LIMIT_MAX=1000000`;
   - `LOG_LEVEL=warn`. With every request logged at `info` the logger is measured with the route:
     on 2026-10-14, on the same server and data, `GET /admin/service-clients/` answered at a p95 of
     84 ms with request logging on and 18 ms with `LOG_LEVEL=warn`, about four times over (#1246);
   - `DATABASE_URL` set to the perf database;
   - `REDIS_URL` set to a Redis database nothing else uses, flushed before a run of metered
     endpoints;
   - `MEDIA_STORAGE_MODE=in_process` and `MEDIA_LOCAL_ROOT` set to a scratch directory. Run the
     seed with the same two variables so it writes the image bytes the media reads serve.
   - **Blank every `S3_*` variable.** `dotenv` fills unset variables from `.env`, so a perf server
     started without them reads the development bucket.
4. **The batch.** Run
   `npm run perf:bench:all -- --base http://127.0.0.1:<port> --tier <n> --only-missing`,
   narrowing with `--area`. Each entry in `docs/endpoints/bench-manifest.json` resolves real ids
   first, acts as the perf admin or member when it says so, and may fix its path parameters (`params`),
   its query (`query`, with `{placeholders}` filled from the lookup) or its request count
   (`requests`, for a metered endpoint). A run whose sampled responses were mostly non-2xx is
   **not** written.
5. **The inventory.** `npm run gen:inventory`, then the coverage test above.

### What the first full run found

Against the volume above, 2026-09-22: 216 records. Every miss has its issue:

| endpoint                          | p95    | verdict | owner                                                         |
| --------------------------------- | ------ | ------- | ------------------------------------------------------------- |
| `GET /catalog/facets`             | 578 ms | fail    | #1138 **fixed**: one scan, cached — 3 ms (`3bed74b6`)         |
| `GET /seo/sitemap`                | 594 ms | fail    | #1139 **fixed**: one stored read, paged — 24 ms (`ece7fbf5`)  |
| `GET /me/saved-searches/{id}/run` | 253 ms | fail    | #1140 **fixed**: 66 ms (`7858cb2a`), a pass                   |
| `GET /catalog/brands/{slug}`      | 75 ms  | warn    | #1141 **fixed**: 46 ms (`7858cb2a`), a pass                   |
| `GET /catalog/products/{slug}`    | 51 ms  | warn    | #1141 **fixed**: 40 ms (`7858cb2a`), a pass                   |
| `GET /admin/reports/{key}`        | 109 ms | warn    | #1142 **decided**: the benched path is the cached read, 19 ms |
| `POST /cart/reserve`              | 52 ms  | warn    | #1145 **fixed**: 30–35 ms over three runs (`90be35f3`)        |

The same run found two defects that a green number would have hidden:

- **#1143.** The submissions export answered 202 × 20 while every export was failing. The 202 is
  undeclared, and the handler sends it for a failed job.
- **#1144.** Seeded content types carry `_` keys that `GET /content/{typeKey}` refuses.

### The paired comparison on GitHub

`.github/workflows/perf.yml` answers a narrower question than a record: **is this commit slower
than the base**, by default the newest `v*` tag it contains. It runs weekly and by hand
(`workflow_dispatch`, with the base and the number of rounds). It is never run on a pull request or
in the merge queue, and it is never a required check.

**What it does.**

1. It builds the base and the head side by side.
2. It seeds one performance database through the head: the volume above, plus `pg_stat_statements`.
3. It measures the endpoints in `scripts/perf/compare/endpoints.json`, a short list, on both
   builds. Only one server is up at a time, and the rounds alternate which build goes first.
4. `npm run perf:compare` (`scripts/perf/compare/verdict.ts`) turns the samples into a table in the
   job summary. The raw numbers go up as the `perf-compare` artifact.

The same command runs locally against two built checkouts and the database `DATABASE_URL` names.

**What it proves.** Within one round, both builds meet the same machine. The ratio head ÷ base of
that round mostly cancels the noise, and the spread of the ratios over the rounds is what the noise
left. A ratio whose whole spread lies above the threshold is a slowdown the noise cannot explain.
The query counts per request, base against head, are not touched by noise at all.

**What it does not prove.**

- **It writes no record.** A hosted runner's milliseconds are not the fixed box's, and a green run
  says nothing about an endpoint's tier target.
- **It covers only the listed endpoints.** A slowdown elsewhere passes unseen.
- **The base runs on the head's schema.** A migration that changes what the base's queries cost
  shows up in the ratio. A base that cannot read the head's schema is reported and not compared.
- **A new endpoint has no ratio.** The base answers it 404, so the table shows it as "new" with the
  head's own numbers.

**The verdict.**

- **Red:** an endpoint's p50 ratios lie wholly above the threshold (1.10 by default), once the
  most extreme round at each end is set aside. With six rounds, the second-smallest ratio must be
  above it. A single round in which the runner stalled for one build can reach 1.23 with nothing
  changed, or hide a real slowdown, so it never decides alone. p95 is shown and not judged,
  because on a shared machine its spread is several times wider.
- **Inconclusive:** the control, `GET /health`, moved too. The table shows it beside the median
  ratio over all endpoints. Neither is divided out, because dividing would hide a slowdown that
  touched everything.
- **Untrusted:** the head answered with errors, or the base was refused (401, 403), as a session
  that expired mid-run is. The endpoint was not measured, so the check itself is broken: the job
  fails, and the headline names the endpoint. The headline names every problem a run has, a red
  beside a base that cannot run included, and says nothing is slower only when there is none. The run also fails before measuring if an endpoint
  marked `nonEmpty` answers an empty list, so a seed that gives a read nothing cannot pass as fast.

**Reading a red one.**

1. Look at the query counts first: a count that grew is the cause more often than not.
2. If the counts are equal, the cost is in the process: the mapping, the serialising, a larger
   answer.
3. Compare the head's p50 with the base's on the same row, then `git log <base>..<head>` on the
   endpoint's service, repository and schema.
4. A red that is meant, such as a richer answer, is still a finding. Open an issue with the table,
   as #334 does, and confirm the endpoint still meets its target on a quiet machine before closing
   it.

**The threshold.** It comes from A/A runs, the head against itself, where any ratio away from 1 is
noise. The evidence, from hosted runners on 2026-12-25, four rounds of 5 s per endpoint. The figure
judged is each endpoint's second-smallest ratio, its spread without the extremes:

| run             | what it compares                                              | widest single-round p50 ratio | largest judged figure                          | at 1.10                                     |
| --------------- | ------------------------------------------------------------- | ----------------------------- | ---------------------------------------------- | ------------------------------------------- |
| A/A, twice      | the head against itself                                       | 0.92–1.06                     | 1.00                                           | green                                       |
| rc.3            | the head against `v1.0.0-rc.3`, whose server code is the same | 0.81–1.23                     | 1.04                                           | green                                       |
| rc.2, twice     | the head against `v1.0.0-rc.2`                                | —                             | product list 1.12 and 1.15; cart 1.09 and 1.14 | red on the product list (and the cart once) |
| slowdown, twice | a 15 ms sleep added to `GET /cart/`                           | —                             | cart 1.20 and 1.23                             | red on the cart                             |

An unchanged endpoint's judged figure stayed at or below 1.04, so 1.10 leaves room for the noise
seen and still catches a change of about a tenth. The two endpoints the rc.2 runs flag are the two
whose query counts grew since rc.2 (10 → 13 and 15 → 18), the cost #334 describes; the cart sits on
the line. A slowdown run's lowest round read 1.06 against 1.20–1.30 for the others, which is why the
extremes are set aside and the job runs six rounds by default. Raise the threshold with
`--threshold` if a runner turns out noisier. A red that the query counts do not explain is worth a
second run before an issue.

## Install, upgrade and rollback in CI (M74 T74.10)

|                               |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Budget**                    | `bundle_image` builds the pipeline's two images in under **35 minutes**; then `install_test`, `upgrade_test` and `rollback_test`, side by side, each finish in under **15** (#1299). While each of the three built its own images the budget was 12, then 25 (below).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **Enforced by**               | `RUNNER_SCRIPT_TIMEOUT` on `.bundle_test` (15m) and on `bundle_image` (35m): the runner stops the script there and the job fails. A timeout is not retried, so a second, faster run cannot hide an overrun. `workflow-rules.test.ts` pins the numbers.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| **Why the job's is longer**   | A job that reaches the job timeout skips `after_script`, and its stack would stay on the shared daemon. The script's limit comes first, and the clean-up keeps 3 minutes (`RUNNER_AFTER_SCRIPT_TIMEOUT`) inside the job's 20, or 40 for `bundle_image`. The runner's documentation requires the two to fit in the job's timeout; the runner is 19.3.0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| **What a stopped job leaves** | Its stack, where the job timeout was reached all the same: the API, the worker, Postgres and its volume, the network and both images. On 2026-10-05 four jobs were stopped at the job's 30 minutes (three builds at once on one daemon), nothing removed their stacks, and the next pipeline's database answered `No space left on device`. So `bundle_image`, the first job of every pipeline, takes down what is left: the containers, volumes and network of every Compose project named `qc-<job id>` or `qc-p<pipeline id>` whose newest container is over two hours old, and the `current` and `previous` tags of such a project by the time they were tagged. Nothing else on the daemon is named so and nothing else is touched; `bundle-sweep.test.ts` pins the rule. The build cache is the daemon's and is left to whoever runs the runner.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| **What a pipeline leaves**    | Nothing. `bundle_image_release` runs after the three jobs, whatever they answered, and untags the pipeline's two images. They were first kept for the next pipeline's sweep, six hours on: three pipelines in three hours left six images on a daemon that reported 49 GB of images, and the test jobs beside them answered `No space left on device` (7939, 2026-10-06). The sweep's bound is now two hours, for a pipeline that never reached its release. A bundle job retried after the release builds its own image, inside its 15 minutes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **Measured on this machine**  | With the images given: install 65 s, upgrade 33 s, rollback 37 s. Rollback with both images built in the job, the stand-in through a worktree as in CI: 128 s.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| **Measured on the runner**    | Pipeline 7781 (!292, 2026-09-30), with the 12-minute budget: `install_test` spent **7.5 minutes building the image**, three builds of one context at once on one daemon, then passed its first install's 27 checks and was stopped in the second. `upgrade_test` was stopped the same way. `rollback_test` passed in **416 s**. Both stopped jobs' clean-up died with `node: not found`: `after_script` runs in a new container, and now installs its own Node. Pipeline 7784 (`14bedf85`, the 25-minute budget): all three passed, **install 668 s, upgrade 484 s, rollback 376 s**, each clean-up running to the end. The slowest is 45% of the budget. Pipeline 7919 (!293, 2026-10-05), a slow evening on the runner: one image took **11 to 16 minutes** to build with nothing else running, `rollback_test` builds two, and it was stopped twice at 25 minutes before passing in 1526 s on the third run; the part that is not a build took under 5 minutes. That is what moved the builds to one job. Pipeline 7933 (!296, 2026-10-06), the first with the image built once: `bundle_image` **10.9 minutes** (the sweep, then both builds: 4.4 and 2.4 minutes), then `install_test` **6.5 minutes**, `upgrade_test` **3.3** and `rollback_test` **3.9**, each inside its 15, where the night before four jobs building their own had been stopped at 30. |
| **What grows it**             | The image builds, which are `bundle_image`'s alone. It builds the image under test, and, before the first release, the stand-in; a release tag's image is pulled instead. The invoice renderer's two downloads are a layer above the source in the `Dockerfile`, so a source change reuses them. A job given an image its daemon does not hold (a second runner, a retry hours later) builds it itself, inside its own 15 minutes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
