---
id: POST /admin/refund-attempts/{id}/resolve
auth: admin
feature: "—"
test: test/endpoint/admin/refund-attempts.test.ts
dependsOn:
  - GET /admin/refund-attempts/
settings: []
i18n: n/a
notes: "🔴 Not a release button. An operator records what a statement said; the money follows from that, and `answeredAt` stays NULL forever."
---

# POST /admin/refund-attempts/{id}/resolve — scenarios

- **Auth:** admin · `orders.refund_resolve.create`
- **Depends on:** `GET /admin/refund-attempts/`
- **Test:** `test/endpoint/admin/refund-attempts.test.ts`

## The two words in the body are findings, not verbs

`SUCCEEDED` and `FAILED` describe what the provider's statement said. Neither is "release". A verb
here would make this a button that gives money back, and the whole point of the design is that an
operator records what they **found out** and the money follows from that.

Which produces the asymmetry the first criterion asks for, and it is worth stating because it reads
backwards:

- **FAILED** releases the claim, and `Order.refundedCents` falls by exactly the attempt's amount. The
  refund did not happen, so the money is refundable again.
- **SUCCEEDED** moves nothing at all. The refund did happen; the claim already accounts for it.

"The operator confirmed it" sounds like something that ought to change a number, and it is the case
where nothing changes. Both are asserted, because a test of the FAILED path alone would pass against
an implementation that released on either answer.

## 🔴 A human decision must never read as the gateway's own

`answeredAt` means the gateway told us. `resolvedAt` means a person decided. They are never both set,
and nothing in this path writes `answeredAt` — the gateway never answered, which is the entire
premise of the attempt being here.

The scenario asserts the four together: the actor, the timestamp, the evidence note, and
`answeredAt` still null. Together rather than separately, because a row that carried a human's
decision under the gateway's own timestamp is a **defect**, not an omission — every later
reconciliation would treat it as provider-confirmed and never look again.

A sabotage stamping `answeredAt` alongside `resolvedAt` turns exactly that scenario red.

## An escape hatch, not a way to rewrite history

An attempt already `SUCCEEDED` or `FAILED` is refused, and refused **by message key**:
`refund_resolution.already_terminal`. A 409 alone cannot be told from "no such attempt" by the second
operator who arrives a minute after the first — and that is the whole population of people who will
ever see this refusal.

Both terminal outcomes are asserted, not just the successful one. A guard written as
`if (outcome === "SUCCEEDED") refuse` looks right and lets a FAILED attempt be re-resolved.

## Two grants, and the separation is the point

Reading the queue is `orders.list` — the ordinary right to see what is happening to orders. Resolving
is `orders.refund_resolve.create`, which `orders:manage` does **not** cover.

Settling an attempt as FAILED makes money refundable again on a human's word about what a statement
said. The person who issued the refund should not also be the person whose word settles where it
went. The scenario builds both operators — one holding `orders:manage`, one holding
`order_refund_resolve:manage` as well — and asserts the first is refused and the second allowed. By
building them, never by reading a capability catalogue: a catalogue assertion tests the catalogue,
and the question is what the route gate does.

Collapsing the resolve gate onto the read gate turns that pair red, which is the proof that the
refusal is the **grant** and not merely the route.

## Where the concurrency case lives, and why it is not here

Two operators resolving the same attempt must release the claim **once**. That is asserted in
`test/integration/refund-resolution.test.ts`, raced at the service.

🔴 It is not asserted through two injected requests, and this is the criterion's own instruction. Two
requests injected into one Fastify instance serialise on the connection pool and pass against any
implementation — including one with no guard at all. The same shape was measured in T30.136, where
eight concurrent injected requests failed to distinguish an insert-and-catch from a check-then-insert
over three runs. A race a test cannot lose is not evidence.

| #   | Given / When                                             | Then                                                                                    | Class      |
| --- | -------------------------------------------------------- | --------------------------------------------------------------------------------------- | ---------- |
| S1  | 🔴 an `ERROR` attempt resolved FAILED                    | the claim is released and `refundedCents` falls by exactly the amount — AC 1            | round-trip |
| S2  | 🔴 the same attempt resolved SUCCEEDED                   | `refundedCents` does not move at all; the row becomes terminal — AC 1                   | round-trip |
| S3  | 🔴 any resolution                                        | actor, `resolvedAt`, note recorded **and** `answeredAt` still null — AC 2               | round-trip |
| S4  | a gateway reference typed by the operator                | recorded as `OPERATOR`, never as `GATEWAY` — AC 8                                       | round-trip |
| S5  | a blank note                                             | refused — a money decision with no evidence is the database access this replaces        | validation |
| S6  | 🔴 an attempt already SUCCEEDED                          | refused by message key `refund_resolution.already_terminal`, not by status alone — AC 3 | conflict   |
| S7  | 🔴 an attempt already FAILED                             | refused the same way — both terminal outcomes                                           | conflict   |
| S8  | 🔒 an operator holding `orders:manage` only              | 403 at the route gate — issuing a refund is not settling one — AC 6                     | forbidden  |
| S9  | 🔒 an operator holding the resolution grant              | allowed, so S8's refusal is the grant and not the route — AC 6                          | forbidden  |
| S10 | a guest                                                  | 401                                                                                     | unauth     |
| S11 | 🔴 another organisation's attempt, corpus asserted first | 404 rather than 403, and its money does not move — AC 7                                 | ownership  |
| S12 | 🔴 two operators, raced at the service                   | the claim is released once — in `test/integration/refund-resolution.test.ts` — AC 4     | conflict   |

**Not applicable:** `happy` beyond S1/S2 (there are exactly two outcomes and both are asserted),
`notfound` as a separate class (S11 is the 404, and it is an ownership case — an unknown id and
another organisation's id answer identically), `feature-gate`, `list`, `locale` (the refusal keys are
resolved through the standard envelope, asserted in `_conformance`), `pii` over the response body
(the payment's `providerRef` and idempotency key are absent, asserted on the queue which serves the
same projection), `ratelimit` (app default; not metered — recording a decision about a refund that
already happened reaches no gateway and spends nothing).

## A `PENDING` attempt is decided once no call can answer it (#254)

A process that died at the gateway leaves its attempt `PENDING`, and it is decided here like an `ERROR`.
Younger than 15 minutes it is **409** `refund_resolution.attempt_in_flight`: the call may still be running,
and an amount given back meanwhile could be refunded twice. An answer that still comes after the decision
writes nothing. Tested in `test/endpoint/admin/refund-attempts.test.ts` and
`test/integration/order-refund-concurrency.test.ts`.
