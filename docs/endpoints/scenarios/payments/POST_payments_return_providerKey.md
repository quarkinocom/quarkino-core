---
id: POST /payments/return/{providerKey}
auth: public
feature: payments
test: test/endpoint/payments/gateways/saman.test.ts
dependsOn:
  - POST /me/payments/
settings: []
i18n: n/a
notes: "🔴 The same return as the GET, posted by a bank's page. The form is a claim; the gateway's answer, compared with the attempt's amount, is the evidence."
perf:
  notBenchable: "a verification call to a payment gateway, then a settle"
---

# POST /payments/return/{providerKey} — scenarios

- **Auth:** public (a bank's page posts the payer back with no session) · **Feature:** `payments`
- **Tests:** `test/endpoint/payments/gateways/saman.test.ts`, `test/endpoint/payments/gateways/payping.test.ts`,
  `test/endpoint/payments/gateways/kit.test.ts`

Most Iranian bank gateways (Saman, Mellat, Sadad, Parsian, Iran Kish) and PayPing send the payer back
with an auto-submitted HTML form rather than a link (#157). This route reads the form's fields and
the query together, as opaque strings, and does exactly what `GET /payments/return/{providerKey}`
does with them: the provider asks the gateway, the settlement compares the amount, and the browser
is sent on with a 303, which turns the POST into a GET of the result page.

It carries `config.crossSiteForm`: the cross-site write guard in `cors.plugin.ts` refuses a POST
that names a foreign origin and carries a cookie. A bank's page is a foreign origin by design, and
this route reads no cookie, so it has nothing to lend.

| #   | Given / When                                                 | Then                                                                                                                                              | Class       |
| --- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| S1  | the bank posts a paid receipt and verify confirms our amount | `CONFIRMED`; the wallet or record credited once; 303 with `status=paid`                                                                           | happy       |
| S2  | 🔴 the same form posted twice                                | settles once; the second asks the gateway nothing                                                                                                 | idempotency |
| S3  | the return says the payer cancelled (no receipt)             | nothing is closed by the form alone: asked by our reference where the gateway can be, else the attempt stays `PENDING` (#338); `status=cancelled` | happy       |
| S4  | verify refused                                               | `FAILED`; `status=failed`                                                                                                                         | happy       |
| S5  | 🔴 verify times out                                          | 303 `status=pending` (#338); the attempt stays `PENDING`; the next return or the re-check settles it                                              | validation  |
| S6  | 🔴 verify reports another amount                             | never confirmed; reversed where the gateway can; flag `payments.amount_mismatch`, ops told (#338); `status=failed`                                | conflict    |
| S7  | 🔒 a receipt that already paid another attempt               | settles nothing; never reversed                                                                                                                   | conflict    |
| S8  | 🔒 a token nobody holds, or one another provider started     | no gateway call; `status=cancelled`, naming no payment                                                                                            | notfound    |
| S9  | posted from the bank's origin with a cookie attached         | read as any return; the cross-site write guard does not refuse it                                                                                 | happy       |
| S10 | an unknown provider; one that does not finish on a return    | the same 404                                                                                                                                      | notfound    |

**Not applicable:** `unauth`, `forbidden`, `ownership` (the gateway's verification is the
credential), `list`, `locale`.
