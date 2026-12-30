---
id: GET /admin/retention/
auth: admin
feature: "—"
test: test/endpoint/admin/retention-report.test.ts
dependsOn:
  - POST /admin/auth/login
settings:
  - notifications_inbox_retention_days
  - upload_grant_retention_days
  - security_log_retention_days
i18n: n/a
notes: "The report is about the DASHES. A purgeable table nobody purges has to be visible as a decision nobody made."
perf:
  notBenchable: "one query per purgeable model plus one setting resolution each — a bench would measure the model count, which is a schema fact"
---

# GET /admin/retention/ — what is purgeable, what purges it, and what the last run took

It is the instance's: an operator acting for one organisation is 403 `organization.instance_only` (#222), covered by
`test/endpoint/_meta/instance-writes.test.ts`.

The instance deletes production data on a schedule. This is the endpoint that makes that answerable
afterwards, and its author's framing is worth keeping: it exists **as much for the dashes as for the
counts**. Every table the policy classified purgeable appears, whether or not anything actually purges
it, so "nobody has decided about this one" is a visible state rather than an absence.

## The endpoint takes no input at all

No path parameter, no query, no body. That removes four scenario classes outright, and it also removes
the usual way to write two different happy paths. The two here are two different **states** of the
instance: one that has never run a sweep, and one that has. They exercise different branches —
`lastRun: null` against a resolved audit row — and the first is the state a fresh deployment is in.

## 🔴 Nearly every criterion on this bundle is already asserted, one layer down

`test/integration/retention-registry.test.ts` is 700 lines and covers the registry comprehensively: the
boot guard refusing a job on a retained table, the window coming from the policy rather than a literal,
the clamp to the floor, the last run read from the audit trail, the null job for an unclaimed model, and
the report never naming a retained table. It is a better test of those rules than an endpoint test can
be, because it can call the guard with jobs that do not exist.

So this document does not re-assert them through HTTP. Two tests of one rule disagree the day the rule
changes, and the loser is whichever one nobody remembered to update. What is written here is what the
service tests **cannot** see:

- that the route is gated at all, and gated on the same capability its sibling is;
- that the response schema does not drop a field the service computed, and does not carry one it did
  not;
- that the numbers an operator reads through HTTP are the numbers the service produced.

## 🔴 The null-job branch is unreachable, and that is the honest thing to write down

AC1 asks that a purgeable table with no registered job appears with a null job. The branch exists in
`retentionReport()` and it cannot be reached: **#735 registered a job for every age-purgeable model**,
and `retention-policy.test.ts` now checks that direction too, so a model added without a job fails the
unit suite before it can reach this report.

Asserting the null case would mean inventing a policy entry, which is changing product behaviour to
satisfy a test. Instead S6 asserts the **stronger** claim in its place — that the unclaimed list is
empty — with a failure message saying what to do if it ever is not. The `retention-dry-run` document
beside this one reaches the same conclusion about the same branch, and this is the precedent it set.

## It says what it cannot see (#1045)

Its sibling carried `notCovered` — the export-file sweep, the count-bounded tables, the cascades — and
this endpoint carried nothing, while being the one an operator reads to answer "is the instance deleting
what it said it would". A complete-looking table of every purgeable model with a last-run count beside
each read as the whole of the delete surface, and it is not.

It carries the list now, resolved in the caller's language. The first two entries are the dry-run's
word for word. **The third is not**, because the two reports count different things: the dry-run shows
what a cascade into a purged table will take as `cascaded`, and this report's `deleted` is what a job's
own delete removed — so every cascade is outside its count, including one into a table with a purge of
its own. `retention.gap.cascaded_rows` says that; reusing the dry-run's entry would have told the
operator to look for a column this report does not have.

## Scenarios

| #   | Given / When                                                                                                  | Then                                                                                                                                                                                                                                                       | Class              |
| --- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | an operator with `settings:manage`, on an instance that has never run a sweep                                 | 200; every age-purgeable model is present, each with its job key and its window, and `lastRun` is null on all of them                                                                                                                                      | happy              |
| S2  | the same operator after a purge job has run                                                                   | 200; that model's `lastRun` carries the run's instant and its deleted count, and every other row still reads null                                                                                                                                          | happy              |
| S3  | `notifications_inbox_retention_days` set to 1, below the policy's floor of 14                                 | 200; the reported window is **14**, because the number is read through `clampWindowDays` and not off the setting                                                                                                                                           | boundary           |
| S4  | `upload_grant_retention_days` set to 400, above the default of 90                                             | 200; the reported window is 400 — the clamp is a floor and not a cap, and an operator keeping data longer is their decision                                                                                                                                | boundary           |
| S5  | audit rows for purges whose `deleted` is missing, a string, or negative — and one real run that found nothing | 200; the first three report `deleted: null` with their `at` intact; the real run reports `0` (#1046)                                                                                                                                                       | edge               |
| S6  | any operator, on any instance                                                                                 | 200; no row has a null job, and the failure message names the file to register one in                                                                                                                                                                      | security           |
| S7  | any operator                                                                                                  | 200; no model the policy classifies RETAINED appears anywhere in the response                                                                                                                                                                              | security           |
| S8  | a guest, then a garbage bearer token, then a signed-in customer, then an operator without `settings:manage`   | 401, 401, 403, 403 — and the 401 lands in `onRequest`, ahead of anything else                                                                                                                                                                              | unauth · forbidden |
| S9  | any operator, then the same operator in Persian                                                               | 200; the response carries `rows` and `notCovered` — the dry-run's first two gaps word for word, and `retention.gap.cascaded_rows` — each row exactly `model`, `job`, `windowDays`, `lastRun`; in Persian the gap titles differ and the rows do not (#1045) | contract · locale  |
| S10 | an operator, with a purgeable row sitting past its window                                                     | 200; the row is still there afterwards and no `retention.purge` audit row was written — the report is about a delete, not a delete                                                                                                                         | round-trip         |
| S11 | an operator calling it past the deployment ceiling                                                            | 429 in the standard envelope                                                                                                                                                                                                                               | ratelimit          |
| S12 | any operator                                                                                                  | 200; the serialised bytes carry no address, no user agent and no recipient — only model names, job keys, counts and dates                                                                                                                                  | pii                |
| S13 | any operator                                                                                                  | 200; `settingKey` is `notifications_inbox_retention_days` for `UserNotification` and null for `OtpToken`, whose week is fixed in code                                                                                                                      | happy              |

**Not applicable.** `validation` — there is no body and no query, so there is nothing to reject; the
route declares no request schema at all. `notfound` — it takes no identifier. `conflict` and
`ownership` — it is a read, and an instance-wide one: there is no second actor whose data an operator
could reach. `feature-gate` — it is not behind a flag; what gates it is the capability.

**`locale`.** The rows are model names, job keys, integers and timestamps, with no prose to translate;
`notCovered` is prose, and since #1045 the route negotiates the locale itself and sets
`content-language` — the header alone proves little, because the locale plugin sets one on the way out
for every response. What S9 asserts is the BODY: the gap titles differ in Persian, and the rows are
identical.

**`list`, partially.** `rows` is a top-level array and is deliberately not paginated: its length is the
number of age-purgeable models in the schema, a closed set of about twenty-five that changes when
somebody writes a migration. Paginating a report whose whole point is that nothing is missing from it
would let a caller read page one and conclude. There is no filter and no sort to exercise, and the
empty set is not reachable — a schema with no purgeable model at all would fail the policy unit test.
S1 and S6 carry what remains of the class.

## What the sharp ones are sharp about

**S3 is the one that would be easy to write wrongly.** The obvious assertion is that the reported
window equals the setting, which passes whether or not the clamp exists. What makes the floor visible
is setting the value _below_ it and asserting the floor comes back — and `UserNotification` is chosen
over `LoginAttempt` for exactly that reason: `LoginAttempt`'s floor is 1, so almost any wrong
implementation still returns something plausible. A floor of 14 against a setting of 1 has one right
answer and no near misses.

**S5 keeps unknown apart from nothing (#1046).** `retentionReport()` used to map the audit metadata
through `metadata?.deleted ?? 0`, so a run whose count did not survive was reported as a run that took
nothing — the zero-versus-null conflation the sibling endpoint's AC9 exists to prevent, one column
over. `deleted` is `["integer", "null"]` now and anything but a non-negative integer reads as null. The
real run that found nothing is the positive control: without it, a report that answered null for
everything would pass.

**S9's row-key half is held by the response schema, not by the service.** Adding an undeclared field
to the row the service builds leaves S9 green: Fastify emits only what the schema declares, so the
field never reaches the response. Declaring it in the schema **as well** turns S9 red. So the two
layers are a pair, the outer one is the guard, and the day somebody widens the schema to admit a field
the service does not set yet, nothing between them objects.

**S10 asserts the specific audit rows, not a global count.** A global `auditLog.count()` would be
satisfied by a report that wrote nothing _and_ by one that wrote something other than a purge, and it
would break the day an unrelated read starts auditing itself. The claim is that no purge happened, so
the assertion is over `action: retention.purge`.
