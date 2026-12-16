# M44 — Content Engagement & Statistics

Branch `milestone-m44-bf1703`. Six groups, seventeen sub-tasks, one merge request.

Views counted honestly and privately; reactions and saves generalised to any entry; pins with a
lifetime; hierarchies with integrity; and a filter registry a content type extends by declaration.

## Commits

| hash       | what                                                             |
| ---------- | ---------------------------------------------------------------- |
| `6ed56f4b` | T44.1 — count reads without writing on the read path             |
| `8dbe39c4` | T44.2 — reactions reach any entry, gated per content type        |
| `0c2952c0` | T44.3 — one typed relation edge, `SavedArticle` folded into it   |
| `3c9af869` | T44.4 — editorial pins with an actor, an order and an expiry     |
| `14120719` | T44.5 — entry hierarchies with integrity and a materialised path |
| _(this)_   | T44.6 — the composable filter registry                           |

Rebased onto `61133d8e` (post-#571) with no conflicts. Drift probe against a database built from the
migrations alone: **empty migration**.

## Pinned counts changed

| what                         | old | new    | why                                                                                 |
| ---------------------------- | --- | ------ | ----------------------------------------------------------------------------------- |
| endpoint count               | 588 | 594    | react, entry filters, pin ×2, parent, admin filters. Independent of M42/M48's.      |
| bundle count                 | 90  | 92     | T30.115, T30.116                                                                    |
| TRUNCATE list (`db.ts`)      | 127 | 130    | +4 M44 tables, −`saved_articles`                                                    |
| `POLYMORPHIC_COPY_BEHAVIOUR` | 2   | 3      | `UserRelation`. Pinned by NAME, not count.                                          |
| Prisma models                | —   | +4, −1 | `EntryVisit`, `EntryVisitDaily`, `VisitorSalt`, `UserRelation`; `SavedArticle` gone |

Notification registry (84) **unchanged** — M44 raises no event. System-role counts **unchanged** —
M44 adds no capability and no permission (pinning reuses `content.*.publish`), so my delta and
M42's developer 27→28 / super_admin 25→26 are independent.

## Bundle map — the prune list

**Added:** `T30.115` (public: react + filter discovery, L1), `T30.116` (admin: pin ×2, parent,
filter discovery, L5). Both added to the pinned under-floor list in
`test/endpoint/_meta/bundle-map.test.ts`, **at the top** because that sort is lexicographic.
Exclusions added to `T30.10` and `T30.31` so the new endpoints are not swept into bundles whose
scenario class they do not share.

**`RESERVED_BY_ANOTHER_LANE` — DELETE AT MERGE:** `110`–`114` (M42), `120`–`124` (M48).

**`SKIPPED_BY_BLOCK_ALLOCATION` — permanent:** `103`, `104` (M47's round-2 tail; M48 is adding these
too, expect a duplicate), `105`–`109` (never allocated — the round began at 110), `117`–`119`
(M44's unused tail; I needed two of five).

## Registries and shared files

| file                                               | entry                                                                                                                                                                            |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prisma/schema.prisma`                             | 4 models in an M44 block; `Entry` +`viewCount` +`likeCount` +`dislikeCount` +4 pin cols +`parentId`/`path`/`depth` +5 indexes; `UgcReaction` generalised; `SavedArticle` removed |
| `authz/scoped-tables.ts`                           | `EntryVisit`/`EntryVisitDaily` via `Entry`; `VisitorSalt`, `UserRelation` global; `SavedArticle` gone                                                                            |
| `privacy/personal-data.ts`                         | `EntryVisit` personal/delete; `EntryVisitDaily`, `VisitorSalt` none; `UserRelation` replaces `SavedArticle`                                                                      |
| `privacy/export-sections.ts` + `export-records.ts` | `UserRelation` → `savedArticles` (section name kept); `EntryVisit` → new `contentRead` section                                                                                   |
| `retention/policy.ts` + `registry.ts`              | `EntryVisit` purgeable 90d + purge job; `VisitorSalt` count-bounded; `EntryVisitDaily`, `UserRelation` retained                                                                  |
| `content/duplicate/model-copy.ts`                  | see below                                                                                                                                                                        |
| `history/registry.ts`                              | `Entry` tracks the 4 pin columns, `values`                                                                                                                                       |
| `security/sensitive-actions.ts`                    | `engagement.reaction`, 50/60min, not fail-closed                                                                                                                                 |
| `settings/setting-overrides.ts`                    | 4 M44 keys instance-only (3 are privacy controls over ONE instance-wide salt)                                                                                                    |
| `i18n/messages/{en,fa}/{content,config}.ts`        | 27 keys, both locales                                                                                                                                                            |
| `test/helpers/db.ts`                               | `+entry_visits +entry_visit_daily +visitor_salts +user_relations −saved_articles`                                                                                                |
| `_meta/organization-scope-reads.test.ts`           | 11 declarations (hierarchy reads, the pin sweep, the favourites list, the relation target check)                                                                                 |
| `_meta/history-writes.test.ts`                     | `entry-pin.service.ts` CAPTURING; `entry-hierarchy.service.ts` EXEMPT                                                                                                            |
| `_meta/list-pagination-contract.test.ts`           | `filterDiscoverySchema` EXEMPT (metadata, not a list view)                                                                                                                       |

**Two golden masters regenerated, deliberately** — both diffs are exclusively the added
`engagement` block: `test/fixtures/one-of-one-golden-master.json` (`UPDATE_GOLDEN_MASTER=1`) and
`test/fixtures/page-payload-pre-m46.json`. The latter had no regeneration switch; I added
`UPDATE_PRE_M46_FIXTURE=1` on the former's precedent, so accepting a diff stays a reviewable act
rather than a hand-edited JSON file. `page-payload.contract.test.ts.snap` updated for the same
field.

## Model-copy declarations, and why

| model             | copy     | reason                                                                                                                                                                                                               |
| ----------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EntryVisit`      | **skip** | reads of the ORIGINAL. A copy inheriting them claims an audience it has never had; a duplicate starts at nobody.                                                                                                     |
| `EntryVisitDaily` | **skip** | the folded form of the same reads. Declared separately, because it is the row a REPORT reads — inheriting it shows up as a number.                                                                                   |
| `UgcReaction`     | **skip** | somebody's rating of the original. Cloning fabricates an opinion about a piece nobody has seen.                                                                                                                      |
| `UserRelation`    | **skip** | somebody's reading list. In the POLYMORPHIC block: its target is `(targetType, targetId)`, invisible to the schema scan.                                                                                             |
| hierarchy columns | inherit  | columns on `Entry`, not a model, so no declaration — correctly: a copy belongs where its source belonged. The path trigger only fires on an empty `path`, so a copy lands beside its source rather than at the root. |

## Guards verified by breaking the code

Each was run against broken code, watched fail with a message naming the problem, and restored.

| break                                              | what failed                                              |
| -------------------------------------------------- | -------------------------------------------------------- |
| `windowStartFor` stops bucketing                   | S2 — the same visitor counted twice inside the window    |
| the daily fold increments instead of setting       | S7/S8, S11 — a re-run doubled the day                    |
| the dedupe key keeps the raw address               | S1 — the leak test found `203.0.113.7` on the row        |
| `resolveEngagement` resolves per row               | the N+1 budget — 24 statements where 1 was expected      |
| a write added to `getPublishedEntry`               | the read-path budget — proving "no write" is not vacuous |
| no row lock before the ENTRY recount               | S4 counted 6 of 12; S5 settled at 6 instead of 4         |
| no row lock before the POST recount                | all three BUG-UGC-01 cases                               |
| `writeAcrossGroup` writes one locale               | S2 — a pin reached one row of three                      |
| `pinnedFirst` forced on regardless of config       | S10 — a non-pinning type's order moved                   |
| `on_sale` declaring `entries_compare_at_cents_idx` | **the plan test refused it — the declaration was wrong** |

The plan test could not be sabotaged by dropping an index (worker databases are recreated from the
template each run), so both plan suites carry a case asserting the harness distinguishes an index
scan from a sequential one — otherwise they could pass for a reason unrelated to the index named.

**Two real defects found and fixed:**

- **BUG-UGC-01 (#661, closed by this MR)** — M24's post-reaction recount is a `groupBy` then an
  `update`. Under READ COMMITTED each concurrent transaction groups over the snapshot its own
  statement began with, so twelve concurrent likes settled the cached count at **six** while
  `ugc_reactions` correctly held twelve. Both halves are needed and neither is sufficient: one
  statement removes the lost WRITE, and a row lock taken before the write removes the stale READ.
  Both paths take it. Guarded by `test/integration/ugc-reaction-concurrency.test.ts`, which fails
  against the unlocked code.
- **`substring(path FROM $n)` with a text-bound parameter.** Postgres reads that form as the SQL
  **regex** form rather than the positional one, so `substring(path from '80')` extracted the
  literal `80` out of whatever digits a cuid happened to contain — producing a materialised path
  like `/hub/section/80` with no error, no constraint violation and nothing to notice. Now
  `substring(path, $n::int)`, the unambiguous positional form with an explicit cast. Worth knowing
  before touching that query again.

## Cross-tenant aggregation

Every group aggregate (`groupViewTotals`, `groupReactionTotals`, `groupRelationTotals`) groups by
`(translation_group_id, organization_id)`, not by the group alone, and the caller keys on the pair.
A translation group is one piece and its locales share an organisation, so it is a no-op today —
and it is the guarantee that "across locales" can never quietly become "across tenants". That is
the load-bearing argument. A second, weaker one: none of these figures reaches an operator surface,
because `engagement` is on `PublicEntry` and never on `EntryDTO`, and the public storefront serves
every organisation's published content by design. The storefront's design could change; the
`GROUP BY` cannot change silently.

**What the leakage matrix does and does not prove here.** It passes 27/27 and **none of M44's
models needs a factory** — `scopingColumns()` yields only models with `via === null`, and
`EntryVisit`, `EntryVisitDaily` and `UgcReaction` inherit their organisation through a parent while
`UserRelation` is `global_`. That is correct, and it means the matrix proves _nothing_ about
`EntryVisit`: there is no column to narrow by. What protects those reads is
`organization-scope-reads.test.ts` and the `GROUP BY` above — not the matrix. 27/27 is not coverage
of this milestone's models and should not be read as any.

## Acceptance criteria

**Met, with tests:** T44.1a AC1–7, T44.1b AC1–5, T44.1c AC1–4, T44.1d AC1–5, T44.2a AC1–5, T44.2b
AC1–3/5/6, T44.3a AC1–6, T44.3b AC1–4, T44.4a AC1–6, T44.4b AC1–5, T44.5a AC1–6, T44.5b AC1–5,
T44.5c AC1–9, T44.6a AC1–5, T44.6b AC1–5, T44.6c AC1–5, T44.6d AC1–5.

**Not applicable, with the reason:**

- **T44.2b AC4** ("anonymous reactions carry the same abuse controls") — D44.4 removed the anonymous
  path. AC3 (an unauthenticated reaction is refused) is the live half and is met.
- **T44.2b's named `ugc-antiabuse.service.ts`** — it is the proof-of-work gate, which exists to
  bound an ANONYMOUS surface that D44.4 removed; proof of work in front of an authenticated action
  is friction that buys nothing. M44 reuses **M47's** abuse control instead, which landed after this
  breakdown was written: `engagement.reaction` is a declared sensitive action and refusals feed the
  counter every other public surface feeds. **Ratified as D44.5.** It also satisfies
  **IDEA-44.10** — one general abuse-control module rather than a per-surface one — which can be
  closed with this merge rather than carried. Met in intent, not in letter, and flagged because
  "reuse the existing service" was an explicit AC and I reused a different one.

**Deliberately not done:**

- **No new favourite endpoint.** T44.3a's criteria are model-level; `/me/saved-articles` is the
  existing surface and keeps its shape; a second way to favourite the same thing is the duplication
  the task removes. `follow` and `watch` are in the vocabulary with no endpoint — no task asked.
- **No per-endpoint QA files.** The six endpoints are claimed by T30.115/116 with scenarios written;
  the bundles are M30's work.

## Gate

```
npm run typecheck && npm run lint && npm run format:check   ✅
npm run gen:inventory:check && npm run gen:bundles:check    ✅  594 endpoints, 92 bundles
TEST_WORKERS=5 npx vitest run                               EXIT=0
```

`format:check` names `tools/project-mcp/knowledge/99-notes.md`, which is never committed.
