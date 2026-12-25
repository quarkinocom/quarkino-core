# Customer groups

A shop treats some people differently: wholesale, staff, the trade, members. A group is that difference with a name.
It decides which price list a person is priced from, whether they pay tax, and whether prices are shown to them with it.

## Who, and what must be true first

- **Making, changing or removing a group is only for an operator who speaks for the instance (#222):** acting in its own organisation, or holding the permission for every one. Anyone else is 403 `organization.instance_only`; reading stays open, without `memberCount` (how many are in it, everywhere).
- **Actors.** An operator with `customer_groups.list` and `customer_groups.edit` for the groups; `users.view` and
  `users.edit` for who is in them. They are different jobs: whoever may edit every group may not, by that, move a
  customer. The system, which puts people in a group while a membership lasts.
- **Records.** One group is the default: the visitor's, and everybody's who is in no other.
- **Scope.** Groups are the instance's. Every organisation shares them.
- **Screen.** `customer-groups`, and the customer's page ([screens](../../admin-panel/screens.md)).
- **Who is in a group is only for an operator who speaks for the instance** (acting in its own organisation, or holding the permission
  for every organisation): an account is not one organisation's. Anyone else is 403 `user.instance_only`, whatever
  their role grants, and finds their customers at [the people of an organisation](../02-people/people-of-an-organisation.md) ([D-013](../../decisions/D-013-whose-people-an-operator-sees.md)).

## The map

```mermaid
flowchart TD
  G["Groups, strongest first"] --> D{"Which group is this person's?"}
  U["By hand"] --> D
  M["By a membership, while it lasts"] --> D
  D -->|"in several: highest order, then key"| ONE["One group"]
  D -->|"in none, or not signed in"| DEF["The default group"]
  ONE --> P["Price list, tax, how prices are shown"]
  DEF --> P
```

## Journeys

### J1. Make a tier

**Where they are.** Commerce → Customer groups.

1. `GET /admin/commerce/groups` → by page, strongest first, each with `memberCount`; `q` looks in key and name.
2. New → `POST /admin/commerce/groups` `{key: "wholesale", name: "Wholesale", taxExempt: true,
priceDisplayMode: "EXCLUSIVE", sortOrder: 20}` → `201`.
3. Its prices come next ([price lists](price-lists.md)).
4. One group alone, as the list shows it → `GET /admin/commerce/groups/{id}` → `{ group }` with `memberCount`, or
   `404` `customer_group.not_found` (experimental).

**Result.** A tier nobody is in yet.

**If, and else.**

| What is different                                                        | The answer                                           | What the person sees                          | What they can do next                                          |
| ------------------------------------------------------------------------ | ---------------------------------------------------- | --------------------------------------------- | -------------------------------------------------------------- |
| a key with spaces or signs                                               | `422` `key`, `customer_group.invalid_key`            |                                               | letters, digits, `-`, `_`; capitals are made small             |
| the key exists, also for the loser of two at once                        | `409` `customer_group.exists`, at the field `key`    |                                               | edit that one; also the answer to a second click after success |
| marked default                                                           | `201`, and the old default is no longer              | every visitor's tax and prices change at once | the screen must say so                                         |
| marked default while another create or edit marks one at the same moment | the loser is `409` `customer_group.default_conflict` |                                               | try again                                                      |
| no name, an unknown key in the body                                      | `400`                                                |                                               |                                                                |
| an order number beyond what the column holds                             | likely `500`, _unverified_                           |                                               |                                                                |
| the list: nothing found                                                  | `200`, `total: 0`                                    |                                               |                                                                |

**What else changes.** Audit `customer_group.write`, with the key.

**Order and time.** Two people who make one key at the same moment: the first is `201`, the second `409`
`customer_group.exists`, and nothing is overwritten. Of two who each mark a default at once, an index keeps one: the
loser is `409` `customer_group.default_conflict` [prisma/migrations/20261226090000_customer_group_single_default].

**Can it be taken back.** J2.

### J2. Change or remove a tier

**Where they are.** The group's form.

1. `PATCH /admin/commerce/groups/{id}` with what changed → `200`. The key is not among it.
2. `DELETE /admin/commerce/groups/{id}` → `204`.

**Result.** The next price anybody in it reads follows.

**If, and else.**

| What is different                                                 | The answer                                                             | What the person sees                             | What they can do next                                                                                                               |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| key in the body; an empty body                                    | `400`                                                                  |                                                  |                                                                                                                                     |
| taking the default off the default                                | `409` `customer_group.default_required`                                | "make another the default"                       | do that instead                                                                                                                     |
| made the default while another edit or create does the same       | the loser is `409` `customer_group.default_conflict`                   |                                                  | try again                                                                                                                           |
| deleting the default                                              | `409` `customer_group.default_required`                                |                                                  | the same                                                                                                                            |
| deleting one with members, lists or membership plans that give it | `409` `customer_group.in_use` with `members`, `priceLists` and `plans` | "3 people, 1 list, 1 plan"                       | move them, one person at a time: there is no list of who they are here, **dead end** for a large group; change the plans (13-money) |
| gone already                                                      | `404` `customer_group.not_found`                                       |                                                  |                                                                                                                                     |
| switching tax exemption on                                        | `200`, no question asked                                               | the next order of everybody in it is without tax | the screen must ask                                                                                                                 |

**What else changes.** Audit `customer_group.write`: an edit holds the key and not what was there before; a deletion
holds only `deleted: true`, not the key. Open carts are priced again when they are read.

**Order and time.** Somebody who joins between the count and the delete leaves with the group, and so does a price
list made in that instant, prices and all: both rows cascade [prisma/schema/commerce/pricing.prisma]. Frozen orders
never change.

**Can it be taken back.** An edit, by editing. A deleted group is made again and is another group.

### J3. Move a customer between tiers

**Where they are.** A customer's page (02-people), "Groups".

1. `GET /admin/commerce/customers/{userId}/groups` → theirs, strongest first: the first is the one in force. `effective` says it outright, and for a person in none it is the shop's default with `implicit: true`.
2. They tick Wholesale → `PUT /admin/commerce/customers/{userId}/groups` `{groupKey: "wholesale", member: true}` →
   `200` with the list as it is now. One group a call; unticking is `member: false`.
3. The customer reloads the shop and sees the other price. Nobody writes to them.

**Result.** The next read is priced for the new group.

**If, and else.**

| What is different                                                | The answer                                                                        | What the person sees                               | What they can do next                                                       |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------- | -------------------------------------------------- | --------------------------------------------------------------------------- |
| in it already; not in it and unticked; a retry                   | `200`                                                                             | the list                                           | safe to repeat                                                              |
| no such group                                                    | `404` `customer_group.not_found`                                                  |                                                    |                                                                             |
| no such customer, or deleted                                     | `404` `user.not_found`                                                            |                                                    |                                                                             |
| `member` left out                                                | `400`                                                                             |                                                    |                                                                             |
| holds `settings:manage` and not `users.edit`                     | `403`, nothing written                                                            |                                                    |                                                                             |
| in the list because of a membership, ticked                      | `200`; the row becomes the operator's own                                         | the list                                           | the membership's end no longer takes them out                               |
| in the list because of a membership, unticked while it is active | `200`, and they stay in the group: the row is the membership's and leaves with it | the group still listed: the answer has no `source` | revoke the membership (J3 of [granted memberships](granted-memberships.md)) |
| added to a group weaker than the one they have                   | `200`, no price changes                                                           | "nothing happened"                                 | show which is in force                                                      |

**What else changes.** Audit `customer_group.assign`.

**Order and time.** Two operators, two groups: both stand. A cached page may show the old price a minute.

**Can it be taken back.** The same call the other way.

## Seen as a product

1. **Fixed (F-461):** adding by hand a customer whom a membership already put there makes the row the operator's own
   (`source: MANUAL`), so the membership's end does not take them out (`addUserToGroup` in
   `src/repositories/commerce/customer-group.repository.ts`).
2. **Fixed (F-462):** unticking a person while an active membership gives the group keeps them, the row now the
   membership's, and it leaves with the membership (`removeUserFromGroup` in
   `src/repositories/commerce/customer-group.repository.ts`).
3. **Fixed (F-463):** the create is a plain create: a key that exists, also for the loser of a race, is `409`
   `customer_group.exists`; a unique index holds the default to one, and the loser of two is `409`
   `customer_group.default_conflict` (`createCustomerGroup`, `groupWriteConflict` in
   `src/services/commerce/customer-group-admin.service.ts`;
   `prisma/migrations/20261226090000_customer_group_single_default`).
4. **Fixed (F-464):** a delete counts the membership plans that give the group and is refused `409`
   `customer_group.in_use` with `plans` in `params` (`countCustomerGroupReferences`, `deleteCustomerGroupForAdmin`).
5. The audit rows hold no before. "Who made us tax-free?" is answered, "what else was changed" is not.
   **Found:** [src/routes/admin/customer-groups.routes.ts:170] a group's deletion row holds `deleted: true` and no key,
   so a search by the deleted group's key finds nothing (the same gap F-631 closed for price lists).
6. Missing: who is in a group; moving many (a customer import may, _unverified_); a date by which somebody leaves; a
   word to the customer.
7. **Done (#222):** groups cross organisations, and an operator of one shop no longer edits the tiers of all.
8. Works well: a person's group is never in the request; idempotent both ways; an in-use refusal with numbers.

## Operations told here

| Operation                                       | Journey | Scenario document                                                                                  |
| ----------------------------------------------- | ------- | -------------------------------------------------------------------------------------------------- |
| `GET /admin/commerce/groups`                    | J1      | [scenario](../../endpoints/scenarios/admin-commerce/GET_admin_commerce_groups.md)                  |
| `GET /admin/commerce/groups/{id}`               | J1      | [scenario](../../endpoints/scenarios/admin-commerce/GET_admin_commerce_groups_id.md)               |
| `POST /admin/commerce/groups`                   | J1      | [scenario](../../endpoints/scenarios/admin-commerce/POST_admin_commerce_groups.md)                 |
| `PATCH /admin/commerce/groups/{id}`             | J2      | [scenario](../../endpoints/scenarios/admin-commerce/PATCH_admin_commerce_groups_id.md)             |
| `DELETE /admin/commerce/groups/{id}`            | J2      | [scenario](../../endpoints/scenarios/admin-commerce/DELETE_admin_commerce_groups_id.md)            |
| `GET /admin/commerce/customers/{userId}/groups` | J3      | [scenario](../../endpoints/scenarios/admin-commerce/GET_admin_commerce_customers_userId_groups.md) |
| `PUT /admin/commerce/customers/{userId}/groups` | J3      | [scenario](../../endpoints/scenarios/admin-commerce/PUT_admin_commerce_customers_userId_groups.md) |
