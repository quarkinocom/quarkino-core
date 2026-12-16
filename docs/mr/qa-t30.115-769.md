# T30.115 — Public content engagement: reacting to an entry

Closes #769.

Two endpoints, both on the public content router, neither of which any test in the suite reached
over HTTP before this branch:

- `POST /content/{typeKey}/{slug}/react`
- `GET /content/{typeKey}/filters`

## What is new, and what deliberately is not

The reaction **rules** already have a suite. `test/integration/entry-reactions.test.ts` calls
`reactToEntry`, `setEntryReaction` and `clearEntryReaction` directly and owns M44 T44.2's S1…S12 —
uniqueness, the concurrent recount, the cross-locale aggregation. The filter **registry** has one too:
`test/unit/filter-registry.test.ts` owns the boot guards, the composition semantics and the audience
boundary.

Neither makes an HTTP request. The route table, the credential gate, the status codes, the rate
limit, the cache directive and the serialised envelope were all unasserted. So this branch tests the
**layer**, and where a rule is already owned above it references that owner rather than restating it.
Two tests of one rule disagree the day the rule changes.

## Files

| File                                                                  |                                 |
| --------------------------------------------------------------------- | ------------------------------- |
| `test/endpoint/public/content-engagement.test.ts`                     | 24 tests, two `describe` blocks |
| `docs/endpoints/scenarios/content/POST_content_typeKey_slug_react.md` | 13 scenarios                    |
| `docs/endpoints/scenarios/content/GET_content_typeKey_filters.md`     | 11 scenarios                    |

No source file is touched. `docs/endpoints/INVENTORY.md` and the graph artefacts are generated and
are left to the coordinator; a local `gen:inventory` was run only to prove the front-matter parses and
was reverted. It fills both rows completely — `☑ scen · ☑ tests · ☑ green · ☑ rt` for the write,
`— rt` for the read.

## The acceptance criteria

| AC                                               | Where                    |                                                                                                                                            |
| ------------------------------------------------ | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 1 — reactions off is 404, not 403                | react `S3`               | and the body is compared **whole** against an unknown slug and against a type that was never configured — three ways to be off, one answer |
| 2 — a negative value writes nothing              | react `S4`               | keyed 400, `ugc_reactions` empty, counters `0/0`, and the refusal **counted** in `abuse_counters`                                          |
| 3 — anonymous is 401 whatever the body           | react `S5`               | four payloads including none, plus a garbage token; the gate precedes validation                                                           |
| 4 — replacement, and the aggregate agrees        | react `S7`, `S8`         | eight concurrent accounts; the assertion is the agreement, not the eight                                                                   |
| 5 — `mine` and the cache directive               | react `S13`              | both directions, plus #928 asserted as it behaves                                                                                          |
| 6 — the limit comes from the setting             | react `S9`               | set to 3, 429 on the fourth; raised to 9, four more accepted by a fresh account                                                            |
| 7 — only public filters, per name                | filters `S3`, `S4`, `S2` | see the caveat below — the audience third is not falsifiable from a route                                                                  |
| 8 — a forbidden surface is refused               | filters `S5`             | and is indistinguishable from an invented one once the echoed name is normalised away                                                      |
| 9 — a public filter appears with no route change | filters `S6`             | asserted by reading the route and controller sources and finding **no** filter key in either                                               |

## 🔴 AC 7 asks for something that cannot fail today, and this branch says so

AC 7 wants the public document checked "per admin-only filter by name, since a single spot-check
would pass while one leaked". **Every filter the registry declares is `public: true`.** That loop runs
over an empty set and passes however broken the endpoint is.

That is measured, not assumed. Removing the audience predicate outright —

```ts
// src/services/content/filters/registry.ts
return audience.admin ? true : filter.public;   →   return true;
```

— leaves the whole file **green**. It is in the sabotage table below beside the seven that turned
something red, because a negative result deliberately obtained is evidence and an omitted one is a
gap.

The mechanism is not unowned: `test/unit/filter-registry.test.ts` `S13` injects a stand-in
`internal_note` filter into a registry of its own and enumerates every non-public member. A route
cannot do that.

What this branch enumerates instead is the other two thirds of the same predicate — `filtersFor`
refuses by **surface** and by **content type** as well as by audience, and those two have twelve names
to run over. `S4` asserts all twelve catalogue filters are absent from the content list and from a
non-product type, and breaking `appliesToContentType` turns it red. `S3` pins the served set by
**members** rather than by count, so the first admin-only filter to leak fails there too.

## Sabotage log

Each patch was applied at an anchor asserted to appear exactly once, the named test was run, and the
file was restored with `git checkout -- <path>`.

| #   | Patch                                                                                  | Expected         | Result                         |
| --- | -------------------------------------------------------------------------------------- | ---------------- | ------------------------------ |
| 1   | `entry-reaction.service.ts` — the `!engagement.reactions` 404 never fires              | react `S3` red   | ✅ red                         |
| 2   | `entry-reaction.service.ts` — the negative-value guard never fires                     | react `S4` red   | ✅ red                         |
| 3   | `content.routes.ts` — the `onSend` directive becomes the constant `public, max-age=60` | react `S13` red  | ✅ red                         |
| 4   | `content.routes.ts` — `max: () => getReactionRatePerMinute()` becomes `max: 20`        | react `S9` red   | ✅ red                         |
| 5   | `filters/define.ts` — `appliesToContentType` always true                               | filters `S4` red | ✅ red                         |
| 6   | `filters/discovery.ts` — the `PUBLIC_SURFACES` check never fires                       | filters `S5` red | ✅ red                         |
| 7   | `ugc-reaction.repository.ts` — `lockEntry` removed from `setEntryReaction`             | react `S8` red   | ✅ red                         |
| 8   | `filters/registry.ts` — the audience predicate removed entirely                        | filters `S3` red | ⬜ **still green** — see above |

Sabotage 7 is worth a line of its own. `recountEntry`'s comment says the single-statement recount is
"necessary and NOT sufficient", and the two guards could have been the shape that has bitten this
programme twice — two independent mechanisms, either alone enough, so a serial test can only falsify
the conjunction. They are not: removing the lock alone turns `S8` red, so the test can falsify each
guard separately. Recorded because the _absence_ of that shape here is as worth knowing as its
presence was in the album grant and the M28 locale fallback.

## Defects filed

| Issue |                                                                                                                                                                            | Priority |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| #959  | a published entry slugged `filters` is unreachable at its canonical address — the static segment wins over `/:typeKey/:slug`, and nothing at write time reserves the name  | low      |
| #961  | `GET /content/{typeKey}/filters` declares a `404` it cannot emit — the handler never reads the content type — and echoes the caller's unchecked key as `resource`          | low      |
| #962  | a refused surface borrows `content.filter_wrong_surface`, whose message names the parameter as if it were a filter: _"surface" is not available on the admin_entries list_ | low      |

All three are asserted **as they behave** (`S9`, `S10`, `S5` of the filters block) rather than
skipped, with the inverting condition in a comment. Two touch a contract and one touches
`src/i18n/messages/*`, so none is fixed here.

#928 (the personalised content response is not varied by the cookie that personalises it) is
pre-existing and names this exact route in its own description. React `S13`'s last line inverts to
`toContain("cookie")` when it is fixed.

## Merge-order hazard

None of the scenarios on this branch goes red when one of the three new issues is fixed **except**:

- filters `S9` (#961) — if the route is made to 404 an unknown type, the `expect(200)` inverts.
- filters `S10` (#959) — if entry slugs are reserved, the fixture stops being creatable and the test
  must move to asserting the refusal at write time.
- react `S13` (#928) — the `Vary` line inverts to `toContain("cookie")`.

Each carries its inverting line in a comment beside the assertion.

## The limiter's budget is spent per file, so every test gets its own address

The limiter's store is **in memory** under `NODE_ENV=test` — `rateLimit.plugin.ts:82` only reaches
for Redis outside it — so its counters are not touched by `resetDatabase` and live as long as the
app, which `beforeAll` builds once for the whole file. Every tokenless read here counts against the
`public-unauthenticated` tier keyed by IP, and this file makes roughly eighty requests against a
ceiling of a hundred.

That is a pass with no headroom, and the way it fails is why this is a helper rather than a comment:
the next scenario added to the file spends the last of the budget and the 429 lands on a scenario
nobody touched, looking exactly like flake. Each test now gets its own `remoteAddress`, minted in
`beforeEach`.

Per **test**, not per request, deliberately: `S9` asserts that two accounts on the same address get
separate buckets, which needs the address held still inside a test.

## Checks

```
npm run typecheck                       four tsconfigs, clean
npx vitest run test/endpoint/public      2 files, 39 tests passed
npx vitest run test/endpoint/_meta/      21 files, 146 tests passed
```

No benchmark — `perf: pending` in both documents, per the lane rules.
