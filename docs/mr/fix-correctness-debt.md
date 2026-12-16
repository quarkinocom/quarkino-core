# Round 4, lane C — the four ready defects

Closes #562, #663, #664, #572.

Four issues, three of them found by this programme's own lanes the day before, which is the argument
for fixing them while the reasoning is still written down.

## The thread

Three of the four are **guards that could not fail**: a test double thinner than the real thing, a
budget that measures the machine, a link nothing executes. One defect in three costumes, and the
repository has been bitten by it four times in two rounds.

So every fix here carries the same obligation, and every one of them was met: **break the new guard
and watch it fail, naming the problem.** Where a break did NOT fail a guard, that is recorded below,
because it was the most useful thing this branch found.

---

## #562 — 106 placeholders the interpolator never substituted

`interpolate` substitutes `{name}`. Six catalogues were authored `{{name}}`, so the regex matched the
inner pair, substituted, and left the outer pair standing: the user read `{Kilogram}` where a value
belonged, on error messages specifically — the strings somebody reads when something has already gone
wrong.

**The count settled the direction rather than a preference:** 693 single-brace placeholders against
162 double, and the interpolator already implements the majority form. So the messages moved.
Widening the regex to accept both would have left two dialects standing and closed nothing.

Scope was wider than the issue recorded — six catalogues, not four. `invoicing` and `report` landed
after it was written.

**The guard is the deliverable, and its first version was wrong.** It stripped the valid form and
failed on any brace left standing. Sabotaging it with `${key}` did not fail it: `${key}` contains
`{key}`, so stripping leaves a bare `$`, while `interpolate` renders it `$<value>`. The comment
claimed `${name}` was rejected; it was not. It now enumerates every placeholder-LIKE construct and
requires each to be exactly `{name}` — whitelisting the one legal form cannot have the blind spot
that blacklisting the residue does.

It also caught four messages using `{ fieldKey }` to describe a JSON shape. Those are reworded to
quotes, so a brace in a message now always means a placeholder.

| break             | result                                        |
| ----------------- | --------------------------------------------- |
| `{{key}}`         | fails, names the construct                    |
| `${key}`          | fails (passed before the guard was rewritten) |
| `{ key }`         | fails, names the construct                    |
| `{key`            | fails, "unpaired brace"                       |
| emptied catalogue | fails, "en catalogue looks empty"             |

---

## #663 — three wall-clock budgets in the main suite

`history-capture.test.ts` took **5451 ms on a loaded CI runner and 105 ms locally on the same
commit** — a 52× environmental spread against a 3000 ms budget. The test's own comment gave the
argument away: _"a regression guard about the shape of the write, not a benchmark"_, and a wall-clock
threshold is exactly a benchmark.

**It was failing in both directions, and the second is the interesting one.** Reverting the capture
hook to a per-row `create` loop — 1000 statements instead of 2, precisely the regression the test
exists to catch — ran in **347 ms locally, comfortably inside the retired 3000 ms budget.**

> The old guard failed on CI when the code was right, and passed locally when the code was wrong.

Each of the three now asserts the invariant the clock stood in for:

- **500-row capture** — the SQL statements are COUNTED by running the capture against a
  query-logging client (two INSERTs, one per table), and the count is asserted EQUAL for 5 rows and
  for 500. "Batched" said as an invariant rather than as a duration. Counting real SQL rather than
  spying on `createMany` stays honest for a regression that loops `create` or drops to raw.
- **the 404 collector** — the write is held on a gate the test releases, so the assertion is the
  ORDER of events, not "the reply beat 500 ms". A handler that awaits the write blocks on that gate
  and fails on the test timeout. It also no longer sleeps a second to prove a negative.
- **the abuse-control lift** — asserts the snapshot was RELOADED and no longer carries the block,
  rather than that the runner got through two injects inside a 10-second TTL.

| break                                             | result                                                    |
| ------------------------------------------------- | --------------------------------------------------------- |
| capture rewritten as a per-row `create` loop      | fails: "expected 1000 to have a length of 2"              |
| `collectNotFound` made async and awaited          | AC5 test ends at the timeout, and nowhere else            |
| `invalidateBlockSnapshot()` dropped from the lift | fails: "the lift did not invalidate the cached block set" |

---

## #664 — a test double is an untested claim

`conventions.test.ts` diffs the queue double against the real queue module and fails naming what is
missing. That check caught two lanes in one round, and it is exactly why the queue double could not
drift while the Redis double could. This generalises it.

The incident: the fake Redis had no `scan`, so three cache-invalidation tests were green while the
bust they tested could not run at all. Every bust is wrapped in `catch {}` — a stale cache is bounded
by its TTL, so the swallow is correct — which makes `redis.scan is not a function` indistinguishable
from a successful invalidation.

**The meta-test found seven deficient doubles on its first run.** Six had no `scan` at all and were
passing; the seventh is a declared exception.

**And the silence reproduces today, on a file the incident never touched.** Removing `scan` from
`sale-rule-panels.test.ts`'s double leaves all **10 of its tests green**, while the sale-rules cache
busts by pattern scan — so the invalidation could not run and nothing noticed. (Two other cache
tests, `taxonomy-cache` and `content-page`, do catch it: they assert on the store's contents. That
difference is the whole argument for a check that does not depend on which assertions a file happens
to have.)

Four checks, all derived rather than written down:

1. the shared double implements every method the SOURCE calls on a Redis client, the required set
   scanned out of the cache layer;
2. no test file stands up a Redis double missing a method used inside a swallowing bust path;
3. every entry in the exception list still names a file that still mocks the connection, so an
   allow-list nobody prunes cannot become a standing pass;
4. the scan is non-vacuous and still derives `scan` itself.

| break                                    | result                                   |
| ---------------------------------------- | ---------------------------------------- |
| `scan` removed from the shared double    | fails: "redis-double.ts is missing scan" |
| `scan` removed from a hand-rolled double | fails: "<file> is missing scan"          |

---

## #572 — a `retain` link that is never executed

A model classified `erase: "retain"` is never queried by the erasure, so its `link` is never
executed and cannot be wrong in a way anything notices. Unverified by construction, not by oversight.

`LegalDocument` declared `{ by: "column", via: "orderId" }` — reads as "reached through the order",
actually builds `{ orderId: <the person's id> }`, matched nothing. The two neighbouring guards cannot
see this class: both reason about what gets WRITTEN, and a `retain` entry writes nothing.

The check has two halves and the second does the work. `orderId` is a real column, so existence
passes it. Whether the column reaches a PERSON is answered from the schema:

- the column has a foreign key → its target must be `User`. `LegalDocument.orderId` has
  `@relation(fields: [orderId])` onto `Order`, and fails exactly here;
- the column has none → its name must be person-shaped. This codebase stores `actorId` and
  `createdById` without a relation deliberately, so an audit row outlives the account it names.
  Requiring an FK would have rejected that entire surface — the first draft of this rule did, with
  19 false positives.

Writing the test first, as the brief asked, surfaced two more cases where the naive rule was wrong
rather than the map: an `email` link's `and` names an ACCOUNT beside the address
(`StockWaitlistEntry`), and the address column is not always called "email"
(`NotificationDelivery.recipient` holds an address, a phone number or a user id by channel).

Non-vacuity is asserted on the `retain` subset specifically, not just the total.

| break                                                          | result                                                 |
| -------------------------------------------------------------- | ------------------------------------------------------ |
| `LegalDocument` restored to `{ by: "column", via: "orderId" }` | fails: "its foreign key points at Order, not a person" |
| a `retain` link naming a column that does not exist            | fails, naming model, column, link kind and disposition |
| the parser made to find nothing                                | fails: "no column links were found at all"             |

---

## ⚠️ For the coordinator — shared test infrastructure this branch changes

I am the lane touching things the other three run. Specifically:

- **NEW** `test/helpers/redis-double.ts` — the one in-memory Redis double. New file, conflicts with
  nothing, but it is now the sanctioned way to stand one up.
- **NEW** `test/endpoint/_meta/test-doubles.test.ts` — deliberately a NEW file rather than an edit to
  `conventions.test.ts`, to stay out of M42's way while it adds helpers beside it.
- **MODIFIED** six integration tests moved onto the shared double: `menu-cache`, `menu-public`,
  `menu-seed`, `currency-registry`, `exchange-rate-refresh`, `m12-e2e`.
- **MODIFIED** three tests whose wall-clock assertions were replaced: `history-capture`,
  `not-found-collector`, `abuse-control`.
- **MODIFIED** `test/unit/personal-data.test.ts` and `test/unit/message-catalog.test.ts` — additive.

**The remaining ~47 hand-rolled Redis doubles are left where they are.** They satisfy the new check;
rewriting fifty test files while three lanes have them open would trade one closed defect for a week
of conflicts. Consolidating them is worth an issue, not this branch.

New arrivals will hit check 2 the first time they omit `scan`, which is the point.

## Gate

All six commands run unpiped with their exit codes read, plus the full suite. See the MR description
for the numbers.
