---
id: POST /admin/claims/{id}/decide
auth: admin
feature: "—"
test: test/endpoint/admin/claims.test.ts
dependsOn:
  - POST /admin/claims/{id}/inspect
  - POST /admin/claims/{id}/transition
settings: []
i18n: n/a
notes: "A decision cannot be made twice — sequentially. Two at the same moment both succeed (#1029)."
---

# POST /admin/claims/{id}/decide — scenarios

- **Auth:** admin · **Permission:** `claims.process`
- **Test:** `test/endpoint/admin/claims.test.ts`

## What a decision costs, and why it is refused rather than overwritten

Accepting an item restocks a piece and returns money; rejecting it sends the customer a reason. Both run
at finalisation, from the item's recorded outcome. Re-deciding after the effects have run would restock
or refund twice, so `decideClaimItem` refuses an item that is not `PENDING` instead of updating it —
409, naming the item and the outcome it already carries.

## 🔴 That refusal holds only when the two requests are sequential (#1029)

The precondition is read outside the write. `claim.items.find(...)` and the `outcome !== "PENDING"`
check happen before the transaction, and the `update` inside it carries no precondition of its own, so
two requests that both read `PENDING` both write.

S3 sends them at the same moment and records what actually happens: **both 200**, one decision silently
overwritten, and — the part that matters more — **two change records both claiming `PENDING -> …`**, in
two incompatible directions, on an item that was PENDING once. `ClaimItem` is tracked precisely because
"who decided this and on what grounds" is the question a dispute asks.

🔴 A **sequential** version of this scenario passes against the defect. It is S2, it is worth having, and
it is not evidence about S3. Anyone repairing #1029 should check that S3 is the test that goes green.

## AC4: a rejection without a reason is refused, and whitespace is not a reason

The reason travels to the customer, and a refusal without one is the worst message to receive. The check
is on the **trimmed** value, so S4 sends both an omitted field and a string of spaces: a test that only
omitted it would pass against a check that merely looked for presence.

## The accepted quantity is clamped, not trusted

`Math.min(Math.max(1, trunc(acceptedQty ?? requestedQty)), requestedQty)` — an operator cannot accept
more than was claimed, and a rejection accepts nothing regardless of what was sent. S6 asks for more
than the requested quantity and asserts the stored figure, because a clamp that only ever sees valid
input is a clamp nobody has tested.

## Not applicable

- `feature-gate`, `ratelimit`, `locale` — no flag, not rate-limited, nothing translated.
- `ownership` — the organisation reach, in `test/integration/claim-organization-scope.test.ts` (#692).

## Scenarios

| #   | Given / When                                                                    | Then                                                                                                                          | Class      |
| --- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | One item accepted with a quantity, another rejected with a reason, on one claim | 200 each; read back, the two items carry different outcomes and their own reasons                                             | happy      |
| S2  | A second decision on an item already decided                                    | 409 naming the item and its outcome, and the item is unchanged (AC2)                                                          | conflict   |
| S3  | 🔴 Two decisions on one `PENDING` item, sent at the same moment                 | both 200; one outcome wins and the other is lost; two change records both claim `PENDING -> …` (#1029)                        | conflict   |
| S4  | 🔴 `REJECTED` with the reason omitted, then with whitespace only                | 422 both times, naming `rejectedReason`, and the item is still `PENDING` after each (AC4)                                     | validation |
| S5  | 🔴 A decision by a named operator                                               | a `claim_item` change record naming that operator, that item, and `outcome`/`acceptedQty` with their old and new values (AC7) | round-trip |
| S6  | `acceptedQty` above the requested quantity; and a rejection carrying one        | clamped to the requested quantity; a rejection stores 0 whatever was sent                                                     | validation |
| S7  | A decision while the claim is still `raised`                                    | 409 naming the state, and the item is unchanged                                                                               | conflict   |
| S8  | An item id from a different claim, and an id never issued                       | 404 to both, identical bodies                                                                                                 | notfound   |
| S9  | `outcome: "MAYBE"`; then `claimItemId` omitted; then an unknown field           | 400 each, `details.fields` naming the field                                                                                   | validation |
| S10 | No cookie, then a garbage token                                                 | 401 both times, and nothing written                                                                                           | unauth     |
| S11 | An operator holding `orders:manage` and not `claims:manage`                     | 403, and nothing written                                                                                                      | forbidden  |
