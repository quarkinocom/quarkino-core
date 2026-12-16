---
id: POST /me/payments/
auth: user
feature: payments
test: test/endpoint/payments/pay.test.ts
dependsOn:
  - GET /payments/methods
settings: []
i18n: error messages only
notes: "🔴 The amount is never the client's. The body names a record and a method; what is owed is read from the record by the module that owns it, on every start."
perf:
  notBenchable: "a ledger write plus a call to a payment gateway, which is the cost and is not ours"
---

# POST /me/payments/ — scenarios

- **Auth:** user · **Feature:** `payments` (ships `defaultEnabled: false`)
- **Test:** `test/endpoint/payments/pay.test.ts`

## 🔴 The body carries no amount

`{ payable: { kind, id }, methodKey }` and nothing else. The amount, the currency and whose record
it is come from the payable kind's `describe(id)` (M81 T81.8, D81.5), so a client cannot pay less
than is owed by asking to. S1 asserts the attempt's amount against the RECORD, not against anything
the request said.

The kind in the test is `fixture_invoice`, declared by a module under `test/fixtures/`, which is how
a project's module makes a record of its own payable. The gateways are fixtures too: no test here
reaches a real one.

## Two 404s that must not be one assertion

The feature being off is a 404 and so is a record that is not the caller's. Every fixture enables
`payments`, and the feature-off case is its own scenario (S10).

| #   | Given / When                                                | Then                                                                                  | Class               |
| --- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------- |
| S1  | 🔴 AC1: a redirect method, for a record that owes 150 000   | 201; a `PENDING` attempt of the record's amount and kind; the gateway's URL in `next` | happy + round-trip  |
| S2  | an offline method; a relay method                           | 201 with how to pay; 201 with the reference another party will name                   | happy               |
| S3  | 🔴 AC10: a record that owes nothing; a kind nobody declares | 404 `payments.payable_not_found`; no attempt written                                  | notfound            |
| S4  | 🔴 AC9: another person's record                             | the same 404; nothing opened                                                          | ownership           |
| S5  | 🔴 AC11: a method that cannot take the record's currency    | 422 `payments.currency_not_supported`; **the gateway is not called**                  | validation          |
| S6  | a method that is unknown, switched off or trashed           | 422 `payments.method_unavailable`                                                     | validation          |
| S7  | an expired payable                                          | 410 `payments.payable_expired`; nothing opened                                        | conflict            |
| S8  | the same `Idempotency-Key` twice                            | the first attempt both times; one row                                                 | idempotency         |
| S9  | no payable; a stray property; no session; a garbage token   | 400 naming the field; 401                                                             | validation + unauth |
| S10 | the `payments` feature off                                  | 404; nothing written                                                                  | feature-gate        |

**Not applicable:** `forbidden` (S4 is the refusal: an opaque id is 404), `list`, `locale`,
`ratelimit` (the `authenticated-write` tier).
