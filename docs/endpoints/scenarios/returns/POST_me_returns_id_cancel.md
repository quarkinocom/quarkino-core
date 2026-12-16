---
id: POST /me/returns/{id}/cancel
auth: user
feature: "—"
test: test/endpoint/returns/claims.test.ts
dependsOn:
  - POST /me/orders/{id}/claims
  - POST /auth/otp/verify
settings: []
i18n: n/a
notes: "Ownership is checked BEFORE the state, or the refusals become a state oracle over somebody else's return."
---

# POST /me/returns/{id}/cancel — scenarios

- **Auth:** user · **Permission:** none beyond owning the claim
- **Test:** `test/endpoint/returns/claims.test.ts`

## 🔴 The order of the two checks is the security property

The handler reads the claim as the caller's own **first**, and only then asks whether the workflow
offers the customer a way out. Reversed, the refusals become an oracle: a stranger would get a 409
naming `received` for a claim that has moved and a 404 for one that has not, which reads the state of
somebody else's return one probe at a time.

S5 is the scenario, and writing a **precise** sabotage for it mattered more than usual. The obvious
one — replace the ownership read with a raw lookup — reddens four scenarios, and four reds would
support the wrong conclusion that all four cover the ordering. The instrument that isolates it keeps
`findOwnedClaim` exactly as it is and only **moves it below** the state check: everything else about
the handler is unchanged, so whatever reddens is reddening on the order. One red, S5.

That is the rule stated generally: when a function does two things, sabotage it into doing one of
them wrong rather than into not existing.

## Only while it is still raised, and the refusal says which state

Once the goods are with us, finishing the decision is ours. The 409 carries the state the claim
reached, because "no" without a reason sends the customer to support — and because a storefront
rendering "we already have your item" is a different message from "this return was rejected".

## 🔴 Two confirm checks that both answer 4xx and are not the same check

`confirm` is required by the body schema, so omitting it is a 400. Sending `false` satisfies the
schema and must still be refused — the `guard.customer_confirmed` guard on the transition is what
decides, and a one-click cancel is the thing it exists to prevent. A test that only omitted the field
would exercise the schema and report the guard as covered. S4 sends both and asserts the claim is
still raised after each.

## Scenarios

| #   | Given / When                                                                                                                         | Then                                                                                                       | Class      |
| --- | ------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | 🔴 A raised claim withdrawn by its owner with `confirm: true`                                                                        | 200 with the claim in `cancelled`; the row says `cancelled` and carries a `resolvedAt`                     | round-trip |
| S2  | 🔴 A claim that has moved to `received`                                                                                              | 409 naming `received`, and the claim is still `received` — the refused attempt moved nothing               | conflict   |
| S3  | A withdrawn claim's line claimed again                                                                                               | 201 — asserted on the raise document, because the rule lives in the already-claimed query rather than here | happy      |
| S4  | 🔴 `confirm` omitted, then `confirm: false`                                                                                          | 400 naming the field; then a refusal; and the claim is still `raised` after both                           | validation |
| S5  | 🔴 A stranger cancelling two of another customer's claims — one still raised, one moved to `received` — and an id that never existed | 404 to all three, all three bodies identical, and neither claim moves                                      | ownership  |
| S6  | No session                                                                                                                           | 401, and the claim is still `raised`                                                                       | unauth     |

**Not applicable.** `notfound` is folded into S5, which is the point of that scenario. `forbidden` —
there is no 403 here; a claim that is not the caller's does not exist as far as this route is
concerned. `feature-gate` — not behind a flag. `locale` — the refusal is a keyed message the
storefront renders. `list` — a single row. `pii` — the response is the caller's own claim.
`ratelimit` — not metered; the write is idempotent in effect, since a second cancel of a cancelled
claim is S2's refusal.

## Perf

`pending`. Benchmarking is serial and belongs to the coordinator.
