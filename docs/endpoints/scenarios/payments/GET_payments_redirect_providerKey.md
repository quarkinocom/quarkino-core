---
id: GET /payments/redirect/{providerKey}
auth: public
feature: payments
test: test/endpoint/payments/gateways/kit.test.ts
dependsOn:
  - POST /me/payments/
settings: []
i18n: n/a
notes: "An HTML page that posts the payer's browser to a bank that takes no link. It discloses only a token for a payment the caller already holds the reference of."
perf:
  notBenchable: "one attempt lookup and a small HTML page"
---

# GET /payments/redirect/{providerKey} — scenarios

- **Auth:** public (the payer's browser, sent here as `redirectUrl`) · **Feature:** `payments`
- **Tests:** `test/endpoint/payments/gateways/kit.test.ts`

Behpardakht Mellat, Iran Kish and Asan Pardakht accept no link: the payer's browser must POST the
token to the bank's page (#157). A payment started with one of them answers a `redirectUrl` here,
so every client keeps doing one thing, sending the browser to `redirectUrl`. The provider's
`redirectForm` rebuilds the form from the reference; the page submits it with one script, whose
hash is the only script its policy allows, and a button for a browser that runs none.

| #   | Given / When                                                 | Then                                                                             | Class      |
| --- | ------------------------------------------------------------ | -------------------------------------------------------------------------------- | ---------- |
| S1  | a reference the provider started and that is still `PENDING` | 200 HTML: one form to the bank's compiled-in address; fields escaped; `no-store` | happy      |
| S2  | 🔒 the page's policy                                         | `form-action` only the bank's origin, `script-src` only the submit script's hash | happy      |
| S3  | a reference the provider did not start, or no longer pending | 404                                                                              | notfound   |
| S4  | a provider with no form (one that takes a link)              | 404, as an unknown provider                                                      | notfound   |
| S5  | `ref` missing                                                | 400                                                                              | validation |

**Not applicable:** `unauth`, `forbidden`, `ownership` (the token pays only for the payment it was
minted for), `list`, `locale`, `idempotency` (it writes nothing).
