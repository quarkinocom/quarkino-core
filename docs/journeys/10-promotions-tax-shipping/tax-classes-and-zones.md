# Tax classes and zones

A class is a kind of thing as the taxman sees it (standard, reduced); a zone is a place with its own taxes. Neither says how much: that is the [rate](tax-rates.md), one per class and zone and period.

## Who, and what must be true first

- **Bookkeeper** with `tax.list`, `tax.create`, `tax.edit`. Deleting a zone also needs to speak for the instance, not for one organisation.
- No feature switch. The sale rules of a type name the default class, the place of establishment and the behaviour ([sale rules](../05-content-model/sale-rules.md)).
- **Screen.** `tax` ([screens](../../admin-panel/screens.md)).

## The map

```mermaid
flowchart TD
  A["An address: country, region, postcode"] --> Z{"Zones whose countries hold it, or that name none"}
  Z -->|"a postcode prefix fits"| P["that one"]
  Z -->|"else a region"| R["that one"]
  Z -->|"else a country"| C["that one"]
  Z -->|"else"| D{"A default zone"}
  D -->|"yes"| DZ["the default"]
  D -->|"no"| N["no zone: the sale is untaxed"]
  L["A line: its own class"] -->|"none"| LD["the type's class, else the default class"]
  P --> X["class and zone: a rate"]
  LD --> X
```

## Journeys

### J1. Set up tax on a new shop

**Where they are.** Settings → Tax, three empty tabs.

1. `GET /admin/tax/classes` → `200`, empty: "Nothing is taxed yet". And it is not: with no default class every sale is untaxed, without an error [src/services/commerce/tax/tax.service.ts:80-100].
2. `POST /admin/tax/classes` `{key: "standard", name: "Standard", kind: "STANDARD", isDefault: true}` → `201` `{id, key, name}`. The answer is a receipt, not the record; the screen reads `GET /admin/tax/classes/{id}` or the list for the rest.
3. Again for "reduced".
4. `GET /admin/tax/zones`, `POST /admin/tax/zones` `{key: "home", name, countryCodes: ["XX"], priority: 0}`, then `{key: "world", name: "Rest of the world", isDefault: true}` → `201` each.
5. Rates: [tax rates](tax-rates.md).
6. Say where the shop is and how prices are meant: `tax_origin_country`, `tax_behavior` in the sale rules. Without the country the buyer's own country is taken for the shop's, so every sale is at home and none is an export or a reverse charge [src/services/commerce/tax/tax-context.service.ts:178-198].

**Result.** Places and kinds exist; until a rate joins them nothing is charged.

**If, and else.**

| What is different                             | The answer                                                   | What the person sees                                                                          | What they can do next                   |
| --------------------------------------------- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------- | --------------------------------------- |
| the key has a capital, a digit first, a space | `422` `key`: `tax.invalid_key` (`^[a-z][a-z0-9_-]*$`)        |                                                                                               | correct                                 |
| the key exists; a second click                | `409` `tax.class_exists` / `tax.zone_exists`                 |                                                                                               | reload                                  |
| **two people make the same class at once**    | both `201`: the second overwrites the first's name and kind  | neither knows                                                                                 | reload after saving                     |
| two people make the same zone at once         | one `201`, one bare `500` (from the code)                    |                                                                                               | reload                                  |
| a second class with `isDefault: true`         | `201`; the first stops being the default, in one transaction | the star moves                                                                                |                                         |
| **a second zone with `isDefault: true`**      | `201`, and now there are two                                 | which of them is used is told by priority, then key                                           | make one only                           |
| no default zone                               | `201`                                                        | addresses in no zone pay no tax; a warning in the log, nothing on a screen                    | make a default zone                     |
| a country nobody knows                        | `201`: two letters are enough                                |                                                                                               |                                         |
| a zone without any place and not default      | `201`; it never matches, unlike shipping, which refuses it   | a zone that does nothing                                                                      |                                         |
| `kind: ZERO` or `EXEMPT`                      | `201`, and read by nothing in the working-out                | a word on a screen: the zero must come from a rate of 0 or from the sale rule of exempt terms | make a rate of 0                        |
| nobody in the list of zones after searching   | `200`, empty                                                 |                                                                                               | clear the search                        |
| session gone                                  | `401`                                                        |                                                                                               | sign in; the form is kept by the screen |

**What else changes.** Audit `tax_class.write`, `tax_zone.write` with the key, no values. Product forms offer the new class.

**Order and time.** At once: the next basket. A basket already drawn shows the new tax at its next read.

**Can it be taken back.** J3.

### J2. Change a class or a zone

1. `GET /admin/tax/classes/{id}` or `GET /admin/tax/zones/{id}` → the form.
2. `PATCH /admin/tax/classes/{id}` `{name, kind, sortOrder, isDefault}`; `PATCH /admin/tax/zones/{id}` `{name, countryCodes, regionCodes, postcodePrefixes, priority, isDefault}` → `200`, a receipt. Lists replace whole. Keys never change.

**Result.** Moving a country from one zone to another changes the tax of the next sale there. Orders keep theirs.

**If, and else.**

| What is different                                | The answer                                         | What the person sees                             | What they can do next                    |
| ------------------------------------------------ | -------------------------------------------------- | ------------------------------------------------ | ---------------------------------------- |
| `isDefault: false` on the default class          | `409` `tax.default_class_required`                 |                                                  | make another the default: the star moves |
| **`isDefault: false` on the default zone**       | `200`, and now there is none                       | every address outside the named zones is untaxed | put it back                              |
| an empty body, the key in it                     | `400`                                              |                                                  |                                          |
| unknown id                                       | `404` `tax.class_not_found` / `tax.zone_not_found` |                                                  | reload                                   |
| zone deleted between the look and the write      | a bare `500` (from the code)                       |                                                  | reload                                   |
| a country taken out of the only zone that had it | `200`                                              | falls to the default zone                        | check with [resolve](tax-rates.md)       |
| two people                                       | last wins                                          |                                                  |                                          |

**What else changes.** Audit, without what was before. A draft at the desk changes at its next working-out.

**Can it be taken back.** Type the old values, if somebody remembers them.

### J3. Clear out a zone that is not used

1. `DELETE /admin/tax/zones/{id}` → `204`.

**If, and else.**

| What is different                                        | The answer                                  | What the person sees                    | What they can do next                                 |
| -------------------------------------------------------- | ------------------------------------------- | --------------------------------------- | ----------------------------------------------------- |
| the caller speaks for one organisation only              | `403` `tax.zones_are_the_instances`         | though they may create and change zones | ask the owner                                         |
| it is the default                                        | `409` `tax.default_zone_required`           |                                         | name another first                                    |
| **any rate names it, also a switched-off or lapsed one** | `409` `tax.still_referenced` with `count`   | "2 rates use it"                        | **dead end**: no route deletes a rate                 |
| a rate is made at the same moment                        | the key in the database refuses; same `409` |                                         |                                                       |
| gone                                                     | `404`                                       |                                         |                                                       |
| a class                                                  | there is no route                           | **dead end**                            | hide it on the screen; products must be moved by hand |

**What else changes.** Audit `tax_zone.delete` with the key.

**Order and time.** Told under J2's race. **Can it be taken back.** Make it again with the same key.

## Seen as a product

1. **Found (checked):** src/services/commerce/tax/tax-admin.service.ts:167-172 with src/repositories/commerce/tax.repository.ts:93: creating a class is a look and then an upsert; of two at once the later one changes the earlier one's record and both are told it was made.
2. **Found (checked):** src/repositories/commerce/tax.repository.ts:151-157: zones have no "one default" rule, neither way; classes do (:86-92).
3. **Found (checked):** src/services/commerce/tax/tax-admin.service.ts:243 with the absence of a route deleting a rate (`removeTaxRate`, :488, is called by recipes only: src/services/commerce/recipe-kinds.ts:566): a zone that ever had a rate stays for good.
4. **Found (checked):** the race of a new zone (:265-271) and of a changed zone (:273-278) reach the caller as `500`.
5. **Found:** `kind` of a class is stored and shown, and no file of the working-out reads it.
6. Only deletion asks for the instance's voice; creating, moving a country and unsetting the default do as much and ask for nothing.
7. A shipping zone without a place is refused, a tax zone is not. One rule would be better.
8. The log's "no tax rate is configured for this destination" is the only sign of an untaxed sale [src/services/commerce/tax/tax-context.service.ts:310]; a bookkeeper never sees it.

## Operations told here

| Operation                       | Where | Scenario                                                                      |
| ------------------------------- | ----- | ----------------------------------------------------------------------------- |
| `GET /admin/tax/classes`        | J1    | [scenario](../../endpoints/scenarios/admin-tax/GET_admin_tax_classes.md)      |
| `POST /admin/tax/classes`       | J1    | [scenario](../../endpoints/scenarios/admin-tax/POST_admin_tax_classes.md)     |
| `GET /admin/tax/classes/{id}`   | J2    | [scenario](../../endpoints/scenarios/admin-tax/GET_admin_tax_classes_id.md)   |
| `PATCH /admin/tax/classes/{id}` | J2    | [scenario](../../endpoints/scenarios/admin-tax/PATCH_admin_tax_classes_id.md) |
| `GET /admin/tax/zones`          | J1    | [scenario](../../endpoints/scenarios/admin-tax/GET_admin_tax_zones.md)        |
| `POST /admin/tax/zones`         | J1    | [scenario](../../endpoints/scenarios/admin-tax/POST_admin_tax_zones.md)       |
| `GET /admin/tax/zones/{id}`     | J2    | [scenario](../../endpoints/scenarios/admin-tax/GET_admin_tax_zones_id.md)     |
| `PATCH /admin/tax/zones/{id}`   | J2    | [scenario](../../endpoints/scenarios/admin-tax/PATCH_admin_tax_zones_id.md)   |
| `DELETE /admin/tax/zones/{id}`  | J3    | [scenario](../../endpoints/scenarios/admin-tax/DELETE_admin_tax_zones_id.md)  |
