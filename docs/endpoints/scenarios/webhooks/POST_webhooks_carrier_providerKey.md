---
id: POST /webhooks/carrier/{providerKey}
auth: machine
feature: "—"
test: test/endpoint/webhooks/carrier.test.ts
dependsOn: []
settings:
  - SHIPPING_WEBHOOK_SECRET
i18n: n/a
notes: "A declared seam with no consumer. Its whole behaviour is its refusals, and the no-op is asserted over the rows."
perf:
  notBenchable: "every request must carry a valid HMAC over its own body; a load test measures the signer"
---

# POST /webhooks/carrier/{providerKey} — scenarios

- **Auth:** machine · **Test:** `test/endpoint/webhooks/carrier.test.ts`

## An endpoint that deliberately does nothing

M29 T29.23 declared the inbound half of the carrier seam without implementing it, so a real carrier
can push tracking updates without new routing. No provider consumes it today: a verified callback is
a 202 and a no-op.

That makes the whole of this endpoint's _current_ behaviour its **refusals**, and they are the part
that has to be right before anybody wires a provider to it. An unarmed surface, a forged signature
and an unknown carrier key are the three things a real integration will meet on its first day.

## 🔴 Why the no-op is asserted over the rows

S6 sends a verified callback naming a **real order** and claiming it was delivered, then asserts the
order count, the event count and the order's own `stateKey` are all unchanged.

A scenario that only checked the 202 would keep passing on the day somebody implements dispatch —
and would then be asserting nothing about a seam that had started writing to orders on a machine's
say-so. This is the shape the lane contract calls green for the wrong reason, and the fix is cheap:
name the rows now, so the scenario has to be rewritten _deliberately_ when the behaviour changes.

## The signature check is real, and the test proves it is the digest that refuses

S5 signs an honest body and sends a tampered one. The signature sent is a well-formed 64-character
hex digest, asserted as such, so `verifySignature`'s length guard passes and the refusal comes from
`timingSafeEqual` rather than from the short-circuit in front of it.

That distinction matters: a test using a malformed signature proves only that the length check
works, which is not the property AC 1 is about.

## The redelivery scenario is raced, not repeated

S9 sends three concurrent callbacks rather than three sequential ones, on the precedent of #882 — a
sequential loop passes against implementations a race does not. There is nothing to settle here, so
what it asserts is that the seam stays a no-op under concurrency and that no request 500s.

| #   | Given / When                                             | Then                                                                 | Class      |
| --- | -------------------------------------------------------- | -------------------------------------------------------------------- | ---------- |
| S1  | a verified tracking callback                             | 202 `{accepted:true}`                                                | happy      |
| S2  | a verified callback of a different shape                 | 202 — nothing parses the payload, and the scenario records that      | happy      |
| S3  | an unknown carrier key, signed and unsigned              | 404 both, byte-identical — decided before any secret is read         | notfound   |
| S4  | 🔴 no `SHIPPING_WEBHOOK_SECRET` vs a forged signature    | 503 vs 401 — distinguishable, which is AC 2                          | conflict   |
| S5  | 🔴 a valid signature over a MODIFIED body                | 401, and the digest is what refuses it (AC 1)                        | validation |
| S6  | 🔴 a verified callback naming a real order as delivered  | 202 and **nothing changes** — asserted over the rows, not the status | round-trip |
| S7  | the payment surface's secret, no signature, empty string | 401 all three                                                        | unauth     |
| S8  | an unreadable body, then an empty one                    | 202 both — an unrelated provider cannot 500 this endpoint (AC 4)     | validation |
| S9  | three concurrent redeliveries                            | 202 each; still no order events (AC 3)                               | conflict   |
| S10 | 🔴 the verifier's source                                 | uses `timingSafeEqual`, never `===` on the digest (AC 1)             | validation |

**Not applicable:** `forbidden`, `ownership`, `list`, `feature-gate`, `locale` (a machine surface
with a fixed JSON body), `pii` (the response carries a boolean or a fixed error word), `ratelimit`
(no bespoke ceiling; throttling a carrier drops tracking updates).
