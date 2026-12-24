---
id: GET /admin/claims/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/claims.test.ts
dependsOn:
  - GET /admin/claims/
settings: []
i18n: per-locale
notes: "Three statements about one item — the customer's, the inspector's and the refusal's — and all three survive finalisation."
---

# GET /admin/claims/{id} — scenarios

- **Auth:** admin · **Permission:** `claims.list`
- **Test:** `test/endpoint/admin/claims.test.ts`

## 🔴 Three fields, and the point is that they are three

`claimedReason` is what the customer said. `inspectedReason` is what the inspector found.
`rejectedReason` is why the decision went against the customer. They are separate columns, they are
written by three different paths, and **all three are readable after finalisation** — which is the only
thing that can settle a dispute months later, when the piece is gone and the money has moved.

S2 is the scenario, and it is written so that it cannot pass by accident. Three **different** strings on
one item, read back through this endpoint after the claim reached `finalised`, each asserted by value at
its own key. A test that asserted only that the three keys are present would pass against an
implementation that wrote the inspector's finding over the customer's words, which is exactly the
collapse the precedent made and this design refuses.

## The state's key travels with its name

`stateNameKey` is returned beside `stateName` so the panel localises the state itself rather than
printing whatever the back office typed into the row. The name is an owner's data; the key is the
contract. S7 asserts both, and asserts they are not the same string — a mapper that returned the name
twice would satisfy "both present".

## Why a stranger's claim is a 404 and not a 403

`requireClaim` is a `findFirst` with the organisation narrowing in the `where`, not a fetch followed by
a comparison. A 403 would be an existence oracle: it confirms the claim, its id, and that somebody else
has it. The customer half of this surface has always said so in one line (`findOwnedClaim`); the admin
half was the one that did not, until #692.

S4 compares the two refusals **byte for byte** against an id that was never issued. Two responses that
happen to agree today are not two that must.

## Whose, and in what currency (#130)

The claim carries `currency` (the order's, in which every `…Minor` amount of it is written) and
`customerUserId` (the customer's account, null for a guest), so the panel links to the person and writes
an amount with its currency. The queue's rows say the same. The test reads both from a claim whose order
was changed to another currency.

## What it would give back (#172)

`refundIfAccepted` is what the claim gives back if it is accepted as it stands: the pieces, the delivery
fee where the reason gives it back, and the shares of the payment and of the store credit. An undecided
item counts with the quantity asked for, an accepted one with the quantity accepted, a rejected one with
nothing. It is the split a finalisation uses, asked of a copy of the claim, so the two cannot disagree.
It is the claim's own figure: when the money moves, the payment's share is still bounded by what is left
to refund on the order. Null once the claim is over, when `refundedMinor` says what moved.

Only this read has it. The customer's read and the queue share the other fields, and a figure nobody has
decided is not a promise to show a customer.

## Not applicable

- `round-trip`, `conflict` — a read.
- `feature-gate`, `ratelimit` — no flag, not rate-limited.
- `ownership` — see the queue document: the organisation reach is the equivalent and lives in
  `test/integration/claim-organization-scope.test.ts` (#692).

## Scenarios

| #   | Given / When                                                                                   | Then                                                                                        | Class      |
| --- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ---------- |
| S1  | A claim with two items, read as an operator                                                    | 200 with both items, each carrying its own quantities and the frozen line value             | happy      |
| S2  | 🔴 A finalised claim whose item carries three different strings — claimed, inspected, rejected | all three readable, by value, at their own keys — none overwritten by another (AC1)         | happy      |
| S3  | An id that was never issued                                                                    | 404 in the standard envelope, never a 500                                                   | notfound   |
| S4  | 🔴 Another organisation's claim, and an id that never existed                                  | 404 to both, and the two bodies are identical (#692)                                        | notfound   |
| S5  | No cookie, then a garbage token                                                                | 401 both times                                                                              | unauth     |
| S6  | An operator holding `orders:manage` and not `claims:manage`                                    | 403                                                                                         | forbidden  |
| S7  | The claim's state as served                                                                    | `stateKey`, `stateName` and `stateNameKey` all present, and the key is not the name         | locale     |
| S8  | An id longer than the schema's bound                                                           | 400 naming `id` — refused at the schema, before a lookup                                    | validation |
| S10 | 🔴 A claim read undecided, partly decided, wholly rejected, then over                          | `refundIfAccepted` follows each decision, the fee goes with the last piece, then null       | happy      |
| S11 | 🔴 An order half paid by store credit; then the queue and the customer's read                  | the total split between payment and store credit; the two other reads do not have the field | pii        |
| S9  | The whole serialised body of a claim carrying a real customer                                  | no credential material at any depth                                                         | pii        |
