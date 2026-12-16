# T30.140 — Coupon rulebooks: draft, preview, publish

Closes #782.

Seven endpoints, and the scenario class the issue names is the whole of it: **a draft that redeems
nothing and a publish that changes everything at once**. Editing is free and invisible to every customer;
one act then moves what every code backed by the rulebook is worth, including codes already printed,
emailed and in customers' hands. Every interesting case is about the boundary between the two.

## 🔴 Twelve tests existed and the registry could see none of them

`coupon-rulebooks.test.ts` covered the permission split, the preview writing nothing, the publish audit,
the cross-organisation 404 across four endpoints, and the all-or-none mint. Its describe title was
`admin coupon rulebooks`, so `conventions.test.ts` read zero endpoints and all seven showed as untested.
Ninth instance of the #1027 class from this lane.

Inside it was one test doing real damage of its own: **`lists, creates, reads and edits a draft` covered
four endpoints in a single `it`** — exactly what the one-describe-per-endpoint convention exists to
prevent. It is gone, and each of those four endpoints now has a happy path that asserts something.

## Seven scenario documents

44 scenarios: 7 / 4 / 4 / 6 for the vocabulary and the draft, 8 for the publish, 7 for the preview, 7
for the mint.

## The tests

`test/endpoint/admin/coupon-rulebooks.test.ts` — **11 kept and regrouped, 25 appended, 36 total**, in
seven endpoint-titled describes.

Genuinely missing rather than merely invisible: `GET /admin/coupon-rulebooks/` had no pagination, sort,
empty set or querystring test. `POST /` had no round-trip and no validation. `PATCH /{id}` had one status
code. **The publish had no happy path at all** — its version row and its pointer were never asserted
through HTTP, only its permission and its audit entry. The preview had no assertion that it reads the
draft rather than the published version. Neither the mint nor the publish had a 404.

## The acceptance criteria

| AC                                                  | Verified by                                                         | Where    |
| --------------------------------------------------- | ------------------------------------------------------------------- | -------- |
| 1 — a draft edit leaves the money alone             | patch S2 · the cart evaluation in `coupon-rulebook-publish.test.ts` | both     |
| 2 — version and pointer in one transaction          | publish S1 · "writes NO version when the pointer cannot move"       | both     |
| 3 — two publishes, one winner, loser named          | "refuses the loser, naming the version that won"                    | service  |
| 4 — an invalid draft saves and refuses to publish   | create S2 **and** publish S3                                        | endpoint |
| 5 — the preview reads the draft and writes nothing  | preview S1, S3                                                      | endpoint |
| 6 — the publish permission is separate and holdable | publish S4 **and** S5                                               | endpoint |
| 7 — another organisation is 404 everywhere          | the shared four-endpoint scenario                                   | endpoint |
| 8 — a publish is audited, a preview is not          | publish S6 · preview S4                                             | endpoint |

**AC2's failure direction and AC3's concurrency are not re-asserted through HTTP, deliberately.** AC3
asks for the open-transaction recipe by name, and the existing service test does exactly that: a
transaction holds version 1 **uncommitted** so the publish under test blocks on the unique index and
discovers the collision the way a real second operator would. Two awaited `app.inject` calls would
serialise and prove only that the code runs twice. It also reads the version number out of the refusal
rather than assuming it, asserts the loser's pointer did not move, and separately checks the migration
file declares the index as UNIQUE — the half a sabotage can reach, since dropping the real index would
mean re-deriving every worker database from the template.

Re-doing any of that at the endpoint layer would be a weaker test of the same rule.

**AC4 is a pair and neither half means much alone.** A draft naming `NOT_A_RULE` is a **201** — the body
schema checks the shape and deliberately not the vocabulary, because an operator must be able to save
half-finished work. The refusal comes at publish, naming `rules[1]` and the type. Testing either half on
its own would make the other look like a bug.

## Defects found

None. Every acceptance criterion holds, and the three sharpest — the atomic publish, the concurrency
loser, and the permission split — were already covered better than this bundle could have covered them.

That is worth stating plainly rather than padding: the surface was built by somebody who had already
thought about the failure modes, and the honest output of the audit is that the gap was visibility and
the ordinary classes, not correctness.

## Sabotage

Nine sabotages, each at an anchor asserted unique and restored with `git checkout -- <path>`. **All nine
red.**

| Sabotage                                               | Scenario                | Result |
| ------------------------------------------------------ | ----------------------- | ------ |
| the publish writes the version and leaves the pointer  | publish S1              | red    |
| the draft is no longer validated at publish            | publish S3              | red    |
| publishing needs only the edit permission              | publish S4              | red    |
| the create validates the rule vocabulary too           | create S2               | red    |
| the patch replaces the row instead of the named fields | patch S1                | red    |
| the single read stops narrowing to the organisation    | the shared 404 scenario | red    |
| the preview evaluates whatever is published            | preview S1              | red    |
| a taken code is skipped instead of refusing the batch  | mint S2                 | red    |
| the list stops defaulting to newest first              | list S1                 | red    |

Three fixture choices are what keep their scenarios from passing by luck, and each is recorded in its
document:

- **The preview uses 10% published against 50% drafted.** Two close rates could produce the same figure
  by arithmetic coincidence, leaving the scenario unable to say which source was read.
- **The publish refusal asserts `rules[1]` and the ABSENCE of `rules[0]`.** A bare `1` appears in almost
  any JSON body, and an implementation naming the first rule would satisfy a contains-check.
- **The mint's all-or-none asserts the row count, not the 409.** The natural wrong implementation — a
  loop that creates as it goes and throws on the duplicate — returns the same 409 with one code left
  behind.
