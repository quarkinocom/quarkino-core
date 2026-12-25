---
id: GET /admin/commerce/groups
auth: admin
feature: "—"
test: test/endpoint/admin/customer-groups.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "Guarded by `customer_groups.edit` — a WRITE permission on a read. Inert today because `settings:manage` grants MANAGE over `customer_groups`, so no actor holds view without edit."
---

# GET /admin/commerce/groups — scenarios

- **Auth:** admin · **Permission:** `customer_groups.edit`
- **Test:** `test/endpoint/admin/customer-groups.test.ts`
- **For one organisation:** `memberCount` is left out, since it counts everybody's (#222; `test/endpoint/_meta/instance-writes.test.ts`).

## The split this file gets right

`customer-groups.routes.ts` opens by saying what it is doing, and unlike the customer tax surface
(#964) it then does it:

> Split by capability on purpose: the segments and their price lists are shop configuration
> (`settings:manage`), while putting a _person_ into a segment is a customer-record change
> (`users:manage`) — the same split the rest of the admin uses, so neither role can quietly do the
> other's job.

That split is the only thing stopping a segment editor from moving customers between price tiers,
and it lives in two `requirePermission` calls that a tidy-up could merge into one. So it is asserted
in **both** directions across this bundle rather than nodded at: `users:manage` is refused here, and
`settings:manage` is refused on the membership routes.

## A read behind a write permission

All four group routes and all four price-list routes name `customer_groups.edit`, including the two
GETs. `settings:manage` carries `customer_groups` with MANAGE, so every holder has view and edit
together and no actor can tell the two apart — the shape catalogued in #956. The scenarios assert
the refusal that exists, not the one the permission's name implies.

## Scenarios

| #   | Class  | Scenario                        | Expect                                     |
| --- | ------ | ------------------------------- | ------------------------------------------ |
| 1   | 200    | list the groups                 | the rows, with `page`/`pageSize`/`total`   |
| 2   | 200    | `pageSize=5000`                 | capped, not honoured                       |
| 3   | 403 🔴 | an admin holding `users:manage` | 403 — they administer people, not the shop |
| 4   | 401    | no cookie                       | 401                                        |
