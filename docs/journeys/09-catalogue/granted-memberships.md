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
  EXPIRED --> CANCELLED: revoke, nothing refuses it
  CANCELLED --> CANCELLED: revoke again, and written to again
```

## Journeys

### J1. See what a customer holds

**Where they are.** The customer's page.

1. `GET /admin/commerce/customers/{userId}/memberships` → newest first, up to 200: plan, status, dates, whether bought
   or given.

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

| What is different                                              | The answer                                         | What the person sees     | What they can do next                      |
| -------------------------------------------------------------- | -------------------------------------------------- | ------------------------ | ------------------------------------------ |
| no reason; over 500 characters                                 | `400`                                              |                          |                                            |
| a reason of spaces                                             | `422` `reason`, `membership.grant_reason_required` |                          |                                            |
| a plan of another organisation, or unknown                     | `404` `membership.plan_not_found`                  |                          |                                            |
| no such customer                                               | `404` `user.not_found`                             |                          |                                            |
| the plan was withdrawn                                         | `409` `membership.plan_inactive`                   |                          | another plan                               |
| they have an active one in the plan's category; a second click | `409` `membership.already_active_in_category`      | "they have one"          | reload: it may be yours; else revoke first |
| the end is in the past                                         | `201`, `ACTIVE` until the sweep ends it            | given, and nothing given | check the date in the form                 |
| the customer was deleted                                       | `201`                                              |                          |                                            |
| lost answer                                                    | may have been given                                |                          | reload; the second try is `409`            |
| the mail fails                                                 | `201`                                              | they are not told        |                                            |

**What else changes.** Audit `MembershipGranted` with plan, person and reason; the row's history; the cached
entitlements dropped; the group; event `membership.granted`.

**Order and time.** A purchase of the same category at the same moment: one wins, by an index in the database.

**Can it be taken back.** J3.

### J3. Take one back

**Where they are.** A row of the tab.

1. "Revoke", with why → `POST /admin/commerce/customers/{userId}/memberships/{subscriptionId}/revoke` `{reason}` →
   `200`, `CANCELLED`.

**Result.** Shut out on their next request, out of the group the membership put them in, and written to with the reason.
The row stays.

**If, and else.**

| What is different                                                       | The answer                                                        | What the person sees            | What they can do next                                     |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------- | --------------------------------------------------------- |
| no reason; spaces                                                       | `400`; `422` `reason`, `membership.revoke_reason_required`        |                                 |                                                           |
| another customer's id in the path; another organisation's plan; unknown | `404` `membership.subscription_not_found`                         |                                 |                                                           |
| one they **paid** for                                                   | `200`, nothing is refunded                                        | paid and shut out               | the refund is another job (13-money): the screen must ask |
| expired or revoked already; a second click                              | `200`; the date of cancelling moves, audited and **mailed again** | a second letter to the customer | disable the button                                        |
| it changed under them (expired that second)                             | `409` `membership.subscription_moved`                             |                                 | reload                                                    |
| they hold another membership that gives the same group                  | `200`, and the group goes                                         | the other one's prices are lost | put it back by hand                                       |

**What else changes.** Audit `MembershipRevoked`; history; entitlements dropped; event `membership.revoked`.

**Order and time.** A renewal charge in flight is 13-money's to settle, _unverified_ here.

**Can it be taken back.** Give another (J2), which starts anew: the term and the quota left are not restored.

## Recording use of an allowance

An operator takes `amount` from a metered membership with a reason and an idempotency key:
`POST /admin/commerce/customers/{userId}/memberships/{subscriptionId}/usage` (J4; experimental).
The ledger row names the operator, the action is audited as `subscription.usage`, a replay takes
nothing twice, and crossing `membership_allowance_low_percent` mails the member once for the period.

## Seen as a product

1. **Found:** [src/services/membership/grant.service.ts:138-153] revoke reads no status: an ended or revoked membership
   is cancelled again, its date rewritten, the customer written to again. The [scenario document](../../endpoints/scenarios/admin-memberships/POST_admin_commerce_customers_userId_memberships_subscriptionId_revoke.md) says revoking a cancelled one changes nothing.
2. **Found:** [src/services/membership/grant.service.ts:225-234] the group is taken though another active membership of
   the same person gives it; expiry goes the same way [src/services/membership/subscription.service.ts:616-623].
3. **Found:** the [scenario document of the grant](../../endpoints/scenarios/admin-memberships/POST_admin_commerce_customers_userId_memberships.md) says a second grant is a second membership; the code answers `409`
   [src/services/membership/subscription.service.ts:293-294].
4. **Found:** [src/services/membership/grant.service.ts:75] a deleted user passes, and an end in the past
   [src/services/membership/subscription.service.ts:225-230].
5. **Found:** [src/services/membership/grant.service.ts:87, :210-215] the group is applied a second time outside the
   transaction, by a read and then a create: two at once may answer `500` after the membership was given. _Unverified_.
6. Nothing tells a bought membership from a given one at the revoke: one permission takes both. Decide whether the paid
   ones are refunded from here, refused, or asked about.
7. The reason cannot be read again except in the audit. Extending or changing the end is not possible.
8. Works well: both ends have a reason, an audit row and a letter; a mistyped customer cannot lose somebody else's.

## Operations told here

| Operation                                                                     | Journey | Scenario document                                                                                                                 |
| ----------------------------------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/commerce/customers/{userId}/memberships`                          | J1      | [scenario](../../endpoints/scenarios/admin-memberships/GET_admin_commerce_customers_userId_memberships.md)                        |
| `POST /admin/commerce/customers/{userId}/memberships`                         | J2      | [scenario](../../endpoints/scenarios/admin-memberships/POST_admin_commerce_customers_userId_memberships.md)                       |
| `POST /admin/commerce/customers/{userId}/memberships/{subscriptionId}/revoke` | J3      | [scenario](../../endpoints/scenarios/admin-memberships/POST_admin_commerce_customers_userId_memberships_subscriptionId_revoke.md) |
| `POST /admin/commerce/customers/{userId}/memberships/{subscriptionId}/usage`  | J4      | [scenario](../../endpoints/scenarios/admin-memberships/POST_admin_commerce_customers_userId_memberships_subscriptionId_usage.md)  |
