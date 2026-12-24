# Granted memberships

A membership that nobody paid for: an invitation, an apology, a prize. And the taking back of one. What plans there are,
and how people buy them, is in 13-money; this is the operator's hand on one customer.

## Who, and what must be true first

- **Actors.** An operator with `subscriptions.list` to see, `subscriptions.process` to give and take. Editing the plans
  is another permission, on purpose: who sets the price does not waive it.
- **Records.** An active plan of the operator's organisation; a user.
- **Screen.** The customer's page, "Memberships" ([screens](../../admin-panel/screens.md)).

## The map

```mermaid
stateDiagram-v2
  [*] --> ACTIVE: grant, with a reason
  ACTIVE --> EXPIRED: its end comes (13-money)
  ACTIVE --> CANCELLED: revoke, with a reason
  EXPIRED --> EXPIRED: revoke, answered as it stands
  CANCELLED --> CANCELLED: revoke again, answered as it stands
```

## Journeys

### J1. See what a customer holds

**Where they are.** The customer's page.

1. `GET /admin/commerce/customers/{userId}/memberships` → newest first, up to 200: plan, status, dates, whether bought
   or given, and `renewals`: one entry per renewal cycle with its number, period, amount, status, invoice number and
   each attempt's state and date.

**Result.** What they have and had. The reason a given one was given is stored and is not in the answer.

**If, and else.** None: `200`, empty. An unknown customer: `200`, empty, the same. Memberships of another
organisation's plans: left out. More than 200: the oldest are not reachable.

**What else changes.** Nothing. **Order and time.** A photograph. **Can it be taken back.** Nothing to.

### J2. Give one

**Where they are.** The same tab, "Give a membership".

1. Choose a plan (13-money lists them), write why, and perhaps an end →
   `POST /admin/commerce/customers/{userId}/memberships` `{planId, reason, endsAt}` → `201`, `ACTIVE`, `GRANTED`.
   Without `endsAt` the plan's term counts from now; a plan without a term, or `endsAt: null`, has no end.
2. The customer is let in at once, and is written to with the reason: the operator's words reach them as typed, so the
   form must say so.

**Result.** Entitlements, quota and the plan's customer group ([customer groups](customer-groups.md)), as if bought. It
does not use up their one trial.

**If, and else.**

| What is different                                              | The answer                                         | What the person sees | What they can do next                      |
| -------------------------------------------------------------- | -------------------------------------------------- | -------------------- | ------------------------------------------ |
| no reason; over 500 characters                                 | `400`                                              |                      |                                            |
| a reason of spaces                                             | `422` `reason`, `membership.grant_reason_required` |                      |                                            |
| a plan of another organisation, or unknown                     | `404` `membership.plan_not_found`                  |                      |                                            |
| no such customer                                               | `404` `user.not_found`                             |                      |                                            |
| the customer was deleted                                       | `422` `userId`, `membership.grant_user_deleted`    |                      |                                            |
| an `endsAt` now or in the past                                 | `422` `endsAt`, `membership.grant_ends_in_past`    |                      | check the date in the form                 |
| the plan was withdrawn                                         | `409` `membership.plan_inactive`                   |                      | another plan                               |
| they have an active one in the plan's category; a second click | `409` `membership.already_active_in_category`      | "they have one"      | reload: it may be yours; else revoke first |
| lost answer                                                    | may have been given                                |                      | reload; the second try is `409`            |
| the mail fails                                                 | `201`                                              | they are not told    |                                            |

**What else changes.** Audit `subscription.grant` with plan, person and reason; the row's history; the cached
entitlements dropped; the plan's group, applied in the membership's own transaction and left as it is when the person
is already in it; event `membership.granted`.

**Order and time.** A purchase of the same category at the same moment: one wins, by an index in the database. Two
writes of the same group row at once no longer fail the grant.

**Can it be taken back.** J3.

### J3. Take one back

**Where they are.** A row of the tab.

1. "Revoke", with why → `POST /admin/commerce/customers/{userId}/memberships/{subscriptionId}/revoke` `{reason}` →
   `200`, `CANCELLED`.

**Result.** Shut out on their next request, out of the group the membership put them in, and written to with the reason.
The row stays.

**If, and else.**

| What is different                                                       | The answer                                                           | What the person sees        | What they can do next                                     |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------- | --------------------------- | --------------------------------------------------------- |
| no reason; spaces                                                       | `400`; `422` `reason`, `membership.revoke_reason_required`           |                             |                                                           |
| another customer's id in the path; another organisation's plan; unknown | `404` `membership.subscription_not_found`                            |                             |                                                           |
| one they **paid** for                                                   | `200`, nothing is refunded                                           | paid and shut out           | the refund is another job (13-money): the screen must ask |
| expired or revoked already; a second click                              | `200`, the membership as it stands: no new date, audit row or letter | the same row                |                                                           |
| it changed under them (expired that second)                             | `409` `membership.subscription_moved`                                |                             | reload                                                    |
| they hold another active membership that gives the same group           | `200`, and they stay in the group                                    | the other one's prices stay |                                                           |

**What else changes.** Audit `subscription.revoke` with plan, person and reason; history; entitlements dropped; the
plan's group taken, only where the membership put them in it and no other active membership gives it; event
`membership.revoked`. None of these for a membership already ended or revoked.

**Order and time.** A renewal charge in flight is 13-money's to settle, _unverified_ here.

**Can it be taken back.** Give another (J2), which starts anew: the term and the quota left are not restored.

## Recording use of an allowance

An operator takes `amount` from a metered membership with a reason and an idempotency key:
`POST /admin/commerce/customers/{userId}/memberships/{subscriptionId}/usage` (J4; experimental).
The ledger row names the operator, the action is audited as `subscription.usage`, a replay takes
nothing twice, and crossing `membership_allowance_low_percent` mails the member once for the period.

## Seen as a product

1. **Fixed (F-465):** revoking an expired or already revoked membership answers `200` with it as it stands: no
   second cancelling date, audit row or letter (`revokeMembership` in `src/services/membership/grant.service.ts`).
2. **Fixed (F-466):** the group is taken only when no other active membership of the person gives it, at a revoke and
   at expiry alike (`removeCustomerGroup` in `src/services/membership/grant.service.ts`, called from
   `src/services/membership/subscription.service.ts`).
3. **Fixed (F-630):** the [scenario document of the grant](../../endpoints/scenarios/admin-memberships/POST_admin_commerce_customers_userId_memberships.md)
   now says a second grant in the plan's category is `409` `membership.already_active_in_category` and writes nothing.
4. **Fixed (F-467):** a deleted customer is `422` `membership.grant_user_deleted`, and an `endsAt` not in the future
   `422` `membership.grant_ends_in_past` (`grantMembership` in `src/services/membership/grant.service.ts`).
5. **Fixed (F-468):** the plan's group is applied once, inside the membership's transaction, by one statement that
   does nothing when the row is there, so a concurrent write of it no longer fails the grant (`applyCustomerGroup` in
   `src/services/membership/grant.service.ts`, called from `activate` in
   `src/services/membership/subscription.service.ts`).
6. Nothing tells a bought membership from a given one at the revoke: one permission takes both. Decide whether the paid
   ones are refunded from here, refused, or asked about.
7. The reason cannot be read again except in the audit. Extending or changing the end is not possible.
8. Works well: both ends have a reason, an audit row and a letter, once; a mistyped customer cannot lose somebody else's.

## Operations told here

| Operation                                                                     | Journey | Scenario document                                                                                                                 |
| ----------------------------------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/commerce/customers/{userId}/memberships`                          | J1      | [scenario](../../endpoints/scenarios/admin-memberships/GET_admin_commerce_customers_userId_memberships.md)                        |
| `POST /admin/commerce/customers/{userId}/memberships`                         | J2      | [scenario](../../endpoints/scenarios/admin-memberships/POST_admin_commerce_customers_userId_memberships.md)                       |
| `POST /admin/commerce/customers/{userId}/memberships/{subscriptionId}/revoke` | J3      | [scenario](../../endpoints/scenarios/admin-memberships/POST_admin_commerce_customers_userId_memberships_subscriptionId_revoke.md) |
| `POST /admin/commerce/customers/{userId}/memberships/{subscriptionId}/usage`  | J4      | [scenario](../../endpoints/scenarios/admin-memberships/POST_admin_commerce_customers_userId_memberships_subscriptionId_usage.md)  |
