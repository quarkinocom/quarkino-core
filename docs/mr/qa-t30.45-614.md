# T30.45 — Customer tax profiles, VAT validation & commerce reports

Closes #614

Eight endpoints: the four generic report routes and the four customer tax-status routes. Scenario
documents under `docs/endpoints/scenarios/admin-reports/` and `docs/endpoints/scenarios/admin-tax/`,
tests in `test/endpoint/admin/reports.test.ts` and `test/endpoint/admin/customer-tax.test.ts`.

## What the audit found before anything was written

Both halves of this bundle are already touched from elsewhere in the suite, and two of the existing
tests claim more than they establish. Neither is re-tested here; what is added is the gap.

**`reports.test.ts` — "exports a CSV whose numbers match the JSON"** asserts the CSV row against a
string literal derived from its own fixture. It proves the CSV is right. It cannot notice the JSON
branch drifting, because it never reads the JSON branch. The comparison its title describes is now
made, computed from both responses.

**`tax-place-of-supply.test.ts` — "is closed to an admin without `orders:manage`"** uses an EDITOR,
who lacks `users:manage` as well. It passes without establishing the boundary it names — and the
boundary it names is not the one the code enforces (below).

Both are the same shape, and it is the one the lane contract keeps recording: **a test's title is
read far more often than its body, and a title that overclaims does so in the direction that reads
as thoroughness.**

## 🔴 Defect filed — #963, high

**Money refunded through a claim is invisible in the tax and sales reports.**

A refund issued through a claim — a return, or the statutory 14-day withdrawal — moves the money,
increments `Order.refundedCents`, and never reaches either report. A VAT return filed from
`tax.vat_by_period` **overstates the tax owed** by the tax on every claim refund in the period. The
CSV export carries the same wrong figure.

Reproduced end to end through the product's own path — a €100 order settled in June, a claim raised
against the €60 line and taken to `finalised`:

```
reached the gateway: [6000]
Order.refundedCents  : 6000
OrderEvent types     : ["delivered"]
June tax report (refresh=hard): {"refundedInRow":0,"refundedInTotals":0,"rows":1}
```

`refresh=hard` is in that line deliberately: this is not a caching problem, the aggregation itself
does not see it. Both aggregators gate the credit on `o.refundedMinor > 0 && o.refundAt`, and
`refundAt` is derived from an `OrderEvent` of type `refunded`. Exactly one thing writes that event —
`transition.service.ts`, which types the event after the destination **state** — so only the order
workflow's refund transition produces it. The claim path calls `refundOrderPayment` directly and
writes to the claim; there is no `orderEvent.create` anywhere under `src/services/order/claim/`.

It is #665 one layer out. #665 was `pre.refund_claim` reading `order.refundedCents` as its bound and
never writing it; that was fixed. The report's reader needs a second thing — the event — and the
claim path still does not write that one. The read and the missing write are again two halves of one
intention with only one half written.

Not fixed here: it is a money path, and rule 4 keeps that out of a QA merge request. The scenario is
`skip`ped with the issue linked, in `reports.test.ts`.

## 🔴 Reported — the customer tax surface's guard is not the one it documents

`customer-tax.routes.ts` opens with

> A buyer's tax status (M29 T29.8), behind `orders:manage` — a VAT id and an exemption certificate
> are personal data, and the people who need them are the ones who work the orders, not everyone who
> can edit a setting.

and the controller repeats it. Every guard in the file is `users.view`, `users.edit` or
`users.create`, which expand from `users:manage` — `{ resources: ["users", "roles"], actions: MANAGE }`.
`orders:manage` is `{ resources: ["orders"], readOnlyResources: ["order_workflow", "inventory"] }`
and never reaches `users`.

Both directions are wrong relative to the stated design:

- the order desk the comment describes is **refused** all four endpoints;
- a user administrator with no tax or order grant reads every customer's VAT id **in full** and can
  confirm it — and confirming it is the single action that zero-rates a cross-border B2B sale, since
  with no registry provider configured every id is `source: "format"` and `isConfirmedVatId` refuses
  every one of those.

And the masked read the service documents does not exist. `describeCustomerTaxProfile(profile,
{ reveal })` masks when `reveal` is false, and the service says the true branch is "granted to the
owner and to `orders:manage`". All five call sites in `src/` pass `true`. No caller passes `false`,
so the masked projection is unreachable and `maskVatId` reaches only the audit metadata — an
operator cannot be given a masked view of a customer's tax details today.

This is the third arrival this round at "the permission on the route is not the boundary", after
`notifications:manage` granting `process` (#925) and wallet adjustment gated on `users.*` (#942), and
it sits under #956. It differs from those in one respect that matters for testing: `users:manage`
and `orders:manage` are **separable**, so unlike a `users.create`-versus-`users.edit` swap this one
an actor-driven test can see. The tests assert it in both directions.

## The acceptance criteria

| AC                                                                      | Where                   | Result                                                                                                                                                |
| ----------------------------------------------------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 — confirmation enables the reverse charge, proved by a checkout       | `customer-tax.test.ts`  | ✅ a real order on either side, with a negative control                                                                                               |
| 2 — reports read snapshots, never live rules                            | `reports.test.ts`       | ⚙️ holds structurally — the report reads frozen columns and never queries `TaxRate`, so there is nothing to break; the scenario is a regression guard |
| 3 — the CSV is a file, sums to the JSON totals, labels as headers       | `reports.test.ts`       | ✅ and see the pagination note below                                                                                                                  |
| 4 — enqueue, wait briefly, return the file; hand back a job otherwise   | `reports.test.ts`       | ✅ both halves — the second had no scenario anywhere                                                                                                  |
| 5 — the export gates personal columns exactly as `/admin/exports/` does | `report-export.test.ts` | ✅ it does — and see below: on the only real report with a personal column, no actor exists for whom the gating changes anything                      |
| 6 — no customer PII, requires `orders:manage`                           | `reports.test.ts`       | ✅ for the reports; ❌ for the tax profiles, see above                                                                                                |

## 🔴 The pagination asymmetry, which AC3 cannot be checked without

`pageRows` slices **after** the maths. `rows` is one page of twenty, `meta` is the grand total over
the whole window, and the CSV is never paginated. So "the CSV's rows sum to the JSON branch's
totals" is true against `meta` and **false** against `rows` — and only above twenty groups can a
test tell the two apart. The existing coverage runs at one row, which is the one size at which this
cannot appear. The new scenario seeds twenty-five jurisdictions and asserts both halves: the CSV
sums to `meta`, and it does **not** sum to the page.

## 🔴 A claim this report nearly shipped, and the sabotage that disproved it

The draft of this document said a single line keeps the CSV a file:

```ts
// The 200 schema serialises the JSON envelope; a file must pass through
// untouched, so the serializer is overridden for this reply.
reply.serializer((payload: unknown) => payload as string);
```

That reads well and it is wrong. **Deleting the line changes nothing** — the CSV comes back
byte-identical and every assertion stays green. Fastify chooses its serializer by the response's
content-type, and `.header("content-type", "text/csv")` two lines below is what takes the reply out
of the 200 schema's reach. The override is belt-and-braces, and the comment credits it with work the
header is doing.

Sabotaging the header instead does redden the scenario, but on the content-type assertion, **before
the body is read** — so that experiment proves the header check and says nothing about the body.
There is no sabotage that mangles the body while the header stays right, because the header is the
mechanism.

So that scenario is marked ⚙️ rather than 🔴: a regression guard over a structural property, worth
having and not a proof of anything holding today. The distinction is the coordinator's from #613 and
this is its second instance — the difference being that here the wrong claim was about _which line_
rather than whether a sabotage existed at all.

## Sabotage log

Every 🔴 scenario was shown to fail, and the two that could not are marked ⚙️ and say why.

| Sabotage                                   | Reddened                                                                        |
| ------------------------------------------ | ------------------------------------------------------------------------------- |
| `isConfirmedVatId` → `return record.valid` | "a well-formed id is NOT a confirmed one"; the AC1 checkout                     |
| `pageRows` returns every row               | "above one page, the CSV agrees with meta and NOT with the page"                |
| `listReports` returns `allReports()`       | "is a projection of the actor's grants"; "the list and the run cannot disagree" |
| a column's `label` set to its `key`        | "the CSV's figures equal the JSON response's own"                               |
| the confirm route guarded by `orders.view` | both `orders:manage`/`users:manage` pair assertions                             |
| `reply.serializer(…)` deleted              | **nothing** — see above                                                         |
| `content-type` → `application/json`        | the scenario, on the header assertion only                                      |
| the handle's `cacheKey` comparison deleted | **nothing** — `prepareRun`'s permission check fires first                       |

Two of the scenarios had to be rewritten before they tested anything, and both had passed.

**The handle scenario used a made-up id**, which 404s for everybody — the neighbouring scenario
wearing a different name. It now takes a real handle from the only report that queues
(`people.cohort_retention`, heavy above 400 days), polls it as its owner for a 200 and then as a
stranger. Deleting the cache-key comparison the code credits still leaves it green: the refusal
comes earlier, from `prepareRun`'s permission check. The comparison covers a case no
capability-only difference between two actors can reach, and the scenario document says so.

**The list-and-run agreement scenario is the one worth naming.** Asserting "this key is absent" and
"that key is 403" tests one direction each, and a list that withheld everything satisfies the first
while a run endpoint that refused everything satisfies the second. Taking the list the actor
actually received and running every key in it is what makes the pair non-vacuous — and it reddened
under the projection sabotage, which the two single-direction scenarios also did, so it earns its
place by what it would catch rather than by what it caught here.

## 🔴 AC5 holds, and the question it does not ask

The export gate is correct and `report-export.test.ts` proves it thoroughly — refused when a
personal column is named without the right, refused without a reason, its own disclosure audit
entry. It proves it against a report **it registers for the purpose**, whose
`personalColumnPermission` is the three-segment `users.personal.export` that no wildcard grants. Its
own comment says it had to:

> the least-privileged system role granting `users:manage` also holds `personal_data:export`, so
> every "without the personal permission" assertion would be made by an operator who has it and
> would pass while asserting nothing.

`people.customer_value` is the only shipping report with a personal column. It declares
`permission: "users.report"` and `personalColumnPermission: "users.export"` — both actions on the
`users` resource, and `users:manage` is the only capability reaching it, with `MANAGE`, every
action. **No role holds one without the other.** An actor either cannot run the report, or runs it
and sees the email.

Measured: an admin minted with exactly `users:manage` lists the report as runnable and gets `Email`
in the CSV header. So the mechanism is real, well tested, and never fires on anything that ships.

Recorded on #956 as an instance with a consequence, not filed separately. The scenario in my file
asserts the behaviour with a message written to speak the day the premise changes, which is the
cheapest form of the structural check that issue is weighing.

## Contract gap

`GET /admin/reports/{key}` answers **400** for a filter the report does not declare — `report.schemas.ts`
says so explicitly, "a 400 naming it, never a silently ignored word", and the service does exactly
that. The route's `response` map declares 200, 202, 401, 403 and 404. The behaviour is right and the
published contract does not mention it. Same shape as #914 on the shipping surface.

## Two scenarios that existed nowhere, and the reason they were easy to miss

**AC4's second half.** The criterion has two: a small window enqueues, waits briefly and returns the
file, and a window the report declares heavy is handed back as a job to poll. Everything in the
suite covers the first, because every report in it answers inline. `people.cohort_retention`
(`heavyAboveDays: 400`) is the only definition that queues at all, so it is the only subject the
second half has, and nothing had used it. `?format=csv` over a three-year window returns **202 with
the job**, `application/json`, and that job id polls through `/admin/exports/jobs/{id}` — which also
tests the milestone's claim that a report export is an export, by taking the id one surface gives
and handing it to the other.

**The cache hazard every test author on this endpoint will meet.** A closed period is cached for
twenty-four hours, and `CLOSED_PERIOD_TTL`'s own comment says it is "a housekeeping bound on entries
nobody will ask for again, **not a freshness control**" — correctness rests entirely on the
invalidation hooks, which hang off the order repository. A fixture written with
`prisma.order.create` bumps no epoch, and `resetDatabase()` truncates tables without touching Redis,
so a run can answer from a **previous run's** cache. I hit it while probing: two seeded orders and a
report insisting on zero rows, which reads exactly like a broken fixture.

That is why every seeded scenario in the file carries `refresh=hard`, and the scenario pins the
behaviour so the next author reads it rather than rediscovering it.

## Skipped

| Scenario                              | Why                         |
| ------------------------------------- | --------------------------- |
| a claim refund reaches the tax report | #963 — a money path; rule 4 |

## 🔴 Two things about running the check itself, both of which cost time

**A worktree's Redis container can exit while nobody is looking, and the symptom names neither
Redis nor a container.** `qc-wt3-redis` had been "Exited (0) 27 hours ago" after the pause. Every
test in the worktree then failed as:

```
Error: Hook timed out in 60000ms.
 ❯ test/endpoint/admin/customer-tax.test.ts:80:1
    80| beforeEach(async () => {
    81|   await resetDatabase();
```

Sixty seconds, low CPU, pointing at `resetDatabase()`. I spent about twenty minutes on my own
fixture first. What settled it was running an **untouched file from the same directory** as a
control: `admin-settings.test.ts` hung identically, which proved the problem was not mine. `docker
ps` then showed 6392, 6394 and 6395 up and 6393 closed. After `docker start`, the same file ran in
12 seconds.

The diagnostic is worth more than the fix: run a file you did not write before debugging the one you
did. A worktree's isolation is not only its `.env` — it is also a container, and a dead one denies
service in a way that reads as slow test code.

**🔴 And two vitest runs in ONE worktree corrupt each other.** This is not lane contention and not
machine load — it is self-inflicted, and I did it three times before seeing it.

The sharded suite clones the worktree's test database into `<db>_w1..w<TEST_WORKERS>`. Those names
are per **worker**, not per **run**. So a second `vitest` started in the same worktree while the
first is going gets the same three databases and truncates the first run's tables underneath it. The
symptom is a scatter of bare `PrismaClientKnownRequestError`s across files that have nothing to do
with each other or with the branch.

Measured, on the same directory and the same commit:

| What was running                                                       | `test/endpoint/admin`  |
| ---------------------------------------------------------------------- | ---------------------- |
| the area suite, plus a single-test run I started to check one scenario | 16 failed, in 2 files  |
| the area suite alone                                                   | **0 failed**           |
| two area suites, overlapping                                           | 37 failed, in 11 files |
| the area suite, plus a `test/endpoint/_meta` run                       | 60 failed, in 14 files |
| the area suite alone                                                   | **0 failed**           |

`_meta` is a different directory and it still collides, which is the clearest statement of the
mechanism: the collision is over the worker DATABASES, not over the files.

Every failure was in somebody else's file. Mine passed in all four runs, which is what makes this
dangerous: the numbers look like a lane broke the suite, and the lane's own scenarios look fine.

Two rules come out of it. **Never start a second run to check one test while a suite is going** —
wait, or the answer you get is about a database another process is truncating. And **before
believing a red area run, run the failing file alone**: it separates "my change broke this" from
"my own second process broke this" in about twenty seconds.

The same control answers a different question, which is how this session found its environment
problem: a worktree's Redis container had exited, and running an untouched file proved the fault was
not in the code I had written.

## Checks

```
npm run typecheck                    4 tsconfigs · clean
npx vitest run test/endpoint/admin   254 files · 957 tests · 956 passed · 1 skipped · 0 failed
npx vitest run test/endpoint/_meta    43 files · 146 tests · 146 passed · 0 skipped · 0 failed
```

Each run's numbers are read from its JSON rather than from the summary line, because the default
reporter names only failing files — so a file that never matched the glob produces a green summary
indistinguishable from a correct one:

```
endpoint/admin/customer-tax.test.ts -> passed, 36 scenarios
endpoint/admin/reports.test.ts      -> passed, 29 scenarios
```

65 scenarios across the two files; 64 green and the one skipped is #963.

The area run is the isolated one, with nothing else of mine running. Both green area runs in the
table above are this same command on this same commit.
