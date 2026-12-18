---
id: POST /admin/claims/{id}/transition
auth: admin
feature: "—"
test: test/endpoint/admin/claims.test.ts
dependsOn:
  - GET /admin/claims/{id}
settings: []
i18n: n/a
notes: "🔴 As shipped this endpoint can make no move at all — every seeded transition is 403 for every admin (#1028)."
---

# POST /admin/claims/{id}/transition — scenarios

- **Auth:** admin · **Permission:** `claims.process` at the route; each move carries its own requirement
- **Test:** `test/endpoint/admin/claims.test.ts`

## 🔴 The finding: this endpoint refuses every move, to everybody (#1028)

Two vocabularies meet in one column. `ClaimTransition.requiredCapability` is seeded with a **permission**
string — `claims.process` — and `permitted()` tests it against the actor's **capability** set, which the
auth plugin fills with `claims:manage`, `orders:manage` and the rest. Capabilities are spelled with a
colon and permissions with a dot; `claims.process` is not a capability and can never be in that set.

The route's own gate a few lines earlier does the conversion — `requirePermission` calls
`permissionsForCapabilities` before comparing — and the workflow check does not. So one request passes
two checks on the same string, and they disagree about what it means.

Every seeded operator move names `claims.process`, so **none of them can be made**. The one that does
not, `cancel_claim`, was refused for an unrelated reason (#1030, fixed in W6.25). The consequence reaches past this
endpoint: `inspect` and `decide` both need a state only a transition opens, so the whole operator return
queue is read-only and every claim raised since M40 is stuck in `raised`.

S1 is that finding, asserted as a **super-admin** — the strongest actor there is — so it cannot be read
as a missing grant.

## Why no test caught it, which is the more useful half

Every existing test of this surface drives the transition in a way that skips the comparison.
`test/integration/claims.test.ts` calls the service with `{ kind: "system" }`, and `permitted()` returns
`null` for a system actor before it looks at anything. `test/integration/claim-organization-scope.test.ts`
is the only suite that drives these routes, and **every one of its assertions is a refusal** — a 404 for
another organisation's claim. One of its tests is titled _"refuses to move another organisation's claim,
before it asks about capability"_: the author knew the capability check came afterwards and never
exercised it.

🔴 **A surface that refuses everything is indistinguishable from a correct one when every test asserts a
refusal.** The guard that would have caught this is one admin transition asserted at **200**.

Every scenario below except S1 and S6 rewrites the seeded rows to hold `claims:manage` first. That is
both the workaround and the proof of the diagnosis: with a capability in the column the same requests
work and the graph behaves exactly as designed.

## 🔴 AC3: the refusal names the item, and "some item is undecided" is not an answer

`guard.every_item_decided` refuses a finalisation while any item is `PENDING`, and it puts the item's
title into the message: _"Every item needs an outcome before this return can be finalised — Piece 2
still has none."_ On a claim with nine lines, a refusal that does not name the line is not something an
operator can act on. S3 asserts the **title of the undecided item is in the message**, not merely that a
422 came back.

## 🔴 An operator could not withdraw a return, two ways — fixed in W6.25 (#1030)

`cancel_claim` is the one transition with no `requiredCapability`, so it was the one move an admin
reached at all — and its guard demands `confirm: true`, which arrived from the **customer's** cancel
route. The admin body schema declared `toStateKey`, `note` and `notifyUser` with
`additionalProperties: false`, so sending `confirm` was a 400 `Unknown field.` and not sending it was
the guard's 422. There was no third option, and the refusal named a field the request had no way to
carry. S6 pinned both halves, so the pair could not be mistaken for one fixable validation error.

**The body now carries `confirm`, and the guard is answerable from either door.** The guard is a
protection against a ONE-CLICK withdrawal — its own description says so — and that is an argument
about how the door is opened, not about who is standing at it. An operator who cannot withdraw a
return has to ask the customer to do it for them, which is worse for both. S6 is now the same two
requests with the opposite answers: still 422 without the field, 200 with it.

**`allowAdmin` is STATED on the installed row rather than inherited.** The seed applied
`allowAdmin ?? true`, so "an operator may withdraw a return" was a default nobody recorded — while
the guard made the yes unusable. A default that cannot be exercised is not a permission. 🔴 And the
database cannot tell the two apart: a row that says nothing and a row that says `true` are the same
row, so the assertion is against the DECLARATION in `src/services/order/claim/default-process.ts`
(the seed's `claims.ts` until M71), which is the only place the difference exists.

**The customer's own door is unchanged**, and asserted rather than assumed: an unconfirmed
`POST /me/returns/{id}/cancel` is still refused and a confirmed one still succeeds. The change is to
the guard's OTHER caller, and nothing else would have noticed if it had leaked.

## A move that is not in the graph says what is

A 409 carrying _"A return cannot go from raised to finalised. Available from here: received, rejected,
cancelled."_ — because "invalid transition" without the alternatives is a support ticket. S5 asserts the
available list is in the body.

## The money path is not exercised here, and that is deliberate

`finalise` runs `pre.refund_claim` before its transaction, which calls the payment provider that took
the money. With no gateway configured that throws, the transition never happens, and the operator gets a
bare 500. The behaviour is correct — a failed refund must leave the order exactly as it found it — and
the refund itself is proved in `test/integration/claims.test.ts` and the refund suites. The fixture here
finalises an order with no card intent to reverse, so what this document measures is the **workflow**
rather than the gateway.

## Not applicable

- `feature-gate`, `ratelimit`, `locale` — no flag, not rate-limited, nothing translated.
- `ownership` — the organisation reach, in `test/integration/claim-organization-scope.test.ts` (#692).

## Scenarios

| #   | Given / When                                                                                             | Then                                                                                                         | Class      |
| --- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ---------- |
| S1  | 🔴 A **super-admin** asking for every seeded move on a claim in its own from-state                       | 403 to every one of them, and the claim never moves — the queue is read-only as shipped (#1028)              | forbidden  |
| S2  | The seeded rows holding a capability: `raised → received → inspected`, both items decided, `→ finalised` | 200 at each step, and `GET /admin/claims/{id}` shows the state after each                                    | happy      |
| S3  | 🔴 `→ finalised` with one item still `PENDING`                                                           | 422 whose message contains **that item's title**, and the claim is still `inspected` (AC3)                   | conflict   |
| S4  | `→ received`                                                                                             | 200; `receivedAt` stamped and `stateSince` moved — read back, not taken from the response                    | round-trip |
| S5  | `raised → finalised`, a move not in the graph                                                            | 409 whose body lists what is available from `raised`                                                         | conflict   |
| S6  | 🔴 `→ cancelled` with `confirm` omitted, then with `confirm: true`                                       | 422 asking for confirmation, then **200** and the claim withdrawn — the 400 `Unknown field.` is gone (#1030) | validation |
| S7  | 🔴 The `cancel_claim` seed entry                                                                         | declares `allowAdmin` explicitly; the row agrees, and the guard is on both doors                             | round-trip |
| S8  | 🔴 The customer's own cancel, unconfirmed then confirmed                                                 | 422 and nothing moved, then 200 — the door the guard was written for is untouched                            | round-trip |
| S7  | `notifyUser: false` on a move that notifies                                                              | 200, and no customer notification was enqueued                                                               | happy      |
| S8  | An id never issued, and another organisation's claim                                                     | 404 to both, identical bodies — before any question about the move                                           | notfound   |
| S9  | `toStateKey` omitted; then an unknown state key; then an unknown field                                   | 400 naming the field; 409 for a state that is not in the graph; 400 for the unknown field                    | validation |
| S10 | No cookie, then a garbage token                                                                          | 401 both times, and the claim does not move                                                                  | unauth     |
| S11 | An operator holding `orders:manage` and not `claims:manage`                                              | 403 at the route, before the workflow is consulted                                                           | forbidden  |

## A damaged return comes back before it is written off (#8: F-095)

Finalising a claim that returns a damaged piece books `returned_in` +n and then `written_off` −n, so the ledger shows the piece arriving and leaving. A good return books `returned_in` and nothing else, and puts a sold-out unit back in stock. Tested in `test/integration/claim-effects.test.ts`.

## Finalising a return: the money leaves once, splits once, and is recorded as it moved (#9: F-096, F-097, F-098, F-207)

`→ finalised` runs `pre.refund_claim` before the claim's state is claimed, and four things about the
money it moves changed. Each is asserted in `test/integration/claim-refund-once.test.ts`, which
counts what reached the gateway.

- **Once (F-096).** The refund was keyed by what the order had refunded before it, so a second
  finalisation (a second operator, a double click, a retry after an in-transaction effect failed)
  derived another key and paid what was left of the card part as well. It is now keyed by the
  claim and looked up under the order's row lock before anything is allocated: a paid refund is
  answered from with nothing sent, one still at the gateway is **409**
  `refund_resolution.attempt_in_flight`, an unanswered one is the F-099 refusal, and a refused one
  is tried again. The state is still claimed after the refund, not before: a state claimed first
  would stay moved with no money sent whenever the gateway then refused.
- **Split once (F-097).** The card was asked for the whole accepted amount and the wallet's share
  of the same amount was credited on top. The amount now splits in the order's own proportion, and
  both halves read the one split. The wallet's share obeys `wallet_refundable`, as an order's own
  reversal does; where the shop keeps it, it is not moved onto the card.
- **Recorded as it moved (F-098).** `refundedMinor` is what the card refund allocated plus what the
  wallet was credited, and 0 where nothing moved (an unpaid order, a rejected claim). It used to be
  the accepted amount on every way out. The `claim.finalised` notification's `formattedRefund`
  reads the stored amount.
- **The delivery fee (F-207).** A reason with `refundsShipping` gives the order's delivery fee back
  with the first claim that gives anything back, once per order, split like the rest. Two claims
  of one order finalised at the same moment can both find the fee unreturned; the card's part
  stays bounded by what the card took. The credit note still credits the returned lines only: a
  credit note has no shipping component yet.

## Finalising a return takes back what the returned lines granted (#9: F-195)

`effect.revoke_downloads` and `effect.cancel_subscription` hang on the order's moves, so a claim that
paid back a file or a membership left the downloads working and the membership running. `finalise`
now runs `effect.revoke_returned_lines`, for the accepted lines only. It revokes their download
grants, runs their kinds' `revoke`, and ends the memberships they bought, except a plan that a kept
line still buys. A file bought on another line of the same order keeps working. A line any of whose
quantity was accepted is taken back whole, since a grant or a membership is one per line. The effect
is seeded onto `finalise`, and claim transitions converge whole on sync. Asserted in
`test/integration/claim-returned-lines.test.ts`.
