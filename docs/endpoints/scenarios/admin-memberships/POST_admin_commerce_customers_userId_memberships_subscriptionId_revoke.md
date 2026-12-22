---
id: POST /admin/commerce/customers/{userId}/memberships/{subscriptionId}/revoke
auth: admin
feature: "—"
permission: subscriptions.process
test: test/endpoint/admin/customer-memberships.test.ts
dependsOn:
  - POST /admin/commerce/customers/{userId}/memberships
settings: []
i18n: n/a
notes: "🔒 The membership must be the customer's in the path. Revoking cancels and keeps the row: the record of what was given and taken back."
---

# POST /admin/commerce/customers/{userId}/memberships/{subscriptionId}/revoke — scenarios

- **Auth:** admin · **Permission:** `subscriptions.process` (from `subscriptions:manage`)
- **Test:** `test/endpoint/admin/customer-memberships.test.ts`

## Taken back at once, and kept

Revoking sets the membership `CANCELLED` and the customer loses what it gave on the next request: S1
resolves their entitlements before and after. The row stays, with its reason, and the revoke is
audited under the subscription's id. Nothing is refunded, since nothing was paid.

A reason is required here too, and may not be blank (S3).

## The path is checked, both halves

The membership is looked up under the customer the path names. One that exists, under another
customer's path, is a 404 and stays `ACTIVE` (S2): an operator who mistypes a customer cannot cancel
somebody else's membership by its id. An operator of another organisation is answered the same 404
(the file's closing block, S2).

| #   | Given / When                                    | Then                                                                           | Class      |
| --- | ----------------------------------------------- | ------------------------------------------------------------------------------ | ---------- |
| S1  | a granted membership and a reason               | 200; `CANCELLED`; the customer is no longer entitled; the row is kept; audited | round-trip |
| S2  | 🔒 the membership under another customer's path | 404; it stays `ACTIVE`                                                         | ownership  |
| S3  | no reason; a blank one                          | 400; 422 on `reason`                                                           | validation |
| S4  | an admin without `subscriptions:manage`         | 403                                                                            | forbidden  |

**Not applicable:** `unauth` beyond the grant route's S7 (one guard covers the three routes, and the
list route's S3 reads it for a guest), `conflict` (revoking a cancelled membership changes nothing),
`feature-gate`, `locale`, `list`, `pii`.

**Round 2 of #8.** Revoking an expired or already revoked membership answers `200` with the membership as it stands: no second cancelling date, audit row or letter (F-465). The plan's group is taken only when no other active membership of the person gives it (F-466).
