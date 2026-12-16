# T30.132 — The customer's order tracker

Closes #776

One endpoint, and its scenario class is almost entirely absence. The tracker already had careful
coverage; what it did not have was coverage of the layer that actually enforces the absences. Seven
new scenarios, three widened, and a sabotage run that changed what one of them asserts.

**No defects filed.** The projection is built the way its own comments say it is, and every guard
held under sabotage. What the run did find is a methodological fact about this codebase that
affects every remaining M30 bundle — see below.

## What is here

| File                                                          |                                                                   |
| ------------------------------------------------------------- | ----------------------------------------------------------------- |
| `test/endpoint/orders/order-tracker.test.ts`                  | 8 existing scenarios relabelled and 3 widened, 7 added — 15 total |
| `docs/endpoints/scenarios/orders/GET_me_orders_id_tracker.md` | the scenario document                                             |

## 🔴 The response schema is the guard for every omission

Established by sabotage, and it is the finding worth carrying out of this bundle.

Making the projection emit `OrderEvent.message` — the operator's free text — on every tracker entry
left **all fifteen tests green**. The field never reached the wire, because fast-json-stringify
serialises only what `orderTrackerResponseSchema` declares. Widening the schema to declare `message`
turned three tests red at once.

The same held for the other half of #229. Deleting the mapper's
`const { events: _events, ...customer } = toOrderDTO(order)` reddened **nothing** — including the
test whose stated purpose is to prove `events` is gone from the customer's order. `customerOrderSchema`
does not declare `events`, so Fastify strips it.

No leak exists today: every consumer of the customer order DTO sits behind a route with a response
schema. But two things follow, and both are general:

- **To prove an omission in this codebase, break the schema.** A mapper-level sabotage reddens
  nothing and reads exactly like "the test does not catch this" — which is how a correct test gets
  rewritten.
- **An absence assertion should be a claim about the shape, not a search for a string.** S3 asserts
  every entry's keys are exactly the five declared. Looking for the sentence an operator typed
  passes against a projection that emits a message the schema happens to strip today.

This is the third instance of the shape in this lane, after the `passwordHash` case already in the
contract and the `providerToken` case in T30.121. It has stopped being an anecdote.

I corrected the existing test's comment rather than leaving it, because it claimed a protection the
test does not have.

## 🔴 Fourteen of fifteen tests pass against a denylist

Acceptance criterion 1 says the undeclared-kind test "is the test that can tell an allow-list from a
denylist, and a denylist passes every other case here." That is exactly measured, not asserted:

```
projection rewritten as a denylist (anything not explicitly hidden is shown)
  Tests  1 failed | 14 passed (15)
     × S2 an event kind nobody declared does not reach the wire
```

Every other scenario in the file — including all eight that were already there — passed against a
projection built the wrong way round. S2 is the whole of it.

## Sabotage runs

Nine, each at an anchor asserted unique (`assert old in s and s.count(old) == 1`) and restored with
`git checkout -- <path>`.

| #   | The break                                                   | Went red                                                |
| --- | ----------------------------------------------------------- | ------------------------------------------------------- |
| T1  | the allow-list becomes a denylist                           | S2 only — the criterion's claim, measured               |
| T2  | every timeline node dropped, note and fulfilment alike      | S4 only — the note half stayed green, which is the pair |
| T3  | entries sorted newest-first                                 | S1, S2, S5, S12                                         |
| T4  | every claim entry carries the first claim's number          | S6 only — a one-claim fixture cannot see this           |
| T5  | the projection emits the operator's stored message          | **nothing**                                             |
| T5b | the response schema declares `message` too                  | S1, S3, S12                                             |
| T6  | the guest lookup tells a wrong email from an unknown number | S11 only                                                |
| T7  | the customer's order keeps its `events`                     | **nothing**                                             |

T2 and T4 are the pairs worth keeping. Dropping every timeline node hides the internal note **and**
the fulfilment step beside it — the note assertion stayed green and only the "beside it" half
caught it, which is what criterion 3 means by "the two are the same table". And stamping the first
claim's number on every entry is invisible to a single-claim fixture, which is what the existing
service test uses.

## What is proved where, and why it is split

`test/integration/order-tracker.test.ts` already tests the projection as a function: the undeclared
kind, the note beside the node, the free text, the claim milestones, the empty order, both message
catalogues. Those are not repeated. Two tests of one rule disagree the day the rule changes.

The endpoint file carries what the function cannot show — the response schema, the two 404s on both
doors, and the removal asserted across three other endpoints' bodies. That split is written into the
scenario document, because after T30.121 it is not a matter of taste: a service covered thoroughly
by tests that call it as a function had two endpoints answering 500 underneath.

## The acceptance criteria

| AC                                                                        | Where    |                                                          |
| ------------------------------------------------------------------------- | -------- | -------------------------------------------------------- |
| 1 — an event kind that has never existed does not surface                 | S2       | ✅ and measured against a denylist                       |
| 2 — free text never reaches the response, over the raw body               | S3       | ✅ asserted as a shape claim, per the sabotage finding   |
| 3 — the note absent while the fulfilment node beside it is present        | S4       | ✅ both halves                                           |
| 4 — the two 404s, and the guest lookup's mismatched email                 | S10, S11 | ✅ byte-identical on both doors                          |
| 5 — two returns, each labelled with its own claim number                  | S6       | ✅ two claims, not one                                   |
| 6 — a creation-only order renders one entry                               | S7       | ✅                                                       |
| 7 — `events` gone from the customer's read, still on the operator's       | S8       | ✅ on the wire — and the enforcing layer is now recorded |
| 8 — oldest-first, and the label in the caller's locale in both catalogues | S5, S13  | ✅ ordering proved against newest-first input            |

## The check

```
npm run typecheck                     4 tsconfigs, clean
npx vitest run test/endpoint/orders    5 files, 39 tests passed
npx vitest run test/endpoint/_meta/    21 files, 146 tests passed
```

`perf` is omitted from the scenario document's front-matter — benchable, unbenched, and
benchmarking belongs to the coordinator on a quiet machine.
