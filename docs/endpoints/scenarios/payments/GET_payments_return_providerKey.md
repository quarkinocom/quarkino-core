---
id: GET /payments/return/{providerKey}
auth: public
feature: payments
test: test/endpoint/payments/pay.test.ts
dependsOn:
  - POST /me/payments/
settings: []
i18n: n/a
notes: "🔴 A browser's return is not a payment. The query is handed to the gateway's own verification and what the GATEWAY answers decides, including for how much."
perf:
  notBenchable: "a verification call to a payment gateway, then a settle"
---

# GET /payments/return/{providerKey} — scenarios

- **Auth:** public (the browser comes back from the gateway with no session) · **Feature:** `payments`
- **Tests:** `test/endpoint/payments/pay.test.ts`, and for the amount
  `test/endpoint/payments/confirmation-amount.test.ts`

## 🔴 The query is a claim, the gateway's answer is the evidence

Anybody can request this URL with any reference. The provider's `completeReturn` asks the gateway,
and the settlement compares what the gateway confirmed with what the attempt was opened for (D81.6):
another amount, another currency or no amount at all settles nothing, flags the attempt
`payments.amount_mismatch` and tells ops once. The browser is then sent to the failure page: it is
never told "paid" for a payment that was not settled.

The answer is a 303 to the kind's own `returnUrl`, or to `/payments/result` on the storefront, with
`payment` and `status=paid|failed|cancelled`.

| #   | Given / When                                                     | Then                                                                       | Class        |
| --- | ---------------------------------------------------------------- | -------------------------------------------------------------------------- | ------------ |
| S1  | 🔴 AC2: the gateway confirms the attempt's amount                | `CONFIRMED`; the kind told once; 303 to the kind's page with `status=paid` | happy        |
| S2  | 🔴 AC3: the same return requested twice                          | settles once; the second answers what the first did                        | idempotency  |
| S3  | 🔴 AC5: a reference the gateway does not confirm                 | nothing settles; the record is still owed                                  | validation   |
| S4  | the payer cancelled at the gateway                               | `CANCELLED`; the kind told it closed; `status=cancelled`                   | happy        |
| S5  | the gateway declined                                             | `FAILED`; `status=failed`                                                  | happy        |
| S6  | 🔴 AC4: the gateway confirms another amount, or another currency | nothing settles; flagged; ops told once; **not** `status=paid`             | conflict     |
| S7  | an unknown provider; a provider that does not finish on a return | the same 404                                                               | notfound     |
| S8  | the `payments` feature off                                       | 404; nothing settles                                                       | feature-gate |

## 🔴 "paid" is said for a payment that is confirmed AND applied (review P2)

The status the browser is sent on with is read from the attempt the settlement left, not from what
the gateway said. Two cases changed with that rule:

| #   | Given / When                                                                                                              | Then                                                                                                                                                                                                | Held in                                          |
| --- | ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| S9  | 🔴 the attempt was `CANCELLED` or `FAILED` (the payer cancelled; an early return) and the gateway now confirms its amount | the attempt is `CONFIRMED`, the kind told once, `status=paid`                                                                                                                                       | `test/integration/payment-settle-late.test.ts`   |
| S10 | the same, for another amount                                                                                              | nothing reopens; flagged `payments.amount_mismatch`; `status=failed`                                                                                                                                | `test/integration/payment-settle-late.test.ts`   |
| S11 | 🔴 the record was already paid by another attempt                                                                         | the attempt is `CONFIRMED` and marked `payments.not_applied`; ops told once; **`status=failed`**, never `paid`                                                                                      | `test/integration/payment-settle-late.test.ts`   |
| S12 | S9 and S11 for a wallet top-up: one credit                                                                                | the deposit closed with its payment is credited once; a second paid attempt credits nothing                                                                                                         | `test/endpoint/wallet/top-up-by-payment.test.ts` |
| S13 | 🔴 the gateway confirms, and the record's own rule refuses the money (a wallet at its ceiling)                            | nothing is written; the attempt keeps its status and is marked `payments.apply_refused`; ops told once; 303 with `status=failed` (it answered `422`); the same return applies it once there is room | `test/endpoint/wallet/amount-ceiling.test.ts`    |

Before this rule S9 answered `status=paid` for a row that stayed `CANCELLED` with nothing paid, and
S11 answered `status=paid` for money that bought nothing and that nobody was told of.

**Not applicable:** `unauth`, `forbidden`, `ownership` (the gateway's verification is the
credential), `list`, `locale`.

The staged race for S2, with the first settlement held open inside its transaction, is
`test/integration/payment-settle-once.test.ts`.
