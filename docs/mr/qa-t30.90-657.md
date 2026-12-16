# T30.90 — Customer returns: raising, following and withdrawing one

Closes #657.

Five customer-facing routes. The scenario class is OWNERSHIP and ELIGIBILITY: whose order this is,
whether the reason's window is open, whether the reason demands evidence, and whether the same item
is already coming back on another claim.

## Why this bundle was almost entirely uncovered at the wire

`test/integration/claims.test.ts` is 848 lines and proves every one of the seven criteria — the
delivery-event window, the reason rows, the double-claim rule, the quantity ceiling, the cancel edge.
It contains **no `app.inject` at all**. Every assertion is against a service.

So the rules were proved and the surface that exposes them was not. Nothing asserted which status
code a refusal arrives as, whether a refusal writes, or whether a stranger's id is distinguishable
from one that never existed. Two of the five routes were reached by one test about locale; three by
nothing.

None of the service-level work is repeated here. Where a criterion is proved there, this document's
scenario tables credit it by **test title**.

## The finding

### 🔴 #1022 `priority::high` — the evidence a reason demands is counted and then discarded

Three of the five reasons require evidence. The requirement is enforced by **counting** the ids
(`claim.service.ts:200`), and that is the only place `evidenceAssetIds` is read. They are never
resolved to an `Asset`, never checked against the caller, and **never stored** — `Claim` has no
evidence column and no asset relation.

Measured through the route: an authenticity claim on an undelivered order with
`evidenceAssetIds: ["asset-1"]` is accepted with 201. A damage claim carrying forty characters of `x`
is accepted, and neither the stored claim nor the response holds any trace of the string. The same
request with an empty array is correctly refused.

Three parties are each misled in a different direction. The **customer** attached photographs and was
told the claim was accepted. The **inspector** opens an authenticity claim — the reason that exists
precisely because provenance is in question — and has nothing to look at. And the **rule** reads as
enforced in every review of that file: `requiresEvidence` is a column, it is seeded on three reasons,
it is checked, and the check refuses.

AC4 asks that a reason requiring evidence refuses a claim carrying none. It does, and that scenario
passes. The criterion is silent about what happens to the evidence that _is_ carried, which is where
the gap lives.

Not repaired: the fix is a column, so it needs a migration. The scenario is written as-behaves with
the issue linked, and it pins the refusal that does work beside the part that does not.

## The scenario this bundle exists for

**Ownership is checked before the state, and reversing the two is a state oracle.** If the workflow
ran first, a stranger would get a 409 naming `received` for a claim that has moved and a 404 for one
that has not — reading the state of somebody else's return, one probe at a time. The scenario sends a
stranger at two of another customer's claims, one raised and one received, plus an id that never
existed, and asserts all three bodies are identical.

**Writing a precise sabotage for it mattered more than usual, and it is your two-behaviour rule
working.** The obvious sabotage — replace the ownership read with a raw lookup — reddens **four**
scenarios, and four reds would support the wrong conclusion that all four cover the ordering. The
instrument that isolates it keeps `findOwnedClaim` exactly as it is and only **moves it below** the
state check. Everything else about the handler is unchanged, so whatever reddens is reddening on the
order. One red.

## Two checks that both answer 4xx and are not the same check

This surface has the shape twice, and both times a test that exercised only the first would report
the second as covered.

- **`confirm`** is required by the body schema, so omitting it is a 400. Sending `false` satisfies
  the schema and is refused by `guard.customer_confirmed` on the transition — the guard that exists
  to prevent a one-click cancel. The scenario sends both.
- **The window** refusal has a status and a **number**. Dropping the anchor date reddens the refusal
  scenario; dropping the `params` reddens only the naming. Both have their own witness.

## Fourth instance of the paired-guard shape

The reasons list must not carry `restocks` and `refundsShipping` — they decide what happens to the
goods and the carriage after acceptance, and publishing them tells a claimant which reason is
cheapest to pick.

| Sabotage                        | Reddens                  |
| ------------------------------- | ------------------------ |
| the query selects both fields   | nothing                  |
| the response schema admits both | nothing                  |
| both together                   | the leak scenario, alone |

After the export status read, the saved-preset row and the importer catalogue. The rule is the one
already in the contract: a single-layer green says the other layer is holding, not that the test is
blind.

## A correction to my own sabotage reporter

Two scenarios in different describes shared a title, and the reporter de-duplicated its list of
failures — so a sabotage that reddened **two** printed one line. It now counts rather than
de-duplicates. Worth saying because the wrong number was the reassuring direction: it under-reported
the blast radius of a sabotage, which is the reading that makes a coarse experiment look precise.

## Sabotage log

Each row is a full run of the file, each restored with `git checkout -- <path>`.

| Sabotage                                                         | Reddened                                           |
| ---------------------------------------------------------------- | -------------------------------------------------- |
| The reasons list stops filtering on `isActive`                   | the deactivated-reason scenario, alone             |
| The query selects the operational policy                         | nothing (the response schema strips it)            |
| The response schema admits it                                    | nothing (the query does not select it)             |
| Both together                                                    | the policy-leak scenario, alone                    |
| An order stops being the caller's own                            | both order-ownership comparisons                   |
| A claim stops being the caller's own                             | the claim comparison **and** the ordering scenario |
| The window is measured from `now` rather than the delivery event | the freeze scenario **and** the window-closed one  |
| A reason with no deadline is given the default one               | the undelivered scenario, alone                    |
| The window refusal stops naming the days                         | the window-closed scenario, alone                  |
| The evidence requirement is dropped                              | both evidence scenarios                            |
| A cancelled claim keeps holding its item                         | the double-claim scenario, alone                   |
| The ordered-quantity ceiling is dropped                          | the quantity scenario, alone                       |
| The confirm guard always passes                                  | the unconfirmed-withdrawal scenario, alone         |
| The cancel refusal stops naming the state                        | the moved-claim scenario, alone                    |
| Ownership moves below the state check, nothing else changed      | the ordering scenario, **alone**                   |
| (coarse) ownership replaced by a raw lookup                      | four scenarios — recorded as a mismeasurement      |

## Acceptance criteria

| AC                                                                                        | Where                                                                                                                                                                                                                           |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 — another customer's order is 404 everywhere                                            | `claims.test.ts`, compared byte for byte against an id that never existed, on all four routes that take one                                                                                                                     |
| 2 — the window is from the delivery event and frozen at raise time                        | `claims.test.ts` for the freeze, reading the claim back after the reason is edited; the delivery-event half also in `claims.test.ts` (integration) → **"computes the window from the DELIVERY event, not from the order date"** |
| 3 — a reason with no deadline needs no delivery; one with a deadline is refused before it | `claims.test.ts`, both halves in one scenario                                                                                                                                                                                   |
| 4 — a reason requiring evidence refuses a claim carrying none                             | `claims.test.ts`; and #1022 for what happens to evidence that _is_ carried                                                                                                                                                      |
| 5 — the same line twice is a keyed conflict; a cancelled claim frees it                   | `claims.test.ts`, in sequence                                                                                                                                                                                                   |
| 6 — more than the ordered quantity is refused                                             | `claims.test.ts`                                                                                                                                                                                                                |
| 7 — cancelling only while raised, and the refusal names the state                         | `claims.test.ts`                                                                                                                                                                                                                |

## A tidy-up for the coordinator, not done here

`test/endpoint/order/claim-locale.test.ts` covers `POST /me/orders/{id}/claims`, whose inventory area
is `returns`. The new file is at `test/endpoint/returns/claims.test.ts`, which is what B-AC2 asks for.
Moving the older file would make `vitest run test/endpoint/returns` cover the area completely; I have
left it where it is rather than moving a file another bundle wrote.

There is a second reason to look at this. `vitest run test/endpoint/order` is a **substring filter,
not a directory** — it also runs `test/endpoint/orders/`, eleven files this bundle does not touch.
The area run below is therefore a superset and is reported as what it actually covered.

## Files

- `test/endpoint/returns/claims.test.ts` — new, 32 tests
- `docs/endpoints/scenarios/returns/` — five scenario documents, 31 scenarios

Nothing under `src/` changed.

## The fast check

```
npm run typecheck                                          4 tsconfigs, exit 0
npx vitest run test/endpoint/returns test/endpoint/order   13 files · 155 passed (155)
npx vitest run test/endpoint/_meta/                        21 files · 146 passed (146)
```

The middle line covers `returns/claims.test.ts`, `order/claim-locale.test.ts` and the eleven
`orders/` files the substring filter pulls in. `perf: pending` on all five; the gate and the
benchmarks belong to the coordinator.
