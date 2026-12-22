# Customer groups

A shop treats some people differently: wholesale, staff, the trade, members. A group is that difference with a name.
It decides which price list a person is priced from, whether they pay tax, and whether prices are shown to them with it.

## Who, and what must be true first

- **Actors.** An operator with `customer_groups.list` and `customer_groups.edit` for the groups; `users.view` and
  `users.edit` for who is in them. They are different jobs: whoever may edit every group may not, by that, move a
  customer. The system, which puts people in a group while a membership lasts.
- **Records.** One group is the default: the visitor's, and everybody's who is in no other.
- **Scope.** Groups are the instance's. Every organisation shares them.
- **Screen.** `customer-groups`, and the customer's page ([screens](../../admin-panel/screens.md)).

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

**Result.** A tier nobody is in yet.

**If, and else.**

| What is different                            | The answer                                | What the person sees                          | What they can do next                                          |
| -------------------------------------------- | ----------------------------------------- | --------------------------------------------- | -------------------------------------------------------------- |
| a key with spaces or signs                   | `422` `key`, `customer_group.invalid_key` |                                               | letters, digits, `-`, `_`; capitals are made small             |
| the key exists                               | `409` `customer_group.exists`             |                                               | edit that one; also the answer to a second click after success |
| marked default                               | `201`, and the old default is no longer   | every visitor's tax and prices change at once | the screen must say so                                         |
| no name, an unknown key in the body          | `400`                                     |                                               |                                                                |
| an order number beyond what the column holds | likely `500`, _unverified_                |                                               |                                                                |
| the list: nothing found                      | `200`, `total: 0`                         |                                               |                                                                |

**What else changes.** Audit `CustomerGroupWrite`.

**Order and time.** Two people who make one key at the same moment: the second **overwrites** the first, and both are
told `201`. Two who each mark a default at once may leave two defaults.

**Can it be taken back.** J2.

### J2. Change or remove a tier

**Where they are.** The group's form.

1. `PATCH /admin/commerce/groups/{id}` with what changed → `200`. The key is not among it.
2. `DELETE /admin/commerce/groups/{id}` → `204`.

**Result.** The next price anybody in it reads follows.

**If, and else.**

| What is different                  | The answer                                                    | What the person sees                             | What they can do next                                                                                  |
| ---------------------------------- | ------------------------------------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| key in the body; an empty body     | `400`                                                         |                                                  |                                                                                                        |
| taking the default off the default | `409` `customer_group.default_required`                       | "make another the default"                       | do that instead                                                                                        |
| deleting the default               | `409` `customer_group.default_required`                       |                                                  | the same                                                                                               |
| deleting one with members or lists | `409` `customer_group.in_use` with `members` and `priceLists` | "3 people, 1 list"                               | move them, one person at a time: there is no list of who they are here, **dead end** for a large group |
| a membership plan still gives it   | `204` if nobody is in it now                                  | the plan quietly gives no group                  | look at the plans first                                                                                |
| gone already                       | `404` `customer_group.not_found`                              |                                                  |                                                                                                        |
| switching tax exemption on         | `200`, no question asked                                      | the next order of everybody in it is without tax | the screen must ask                                                                                    |

**What else changes.** Audit with the key and not what was there before. Open carts are priced again when they are read.

**Order and time.** Somebody who joins between the count and the delete leaves with the group, and so does a price
list made in that instant, prices and all: both rows cascade [prisma/schema/commerce/pricing.prisma]. Frozen orders
never change.

**Can it be taken back.** An edit, by editing. A deleted group is made again and is another group.

### J3. Move a customer between tiers

**Where they are.** A customer's page (02-people), "Groups".

1. `GET /admin/commerce/customers/{userId}/groups` → theirs, strongest first: the first is the one in force.
2. They tick Wholesale → `PUT /admin/commerce/customers/{userId}/groups` `{groupKey: "wholesale", member: true}` →
   `200` with the list as it is now. One group a call; unticking is `member: false`.
3. The customer reloads the shop and sees the other price. Nobody writes to them.

**Result.** The next read is priced for the new group.

**If, and else.**

| What is different                              | The answer                                 | What the person sees | What they can do next                               |
| ---------------------------------------------- | ------------------------------------------ | -------------------- | --------------------------------------------------- |
| in it already; not in it and unticked; a retry | `200`                                      | the list             | safe to repeat                                      |
| no such group                                  | `404` `customer_group.not_found`           |                      |                                                     |
| no such customer, or deleted                   | `404` `user.not_found`                     |                      |                                                     |
| `member` left out                              | `400`                                      |                      |                                                     |
| holds `settings:manage` and not `users.edit`   | `403`, nothing written                     |                      |                                                     |
| in the list because of a membership            | looks the same: the answer has no `source` |                      | unticking takes it away though the membership lasts |
| added to a group weaker than the one they have | `200`, no price changes                    | "nothing happened"   | show which is in force                              |

**What else changes.** Audit `CustomerGroupAssign`.

**Order and time.** Two operators, two groups: both stand. A cached page may show the old price a minute.

**Can it be taken back.** The same call the other way.

## Seen as a product

1. **Found:** [src/repositories/commerce/customer-group.repository.ts:103-109] adding by hand a customer whom a
   membership already put there leaves the row as the membership's, and the membership's end takes them out.
2. **Found:** [src/repositories/commerce/customer-group.repository.ts:111-113] unticking removes the membership's row
   too, while the membership lasts, and nothing puts it back.
3. **Found:** [src/repositories/commerce/customer-group.repository.ts:52-67] the create is an upsert: of two at once
   the second replaces the first without a word. No index holds the default to one
   [prisma/schema/commerce/pricing.prisma:93-111].
4. **Found:** [src/services/commerce/customer-group-admin.service.ts:154-161] what refuses a delete does not count the
   membership plans that give the group.
5. The audit rows hold no before. "Who made us tax-free?" is answered, "what else was changed" is not.
6. Missing: who is in a group; moving many (a customer import may, _unverified_); a date by which somebody leaves; a
   word to the customer.
7. Groups cross organisations: an operator of one shop edits the tiers of another. Decide before a second shop.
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
