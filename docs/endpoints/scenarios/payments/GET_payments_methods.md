---
id: GET /payments/methods
auth: public
feature: payments
test: test/endpoint/payments/pay.test.ts
dependsOn: []
settings: []
i18n: labels are the operator's own text
notes: "What a payer may choose among. A method's credentials never leave the instance: the response is a key, a label and what the client must do."
---

# GET /payments/methods — scenarios

- **Auth:** public · **Feature:** `payments`
- **Test:** `test/endpoint/payments/pay.test.ts`

A method is listed when its provider is composed here, it is enabled and not trashed, and it settles
the currency asked for (default: the instance's). `kind` narrows to what a declared payable kind can
be paid with, and a kind nobody declares lists nothing rather than everything.

| #   | Given / When                                        | Then                                                    | Class        |
| --- | --------------------------------------------------- | ------------------------------------------------------- | ------------ |
| S1  | three enabled methods, the instance's currency      | all three, key and label; **no credential in the body** | happy        |
| S2  | a currency no provider settles; a currency one does | none; only that one                                     | list         |
| S3  | `kind` of a declared kind; of one nobody declares   | its methods; none                                       | list         |
| S4  | a switched-off and a trashed method                 | neither is offered                                      | list (empty) |
| S5  | a malformed currency; an unknown parameter          | 400 naming it                                           | validation   |
| S6  | the `payments` feature off                          | 404                                                     | feature-gate |

**Not applicable:** `unauth`, `forbidden`, `ownership` (public, and nothing of a person's is read),
`round-trip` (a read), `ratelimit` (the public-read tier).
