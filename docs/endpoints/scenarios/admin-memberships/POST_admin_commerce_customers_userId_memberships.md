---
id: POST /admin/commerce/customers/{userId}/memberships
auth: admin
feature: "—"
permission: subscriptions.process
test: test/endpoint/admin/customer-memberships.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "🔒 A grant moves value without money. Its capability is the order desk's, not the price list's: whoever may edit a plan may not give one away."
---

# POST /admin/commerce/customers/{userId}/memberships — scenarios

- **Auth:** admin · **Permission:** `subscriptions.process` (from `subscriptions:manage`)
- **Test:** `test/endpoint/admin/customer-memberships.test.ts`

## A membership nobody paid for

The service that grants a plan to a customer existed from M48 and had no route (#1279). The grant is
a subscription like a bought one, `ACTIVE` at once and entitling at once (S1 resolves the customer's
entitlements and finds the plan's), and it differs in what it records: `source: GRANTED`, no order,
the operator who gave it, and the reason they gave. The reason is required and may not be blank (S3,
S4), since "why does this person have Gold" is asked later by somebody else.

A customer holds **one active membership per plan category** (a partial unique index). A grant is a
subscription like a bought one, so it obeys the same rule: a second grant, of the same plan or of
another in the same category, while the first is `ACTIVE` is a `409` and writes nothing (S8). To change
somebody's tier, take the first back (`POST …/memberships/{subscriptionId}/revoke`) and then grant the other.

It runs until the plan's own term ends, or until `endsAt` where the operator fixes one (S2).

## Who may give value away

Editing the plans is `settings:manage`; giving one to a customer is `subscriptions:manage`. S6 is an
operator who holds the first and not the second, refused, with nothing written. The two are apart on
purpose: the person who sets a price should not be the one who waives it.

## Its own organisation only

The plan is read in the operator's organisation: a grant on another tenant's plan would put that
tenant's entitlements on this one's customer. An operator of another organisation is answered 404, the same as for a plan that does not exist, and nothing is written (the file's closing
block, S1).

| #   | Given / When                                                                        | Then                                                                                                     | Class      |
| --- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | a plan and a reason                                                                 | 201; `ACTIVE`, `source: GRANTED`, no order; the customer is entitled; reason and grantor stored; audited | round-trip |
| S2  | the same with `endsAt`                                                              | 201; it ends on that instant                                                                             | happy      |
| S3  | a reason of only spaces                                                             | 422 on `reason`; nothing granted                                                                         | validation |
| S4  | no reason; an undeclared field                                                      | 400 each                                                                                                 | validation |
| S5  | a plan that does not exist; a customer that does not                                | 404 `NOT_FOUND` each                                                                                     | notfound   |
| S6  | 🔒 an operator who may edit plans and no more                                       | 403; nothing granted                                                                                     | forbidden  |
| S7  | a guest                                                                             | 401                                                                                                      | unauth     |
| S8  | a second grant while the customer holds an ACTIVE membership in the plan's category | 409 `CONFLICT` (`membership.already_active_in_category`); one membership remains, one audit row          | conflict   |

**Not applicable:** `feature-gate`, `locale`, `list`, `pii` (the response is the subscription, which
carries no contact detail of the customer).

**Round 2 of #8.** A deleted customer is refused `422` `userId`, `membership.grant_user_deleted`, and an `endsAt` that is not in the future `422` `endsAt`, `membership.grant_ends_in_past` (F-467). The plan's group is applied once, inside the grant's transaction (F-468).
