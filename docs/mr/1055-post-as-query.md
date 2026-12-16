# A write endpoint whose semantics are a query

Closes #1066

Eleven endpoints answer a POST with a computed answer and store nothing: an estimate, three previews, a simulation, a validation, a connection test, a public tracker, a guest lookup, and two stateless WebAuthn `options` mints. They are POSTs because the request carries a body — a cart shape, a candidate template, an email address that must not reach a query string or an access log — not because anything is written.

The round-trip rule says a write endpoint must assert its effect in the database. For these eleven the premise is false, and so is every value the matrix derives from it.

## What was wrong

`INVENTORY.md`'s `rt` cell is two-valued on a three-valued question. `☑` and `☐` are **both untrue** when there is no write to read back — and the third value already exists, because a `GET` renders `— rt`.

Measured against what the tests actually do, the tick and the fact disagree on **3 of the 11**:

|                                            | ticked ☑ | blank ☐ |
| ------------------------------------------ | -------- | ------- |
| **the test asserts nothing was persisted** | 7        | **2**   |
| **the test asserts nothing about it**      | **1**    | 1       |

- ☐ `POST /admin/notifications/channels/{id}/verify` — `it("S3 200 — verify sends nothing")`, delivery count zero.
- ☐ `POST /admin/content-types/{key}/sale-rules/preview` — `it("🔴 AC1 — a preview writes nothing, compared byte for byte")`.
- ☑ `POST /admin/upload-policies/{id}/simulate` — ticked by a scenario row whose behaviour cell is literally `—`.

The two rows carrying the strongest non-persistence proofs on the whole population are the two the matrix shows as unchecked. _A false coverage marker is worse than a missing one: an unticked row sends somebody to look, a wrongly ticked one sends them away._ Here it does both at once.

And the seven that agree, agree for the wrong reason. Six are ticked by a scenario row stating the endpoint **writes nothing** — _"no row anywhere changed"_, _"200 — writes nothing, queues nothing"_, _"a POST that writes nothing"_, _"nothing is written"_. `/round[- ]?trip/i` cannot tell **asserted the write landed** from **asserted nothing landed**; the two claims are written with the same words. That is #1037's weakness one layer up, in the artifact a human reads rather than a rule inside the suite.

## What this MR changes

- **`test/endpoint/_meta/post-as-query.ts`** — the eleven, in the house style of `cross-cutting.ts`, each reason naming what the endpoint answers with and where the no-row claim is proved.
- **`violatesRoundTrip` is keyed on the ENDPOINTS a file claims, not merely on their methods.** One extractor now serves all three rules: `claimedEndpoints()` returns `{ method, id }`, and `methodsIn` / `claimedSlugs` are derived from it rather than each running their own regex over the same titles.
- Five rules, so the registry cannot rot into an exemption list: a declaration may not outlive its endpoint, may not sit on a read, may not excuse a test nobody wrote, must carry a substantial reason — and the excuse must be doing the work, proved by one fixture read two ways.

## Why this is not cosmetic, even though no verdict changes today

Every one of the eleven passes the round-trip rule right now — because every one imports the Prisma client to build fixtures and `ROUND_TRIP_MARKERS` is a substring match. Passing by accident and passing by declaration look identical in a green run and are not the same thing: the first breaks the day the marker is tightened, and it breaks for eleven endpoints that were right all along.

Measured, not assumed. With the markers stripped from `test/endpoint/orders/lookup.test.ts` in memory, the file violates the rule **without** the declaration and is excused **with** it — see § _The measurement_ below.

## 🔴 What this registry deliberately does not claim

A registry is a claim, so it wants a both-directions check, and the obvious one — re-derive _"does this handler write a row?"_ statically and fail when an entry stops being true — has been measured and rejected twice. The route-side pass it would use scored **142 against a real 153** as a coverage proxy, and the version written for this census reported **83** endpoints with every row wrong, then 20 of which hand-checking falsified 8. It sees one hop; a write added in a service two calls down is invisible to it.

A tripwire that cannot fire on the realistic change, in a file whose whole subject is markers that pass for the wrong reason, would be the exact mistake the registry exists to record. So the rules are the ones that are exact, and the claim itself is human-verified: each handler was read and followed into its service. That is stated in the file rather than left for the next reader to discover by trusting it.

## What the sabotage found

Every rule was broken on purpose and watched go red, one at a time, restoring from the index between experiments.

| the break                                                                 | what fired                                                                                            |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| a declared id the inventory no longer has                                 | _outlives the endpoint it excuses_ — and _claimed by a test file_, correctly: nobody claims a dead id |
| a declaration on `GET /`                                                  | _is still a write_                                                                                    |
| `POST /admin/orders/{id}/reopen`, a real write no `describe` title claims | _is claimed by a test file_                                                                           |
| a reason cut to seventeen characters                                      | _says what the endpoint returns instead of writing_                                                   |
| the `POST /orders/lookup` entry deleted                                   | _excuses a declared endpoint — and ONLY because it is declared_                                       |

The fourth was run twice. The first attempt sliced the entry by searching for the next `",` and prettier had rewritten that entry's last segment to single quotes, so the slice ran past the end and deleted the **following** entry as well — two rules fired and the experiment proved less than it looked. Redone with the boundary taken from the next key line and an assertion that the slice covers exactly one key, it fires one rule alone.

## The measurement

The MR claims the eleven pass today by accident. Measured rather than asserted, on `test/endpoint/orders/lookup.test.ts` — one claimed endpoint, `POST /orders/lookup`, and seven occurrences of `prisma` plus two of `expectRowCount`:

| the file         | declared | verdict                                         |
| ---------------- | -------- | ----------------------------------------------- |
| as it is         | yes      | not a violation                                 |
| as it is         | **no**   | **not a violation** — the markers do the work   |
| markers stripped | yes      | not a violation — the declaration does the work |
| markers stripped | **no**   | **violation**                                   |

Row two is the accident. Row three is the point: with the substring gone, the declaration is the only thing standing between that file and a failure, and it holds.

One more thing the refactor had to not change. `methodsIn` used a looser regex than `claimedSlugs` — it did not require the title to close — so collapsing both onto `claimedEndpoints` could in principle have narrowed the population the round-trip rule considers, which would weaken the rule silently. Across all **235** endpoint test files the two regexes produce identical method sets, so the only behavioural change in this MR is the exemption itself.

## A row of my own census that was wrong

The eleventh member was reported to the coordinator as `POST /me/orders/lookup`. It is **`POST /orders/lookup`**. `order.routes.ts` exports two plugins — `myOrderRoutes` at `/me` and `orderLookupRoutes` at `/orders` — and the prefix resolver keyed by **file**, keeping the first prefix it saw. One file, two plugins, two prefixes, and the census filed the endpoint under the wrong one without complaining.

The hand-verification sharpened one other member: `POST /admin/tax/vat-id/validate` is not effect-free. `validateVatId` memoises confirmations in a **process-local `Map`** and calls out to the registry, which is why the route takes a `force` flag. No row — so it belongs — but "no effect at all" was too strong.

## Verification

| command                                                               | result                                           |
| --------------------------------------------------------------------- | ------------------------------------------------ |
| `npm run typecheck`                                                   | green, four tsconfigs                            |
| `npx vitest run test/endpoint/{admin,auth,health,order,orders,roles}` | 165 files · **4172 passed · 138 skipped** (4310) |
| `npx vitest run test/endpoint/_meta/`                                 | 21 files · **160 passed** (160)                  |

Measured on the tree rebased onto `b4dc6a87`. Five of the `_meta/` tests are this MR's new rules; the rest of that number moved with `main` while the branch was open, so it is not comparable to the figure in the last MR. No benchmark — `perf` is the coordinator's, run serially on a quiet machine after merge.

## Filed, not fixed

- **#1066** — the `rt` column. The fix wants `deriveCells` in `scripts/endpoint-inventory/lib.ts` to render `— rt` for a declared endpoint. `scripts/**` is forbidden in a QA worktree; escalated to the coordinator along with the question of where the registry finally lives, since three `_meta/` tests already import from `scripts/endpoint-inventory/`.
- **#1067** — `POST /admin/tax/vat-id/validate` and `POST /admin/upload-policies/{id}/simulate` assert nothing about persistence. Both files belong to other lanes, so they are filed for their owners rather than edited across a lane boundary. Both are marked 🔴 in the registry with the issue number, in the same spirit as a skipped scenario with a link.
