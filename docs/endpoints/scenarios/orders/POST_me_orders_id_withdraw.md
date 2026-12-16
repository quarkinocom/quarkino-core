---
id: POST /me/orders/{id}/withdraw
auth: user
feature: "—"
test: test/endpoint/orders/withdraw.test.ts
dependsOn:
  - GET /me/orders/{id}
settings:
  - "ClaimReason(withdrawal).deadlineDays — the window, as data"
i18n: per-locale
notes: "🔴 The window is measured from the `delivered` OrderEvent alone. A state change does not open it."
---

# POST /me/orders/{id}/withdraw — scenarios

- **Auth:** user · **Test:** `test/endpoint/orders/withdraw.test.ts`
- **Bundle AC 2:** the 14-day window is enforced against the order's own timestamps — inside
  succeeds, one day outside is refused — with no reliance on the current wall clock beyond the test's
  own control.

## The fourteen days are no longer a constant

`WITHDRAWAL_WINDOW_DAYS = 14` is gone. M40 T40.1f moved the window onto the `withdrawal`
`ClaimReason`'s own `deadlineDays`, so a shop changes its return window without a deploy, and a
reason that should have no deadline — an authenticity claim — can say so.

What survives is the reason **key**: this endpoint's contract says "a withdrawal", not "whichever
reason happens to be first". The scenarios read `deadlineDays` from the seeded row rather than
hard-coding 14 in the test. A test that repeated the number would keep passing after an owner changed
it, and would then be asserting the test's opinion of the window rather than the shop's.

**The bundle's AC says "14-day", and the seed is what makes that true.** It is a premise worth
naming, not a constant to assert twice.

## 🔴 The window is measured from the delivery EVENT, and only from it

`deliveredAt(order)` reads the `createdAt` of the order's `delivered` `OrderEvent`. Not `paidAt`, not
the order date, not the state. The comment in `claim.service.ts` gives the reason: an order with no
delivery event has **no** window rather than a window measured from a date nobody recorded — a
difference that only surfaces in a dispute, which is exactly when it matters.

This has two consequences for how the scenarios are built:

- **AC 2 needs no fake clock.** The test moves the event row and leaves the real clock alone, which
  is what "the order's own timestamps" means. `deliverMinutesAgo` is the whole apparatus.
- **A fixture that only set `stateKey: "delivered"` would be a trap.** It would never reach the
  window check, and every window scenario would pass for the wrong reason. **S6 exists to make that
  impossible**: it sets the state with no event behind it and requires a 409. If the service ever
  starts measuring from the state, S6 goes red and says so.

## The boundary is asserted to the minute, not to the day

"Thirteen days works and twenty does not" is true of a window of any length between them. S3 puts
the two cases one minute apart on either side of the same edge: `deadlineDays × 24 × 60 − 1` minutes
ago is accepted, `+ 1` is refused. That pins the edge itself, which is what AC 2 is about.

## Exactly one record of the intent

The endpoint used to write an `OrderEvent`, send an email and return a deadline it computed —
no record, no process, no queue, so "where has my return got to" had no answer anywhere. It now
raises a real `Claim` with a reference and a lifecycle, and the legacy event is **gone**, not kept
beside it: two records of the same intent is how a support team learns to distrust the system
(T40.1f AC 5).

S8 asserts that over the rows. It has to: `events` left the customer's order shape in M50, so an
assertion against the response would have been vacuous and would have stayed green indefinitely.

## The response shape did not move, and that is deliberate

The storefront reads `withdrawal.deadline` and `withdrawal.notes`, and the refusals keep the same
keys and the same `days` parameter. S12 asserts the withdrawal object has exactly those two keys —
the claim's own workflow state is the operator's business.

## What the lenses produced

- **The customer lens** asked what happens to a partial return: `requestWithdrawal` claims **every**
  line, so a customer who has already claimed one item through the claims endpoint gets a 409 for the
  whole order. That is documented in the service ("a customer who wants to return part of an order
  uses the claim endpoint, which does") and the refusal names the item. Dismissed as a defect,
  recorded because the message is the only thing that makes it discoverable.
- **The operator lens** asked whether cancellation and withdrawal should be one flow. The service
  answers in a comment written for exactly this reader: a withdrawal is a post-delivery **return**, a
  cancellation is a pre-dispatch **stop**; they look alike and are not.

| #   | Given / When                                              | Then                                                                                 | Class              |
| --- | --------------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| S1  | delivered 3 days ago, with a reason                       | 200 with a deadline and notes; a `withdrawal` Claim exists carrying the note         | happy + round-trip |
| S2  | delivered yesterday, no reason                            | 200; one `ClaimItem` per order line — the endpoint means the whole order             | happy + round-trip |
| S3  | 🔴 one minute inside the window, then one minute outside  | 200 then 409 naming the window; the refusal wrote no claim (AC 2)                    | conflict           |
| S4  | delivered 5 days ago                                      | the deadline is **delivery + window**, not today + window                            | happy              |
| S5  | a paid order that was never delivered                     | 409 naming delivery; no claim written                                                | conflict           |
| S6  | 🔴 `stateKey: "delivered"` with **no** delivery event     | 409 — the state does not open the window, the event does                             | conflict           |
| S7  | withdrawing twice                                         | 409; still exactly one claim                                                         | conflict           |
| S8  | 🔴 a successful withdrawal                                | **no** `withdrawal_requested` OrderEvent, and one Claim — asserted over the rows     | round-trip         |
| S9  | another customer's order, and an unknown id               | 404 both, byte-identical; no claim against the foreign order                         | ownership          |
| S10 | this customer's own `draft`                               | 404                                                                                  | notfound           |
| S11 | no cookie, a garbage token, then an undeclared body field | 401, 401, then 400 naming the field; no claim written                                | unauth, validation |
| S12 | a successful withdrawal                                   | no credential material; no `events`; `withdrawal` has exactly `deadline` and `notes` | pii                |

**Not applicable:** `forbidden` (no capability to lack), `list`, `feature-gate` (not gated),
`ratelimit` (the `authenticated-write` tier default, no bespoke ceiling).
