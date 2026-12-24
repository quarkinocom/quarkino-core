---
id: POST /admin/gift-packaging/
auth: admin
feature: cart
test: test/endpoint/admin/gift-packaging.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "A wrapping with a key unique in the shop, a name (or a message key), and a price per currency. A repeated or unknown currency is 422 at `prices`; a taken key 409. Audited."
---

# POST /admin/gift-packaging/ — offer a wrapping

- **Tier:** 4 · **Auth:** admin (`shipping.create` ← `shipping:manage`)
- **Test:** `test/endpoint/admin/gift-packaging.test.ts`

## What is checked, and where

The schema refuses a key that is not one (letters, digits, `_` and `-`) and a currency code that is not
three capitals, with `400`. The service then reads the instance: a currency named twice is `422`
`gift_packaging.currency_repeated`, a currency the instance does not know `422`
`gift_packaging.currency_unknown` naming it, both at `prices`. The key is kept in lower case, so `Box`
and `box` are one key, and a second is `409` `gift_packaging.key_taken`.

A price of 0 is a wrapping offered free. No price at all is an option offered nowhere, which the
answer's `missingCurrencies` says.

| #   | Given / When                                      | Then                                                                                                                         | Class              |
| --- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | `key: "Box"`, a name, a EUR price                 | 201; `key: "box"`, `missingCurrencies: ["USD"]`; the row and its price; audit `gift_packaging_option.create` by the operator | happy + round-trip |
| S2  | the key again                                     | 409 `CONFLICT`                                                                                                               | conflict           |
| S2  | EUR twice; JPY, which the instance does not know  | 422 at `prices`, each; nothing written                                                                                       | validation         |
| S2  | `key: "a b"`                                      | 400 at `key`                                                                                                                 | validation         |
| S5  | no session; an operator without `shipping.create` | 401; 403; nothing written                                                                                                    | unauth + forbidden |

**Not applicable:** `notfound`, `ownership` (written in the operator's organisation), `list`, `locale`,
`pii`, `ratelimit`, `feature-gate`.
