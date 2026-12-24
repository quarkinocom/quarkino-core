# Membership plans

A plan says what a membership is: how long it lasts or how much it allows, what it unlocks, which product sells it, which customer group comes with it. Plans sit in categories, and a person holds at most one active membership per category. A product has them to sell access instead of things.

## Who, and what must be true first

- **Operator** with `membership_plans.list`, `.view`, `.create`, `.edit`, `.destroy` (with `settings:manage`, the price list, not with the right to grant a membership). Screen "Membership plans", `/commerce/membership-plans`. No switch: commerce must be composed.
- Everything is of one organisation; another's plan is not found.
- To sell: a product of kind service that delivers nothing (09-catalogue). For a price advantage: a customer group (10-promotions-tax-shipping).
- **Visitor**: `GET /membership/plans`, no credential.

## The map

```mermaid
flowchart TD
  C["Category"] --> P["Plan"]
  E["Entitlements, declared in code"] --> P
  PR["Service product, the price"] --> P
  G["Customer group"] --> P
  P -->|"PUBLIC and active"| SH["Shelf: GET /membership/plans"]
  P -->|"INVITE_ONLY"| HI["Not on the shelf; still bought by its product"]
  P -->|"active false"| OFF["Holders keep it, nobody gets it"]
  P -->|"never held"| DEL["May be deleted"]
  P -->|"ever held"| KEEP["409 membership.plan_in_use: deactivate"]
```

## Journeys

### J1. An operator builds the first membership

**Where they are.** The screen, empty.

1. Categories: `GET /admin/membership-plans/categories` → none. `POST /admin/membership-plans/categories` with key `support` and name → 201.
2. What can be unlocked: `GET /admin/membership-plans/entitlements` → key, surface and description of each: reading members' content, early access, downloads of media and albums, catalogue entries for members, free delivery, priority handling. They are declared in code; nobody adds one here.
3. In the catalogue they make a service product "Supporter, one month" with its price.
4. `POST /admin/membership-plans/` with key, name, category, `volumeType: TIME`, `termUnit: MONTH`, `termCount: 1`, the entitlements, the product, perhaps `graceDays`, `visibility` → 201.
5. `GET /admin/membership-plans/{id}` to look, with `categoryName` and the product's `productTitle`; then as a visitor `GET /membership/plans` (a minute late: the shelf is cached 60 seconds).

**Result.** It can be bought: an order with that product, once paid, makes the membership ([memberships](memberships-and-renewal.md)).

**If, and else.**

| What is different                      | Answer                                                             | What the person sees                                     | What next                                         |
| -------------------------------------- | ------------------------------------------------------------------ | -------------------------------------------------------- | ------------------------------------------------- |
| No category yet                        | The form cannot be completed                                       | An empty list in the form                                | Make one; the form should offer it in place       |
| Category key taken                     | 409 `membership.category_key_exists`                               | —                                                        | —                                                 |
| Key not letters, digits, `-`, `_`      | 422 `membership.key_malformed`; capitals are made small            | —                                                        | —                                                 |
| Name of spaces                         | 422 `membership.name_required`                                     | —                                                        | —                                                 |
| TIME or BOTH without a term            | 422 `membership.term_required` on the missing half                 | —                                                        | —                                                 |
| QUOTA with a term                      | 422 `membership.term_not_allowed`                                  | —                                                        | Use BOTH                                          |
| QUOTA or BOTH without amount or unit   | 422 `membership.quota_required`, `membership.quota_unit_required`  | —                                                        | —                                                 |
| TIME with an amount                    | 422 `membership.quota_not_allowed`                                 | —                                                        | —                                                 |
| Unknown entitlements                   | 422 `membership.entitlement_unknown`, naming them                  | —                                                        | —                                                 |
| Product unknown, or not such a service | `membership.product_not_found`, `membership.product_not_a_service` | —                                                        | Mend it in the catalogue                          |
| Group unknown                          | `membership.customer_group_not_found`                              | —                                                        | —                                                 |
| Category of another organisation       | 404 `membership.category_not_found`                                | —                                                        | —                                                 |
| Key taken                              | 409 `membership.plan_key_exists`, also on a second click           | —                                                        | —                                                 |
| No product                             | 201; on the shelf, unbuyable                                       | Visitors see a plan with no way to buy                   | Add the product                                   |
| No entitlements                        | 201; a membership that unlocks nothing                             | —                                                        | —                                                 |
| QUOTA plan                             | 201; use is counted only when an operator records it               | "10 downloads" that the product does not count by itself | The desk records use (F-151, Seen as a product 1) |
| `trialOffered`                         | 201; the trial is recorded on the first purchase only              | A second purchase is an ordinary one                     | —                                                 |
| No permission                          | 403                                                                | —                                                        | —                                                 |

**What else changes.** Audit rows for category and plan. **Order and time.** — **Can it be taken back.** J3.

### J2. An operator adds a benefit for everybody who already pays

**Where they are.** The plan, found with `GET /admin/membership-plans/` (search in key and name, category, active, page).

1. `PATCH /admin/membership-plans/{id}` with the new list of entitlements → 200. All cached rights are dropped: holders have it on their next request.
2. Changing the **term** touches no present end date; the next renewal uses it. Changing the **product or its price** changes what the next renewal takes, with no notice to holders.
3. Changing the **customer group** does not move holders from the old one to the new.

**Result.** The plan is as it reads; holders got the entitlements at once and the rest at their next period.

**If, and else.**

| What is different                                  | Answer                                           | What the person sees                                       | What next                               |
| -------------------------------------------------- | ------------------------------------------------ | ---------------------------------------------------------- | --------------------------------------- |
| Unknown or another organisation's                  | 404 `membership.plan_not_found`                  | —                                                          | —                                       |
| From TIME to QUOTA, leaving the term               | 422 `membership.term_not_allowed`                | Must send `null` for the term too                          | Clear it                                |
| From TIME to QUOTA properly, with renewing holders | 200                                              | At their end the card is charged and the end does not move | Turn renewals off first                 |
| Moved to another category                          | 200; memberships keep the category they began in | "One per category" is judged by the old one                | —                                       |
| `active: false`                                    | 200; holders keep it **and go on being charged** | —                                                          | There is no "end renewals of this plan" |
| Two editors                                        | 200, 200; last wins per field                    | —                                                          | —                                       |
| Empty body                                         | 400                                              | —                                                          | —                                       |

**What else changes.** Audit `membership_plan.update` with the plan's key and `metadata.changes`: every field that changed, as `{ from, to }` (F-523). **Order and time.** Cached rights are dropped after the write; a request between the two reads the old. **Can it be taken back.** By typing it back.

### J3. An operator clears away an old plan

**Where they are.** The plan.

1. `DELETE /admin/membership-plans/{id}` → 200 when nobody ever held it; else 409 `membership.plan_in_use`, and they set `active: false`.
2. `DELETE /admin/membership-plans/categories/{id}` → 200, or 409 `membership.category_in_use` while it has a plan.

**Result.** Gone, or kept for history.

**If, and else.** Second press: 404. Deactivating a plan takes its product off sale: the cart add and the checkout refuse it with 409 `membership.plan_not_on_sale`, before any money (F-161, [memberships](memberships-and-renewal.md) J1). A category's name cannot be changed: delete and make anew, impossible once used (**dead end**).

**What else changes.** Audit. The shelf is up to a minute behind. **Order and time.** A purchase of a plan between the count and the delete is refused by the database (_unverified_ how it is answered). **Can it be taken back.** Deletion no, deactivation yes.

### J4. A visitor compares plans

**Where they are.** The site's "Become a member".

1. `GET /membership/plans` → public, active plans of the storefront's organisation: name, description, term or allowance, what it unlocks, whether a trial is offered, the product. No price: the page reads the product from the catalogue (09-catalogue).
2. "Buy" puts the product in the cart (12-buying). Without an account the checkout refuses with 403 `membership.account_required`.

**Result.** They know what it gives.

**If, and else.** No plans: an empty list. Already a member of that category: the shelf does not know; the cart add and the checkout refuse another plan of the category with 409 `membership.already_active_in_category`, and the same plan again extends the membership (F-153, see [memberships](memberships-and-renewal.md) J1). Names in one language only. Changed a minute ago: the old text.

**What else changes.** Nothing. **Order and time.** Cached a minute, also by proxies. **Can it be taken back.** —

## Seen as a product

1. **Fixed (F-151):** `POST /admin/commerce/customers/{userId}/memberships/{subscriptionId}/usage` (permission `subscriptions.process`, organisation-scoped like the grant and the revoke) takes `amount`, `reason` and `idempotencyKey` and calls `consumeQuota`, so the ledger row names the operator and the figure still reconciles; it is audited as `subscription.usage`, and a replay takes nothing twice. Crossing `membership_allowance_low_percent` (default 20) sends `membership.allowance_low` once per period.
2. **Fixed (F-152):** a trial is recorded the first time only (`recordTrial` writes with `ON CONFLICT DO NOTHING` and never refuses). A second purchase of the same plan is an ordinary purchase and is no longer refused with `membership.trial_already_taken` after the money; the key is gone. `trialEligibility` still says the trial was taken and when. Nothing here makes the first period cheaper: that is the catalogue's price, as before.
3. **Fixed (F-644):** the response schema of the entitlement list names all four surfaces (`content`, `media`, `catalog`, `fulfilment`), so the spec and a client generated from it agree with the registry.
4. **Fixed (F-523):** the audit row `membership_plan.update` carries `metadata.changes`, each changed field (key, name, description, category, term, quota, benefits, product, customer group, visibility, active, grace days, trial) as `{ from, to }`, beside the key (`src/services/membership/plan.service.ts`).
5. Deactivating does not stop renewals, and the screen does not say how many still renew.
6. No renaming of a category (checked).
7. A plan's name and description are in one language (checked).
8. The shelf has no price, so every page makes two calls and may show a plan that cannot be bought. Say `buyable`.
9. A price change should tell holders before the next charge; today nothing does.
10. Show on the plan: holders, renewing, in grace. Today that is a search in memberships.

## Operations told here

| Operation                                        | Journey | Scenario document                                                                                           |
| ------------------------------------------------ | ------- | ----------------------------------------------------------------------------------------------------------- |
| `GET /admin/membership-plans/`                   | J2      | [scenario](../../endpoints/scenarios/admin-membership-plans/GET_admin_membership_plans.md)                  |
| `POST /admin/membership-plans/`                  | J1      | [scenario](../../endpoints/scenarios/admin-membership-plans/POST_admin_membership_plans.md)                 |
| `GET /admin/membership-plans/categories`         | J1      | [scenario](../../endpoints/scenarios/admin-membership-plans/GET_admin_membership_plans_categories.md)       |
| `POST /admin/membership-plans/categories`        | J1      | [scenario](../../endpoints/scenarios/admin-membership-plans/POST_admin_membership_plans_categories.md)      |
| `DELETE /admin/membership-plans/categories/{id}` | J3      | [scenario](../../endpoints/scenarios/admin-membership-plans/DELETE_admin_membership_plans_categories_id.md) |
| `GET /admin/membership-plans/entitlements`       | J1      | [scenario](../../endpoints/scenarios/admin-membership-plans/GET_admin_membership_plans_entitlements.md)     |
| `GET /admin/membership-plans/{id}`               | J1      | [scenario](../../endpoints/scenarios/admin-membership-plans/GET_admin_membership_plans_id.md)               |
| `PATCH /admin/membership-plans/{id}`             | J2, J3  | [scenario](../../endpoints/scenarios/admin-membership-plans/PATCH_admin_membership_plans_id.md)             |
| `DELETE /admin/membership-plans/{id}`            | J3      | [scenario](../../endpoints/scenarios/admin-membership-plans/DELETE_admin_membership_plans_id.md)            |
| `GET /membership/plans`                          | J4      | [scenario](../../endpoints/scenarios/membership/GET_membership_plans.md)                                    |
