---
id: POST /admin/commerce/customers/{userId}/memberships/{subscriptionId}/usage
auth: admin
feature: "—"
permission: subscriptions.process
test: test/endpoint/admin/customer-membership-usage.test.ts
dependsOn:
  - POST /admin/commerce/customers/{userId}/memberships
settings:
  - membership_allowance_low_percent
i18n: n/a
notes: "✅ F-151 — the only operator path to a member's allowance. It goes through the usage ledger, so the figure still reconciles."
---

# POST /admin/commerce/customers/{userId}/memberships/{subscriptionId}/usage — scenarios

- **Auth:** admin · **Permission:** `subscriptions.process` (from `subscriptions:manage`)
- **Test:** `test/endpoint/admin/customer-membership-usage.test.ts`

## Use that happened outside the product

A download handed over at a counter, a session attended, a voucher honoured: the allowance has to go
down, and until now nothing could take it down except the code paths of the product itself. The body
is `amount` (a whole number of the plan's unit, at least 1), a `reason` and an `idempotencyKey`. It
calls the ledger's own `consumeQuota`, so the row carries the amount, the reason and **the
operator**, and `plan.quotaAmount + SUM(amount)` still equals what the subscription says is left
(S1 reconciles it).

The key is the retry rule. The same key again takes nothing, writes no second ledger row and no
second audit entry, and answers the same balance (S2).

## The member is told once, when it runs low

Crossing the threshold sends `membership.allowance_low`: at or below `membership_allowance_low_percent`
of the allowance (default 20) having been above it. The dedupe key carries the subscription and its
period, so further uses and replays say nothing more (S8) and the next period, after a renewal
refills the allowance, can say it again. The threshold is a setting (S9).

## Ownership

The membership is looked up under the customer the path names and in the acting organisation: another
customer's, another organisation's and one that does not exist are the same 404 (S5, S6), and nothing
is written.

| #   | Given / When                                                   | Then                                                                           | Class      |
| --- | -------------------------------------------------------------- | ------------------------------------------------------------------------------ | ---------- |
| S1  | 🔴 amount, reason, key on a metered membership                 | 200 with the balance; a ledger row with the actor; one audit entry; reconciles | happy      |
| S2  | 🔴 the same request again                                      | 200, same balance; no second row, no second audit entry                        | idempotent |
| S3  | more than is left; a plan with no allowance                    | 409; nothing written                                                           | conflict   |
| S4  | no key, no amount, zero or negative, blank reason, extra field | 400; 422 on a blank `reason`; nothing written                                  | validation |
| S5  | 🔒 under another customer's path; an id that does not exist    | 404                                                                            | ownership  |
| S6  | 🔒 an operator of another organisation                         | 404                                                                            | ownership  |
| S7  | a guest; an admin without `subscriptions:manage`               | 401; 403                                                                       | unauth     |
| S8  | 🔴 crossing the threshold, then more uses and a replay         | one `membership.allowance_low`                                                 | effect     |
| S9  | `membership_allowance_low_percent` set to 50                   | the notice fires at half                                                       | settings   |

**Not applicable:** `feature-gate`, `list`, `locale` (the body carries no text), `pii`.
