---
id: GET /admin/commerce/customers/{userId}/memberships
auth: admin
feature: "—"
permission: subscriptions.list
test: test/endpoint/admin/customer-memberships.test.ts
dependsOn:
  - POST /admin/commerce/customers/{userId}/memberships
settings: []
i18n: n/a
notes: "One customer's memberships, bought and granted alike, each saying which it is."
---

# GET /admin/commerce/customers/{userId}/memberships — scenarios

- **Auth:** admin · **Permission:** `subscriptions.list` (from `subscriptions:manage`)
- **Test:** `test/endpoint/admin/customer-memberships.test.ts`

## Where each one came from

The customer's screen shows what they hold and the question an operator has of each is how they came
to hold it. Every row carries `source` (`GRANTED` for one given through the sibling route), its plan
and its status (S1). It is the customer's own list and no other's (S2).

An operator of another organisation reading the same path is answered an empty list, not a 404: the
path names a customer, and what that operator may see of them is nothing (the file's closing block,
S2). It tells them no more than a customer with no memberships does.

| #   | Given / When                                     | Then                                                               | Class     |
| --- | ------------------------------------------------ | ------------------------------------------------------------------ | --------- |
| S1  | a customer with a granted membership             | 200; `subscriptions` holds it with its plan key, source and status | happy     |
| S2  | 🔒 another customer's path                       | 200 with an empty list                                             | ownership |
| S3  | a guest; an admin without `subscriptions:manage` | 401; 403                                                           | unauth    |

**Not applicable:** `notfound` (an unknown customer has no memberships, and the answer is the same
empty list), `validation` (no query, no body), `conflict`, `feature-gate`, `locale`, `list` (one
customer's memberships are returned whole: bounded by what one person holds), `round-trip` (a read),
`pii` (plan, dates and status; nothing of the customer's contact details).
