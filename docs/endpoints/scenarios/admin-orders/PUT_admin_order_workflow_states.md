---
id: PUT /admin/order-workflow/states
auth: admin
feature: "—"
test: test/endpoint/admin/orders-and-workflow.test.ts
dependsOn: [GET /admin/order-workflow/]
settings: []
i18n: error messages only
notes: "Upsert by key. A state nothing leads to yet is REPORTED, not refused — you must be able to create the destination before the edge. `category` is a closed enum of five."
---

# PUT /admin/order-workflow/states — adding a rung to the ladder

- **Tier:** 3 · **Auth:** admin (`order_workflow.config`)
- **Test:** `test/endpoint/admin/orders-and-workflow.test.ts`

## Creating an unreachable state is allowed, on purpose

A state with no route in is reported rather than refused, because the alternative makes the two-step
workflow edit impossible: you cannot add the edge before the destination exists. The coherence rules
that _do_ refuse — an edge change that strands a state, a second rule for a move that already has one
— are asserted in `test/integration/order-workflow.test.ts` under AC8/AC13 and are not repeated here.

This is the acceptance criterion 1 endpoint: an admin-seeded state must become usable with no deploy.
S1 proves the whole chain in one scenario — seed the state, seed the edge, then move a live order
onto it — because proving the three parts separately would not show that they compose, and composing
is the claim.

## The coherence check runs here, with exactly one rule excused

`saveOrderState` calls `assertGraphCoherent(nextStates, workflow.transitions, ["unreachable_state"])`.
The check runs on every state write and one rule is tolerated **by name** — which is what makes S5
true and makes it a decision rather than an oversight. S4 asserts both halves together: the excused
rule passes, and a non-excused one still refuses with 422.

A first draft of S4 assumed a state declaring `category: "REFUNDED"` with nothing refunding into it
would be refused. It is not — it is accepted, which is S5's principle applied to the category. The
refusal for that case belongs to the _transition_ write, where the effect that brings the category
about is what goes missing. Corrected here rather than left as written, because the difference is
exactly which endpoint an operator has to look at when the panel says no.

## 🔴 A PUT is a full replace of the flags, not a patch

Sending `{ key, name, category }` silently resets `paid`, `fulfilled`, `stockCommitted`,
`isInitial`, `isTerminal`, `isEntry` and `customerVisible` to their defaults. On a state the graph
depends on, the result is incoherent and the check refuses — so the safety net catches it, and the
hazard is real for any state whose flags the graph does not happen to constrain.

S4b is the counterpart and the recommended shape: read the state, change one field, write the whole
thing back. It asserts that a verbatim round-trip is a no-op, which is the property a client needs in
order to edit safely.

| #   | Given / When                                                             | Then                                                                                         | Class              |
| --- | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- | ------------------ |
| S1  | 🔴 seed a new state, seed an edge to it, move a live order onto it       | 200, 200, 200 — the order sits in a state that did not exist a moment ago (**AC1**)          | happy + round-trip |
| S2  | the same key sent twice with a different name                            | upsert: one row, the second name wins, no duplicate                                          | round-trip         |
| S3  | no `key`; `key: "Bad Key"`; `category: "NOPE"`; a stray property         | 400 `REQUEST_VALIDATION` each, naming the field                                              | validation         |
| S4  | 🔴 an unreachable state; then a `PUT` that omits a live state's flags    | 200 — unreachability is excused by name; then 422, the reset flags made the graph incoherent | validation         |
| S4b | a state read and written back verbatim                                   | 200 and nothing changes — the read/edit/write round-trip a client needs                      | round-trip         |
| S5  | a state nothing leads to yet                                             | 200 — reported, not refused; the edge comes second                                           | happy              |
| S6  | no cookie; an admin with `orders:manage` but not `order_workflow.config` | 401, 403 — reading the graph does not grant editing it                                       | unauth + forbidden |

**Not applicable:** `notfound` (upsert), `list`, `ownership`, `feature-gate`, `locale`, `pii`,
`ratelimit`.

## In the reader's language (#221)

Each of `problems` carries `messageKey` (`order_workflow.<code>`) and `message`, the problem told in the reader's language; `code` and `detail` are unchanged, bar `no_initial_state`, whose `detail` is now empty (`test/integration/order-workflow.test.ts`).
