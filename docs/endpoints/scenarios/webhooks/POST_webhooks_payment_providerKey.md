---
id: POST /webhooks/payment/{providerKey}
auth: machine
feature: "—"
test: test/endpoint/webhooks/payment.test.ts
dependsOn:
  - POST /checkout/{orderId}/pay
settings:
  - PAYMENT_WEBHOOK_SECRET
i18n: n/a
notes: "🔴 Answers 202 to everything past the signature — including a concurrent double settlement (#884)."
perf:
  notBenchable: "every request must carry a valid HMAC over its own body; a load test measures the signer"
---

# POST /webhooks/payment/{providerKey} — scenarios

- **Auth:** machine · **Test:** `test/endpoint/webhooks/payment.test.ts`
- The gateway-agnostic twin of the Stripe webhook (M29 T29.25c): a redirect or async gateway posts
  here to confirm or fail a payment it knows by our `providerRef`.

## The four answers, and their order

The order of the checks is the security property:

| Situation                         | Answer                       | Decided before     |
| --------------------------------- | ---------------------------- | ------------------ |
| unknown/unregistered provider key | 404 `unknown_provider`       | any secret is read |
| no `PAYMENT_WEBHOOK_SECRET`       | 503 `webhook_not_configured` | any body is parsed |
| signature does not verify         | 401 `invalid_signature`      | any body is parsed |
| verified                          | 202 `accepted`               | —                  |

S3 asserts the first row twice — signed and unsigned — because the value of putting the 404 first is
that an unknown key cannot be used to learn whether the surface is armed. Two identical bodies is
the assertion; a single `toBe(404)` would not notice the difference.

This is the bundle's AC 2. It was worth recording that this endpoint met it while
`POST /webhooks/stripe` did not — #883, fixed in wave 5, and all four surfaces are now compared in
one scenario (`stripe.test.ts` S5d) rather than each describing the rule in its own file.

## 🔴 Where it is safer than its twin, and where it is not

**Safer:** it settles by `providerRef` and never writes a dedupe row it might race on, so a
redelivery — sequential or concurrent — always answers **202**. No 500, so no retry storm. S7 and S8.

**Not safer:** `settlePaymentByProviderRef` acts only when `settlePaymentTransaction` reports the row
`changed`, and `changed` is computed by reading the status and then updating it:

```ts
const current = await prisma.paymentTransaction.findUnique({ where: { id } });
if (current.status !== "PENDING" && current.status !== "CLAIMED") return { changed: false };
const transaction = await prisma.paymentTransaction.update({ where: { id }, data: { status, ... } });
return { transaction, changed: true };
```

Three concurrent callbacks all read `PENDING`, all update, and **all report `changed: true`**. The
row is right — one CONFIRMED transaction, every time. The consequences are not: measured over 8
races, the order collected **18 `paid` events where 8 is correct**, and the customer was sent the
confirmation two or three times.

Filed as **#884**. It is the same class as #882 in a different service, and it is quieter: every
response is a 202, so nothing surfaces at all.

### Why S7 counts across four races rather than asserting one

How many of the three callbacks win varies between two and three; that the race happens does not. A
single-run assertion on a fixed count would be flaky in one direction and vacuous in the other, so
S7 races four times and asserts the **total** — four is correct, and a fix makes it exactly four.

That is the shape a non-deterministic defect needs: pin the invariant, not the symptom.

## Everything past the signature is a 202, deliberately

An unknown `providerRef`, a status word this system has no mapping for, an unparseable body and an
empty body all answer 202 and change nothing (S9, S10, S11). Two reasons, and only the first is
obvious:

- A gateway's retry must never see an error for something already handled or irrelevant.
- Another tenant's traffic, or a provider posting a shape we do not read, must not be able to 500
  this endpoint. That is the bundle's AC 4, and it is asserted over the rows: S10 checks the
  transaction is still PENDING rather than trusting the status code.

## What the lenses produced

- **The security lens** asked whether all providers sharing one `PAYMENT_WEBHOOK_SECRET` means one
  gateway's leak signs another's callbacks. It does, within this route — the key selects the
  provider, the secret is instance-wide. Recorded rather than filed: no built-in provider posts here
  yet, and the per-channel secret the notification surface uses is the shape to copy when one does.
  S6 asserts what _is_ separated: the carrier surface's secret does not sign this one.
- **The finance lens** asked whether a `FAILED` callback can make an order unpayable. It cannot — the
  order is left PENDING on purpose (#734), which S2 asserts, because a declined card is a reason to
  try another card.

| #   | Given / When                                           | Then                                                               | Class              |
| --- | ------------------------------------------------------ | ------------------------------------------------------------------ | ------------------ |
| S1  | a verified confirmation naming a real ref              | 202; the transaction is CONFIRMED and the order PAID               | happy + round-trip |
| S2  | a verified `declined`                                  | 202; the transaction FAILED; the order is **not** made unpayable   | happy              |
| S3  | an unknown provider key, signed and unsigned           | 404 both, byte-identical — decided before any secret is read       | notfound           |
| S4  | 🔴 no `PAYMENT_WEBHOOK_SECRET` vs a forged signature   | 503 vs 401 — distinguishable, which is AC 2                        | conflict           |
| S5  | 🔴 a valid signature over a MODIFIED body              | 401; nothing settles and the order is not paid by a forgery (AC 1) | validation         |
| S6  | the carrier surface's secret, then no signature at all | 401 both                                                           | unauth             |
| S7  | 🔴 three concurrent redeliveries, four times over      | all 202; **more `paid` events than races** (#884)                  | conflict           |
| S8  | the same callback twice, sequentially                  | 202; one `paid` event and no further notifications                 | conflict           |
| S9  | a verified callback naming a ref from another system   | 202 and no writes (AC 4)                                           | notfound           |
| S10 | an unmapped status word, then an unreadable body       | 202 both; the transaction stays PENDING                            | validation         |
| S11 | an empty body, correctly signed                        | 202; nothing is created                                            | validation         |
| S12 | 🔴 the verifier's source                               | uses `timingSafeEqual`, never `===` on the digest (AC 1)           | validation         |

## 🔴 A confirmation says how much (M81 T81.8, D81.6)

The payload is `{ providerRef, status, amountMinor, currencyCode, bankRef? }`. A confirmation is
settled only when its amount and currency are the attempt's. Another amount, another currency, or
none at all is answered 202 like everything past the signature, and settles nothing: the attempt
keeps its status, is flagged `payments.amount_mismatch`, and ops is told once. Before 1.2.0 a signed
`{ providerRef, status: "confirmed" }` settled whatever the attempt was for.

A `status` or `providerRef` that is not text is no word and no reference: 202, nothing done (F-164).
A notice without `bankRef` leaves the stored one; one that names it replaces it (F-165).

| #   | Given / When                                                               | Then                                                          | Test                                                 |
| --- | -------------------------------------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------- |
| S13 | 🔴 AC4: a verified confirmation naming another amount, or another currency | 202; nothing settles; the kind is not told; flagged; ops told | `test/endpoint/payments/confirmation-amount.test.ts` |
| S14 | 🔴 AC4: a verified confirmation with no amount                             | the same, and the notice is not sent a second time            | `test/endpoint/payments/confirmation-amount.test.ts` |

## 🔴 A confirmation is applied or put before an operator (review P2)

Every answer past the signature is still 202. What changed is what a confirmation does to an
attempt that is not open, which used to be nothing:

| #   | Given / When                                                                                                                  | Then                                                                                                                          | Test                                        |
| --- | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| S15 | 🔴 `failed` for an attempt, then `confirmed` for its amount                                                                   | 202; the `FAILED` attempt is `CONFIRMED` and the order is PAID                                                                | `test/integration/payments-webhook.test.ts` |
| S16 | 🔴 `confirmed` for a second attempt of an order already paid                                                                  | 202; the attempt is `CONFIRMED` and marked `payments.not_applied`; one `paid` event                                           | `test/integration/payments-webhook.test.ts` |
| S17 | `confirmed` for an order its workflow can no longer take to paid                                                              | 202; `CONFIRMED` and marked `payments.not_applied`; the order is not paid                                                     | `test/integration/payments-webhook.test.ts` |
| S18 | 🔴 a verified callback on one provider's URL naming an attempt of ANOTHER provider, both directions, `confirmed` and `failed` | 202; nothing settles and the attempt is not marked; a warning names both providers; the right URL then settles it (review P5) | `test/integration/payments-webhook.test.ts` |

One secret (`PAYMENT_WEBHOOK_SECRET`) arms this surface for every provider, so the provider in the
URL is the only thing that says whose word a payload is. Until S18 held, the attempt was found by
its reference alone: whoever could sign for one gateway confirmed an attempt started through
another by naming it (its amount was still compared).

**Not applicable:** `forbidden`, `ownership`, `list`, `feature-gate`, `locale` (a machine surface
with a fixed JSON body), `pii` (the response is `{"accepted":true}` or a fixed error word),
`ratelimit` (no bespoke ceiling — throttling a gateway drops payment signals).
