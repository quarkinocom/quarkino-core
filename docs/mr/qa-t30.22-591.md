# T30.22 — Signed machine webhooks

Closes #591.

Four endpoints, four scenario documents, 47 scenarios in four test files.

## ⚠️ Read this first: the issue was short of its own contract, and has since been repaired

**When this bundle was picked up, GitLab issue #591 carried four acceptance criteria. The milestone
section it was generated from carries six.** Its goal also said "The **three** inbound machine
surfaces" above a checklist of four, and omitted `notification.routes.ts` from its affected files —
while the checklist listed all four endpoints.

The issue's criteria have since been restored to six (#880). Its goal prose still says three
surfaces. Nothing about this branch changes either way: it was worked to the document's six from the
start, which is why the two restored criteria already have scenarios.

This bundle is worked to the **document's six**. AC 5 (the receipt callback answers byte-identically
for a known and an unknown attempt) and AC 6 (a receipt arriving before its attempt is parked and
swept, and is terminal after 24 hours) are the two that were missing, and they are the two sharpest
criteria in the bundle.

Comparing every T30 issue against its milestone section found **seven issues carrying fewer criteria
than their source, 24 criteria in total, and in every case the issue has fewer, never more.** Six are
byte-identical prefixes — a tail dropped at generation. One (#614) has the right count and the wrong
content, because its section was revised later and the issue was not regenerated. Filed as **#880**,
with the check that would catch it; six of the seven were unclaimed when it was filed.

## The headline

🔴 **Two concurrent deliveries of one Stripe event settle the order twice, email the customer twice,
and answer 500 so Stripe retries** (#882).

```
three concurrent deliveries of ONE event id, 5 runs each way
  order cannot produce an invoice → 500,500,200 · 3 paid events · 6 notifications
  order can    produce an invoice → 500,500,200 · 1 paid event  · 2 notifications
```

The second row is not the code being careful. `OrderEffectRun` names what stopped it —
`effect.issue_invoice` FAILED twice on `tx.legalDocument.create()` — so **a triple settlement is
prevented, accidentally, by a uniqueness constraint in the invoicing subsystem**, and that constraint
is absent for exactly the orders that cannot produce an invoice. On a modern order it looks correct.

The rule it breaks is already written in this repository, in `receipts.service.ts`: _"Check-then-insert
is the canonical webhook race and it loses under exactly the concurrency a retrying provider
produces."_ The notification receipt path follows it. The money path does not.

## Acceptance criteria (the document's six)

| AC                                                                                                                     | Verdict                                                | Where                                                                |
| ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | -------------------------------------------------------------------- |
| 1 — signature over the **raw** body; a valid signature over modified content fails; verification is constant-time      | ✅ met, all four                                       | S3/S5/S7 per file, plus a source-level assertion                     |
| 2 — unknown key 404, missing secret 503, distinguishable, neither leaking whether the payload was well-formed          | ⚠️ met by three; **Stripe answers 400 to both** (#883) | `payment` S3–S4, `carrier` S3–S4, `notifications` S5–S6, `stripe` S5 |
| 3 — redelivery is idempotent: one state change, one ledger entry, one notification, over the rows                      | ❌ **not met** on either payment surface (#882, #884)  | `stripe` S6–S9, `payment` S7–S8                                      |
| 4 — a verified event for an unknown reference is accepted and does nothing                                             | ✅ met, all four                                       | `stripe` S10, `payment` S9, `carrier` S8, `notifications` S11        |
| 5 — the receipt callback answers byte-identically for a known and an unknown attempt, compared between two responses   | ✅ met                                                 | `notifications` S3–S4                                                |
| 6 — a receipt arriving early is parked and swept to the same state; one unplaceable after 24 h is terminal and visible | ✅ met                                                 | `notifications` S9–S10                                               |

AC 3's failures are **asserted as the product behaves**, with the issue linked and the invert
instruction in the failure message:

```
issue #882 appears fixed — the settle transition no longer runs more than once;
invert this assertion and require exactly 1
```

⚠️ **Merge-order hazard**, the same one as !167 and !169: if #882, #883 or #884 is fixed before this
merges, those scenarios go red by design. The branch is the thing that has to move.

## Issues filed

| Issue    | Priority | What                                                                                                                                                                        |
| -------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **#882** | critical | A concurrent Stripe redelivery settles the order three times, sends six notifications, and 500s twice so Stripe retries                                                     |
| **#884** | high     | `settlePaymentTransaction` decides `changed` with a read-then-write, so a concurrent callback drives one order to paid two or three times — silently, every response is 202 |
| **#880** | high     | Seven M30 issues carry fewer acceptance criteria than their milestone section — 24 lost                                                                                     |
| **#883** | medium   | The Stripe webhook answers a missing secret and a forged signature identically                                                                                              |

The same read-then-write shape appears three times on the payment path — `webhookEventExists` then
`recordWebhookEvent`, `findUnique` then `update` in the settlement, `findFirst` then `create` in the
invoice issuer. The one path that follows the stated rule is the notification receipt. That pattern
is on #884 rather than split across three issues.

## The fast check

```
npm run typecheck                        clean — tsc across four tsconfigs
npx vitest run test/endpoint/webhooks     4 files · 47 tests
npx vitest run test/endpoint/_meta/      21 files · 146 tests
```

## Sabotage — eight runs, every 🔴 scenario made to fail

| Sabotage                                             | Went red                               |
| ---------------------------------------------------- | -------------------------------------- |
| `constructWebhookEvent` stops comparing the digest   | stripe S3, S4, S13                     |
| the payment verifier always agrees                   | payment S4, S5, S6, S12                |
| the carrier verifier always agrees                   | carrier S4, S5, S7, S10                |
| the receipt verifier always agrees                   | notifications S6, S7, S8, S12          |
| the receipt endpoint 404s an **unparseable payload** | notifications S4 only — **and not S3** |
| the receipt endpoint 404s an **unknown attempt**     | notifications S3, S9, S10, S11         |
| the Stripe dedupe table is not consulted             | stripe S6, S8                          |
| parked receipts are never applied                    | notifications S1, S2, S9               |

The fifth row is the one worth keeping. My first attempt at the AC 5 oracle sabotage refused an
unparseable body, which is a different thing from an unknown attempt — a body naming a stranger's
attempt parses perfectly well. It reddened S4 and left S3, the actual oracle control, green. Retargeted
at `outcome === "parked"`, it took S3 and three others. **A sabotage that misses its target reads
exactly like a scenario that does not catch anything**, and the only difference is knowing which line
you meant to break.

## Decisions recorded in the documents

- **The signature fixture takes a string, never an object.** A signature built from an object and a
  payload serialised separately agree by luck and stop agreeing when key order moves. The same string
  is signed and sent.
- **Constant-time is asserted at the source**, on the T30.8 precedent: the noise through
  `app.inject` is orders of magnitude above the signal, so what is asserted is that the verifier
  contains `timingSafeEqual` and does not compare the digest with `===`.
- **The tampering scenarios send a well-formed 64-character hex digest**, asserted as such, so the
  refusal comes from the digest comparison rather than from the length guard in front of it. A
  malformed signature would prove only that the length check works. (My first draft justified this
  with body length, which is irrelevant — the guard compares signatures.)
- **AC 5's header comparison excludes three volatile headers by name.** `x-ratelimit-remaining`
  decrements per request and cannot be identical between two of them. Comparing bodies and calling
  that "headers" would be the weaker check wearing the stronger claim's label.
- **The oracle comparison is made non-vacuous**: S3 also asserts the two calls took different paths,
  or byte-identity is satisfied by an endpoint that does nothing.
- **The carrier no-op is asserted over the rows.** A scenario that checked only the 202 would keep
  passing on the day somebody wires a provider to the seam.
- **`payment` S7 counts across four races rather than asserting one.** Two or three of the three
  callbacks win; that the race happens does not vary. Pin the invariant, not the symptom.
- **The receipt race and sweep are not re-implemented** — `test/integration/notification-receipt-webhook.test.ts`
  drives both directly and is referenced. Two tests of one rule disagree the day the rule changes.

## Files

```
docs/endpoints/scenarios/webhooks/POST_webhooks_stripe.md                   13 scenarios
docs/endpoints/scenarios/webhooks/POST_webhooks_payment_providerKey.md      12
docs/endpoints/scenarios/webhooks/POST_webhooks_carrier_providerKey.md      10
docs/endpoints/scenarios/webhooks/POST_webhooks_notifications_providerKey.md 12
test/endpoint/webhooks/_fixtures.ts
test/endpoint/webhooks/stripe.test.ts                                       13 tests
test/endpoint/webhooks/payment.test.ts                                      12
test/endpoint/webhooks/carrier.test.ts                                      10
test/endpoint/webhooks/notifications.test.ts                                12
```

No file outside lane L2 was touched. `perf.notBenchable` is declared on all four: every request must
carry a valid HMAC over its own body, so a load test measures the signer rather than the endpoint.
