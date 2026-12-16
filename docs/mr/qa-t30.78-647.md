# T30.78 — The retention report and the purge dry-run

Closes #647.

Two endpoints, under the bundle floor of five and deliberately so. Both are reports rather than list
views and the pair is one subject: a scheduled delete loop over production data, answerable before it
runs and after it ran. The first exists as much for the **dashes** as for the counts — a purgeable table
with no job has to be visible as a decision nobody made. The second exists to show that its counts come
from the same predicate the delete uses.

## 🔴 What the audit found first: almost everything was already tested, one layer down

`test/integration/retention-registry.test.ts` is 700 lines and asserts nine of this bundle's ten
acceptance criteria at the service layer — the boot guard refusing a job on a retained table, the window
read from the policy and clamped to its floor, the last run read from the audit trail, the null job for
an unclaimed model, the per-job equality with a fixture sitting exactly on the cutoff, the bounded
sample, the gap list, the null-versus-zero distinction, and the writes-nothing claim. It tests them
better than HTTP can, because it can call the guard with jobs that do not exist and read the arguments
a delegate was called with.

So this bundle does not re-assert them through the routes. Two tests of one rule disagree the day the
rule changes, and the loser is whichever one nobody remembered to update. What the endpoint layer owes
is narrower, and it is what the new scenarios cover.

The gap that was real: **`GET /admin/retention/` had no endpoint test at all**, and the dry-run's
existing file showed in the matrix as untested because no scenario document named it in `test:`.

## Two scenario documents

25 scenarios: 12 for the report, 13 for the dry-run.

## The tests

| File                                            | Tests | Note                              |
| ----------------------------------------------- | ----- | --------------------------------- |
| `test/endpoint/admin/retention-report.test.ts`  | 12    | new                               |
| `test/endpoint/admin/retention-dry-run.test.ts` | 13    | 9 kept and renumbered, 4 appended |

The dry-run's describe title gained the free-text half the convention asks for. It parsed before only
because the whole title happened to be a valid endpoint id — `conventions.test.ts` splits on an em dash
and there was none. A title that is right for a reason its author did not choose is one rename away from
being wrong.

## The acceptance criteria

| AC                                                       | Verified by               | Holds                                              |
| -------------------------------------------------------- | ------------------------- | -------------------------------------------------- |
| 1 — a table with no job appears with a null job          | report S6                 | branch unreachable, see below                      |
| 2 — the window is the policy's, clamped to its floor     | report S3, S4             | yes                                                |
| 3 — the last run's count comes from the audit trail      | report S2                 | yes                                                |
| 4 — gated on `settings:manage`                           | report S8 · dry-run S1–S3 | yes                                                |
| 5 — no retained table ever appears                       | report S7                 | yes                                                |
| 6 — the dry-run's count equals what the job then deletes | dry-run S13               | **no — #1044**                                     |
| 7 — the sample carries identifiers and nothing else      | dry-run S6                | yes                                                |
| 8 — `notCovered` names what the report cannot see        | dry-run S7                | yes for the dry-run, **no for the report — #1045** |
| 9 — a table with no job reports NULL, never 0            | dry-run S5                | yes                                                |
| 10 — the call writes nothing                             | report S10 · dry-run S9   | yes                                                |

**AC1 is unreachable rather than unmet.** #735 registered a job for every age-purgeable model and
`retention-policy.test.ts` now checks that direction, so a model added without one fails the unit suite
before it can reach either report. Asserting the null case would mean inventing a policy entry to
satisfy a test. Both documents assert the stronger claim in its place — that the unclaimed set is empty
— with a failure message naming the file to register a job in.

## Defects found

| Issue | Sev | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----- | --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #1044 | low | The dry-run over-attributes rows to a cascading child. `NotificationAttempt`, `NotificationTrackingEvent` and `NotificationDigestItem` cascade from `NotificationDelivery`, and `notification_deliveries` is registered ahead of them, so its `deleteMany` takes their rows first. Measured: predicted 3, deleted 0. The total is right; the per-job attribution is not, and that is the number an operator compares against the audit trail. The existing `retention.gap.cascades` disclaimer promises the error runs the other way. |
| #1045 | low | The report says nothing about what it cannot see, while the dry-run beside it names three deletion paths. The report is the one an operator reads to answer whether the instance is deleting what it said it would, and a complete-looking table of every purgeable model reads as the whole delete surface.                                                                                                                                                                                                                          |
| #1046 | low | The report maps an audit row through `metadata?.deleted ?? 0`, so a run whose count did not survive is reported as a run that took nothing. That is the same zero-versus-null conflation this bundle's AC9 exists to prevent, one column over. Defensive today; silent when it fires.                                                                                                                                                                                                                                                 |

All three are asserted as the code behaves, in scenarios named after the issue. Nothing is skipped and
no product behaviour was changed.

The existing service-level equality test for AC6 seeds only `LoginAttempt` and `NotFoundPath`, neither
of which cascades — so it passes over fixtures that cannot tell the two implementations apart. That is
the same shape as the `lt`/`lte` boundary problem its own comment records, one subject over, and it is
why #1044 survived a test written specifically to catch it.

## Sabotage

Twelve sabotages, each at an anchor asserted unique and restored with `git checkout -- <path>`.

| Sabotage                                             | Scenario    | Result    |
| ---------------------------------------------------- | ----------- | --------- |
| the window stops being clamped to its floor          | report S3   | red       |
| the audit read stops naming the job                  | report S2   | red       |
| an unknown deleted count becomes a different number  | report S5   | red       |
| the capability guard comes off the route             | report S8   | red       |
| a retained model is reported as age-purgeable        | report S7   | red       |
| the same, against the unclaimed check                | report S6   | red       |
| the dry-run reads the clock once per row             | dry-run S10 | red       |
| the read tier stops following the deployment ceiling | dry-run S12 | red       |
| the sweep runs its jobs in the other order           | dry-run S13 | red       |
| the service adds a field the schema does not declare | report S9   | **green** |
| …and the schema declares it too                      | report S9   | red       |
| the reason key is served without being resolved      | dry-run S11 | **green** |

### The two that stayed green

**The schema is the guard, not the service.** Adding an undeclared field to the row the service builds
changes nothing an operator can see — Fastify emits only what the response schema declares. Declaring it
in the schema as well turns S9 red. The pair is the guard and the outer half is the one holding.

**S11 was pointed at a branch nothing reaches, and the sabotage is how that was found.** Its intended
claim was that the route resolves `reasonKey` into prose rather than serving a catalog key. Serving the
key raw left the file green, because `reasonKey` is set on exactly one branch — the purgeable model with
no job — and #735 made that branch unreachable. The test was asserting about code that cannot run.

It now asserts what is true and load-bearing: the rows carrying a reason and the rows with a null job
are the same set, with a failure message telling the next reader to restore the original assertion the
day a model arrives without a job. A sabotage that leaves a guard green is not always a missing guard;
sometimes it is a guard aimed at dead code, and only breaking it says which.
