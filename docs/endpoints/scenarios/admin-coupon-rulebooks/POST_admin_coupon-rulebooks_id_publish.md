---
id: POST /admin/coupon-rulebooks/{id}/publish
auth: admin
feature: "—"
test: test/endpoint/admin/coupon-rulebooks.test.ts
dependsOn:
  - PATCH /admin/coupon-rulebooks/{id}
settings: []
i18n: n/a
notes: "One act that moves what every code behind it is worth, including codes already in customers' hands. Since #828 it refuses a bad rule CONFIG as well as an unknown rule type, which is the only place that change reaches an already-stored draft."
perf:
  notBenchable: "rate-limited and transactional — a load test would measure the unique index, not the endpoint"
---

# POST /admin/coupon-rulebooks/{id}/publish — one act that moves every code behind it

The dangerous endpoint of the seven, and the reason the other six are arranged the way they are. Editing
is free and invisible; this single call changes what every code backed by the rulebook is worth,
**including codes already printed, emailed and in customers' hands**.

Three properties carry that weight.

**It is its own permission.** `coupons.publish.create` — three segments, so `coupons:manage` expanding
to `coupons.*` cannot reach it by construction. A marketing operator drafts; somebody else makes it
live.

**It is atomic.** The version row and the pointer move together or neither moves. A version without a
pointer is a promotion nobody gets; a pointer without a version is a promotion that cannot be evaluated.

**It is immutable once written.** Version 1 stays readable and unchanged for ever, which is what lets an
order placed under it keep explaining its own discount long after version 4 is live.

## 🔴 What this document does NOT re-assert, and why

Three of the bundle's acceptance criteria are asserted at the service layer, and better than HTTP can
manage:

- **AC2's failure direction** — that a forced failure of either half leaves neither — needs the write to
  be made to fail. `test/integration/coupon-rulebook-publish.test.ts` does it with "writes NO version
  when the pointer cannot move".
- **AC3's concurrency** — two publishes, one winner — is staged there with the open-transaction recipe
  the criterion itself demands: a transaction holds version 1 **uncommitted** so the publish under test
  blocks on the unique index and discovers the collision the way a real second operator would. Two
  awaited HTTP calls would serialise and prove only that the code runs twice. The same test reads the
  version number out of the refusal rather than assuming it, and asserts the loser's pointer did not
  move.
- **The unique index is declared in the migration**, not only in the schema — checked against the file,
  because dropping the real index would mean re-deriving every worker database from the template.

Re-asserting any of those through `app.inject` would be a weaker test of the same rule, and two tests
of one rule disagree the day the rule changes. What the endpoint layer owes is the happy path's
round-trip, the version sequence, the refusal of an invalid draft, and the permission split — and those
are what is below.

## Scenarios

| #   | Given / When                                                                                 | Then                                                                                                                    | Class              |
| --- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | a drafted rulebook                                                                           | 201; the answer carries version 1 and its rules, **and** the version row and the pointer both exist and name each other | happy · round-trip |
| S2  | a second publish after a draft edit                                                          | 201 with version 2; version 1 is still readable and unchanged, and the pointer now names version 2                      | happy              |
| S3  | a draft whose second rule names a type that does not exist                                   | 400 naming `rules[1]` and `NOT_A_RULE`, not `rules[0]`; no version row, and the pointer is still null (AC4)             | validation         |
| S4  | an operator holding `coupons:manage` only                                                    | 403, and no version row exists afterwards (AC6)                                                                         | 🔒 forbidden       |
| S5  | an operator built holding `coupon_publish:manage`                                            | 201 — the permission is provably holdable, not merely spelled correctly (AC6)                                           | 🔒 happy           |
| S6  | any successful publish                                                                       | an audit entry with the rulebook, the actor, and the version **NUMBER** (AC8)                                           | audit              |
| S7  | an id that never existed                                                                     | 404                                                                                                                     | notfound           |
| S8  | a rulebook in another organisation                                                           | 404, and its pointer is still null afterwards                                                                           | 🔒 security        |
| S9  | 💰 a draft whose rule TYPE is real and whose CONFIG is not (`USAGE_LIMIT {"maxTotal": "5"}`) | 400 naming `rules[1]` and `maxTotal`; no version row, and the pointer is still null (#828)                              | validation         |
| S10 | 💰 a draft carrying an undeclared key (`{"maxTotall": 5}`), saved and then published         | the draft still **saves** (201); the publish is a 400 naming the key (#828)                                             | validation         |

**Not applicable.** `ownership` — the organisation is the scope. `list`, `locale`, `pii` — the
answer is a version number and a rule set. `feature-gate` — the permission is the gate.
`conflict` — 409 is real here and is AC3's, asserted at the service layer where it can be staged.

## What the sharp ones are sharp about

**S5 exists because a permission nothing expands to is indistinguishable from one that works.** Asserting
that `coupons.publish.create` is in a catalogue proves nothing; a gate nobody can pass refuses everybody
correctly and looks exactly like a working gate until the day somebody legitimately needs through. So the
scenario **builds** an operator holding it and passes the gate. S4 and S5 are a pair and neither means
much alone.

**S3 asserts `rules[1]` and the absence of `rules[0]`.** A bare "1" appears in almost any JSON body by
accident, and an implementation that named the first rule whatever was wrong would satisfy a naive
contains-check. The offending index is the actionable half of the message: a draft has many rules, and
"one of them is wrong" sends an operator to read all of them.

**S9 and S10 are where #828 reaches something already stored, and the only place it does.** The
config check joined the vocabulary check at this gate rather than at the draft writes, because a draft
is a scratchpad by S3's own decision — half-written work must save. The consequence is that a draft
written before #828 publishes to a 400 until it is corrected: a stored rule the wave otherwise leaves
alone (§6.5) is refused at the moment it would become what a customer's code is worth.
`npm run audit:coupon-rules` reads every draft for exactly this, so an operator can find it before the
publish does.

**S10's key is spelled wrong on purpose.** `{"maxTotall": 5}` passes every type check ever written for
`maxTotal`, because the key being checked is absent and absent is legal for an optional key — so the
spec refuses an undeclared key before it looks at any value. It published cleanly before, as an
uncapped promotion.

**S6 asserts the version NUMBER, not the version row id.** "Which version did they make live" is the
question asked of that audit entry, and answering it with a cuid means joining a table that may since
have been rewritten.
