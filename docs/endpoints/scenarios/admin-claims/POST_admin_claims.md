---
id: POST /admin/claims/
auth: admin
feature: "—"
permission: claims.create
test: test/endpoint/admin/claim-reasons.test.ts
dependsOn:
  - GET /admin/claims/reasons
settings: []
i18n: n/a
notes: "The customer's own rules, less the evidence: the operator is who it would be shown to."
---

# POST /admin/claims/ — scenarios

- **Auth:** admin · **Permission:** `claims.create`
- **Test:** `test/endpoint/admin/claim-reasons.test.ts`

An operator opens a return for a customer who called or wrote (D6 of #1470). The rules are the customer's own:
the reason's window, the quantities, one claim per piece. Evidence is not asked for: it is what a customer
shows an operator, and here the operator opens the claim. The customer is told, in the order's language.

| #   | Given / When                                                 | Then                                                                                                       | Class      |
| --- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | a delivered order, a reason that asks for evidence, one line | 201; the claim is the customer's, in the first state, with its deadline; audited with its number and order | happy 201  |
| S2  | S1                                                           | the customer is told (`claim.raised`) and sees it among their returns                                      | round-trip |
| S3  | the same piece again                                         | 409 `claim.item_already_claimed`; nothing more written                                                     | conflict   |
| S4  | after the reason's window                                    | 409 `claim.window_closed`                                                                                  | conflict   |
| S5  | an order there is none of; a reason that is switched off     | 404; 404                                                                                                   | notfound   |
| S6  | `evidenceAssetIds`; no items                                 | 400; 400                                                                                                   | validation |
| S7  | a guest; an operator with `orders:manage`                    | 401; 403                                                                                                   | 🔒 authz   |
| S8  | 🔒 an order of another organisation                          | 404 `order.not_found`, and nothing is written                                                              | ownership  |
| S9  | 🔴 an order nobody has placed (a draft)                      | 409 `claim.not_eligible`; no claim, no email                                                               | conflict   |
| S10 | 🔴 four claims at once for one piece                         | one 201, three 409 `claim.item_already_claimed`                                                            | conflict   |

**Not applicable:** `list`, `feature-gate`.

## A desk claim counts what the customer's does (#9: F-126, F-127)

The desk raises through the customer's own rules, so both changes of `POST /me/orders/{id}/claims`
reach it: a line is counted by the quantity still coming back (`claim.quantity_exceeds_unclaimed`
when more is asked than is left), and a reason without a window needs a paid order
(`claim.order_not_paid` for an unpaid one).
