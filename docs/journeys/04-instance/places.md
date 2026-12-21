# Places

The tree of where things are: continent, country, province, city, town, neighbourhood. Addresses hang
from it, shipping zones and promotions name it, and the address form's list of provinces is read from
it. The installation plants continents, countries and provinces; everything below is the operator's.

## Who, and what must be true first

- **Operator**: `divisions.list`, `.search`, `.view`, `.create`, `.edit`, `.destroy` (inside
  `settings:manage`). Reached under System, Places.
- One tree for the whole instance, whichever organisation they act in. No feature switch.
- The countries themselves are fixed reference data; a COUNTRY node names one by its two-letter code.

## The map

```mermaid
flowchart TD
  ROOTS["Roots: continents or countries"] --> CH["Children, page by page"]
  FIND["Search any language"] --> NODE["One place with its ancestors"]
  CH --> NODE
  NODE --> ADD["Add below"]
  NODE --> EDIT["Rename, recode, change level"]
  NODE --> MOVE["Move with everything below"]
  NODE --> ORD["Order the siblings"]
  NODE --> TRANS["Name in another language"]
  NODE --> DEL{"Delete"}
  DEL -->|"has children"| R1["400 geo.has_children"]
  DEL -->|"a published promotion names it"| R2["400 geo.named_by_promotion"]
  DEL -->|"free"| GONE["Gone: addresses keep their text, lose the link"]
```

## Journeys

### J1. An operator walks down the tree

**Where they are.** Places, nothing open.

1. → `GET /admin/divisions/?parentId=` (empty: the roots) → by their order, then name.
2. They open Iran → `GET /admin/divisions/?parentId=<id>` → provinces. They open one →
   `GET /admin/divisions/{id}` → the place with its ancestors from the root.
3. They are looking for a town they do not know the province of → `GET /admin/divisions/search?q=...`
   → hits in any language, each with its ancestors so two places of one name can be told apart.

**Result.** The place, and where it is.

**If, and else.**

| What is different               | Answer                  | What they see                                  | What next                                                                                |
| ------------------------------- | ----------------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `parentId` left out             | 200, every place, paged | A flat list                                    | Useful with `level` or `countryCode` filters                                             |
| Nothing below                   | 200, empty              | "Nothing here yet", add                        | J2                                                                                       |
| Unknown id                      | 404 `geo.not_found`     | —                                              | It was deleted: go up                                                                    |
| Search of one letter, many hits | 200, paged              | Long list                                      | Add `level`. Translated names are matched among the first 500 only                       |
| Persian panel                   | 200, base names         | English names, also for a hit found in Persian | The panel edits the base name; the public provinces are served in Persian (Fixed, F-227) |
| No right                        | 403                     | —                                              | —                                                                                        |

**What else changes.** Nothing. **Order and time.** Straight from the database. **Can it be taken
back.** Not applicable.

### J2. An operator adds the cities of a province

**Where they are.** Inside the province.

1. "Add" → `POST /admin/divisions/` `{parentId, level: "CITY", name, …}` → 201 with the place, put
   last among its siblings.
2. Again and again; there is no import here.

**Result.** The city can be chosen where the panel offers places; the site's form still lists
provinces only ([site bootstrap](site-bootstrap.md), J4).

**If, and else.**

| What is different                         | Answer                                      | What they see | What next                                                       |
| ----------------------------------------- | ------------------------------------------- | ------------- | --------------------------------------------------------------- |
| The parent was deleted                    | 400 `geo.parent_not_found`                  | —             | Reload                                                          |
| A province under a city                   | 400 `geo.level_not_deeper` with both levels | —             | Levels may be skipped, not turned round                         |
| The same level and name beside it         | 409 `geo.sibling_name_taken`                | —             | Open that one                                                   |
| A country without its code                | 400 `geo.country_code_required`             | —             | —                                                               |
| A code that is no country                 | 400 `geo.country_unknown`                   | —             | —                                                               |
| A code on something that is not a country | 400 `geo.country_code_not_allowed`          | —             | —                                                               |
| `path`, `depth`, `sortOrder` in the body  | 400 `REQUEST_VALIDATION`                    | —             | They are the server's                                           |
| Pressed twice                             | 201, then 409                               | It was added  | Except at the root, where two equal names are allowed (checked) |
| Two people add at the same moment         | 201, 201                                    | —             | Places in the order are given one after another                 |
| Step-up                                   | 403 `STEP_UP_REQUIRED`                      | Confirm       | —                                                               |

**What else changes.** Audit `DivisionCreate`. **Order and time.** Public lists of provinces are
cached for a day. **Can it be taken back.** Delete (J6).

### J3. An operator corrects a place

**Where they are.** A province with a wrong code or name.

1. → `PATCH /admin/divisions/{id}` with what changes → 200.

**If, and else.**

| What is different                        | Answer                             | What next                                   |
| ---------------------------------------- | ---------------------------------- | ------------------------------------------- |
| A level that does not fit above or below | 400 `geo.level_not_deeper`         | Move or change the children first           |
| From COUNTRY to another level            | 400 `geo.country_code_not_allowed` | Send `countryCode: null` in the same change |
| A sibling has the name                   | 409 `geo.sibling_name_taken`       | —                                           |
| Gone                                     | 404 `geo.not_found`                | —                                           |
| Two people                               | 200, 200                           | The last stands, field by field             |

**Result.** The new name everywhere the tree is read. **What else changes.** Audit. Addresses keep the
words the customer typed or chose; a changed code is another code to anything that stored the old
one. **Order and time.** A day of public cache. **Can it be taken back.** Change it again.

### J4. An operator moves a district to another city, and orders a list

**Where they are.** A borough was given to another city.

1. "Move" → `PATCH /admin/divisions/{id}/move` `{parentId}` (or `null` for the root) → 200. Everything
   below moves with it, in one transaction.
2. In the new place they drag it into order → `PATCH /admin/divisions/reorder` with the parent and
   **every** sibling's id, once each → 200.

**Result.** Zones and promotions that name the new city now cover it; those of the old no longer do.

**If, and else.**

| What is different                            | Answer                      | What they see                         | What next                                  |
| -------------------------------------------- | --------------------------- | ------------------------------------- | ------------------------------------------ |
| Under itself or below itself                 | 400 `geo.cycle`             | —                                     | —                                          |
| Level not deeper than the new parent's       | 400 `geo.level_not_deeper`  | —                                     | —                                          |
| Too deep                                     | 400 `geo.too_deep`          | —                                     | —                                          |
| The new parent has that name already         | 500 "Something went wrong." | Nothing moved                         | Found 1. Rename first                      |
| A place is added below while it moves        | 200                         | The new one is left with the old path | Found 5: it is missing from prefix matches |
| Order: one sibling missing or added since    | 400 `geo.reorder_siblings`  | —                                     | Load the siblings again, all pages         |
| More than 500 siblings                       | 400                         | Cannot be ordered                     | **Dead end**, Found 2                      |
| After a move the order is equal to another's | 200                         | Two places at one position, by name   | Reorder                                    |

**What else changes.** Audit `DivisionMove`, `DivisionReorder`. Customers' addresses inside now fall
into other shipping zones at the next quote (10-promotions-tax-shipping, 12-buying); nobody is told. **Order and time.** Orders
already placed keep their price. **Can it be taken back.** Move it back; the order must be redone.

### J5. An operator names a place in Persian

**Where they are.** A place's page, tab "Persian".

1. → `PUT /admin/divisions/{id}/translations/fa` `{name}` → 200 with the place.

**Result.** It is found by that name in the panel's search. It is shown by it in the public provinces for that language (F-227); the panel keeps the base name.

**If, and else.**

| What is different               | Answer                   | What they see                 | What next                               |
| ------------------------------- | ------------------------ | ----------------------------- | --------------------------------------- |
| A language the instance has not | 422 `locale.not_enabled` | —                             | Enable it ([settings](settings.md), J4) |
| The place is gone               | 404 `geo.not_found`      | —                             | Up one level                            |
| Empty, or over 200              | 400 `REQUEST_VALIDATION` | On the field                  | —                                       |
| They want the translation away  | No operation             | The old name stays searchable | **Dead end**                            |
| The base name changes later     | —                        | The Persian name stays        | Nothing marks it as old                 |
| Two translators                 | 200, 200                 | The last stands               | —                                       |

**What else changes.** Audit, as a change of the place. **Order and time.** At once. **Can it be taken
back.** Only by writing another name: a **dead end** for removing it.

### J6. An operator deletes a place

**Where they are.** A village entered twice.

1. → `DELETE /admin/divisions/{id}` → 204.

**If, and else.**

| What is different              | Answer                       | What they see                        | What next                                                                                                                            |
| ------------------------------ | ---------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| Something below                | 400 `geo.has_children`       | —                                    | Delete or move them first, one by one                                                                                                |
| A published promotion names it | 400 `geo.named_by_promotion` | No word on which                     | Retire it (10-promotions). **Every** version ever published counts: for a promotion that ran once it may be a **dead end** (checked) |
| A shipping zone names it       | 204                          | Nothing                              | Found 4: the zone keeps an id that names nothing and silently covers less                                                            |
| Addresses use it               | 204                          | They keep their words, lose the link | Those addresses match zones by code or postcode only                                                                                 |
| Pressed twice                  | 204, then 404                | —                                    | —                                                                                                                                    |
| Two people at the same moment  | 204 and possibly 500         | —                                    | Read, not reproduced                                                                                                                 |

**Result.** It is gone. **What else changes.** Audit `DivisionDelete`; addresses lose the link; its
translated names stay in the database, belonging to nothing. **Order and time.** The site may offer a
deleted province for a day. **Can it be taken back.** No: adding it again makes another id.

## Seen as a product

1. **Found:** moving a place under a parent that has that name at that level is not caught and answers
   500: `src/services/geo/division-admin.service.ts:291-315` writes through
   `src/repositories/geo/division.repository.ts:122` with no translation of the unique violation that
   creation has.
2. **Found:** ordering demands every sibling and allows 500 (`src/models/geo/division.schemas.ts:136`):
   a set above that can never be ordered.
3. **Fixed (F-227):** a translated name is read now: `GET /reference/countries/{code}/provinces` answers each
   province in the request's locale (the translation, else the default language's, else the base name; the
   order and the codes stay the base name's), and tells caches it varies by `Accept-Language`. The admin
   reads keep the base name, because that is the one a `PATCH` edits; the search still matches every
   language. `GET /admin/i18n/translatable/division/{id}` stays 404: the type has no surface of its own.
4. **Found:** deletion ignores shipping zones, which keep places as bare ids
   (`prisma/schema/commerce/shipping.prisma:47`; the guard at
   `division-admin.service.ts:363` asks promotions only). A zone that covered one province covers
   nothing, and its customers are quoted as if it did not exist.
5. **Found (race):** a move reads the descendants before its transaction
   (`division.repository.ts:123`), so one added meanwhile keeps the old path (read, not reproduced).
6. **Found:** deleting leaves translation rows behind (`division-admin.service.ts:353-370`).
7. No import or export of places: four hundred cities are four hundred forms.
8. The refusal "a promotion names it" does not say which promotion (checked).
9. The whole instance shares one tree; an organisation's settings operator renames a province for
   all (checked: no organisation clause).

## Operations told here

| Operation                                         | Journey | Scenario document                                                                                   |
| ------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------- |
| `GET /admin/divisions/`                           | J1      | [scenario](../../endpoints/scenarios/admin-divisions/GET_admin_divisions.md)                        |
| `GET /admin/divisions/search`                     | J1      | [scenario](../../endpoints/scenarios/admin-divisions/GET_admin_divisions_search.md)                 |
| `GET /admin/divisions/{id}`                       | J1      | [scenario](../../endpoints/scenarios/admin-divisions/GET_admin_divisions_id.md)                     |
| `POST /admin/divisions/`                          | J2      | [scenario](../../endpoints/scenarios/admin-divisions/POST_admin_divisions.md)                       |
| `PATCH /admin/divisions/{id}`                     | J3      | [scenario](../../endpoints/scenarios/admin-divisions/PATCH_admin_divisions_id.md)                   |
| `PATCH /admin/divisions/{id}/move`                | J4      | [scenario](../../endpoints/scenarios/admin-divisions/PATCH_admin_divisions_id_move.md)              |
| `PATCH /admin/divisions/reorder`                  | J4      | [scenario](../../endpoints/scenarios/admin-divisions/PATCH_admin_divisions_reorder.md)              |
| `PUT /admin/divisions/{id}/translations/{locale}` | J5      | [scenario](../../endpoints/scenarios/admin-divisions/PUT_admin_divisions_id_translations_locale.md) |
| `DELETE /admin/divisions/{id}`                    | J6      | [scenario](../../endpoints/scenarios/admin-divisions/DELETE_admin_divisions_id.md)                  |
