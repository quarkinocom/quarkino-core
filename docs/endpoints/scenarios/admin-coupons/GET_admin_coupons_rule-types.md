---
id: GET /admin/coupons/rule-types
auth: admin
feature: coupons
permission: coupons.list
test: test/endpoint/admin/coupon-rule-types.test.ts
dependsOn: []
settings: []
i18n: per-locale
notes: "The panel's rule editor builds its form from this: no rule type or setting is typed into the client (#144)."
---

# GET /admin/coupons/rule-types — scenarios

- **Auth:** admin, `coupons.list` · **Test:** `test/endpoint/admin/coupon-rule-types.test.ts`

## Scenarios

| #   | class     | actor                | expectation                                                                                                     |
| --- | --------- | -------------------- | --------------------------------------------------------------------------------------------------------------- |
| S1  | happy     | `coupons:manage`     | 200; every registered rule type has a descriptor, named in `en` and `fa` (F-144.1)                              |
| S2  | happy     | `coupons:manage`     | the descriptor is the declaration the write is checked against: bounds, required, kind (F-144.1)                |
| S3  | happy     | `coupons:manage`     | an amount says `unit: minor` (the order's currency), a percent and a count say so too (F-144.2)                 |
| S4  | happy     | `coupons:manage`     | `SCOPE` says its lists hold entry ids of product, collection and brand (F-144.3)                                |
| S5  | happy     | `coupons:manage`     | free delivery and the gift rule (`legacy`) are described as the code behaves (F-144.5)                          |
| S8  | happy     | `coupons:manage`     | `atLeastOneOf` and `increasing` say what the settings owe each other, and the write refuses exactly that (#172) |
| S6  | unauth    | guest                | 401                                                                                                             |
| S7  | forbidden | customer, no coupons | 403                                                                                                             |

A rule stored before a refusal existed is not refused again when it is sent back unchanged on an edit
(F-144.4): the shape check still runs on it, the rule's own `validate` does not.
