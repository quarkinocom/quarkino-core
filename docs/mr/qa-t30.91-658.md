# T30.91 — The operator return queue: receive, inspect, decide, finalise

Closes #658

Five endpoints under `/admin/claims`, none of which had a scenario document and none of which had an
endpoint test. Nothing under `src/` is changed.

## What this found

**The operator return queue has never worked through its own API.** Five issues, one of them critical.

### 🔴 #1028 — no operator can move a return, and therefore cannot work one at all

`POST /admin/claims/{id}/transition` refuses **every** seeded move with 403, for every admin including a
super-admin. `ClaimTransition.requiredCapability` is seeded with a _permission_ string
(`claims.process`) and `permitted()` tests it against the actor's _capability_ set, which holds
`claims:manage`, `orders:manage` and the rest. Capabilities are spelled with a colon and permissions
with a dot; the route's own gate converts between them a few lines earlier and the workflow check does
not. So one request passes two checks on the same string and they disagree about what it means.

The consequence reaches past that endpoint. `inspect` and `decide` both require a state only a
transition opens, so they answer _"This return is raised, so its items can no longer be decided"_ to
every request ever made to them. Every claim raised since M40 is stuck in `raised`, and the money and
stock consequences of finalisation have never run from the back office.

**Why nothing caught it** is the more useful half. `test/integration/claims.test.ts` drives transitions
with `{ kind: "system" }`, and `permitted()` returns `null` for a system actor before it looks at
anything. `test/integration/claim-organization-scope.test.ts` is the only suite that reaches these
routes, and every one of its assertions is a _refusal_ — one of its tests is titled _"refuses to move
another organisation's claim, before it asks about capability"_. **A surface that refuses everything is
indistinguishable from a correct one when every test asserts a refusal.** The guard that would have
caught it is one admin transition asserted at 200.

### 🔴 #1029 — two simultaneous decisions on one item both succeed

The `PENDING` precondition is read outside the write and the `update` carries none of its own, so two
requests that both read `PENDING` both write. One operator's decision is silently overwritten — and the
change history then holds **two rows both claiming the item left `PENDING`**, in two incompatible
directions, on an item that was `PENDING` once. `ClaimItem` is tracked precisely because "who decided
this and on what grounds" is what a dispute asks.

Same shape as #1003 and #1018: three surfaces, one missing atomic-claim idiom.

### #1030 — an operator cannot withdraw a return, two ways

`cancel_claim` is the one transition with no `requiredCapability`, so it is the one move an admin
currently reaches — and its guard demands `confirm: true`, which the admin body schema forbids
(`additionalProperties: false`). Omitting it is a 422 asking for confirmation; sending it is a 400
`Unknown field.` There is no third option.

### #1040 — the fail-closed history guard covers six of the eight models it exists to guard

Found by following the AC7 sabotage below rather than by reading this bundle's code. No tracked field is
written without a capture today; the point is that the alarm for the next one is not armed on `ClaimItem`
or `Subscription`. Detail in the AC7 note.

### #1031 — the queue's route declares two query parameters that do not exist

`raisedAtFrom`/`raisedAtTo` in the route types and in `QueueQuery`; the schema accepts
`raisedFrom`/`raisedTo`, because `defineListContract` drops the `At`. The declared pair answers
`Unknown field.`

## What ships

|                                          |                               |
| ---------------------------------------- | ----------------------------- |
| `test/endpoint/admin/claims.test.ts`     | new, **52 tests**             |
| `docs/endpoints/scenarios/admin-claims/` | 5 documents, **52 scenarios** |
| `src/`                                   | unchanged                     |

Every scenario in the five documents is a test in the file, one to one.

### The fixture that is also the diagnosis

`openTheDoor()` rewrites the seeded workflow rows to hold `claims:manage` before the walk. It is the
workaround #1028 forces, and it is the evidence for the diagnosis: with a capability in that column the
same requests all work, so the column's contents are the whole defect and the mechanism around them is
sound. The one test that does **not** call it is the one that asserts the shipped behaviour.

## Acceptance criteria

| AC                                                                                         | Verified by                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 — three reasons kept apart, all readable after finalisation                              | `🔴 keeps the customer's words, the inspector's finding and the rejection apart through finalisation` — three **different** strings, each asserted by value at its own key, read back after the claim reached `finalised` |
| 2 — a decided item is refused, not overwritten                                             | `refuses a second decision on a decided item rather than overwriting it` (sequential, 409 naming the item). ⚠️ **Fails under concurrency — #1029**, recorded by `🔴 records #1029: …`                                     |
| 3 — finalising refused while any item is PENDING, naming it                                | `🔴 refuses a finalisation while an item is undecided, and NAMES the item` — asserts the item's **title** is in the message, and that the other item's is not                                                             |
| 4 — a rejection without a reason is refused                                                | `🔴 refuses a rejection with no reason, and one made only of whitespace` — both halves, because the check is on the trimmed value                                                                                         |
| 5 — 403 without the capability, on the queue and every decision endpoint                   | four `refuses the dispatcher` tests, plus the assertion that the seeded role used holds `orders:manage` and not `claims:manage`. ⚠️ See the note below on what this AC can and cannot distinguish                         |
| 6 — filters by state, reason and AGE; a total describing the same set                      | four queue tests, including `🔴 pages a set whose two pages tile it` and `🔴 composes a date window and an age filter`                                                                                                    |
| 7 — every inspection and decision writes a change record naming actor, item and what moved | two `🔴 writes a change record …` tests, asserting `actorId`, `actorKind`, `targetId` and each field's old→new. ⚠️ See the note below on the same-transaction half                                                        |

### AC5, stated precisely

The queue is gated on `claims.list` and the three writes on `claims.process`, and **one capability
grants both**: `claims:manage` expands to every `claims.*` action except `config`. So an operator who
holds `claims.list` and not `claims.process` does not exist, and the AC's distinction is not expressible
against the current catalogue. What the tests assert is the separation that _is_ real and is the reason
this surface exists: an operator holding `orders:manage` — who may dispatch a parcel — is refused on all
five endpoints.

### AC7, and the half the endpoint tests cannot reach

The positive half is asserted: the record exists, names the operator (the attribution travels with the
request context — nothing in this path passes an actor id), names the item, and carries each field's old
and new value. Every refusal that should write nothing is asserted to have written nothing.

The _rollback_ half — "a rolled-back decision leaves no history claiming it happened" — is **not**
reachable from the endpoint. Sabotaging `captureChange(tx, …)` to `captureChange(prisma, …)` reddens
nothing in this file, on either the inspection or the decision, because no input an operator can send
makes the transaction fail after the write. That is a measured negative result rather than a gap nobody
looked at, and asking _"then what does hold this property"_ produced **#1040**: the guard that is
supposed to —`test/endpoint/_meta/history-writes.test.ts` — derives its corpus from a hand-written
regex naming six models where the registry tracks eight, and `ClaimItem` is one of the two it does not
name. So for this model, today, nothing holds it.

## The sabotage runs

28 experiments, each restored with `git checkout -- <path>` and each asserted to have applied at a
unique anchor. Every one reddened the scenario it was aimed at; the notable ones:

| Sabotage                                                                              | Red                                                                          |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| the queue drops the contract's date window                                            | the composition scenario **alone**                                           |
| the total is counted over a different `where`                                         | the tiling scenario, the empty page, the composition                         |
| an inspection lands on the customer's own words                                       | five, led by the three-reasons scenario                                      |
| a rejection reason is checked for presence, not content                               | the whitespace half **alone**                                                |
| the finalisation guard refuses without naming the item                                | the AC3 scenario alone — the 422 is unchanged                                |
| the admin read fetches first and compares afterwards                                  | the byte-identity 404 alone                                                  |
| the workflow's refusal is spelled like the route's                                    | the two-403s-differ scenario alone                                           |
| every change is attributed to the system                                              | both AC7 scenarios                                                           |
| **the candidate repair for #1028** (seed a capability)                                | exactly the two tests that assert the defect                                 |
| **the candidate repair for #1029** (claim the item atomically)                        | exactly the record of it, with the message telling the fixer what to replace |
| the history row written outside the transaction (`tx` → `prisma`), inspect and decide | **nothing** — see the AC7 note and #1040                                     |

### Two things the sabotage found about the tests rather than the code

**The queue's own default sort is unreachable.** `orderBy: filter.orderBy ?? [{ raisedAt: "asc" }]` —
reversing that literal reddens nothing, because `claimListContract.resolve()` always returns an
`orderBy`. The default that governs the endpoint is `defaultSort` in `claim.schemas.ts`, and reversing
_that_ reddens the ordering scenario alone. Two statements of one default, one of them dead: a sabotage
aimed at the visible one would have reported a good test as no test.

**A tiling assertion over a corpus that IS the filtered set is blind to the total's `where`.** The
pagination scenario first built three claims and queried all three, so counting over `{}` gave the right
answer for the wrong reason. It now builds a fourth claim the filter excludes, and the same sabotage
reddens it.

## Fast check

```
npm run typecheck                     4 tsconfigs, exit 0
npx vitest run test/endpoint/admin    113 files · 3174 passed | 122 skipped (3296)
npx vitest run test/endpoint/_meta/    21 files · 146 passed (146)
```

The `admin` run is the whole area rather than this file alone — 113 files, 465s. The `_meta/` run is the
fail-closed registry set, which this bundle's own area run never touches; it is also what #1040 is about.

## Performance

`perf: pending` in every document. Benchmarking is serial and belongs to the coordinator.
