# Tax classes and zones

A class is a kind of thing as the taxman sees it (standard, reduced); a zone is a place with its own taxes. Neither says how much: that is the [rate](tax-rates.md), one per class and zone and period.

## Who, and what must be true first

- **Bookkeeper** with `tax.list`, `tax.create`, `tax.edit`. Making, changing or deleting a zone or a class also needs to speak for the instance, not for one organisation (#222).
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

| What is different                             | The answer                                                                                           | What the person sees                                                                                     | What they can do next                   |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| the key has a capital, a digit first, a space | `422` `key`: `tax.invalid_key` (`^[a-z][a-z0-9_-]*$`)                                                |                                                                                                          | correct                                 |
| the key exists; a second click                | `409` `tax.class_exists` / `tax.zone_exists`                                                         |                                                                                                          | reload                                  |
| two people make the same class at once        | one `201`, one `409` `tax.class_exists`: the unique key decides (F-500)                              |                                                                                                          | reload                                  |
| two people make the same zone at once         | one `201`, one `409` `tax.zone_exists`: the unique key decides (F-502)                               |                                                                                                          | reload                                  |
| a second class with `isDefault: true`         | `201`; the first stops being the default, in one transaction                                         | the star moves                                                                                           |                                         |
| a second zone with `isDefault: true`          | `201`; the first stops being the default, in one transaction (F-501)                                 | the star moves                                                                                           |                                         |
| two people make a zone the default at once    | one wins; the other is `409` `tax.default_zone_changed` (F-501)                                      |                                                                                                          | reload                                  |
| the caller speaks for one organisation only   | zones: `403` `tax.zones_are_the_instances`; classes: `403` `organization.instance_only` (#222)       |                                                                                                          | ask the owner                           |
| no default zone                               | `201`                                                                                                | addresses in no zone pay no tax; a warning in the log, nothing on a screen                               | make a default zone                     |
| a country nobody knows                        | `201`: two letters are enough                                                                        |                                                                                                          |                                         |
| a zone without any place and not default      | `201`; it never matches, unlike shipping, which refuses it                                           | a zone that does nothing                                                                                 |                                         |
| `kind: ZERO` or `EXEMPT`                      | `201`; its rates may not charge: one above 0 % is `422` `components`: `tax.class_is_untaxed` (F-212) | the zero still comes from a rate of 0 (or the sale rule of exempt terms): the working-out reads the rate | make a rate of 0                        |
| nobody in the list of zones after searching   | `200`, empty                                                                                         |                                                                                                          | clear the search                        |
| session gone                                  | `401`                                                                                                |                                                                                                          | sign in; the form is kept by the screen |

**What else changes.** Audit `tax_class.write`, `tax_zone.write` with the key, no values. Product forms offer the new class.

**Order and time.** At once: the next basket. A basket already drawn shows the new tax at its next read.

**Can it be taken back.** J3.

### J2. Change a class or a zone

1. `GET /admin/tax/classes/{id}` or `GET /admin/tax/zones/{id}` → the form.
2. `PATCH /admin/tax/classes/{id}` `{name, kind, sortOrder, isDefault, isActive}`; `PATCH /admin/tax/zones/{id}` `{name, countryCodes, regionCodes, postcodePrefixes, priority, isDefault}` → `200`, a receipt. Lists replace whole. Keys never change.

**Result.** Moving a country from one zone to another changes the tax of the next sale there. Orders keep theirs.

**If, and else.**

| What is different                                         | The answer                                                                                      | What the person sees                                                                       | What they can do next                    |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------- |
| `isDefault: false` on the default class                   | `409` `tax.default_class_required`                                                              |                                                                                            | make another the default: the star moves |
| `isActive: false`: a class retired                        | `200`; it stays on every product, rate and method that names it                                 | a product that does not name it yet is refused it: `422` `tax_class`, `tax.class_inactive` | J4 to remove one nothing names           |
| `isActive: false` on the default class                    | `409` `tax.default_class_required`                                                              |                                                                                            | make another the default first           |
| `kind` to `ZERO` or `EXEMPT` while an active rate charges | `409` `tax.class_still_charges` with `count` (F-212)                                            |                                                                                            | set those rates to 0 % first             |
| the caller speaks for one organisation only               | a zone: `403` `tax.zones_are_the_instances`; a class: `403` `organization.instance_only` (#222) |                                                                                            | ask the owner                            |
| a zone's `isDefault: true`                                | `200`; the previous default is demoted in the same transaction (F-501)                          | the star moves                                                                             |                                          |
| `isDefault: false` on the default zone (#269)             | `409` `tax.default_zone_required`                                                               | the star cannot be taken off, only moved                                                   | make another the default first           |
| an empty body, the key in it                              | `400`                                                                                           |                                                                                            |                                          |
| unknown id                                                | `404` `tax.class_not_found` / `tax.zone_not_found`                                              |                                                                                            | reload                                   |
| zone deleted between the look and the write               | a bare `500` (from the code)                                                                    |                                                                                            | reload                                   |
| a country taken out of the only zone that had it          | `200`                                                                                           | falls to the default zone                                                                  | check with [resolve](tax-rates.md)       |
| two people                                                | last wins; two at once each making a zone the default: one `409` `tax.default_zone_changed`     |                                                                                            |                                          |

**What else changes.** Audit, without what was before. A draft at the desk changes at its next working-out.

**Can it be taken back.** Type the old values, if somebody remembers them.

### J3. Clear out a zone that is not used

1. `DELETE /admin/tax/zones/{id}` → `204`.

**If, and else.**

| What is different                                        | The answer                                  | What the person sees                    | What they can do next                                       |
| -------------------------------------------------------- | ------------------------------------------- | --------------------------------------- | ----------------------------------------------------------- |
| the caller speaks for one organisation only              | `403` `tax.zones_are_the_instances`         | (the same refusal on create and change) | ask the owner                                               |
| it is the default                                        | `409` `tax.default_zone_required`           |                                         | name another first                                          |
| **any rate names it, also a switched-off or lapsed one** | `409` `tax.still_referenced` with `count`   | "2 rates use it"                        | delete those rates first ([tax rates](tax-rates.md), F-213) |
| a rate is made at the same moment                        | the key in the database refuses; same `409` |                                         |                                                             |
| gone                                                     | `404`                                       |                                         |                                                             |
| a class                                                  | its own route                               |                                         | J4                                                          |

**What else changes.** Audit `tax_zone.delete` with the key.

**Order and time.** Told under J2's race. **Can it be taken back.** Make it again with the same key.

### J4. Remove a class nobody uses, or retire one that is used

**Where they are.** Tax → Classes: a class made by mistake, or one the shop no longer sells under.

1. "Delete" after a confirmation → `DELETE /admin/tax/classes/{id}` → `204`.
2. Refused because something names it: the message says what and how many (`rates:2, products:14`). They either move those away and press again, or retire the class instead → `PATCH /admin/tax/classes/{id}` `{isActive: false}` (J2).

**Result.** The class is gone; product forms no longer offer it. A retired class stays where it is named and is offered to nothing new.

**If, and else.**

| What is different                                                                                                                                                 | The answer                                                                                                                                                      | What the person sees          | What they can do next                                                                                                                                 |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| the caller speaks for one organisation only                                                                                                                       | `403` `tax.classes_are_the_instances`, before anything is looked up                                                                                             |                               | ask the owner                                                                                                                                         |
| it is the default                                                                                                                                                 | `409` `tax.default_class_required`                                                                                                                              |                               | name another default first                                                                                                                            |
| a rate names it (switched off or lapsed too), a shipping method, a product (one in the trash is counted apart, as `trashedProducts`), a content type's sale rules | `409` `tax.class_in_use`, naming the class; `details.uses` has a count for each of `rates`, `shippingMethods`, `products`, `trashedProducts` and `contentTypes` | "2 rates, 14 products use it" | delete the rates ([tax rates](tax-rates.md)), move the products and methods, change the [sale rules](../05-content-model/sale-rules.md); or retire it |
| products in the trash name it                                                                                                                                     | not counted: `204`                                                                                                                                              | deleted                       | see "Seen as a product"                                                                                                                               |
| unknown id; a second click                                                                                                                                        | `404` `tax.class_not_found`                                                                                                                                     | gone already                  | reload                                                                                                                                                |
| made the default between the check and the delete                                                                                                                 | `409` `tax.default_class_required`: the delete takes only a row that is not the default                                                                         |                               |                                                                                                                                                       |
| a rate made for it between the check and the delete                                                                                                               | the database refuses, and the check is run again: `409` `tax.class_in_use`                                                                                      |                               |                                                                                                                                                       |
| a product or a method saved with it in that moment                                                                                                                | `204`: a product and a method hold the key, and no key in the database protects it                                                                              | nothing                       | see "Seen as a product"                                                                                                                               |
| no `tax.edit`                                                                                                                                                     | `403`                                                                                                                                                           | hide the button               |                                                                                                                                                       |
| session gone                                                                                                                                                      | `401`                                                                                                                                                           |                               | sign in                                                                                                                                               |

**What else changes.** Audit `tax_class.delete` with the key. Nothing else is written: no product is changed. The route is experimental in the contract.

**Order and time.** The uses are counted, then the row is deleted; only a rate is held by the database in between [src/services/commerce/tax/tax-admin.service.ts:221-247]. Two deletes at once: one `204`, one `404`.

**Can it be taken back.** Make it again with the same key (J1): it is a new row with a new id, its kind, name and order typed again. Products and methods name the key and find it again; rates named the old id, and there were none.

## Seen as a product

1. **Fixed (F-500):** creating a class lets the unique key decide: of two at once the second is `409` `tax.class_exists` [src/services/commerce/tax/tax-admin.service.ts:175-186].
2. **Fixed (F-501):** at most one zone is the default: making one the default demotes the previous one in the same transaction, the partial unique index `tax_zones_one_default` holds it, and a race is `409` `tax.default_zone_changed` (`src/repositories/commerce/tax.repository.ts`, `createTaxZone`, `updateTaxZone`). And at least one stays: `isDefault: false` on the default zone is `409` `tax.default_zone_required` (`updateTaxZoneForAdmin`), as for classes (#269).
3. **Fixed (F-213):** a rate can be deleted (`DELETE /admin/tax/rates/{id}`), so a zone that had one can go.
4. **Fixed (F-502):** two writes of one zone key let the unique key decide: the loser is `409` `tax.zone_exists` (`src/services/commerce/tax/tax-admin.service.ts`, `zoneWriteError`). A zone deleted between the look and the write of a change is still a bare `500`: only a unique violation is mapped (`src/services/commerce/tax/tax-admin.service.ts:399-409`).
5. **Fixed (F-212):** a class of kind `ZERO` or `EXEMPT` holds no rate that charges: such a rate is refused (422), and so is changing the kind while an active rate charges (409 `tax.class_still_charges`).
6. **Fixed:** the writes of zones, classes and rates all ask for the instance's voice (`src/routes/admin/tax.routes.ts`).
7. A shipping zone without a place is refused, a tax zone is not. One rule would be better.
8. The log's "no tax rate is configured for this destination" is the only sign of an untaxed sale [src/services/commerce/tax/tax-context.service.ts:310]; a bookkeeper never sees it.
9. **Fixed (#356):** deleting a class counts the products in the trash too, as `trashedProducts` among the blockers: empty them from the trash, or retire the class. A product or a shipping method saved with the class while it is being deleted is caught as well: each takes the class's row lock (`holdTaxClass`, src/repositories/commerce/tax.repository.ts), so either the delete counts it and is refused (409), or the save finds the class gone (422 by the field). A rollback to a version naming a class deleted since is 422 too. A content type's sale rules and an import of entries take the same lock: 422 by the field `tax_class`, and a refused row.

## Operations told here

| Operation                        | Where  | Scenario                                                                       |
| -------------------------------- | ------ | ------------------------------------------------------------------------------ |
| `GET /admin/tax/classes`         | J1     | [scenario](../../endpoints/scenarios/admin-tax/GET_admin_tax_classes.md)       |
| `POST /admin/tax/classes`        | J1     | [scenario](../../endpoints/scenarios/admin-tax/POST_admin_tax_classes.md)      |
| `GET /admin/tax/classes/{id}`    | J2     | [scenario](../../endpoints/scenarios/admin-tax/GET_admin_tax_classes_id.md)    |
| `PATCH /admin/tax/classes/{id}`  | J2, J4 | [scenario](../../endpoints/scenarios/admin-tax/PATCH_admin_tax_classes_id.md)  |
| `DELETE /admin/tax/classes/{id}` | J4     | [scenario](../../endpoints/scenarios/admin-tax/DELETE_admin_tax_classes_id.md) |
| `GET /admin/tax/zones`           | J1     | [scenario](../../endpoints/scenarios/admin-tax/GET_admin_tax_zones.md)         |
| `POST /admin/tax/zones`          | J1     | [scenario](../../endpoints/scenarios/admin-tax/POST_admin_tax_zones.md)        |
| `GET /admin/tax/zones/{id}`      | J2     | [scenario](../../endpoints/scenarios/admin-tax/GET_admin_tax_zones_id.md)      |
| `PATCH /admin/tax/zones/{id}`    | J2     | [scenario](../../endpoints/scenarios/admin-tax/PATCH_admin_tax_zones_id.md)    |
| `DELETE /admin/tax/zones/{id}`   | J3     | [scenario](../../endpoints/scenarios/admin-tax/DELETE_admin_tax_zones_id.md)   |
