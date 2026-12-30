# Places

The tree of where things are: continent, country, province, city, town, neighbourhood. Addresses hang
from it, shipping zones and promotions name it, and the address form's list of provinces is read from
it. The installation plants continents, countries and provinces; everything below is the operator's.

## Who, and what must be true first

- **Making, changing, moving, removing or importing a place is only for an operator who speaks for the instance (#222):** acting in its own organisation, or holding the permission for every one. Anyone else is 403 `organization.instance_only`; reading stays open.
- **Operator**: `divisions.list`, `.search`, `.view`, `.create`, `.edit`, `.destroy`, `.export`
  (inside `settings:manage`). Reached under System, Places. Loading a spreadsheet of places (J8) is
  `.create`; taking them out again is `.export`.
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
  NODE --> RET["Retire, restore"]
  NODE --> DEL{"Delete"}
  DEL -->|"has children"| R1["400 geo.has_children"]
  DEL -->|"a published promotion names it"| R2["400 geo.named_by_promotion"]
  DEL -->|"a shipping zone names it"| R3["409 geo.named_by_shipping_zone"]
  DEL -->|"free"| GONE["Gone: addresses keep their text, lose the link"]
```

## Journeys

### J1. An operator walks down the tree

**Where they are.** Places, nothing open.

1. → `GET /admin/divisions/?parentId=` (empty: the roots) → by their order, then name. Each row has
   its name as written (`name`) and in the reader's language (`displayName`), what is
   written in each language (`translations`), and how many places are directly
   under it (`childCount`, retired ones too).
2. They open Iran → `GET /admin/divisions/?parentId=<id>` → provinces. They open one →
   `GET /admin/divisions/{id}` → the place with its ancestors from the root.
3. They are looking for a town they do not know the province of → `GET /admin/divisions/search?q=...`
   → hits in any language, each with its ancestors so two places of one name can be told apart. Any
   part of any name matches, and the ways one name is written are folded: Arabic or Persian yeh and
   kaf, a space or a ZWNJ or neither, Persian or Arabic or ASCII digits, an accent or none
   (`شاهين شهر` finds `شاهین‌شهر`, `tehran` finds `Tehrān`).

**Result.** The place, and where it is.

**If, and else.**

| What is different               | Answer                                                              | What they see                              | What next                                                           |
| ------------------------------- | ------------------------------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------- |
| `parentId` left out             | 200, every place, paged                                             | A flat list                                | Useful with `level`, `countryCode`, `isActive` or `packKey` filters |
| Nothing below                   | 200, empty                                                          | "Nothing here yet", add                    | J2                                                                  |
| Unknown id                      | 404 `geo.not_found`                                                 | —                                          | It was deleted: go up                                               |
| Search of one letter, many hits | 200, paged                                                          | Long list                                  | Add `level`                                                         |
| Search of only punctuation      | 200, empty                                                          | Nothing found                              | `%` and `_` are not wildcards                                       |
| Retired places among the hits   | 200, with `isActive`                                                | Marked retired                             | `isActive=true` hides them, `false` shows only them (J7)            |
| Persian panel                   | 200: `displayName` in the request's language beside the base `name` | Persian names where there is a translation | Show `displayName`, edit `name`                                     |
| No right                        | 403                                                                 | —                                          | —                                                                   |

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

| What is different                         | Answer                                      | What they see                                       | What next                                                       |
| ----------------------------------------- | ------------------------------------------- | --------------------------------------------------- | --------------------------------------------------------------- |
| The parent was deleted                    | 400 `geo.parent_not_found`                  | —                                                   | Reload                                                          |
| A province under a city                   | 400 `geo.level_not_deeper` with both levels | Both named in their language («استان», «شهر»; #221) | Levels may be skipped, not turned round                         |
| The same level and name beside it         | 409 `geo.sibling_name_taken`                | The level named in their language                   | Open that one                                                   |
| A country without its code                | 400 `geo.country_code_required`             | —                                                   | —                                                               |
| A code that is no country                 | 400 `geo.country_unknown`                   | —                                                   | —                                                               |
| A code on something that is not a country | 400 `geo.country_code_not_allowed`          | —                                                   | —                                                               |
| `path`, `depth`, `sortOrder` in the body  | 400 `REQUEST_VALIDATION`                    | —                                                   | They are the server's                                           |
| Pressed twice                             | 201, then 409                               | It was added                                        | Except at the root, where two equal names are allowed (checked) |
| Two people add at the same moment         | 201, 201                                    | —                                                   | Places in the order are given one after another                 |
| Step-up                                   | 403 `STEP_UP_REQUIRED`                      | Confirm                                             | —                                                               |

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
   the ids they placed, once each (at most 500); those come first and the siblings left out follow in
   their order → 200 with the whole set.

**Result.** Zones and promotions that name the new city now cover it; those of the old no longer do.

**If, and else.**

| What is different                            | Answer                       | What they see                                  | What next                           |
| -------------------------------------------- | ---------------------------- | ---------------------------------------------- | ----------------------------------- |
| Under itself or below itself                 | 400 `geo.cycle`              | —                                              | —                                   |
| Level not deeper than the new parent's       | 400 `geo.level_not_deeper`   | —                                              | —                                   |
| Too deep                                     | 400 `geo.too_deep`           | —                                              | —                                   |
| The new parent has that name already         | 409 `geo.sibling_name_taken` | Nothing moved                                  | Rename first (Fixed, F-321)         |
| A place is added below while it moves        | 200                          | It waits for the move, then takes the new path | Fixed, F-324: one lock for the tree |
| Order: an id that is not a sibling           | 400 `geo.reorder_siblings`   | —                                              | Load the siblings again             |
| Order: only some of the siblings             | 200                          | Those first, the rest after in their order     | Fixed, F-322                        |
| More than 500 siblings                       | 200, in steps of 500         | —                                              | —                                   |
| After a move the order is equal to another's | 200                          | Two places at one position, by name            | Reorder                             |

**What else changes.** Audit `DivisionMove`, `DivisionReorder`. Customers' addresses inside now fall
into other shipping zones at the next quote (10-promotions-tax-shipping, 12-buying); nobody is told. **Order and time.** Orders
already placed keep their price. **Can it be taken back.** Move it back; the order must be redone.

### J5. An operator names a place in Persian

**Where they are.** A place's page, tab "Persian".

1. → `PUT /admin/divisions/{id}/translations/fa` `{name}` → 200 with the place.

**Result.** It is found by that name in the panel's search. It is shown by it in the public provinces for that language (F-227), and in the panel as `displayName`, beside the base `name` it edits. The form reads back
what each language has from `translations`. The continents come with their Persian and English names, and one an operator writes over them stays.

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

| What is different              | Answer                           | What they see                         | What next                                                                                        |
| ------------------------------ | -------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Something below                | 400 `geo.has_children`           | —                                     | Delete or move them first, one by one                                                            |
| A published promotion names it | 400 `geo.named_by_promotion`     | Which, by name (`details.promotions`) | Publish it again without the place (10-promotions). Only the version published now counts (#349) |
| A shipping zone names it       | 409 `geo.named_by_shipping_zone` | The zones, by name                    | Edit the zones first, or retire the place instead (J7). Fixed, F-323                             |
| Addresses use it               | 204                              | They keep their words, lose the link  | Those addresses match zones by code or postcode only                                             |
| Pressed twice                  | 204, then 404                    | —                                     | —                                                                                                |
| Two people at the same moment  | 204 and possibly 500             | —                                     | Read, not reproduced                                                                             |

**Result.** It is gone. **What else changes.** Audit `DivisionDelete`; addresses lose the link; its
translated names are deleted with it, in one transaction, and their cache is dropped (F-325). **Order and time.** The site may offer a
deleted province for a day. **Can it be taken back.** No: adding it again makes another id.

### J7. An operator retires a place and restores it

**Where they are.** A city merged into another, or a name no customer should pick any more, which
addresses and zones still name.

1. "Retire" → `PATCH /admin/divisions/{id}` `{isActive: false}` → 200 with `isActive: false`.
2. Later, "Restore" → the same with `{isActive: true}` → 200.
3. To see what is retired → `GET /admin/divisions/?isActive=false`, or the search with `isActive=false`.

**Result.** The place stays, with its id, names and children. The addresses, orders, shipping zones
and promotions that name it keep their link. The public reads of the tree leave a retired place out,
and a new address cannot name it; those two are told with the public routes (site bootstrap, J4).

**If, and else.**

| What is different                    | Answer                   | What next                                          |
| ------------------------------------ | ------------------------ | -------------------------------------------------- |
| `isActive` is not a boolean          | 400 `REQUEST_VALIDATION` | —                                                  |
| `sourceKey` or `packKey` in the body | 400 `REQUEST_VALIDATION` | A pack and the importer write them, never this API |
| Gone                                 | 404 `geo.not_found`      | —                                                  |
| Retired already                      | 200                      | Nothing changes                                    |

**What else changes.** Audit `DivisionUpdate`. Its children are not retired with it. **Order and
time.** At once. **Can it be taken back.** Yes: step 2.

### J8. An operator loads their own places from a spreadsheet

**Where they are.** Moving from an older system, or a country no pack covers: a few hundred cities
and neighbourhoods in a spreadsheet. Data, Imports, "Places" (`geo.divisions`), told in full by
[imports](../15-data-support/imports.md) J1 to J3; this is what is particular to places.

1. `GET /admin/imports/geo.divisions/template` → the columns: `key`, `parent`, `level`, `name`,
   `iso`, `latitude`, `longitude`, then one `name_<locale>` per enabled language other than English
   (`name_fa` on a default instance). A sample of twelve Iranian places is
   [`docs/imports/divisions-sample.csv`](../../imports/divisions-sample.csv); an older system's
   export is mapped in [the migration note](../../imports/divisions-migration.md).
2. They fill a row per place, parents first:
   - `key`: theirs, lower-case letters, digits, `.`, `_`, `-`. Stored as `custom:<key>`.
   - `parent`: an earlier row's key, a place already in the tree by key, a country code (`IR`), a
     province's ISO code (`IR-23`), or a pack's key (`wd:Q3616`).
   - `level`: `PROVINCE`, `CITY`, `TOWN` or `NEIGHBOURHOOD`, deeper than the parent's by the packs'
     ranks (a city and a town are one rank: a town does not sit under a city).
   - `name`: the English name; `name_fa` and the others are the names in those languages. A place
     in Iran needs its Persian name.
   - `iso`: a province's ISO 3166-2 code, under its country. `latitude`, `longitude`: optional.
   - Every column is in the file; an optional one is a blank cell.
3. Upload, preview, apply, as for any import.

**Result.** The places are in the tree, with their names in every language given. A province whose
ISO code is already in the tree (the installation's) is **bound**, not added beside it: it takes the
row's key so the rows below find it, and the file's other-language names while it has none; its
English name and coordinates stay the installation's. A place typed into the panel with the row's
name under the same parent is bound the same way.

**If, and else.** Each refused row is in the failure report with the column at fault.

| What is different                                                    | The row                                                           |
| -------------------------------------------------------------------- | ----------------------------------------------------------------- |
| The key is not one                                                   | refused, `transfer.import.division.key_invalid`                   |
| The key is on an earlier row                                         | refused, `transfer.import.division.duplicate_key`                 |
| The parent is not found, or is the row itself                        | refused, `unknown_parent`, `parent_is_self`                       |
| The level is not deeper than the parent's                            | refused, `level_not_deeper`                                       |
| A place in Iran with no Persian name                                 | refused, `name_required_in_locale` on `name_fa`                   |
| An ISO code on a city, or of another country                         | refused, `iso_invalid`                                            |
| A province another key or a pack already names                       | refused, `iso_taken`                                              |
| A name a pack's or another key's place has there                     | refused, `name_taken`                                             |
| A coordinate out of range                                            | refused, `coordinate_out_of_range`                                |
| The same file again                                                  | every row skipped; nothing written                                |
| A place the file wrote, untouched since                              | updated to the file, moved with its subtree if its parent changed |
| A place edited in the panel since (name, names, coordinates, parent) | skipped: the operator's edit stands                               |
| A place the file wrote, deleted in the panel since                   | skipped: a file does not bring it back                            |
| A place a pack took over (`?adopt=true`)                             | skipped, `skip.adopted`; the places under it are still found      |
| A bound province that already has a Persian name                     | keeps it                                                          |

**What else changes.** The import's ledger (`reference_data_ledger`, definitions
`division-imports.places` and `division-imports.bound`) remembers a hash of what each row wrote,
which is how an edit is told from the import's own value. The places' cached translations are cleared.
An export of the places (`geo.divisions`, `divisions.export`) writes the same columns, parents first,
and imports back as "nothing to change".

**Order and time.** Top to bottom: a parent must be on an earlier row or in the tree. In the request
a preview or an apply stops at 120 seconds: keep a file there to about 5,000 rows. A bigger one runs
in the worker with `?background=true`, up to 50,000 rows all-or-nothing (30,000 measured: preview
332 s, apply 443 s; [the migration note](../../imports/divisions-migration.md)).

**What an apply blocks, and for how long.** All-or-nothing is one transaction, held until its last
row. While it runs:

- **edits to places wait** (a create, move or delete in the panel, a pack install): they take the
  tree's lock the apply holds;
- **a customer saving an address waits** when the address names a place the apply has renamed or
  given a key, most often a province bound by its ISO code: the save checks the place's row;
- **nothing else waits**: reading places and addresses, a checkout's reads, and an address in a
  place the apply only creates or gives coordinates to.

At 2,000 rows that is about 12 seconds; at 30,000, about 7 minutes. So past 2,000 rows an
all-or-nothing apply is refused, `409 transfer.import.division.blocking_apply`, and the preview is
kept: apply it with `mode: best_effort`, which commits one row at a time and holds nothing for
long, or in a quiet window with `?acknowledgeBlocking=true`.

**Can it be taken back.** Not as one act. The places are the operator's (no pack mark), so an
uninstall of a pack leaves them; they are deleted one by one in the panel.

## Seen as a product

1. **Fixed (F-321):** a move under a parent that has that name at that level answers 409 `geo.sibling_name_taken`, as a creation does (`src/services/geo/division-admin.service.ts`).
2. **Fixed (F-322):** `orderedIds` may list part of a sibling set, at most 500: the places listed come first and the rest keep their order after them, so a larger set is arranged in steps (`src/models/geo/division.schemas.ts`, `src/services/geo/division-admin.service.ts`).
3. **Fixed (F-227):** a translated name is read now: `GET /reference/countries/{code}/provinces` answers each
   province in the request's locale (the translation, else the default language's, else the base name; the
   order and the codes stay the base name's), and tells caches it varies by `Accept-Language`. The admin
   reads answer both: `name`, the one a `PATCH` edits, and `displayName`; the search still matches every
   language. `GET /admin/i18n/translatable/division/{id}` stays 404: the type has no surface of its own.
4. **Fixed (F-323):** deleting a place a shipping zone lists is refused with 409 `geo.named_by_shipping_zone`, naming the zones (`findZoneNamesNamingDivision`, `src/services/geo/division-admin.service.ts`).
5. **Fixed (F-324):** a move reads the subtree inside its transaction, under the one lock every write that depends on the tree's shape takes (`lockTree`, `src/repositories/geo/division.repository.ts`).
6. **Fixed (F-325):** a place's translations are deleted with it in one transaction, and their cache is dropped (`deleteDivision`, `src/repositories/geo/division.repository.ts`).
7. **Fixed:** places come in by the hundred from a spreadsheet (J8) or a division pack
   ([division packs](division-packs.md)), not four hundred forms.
8. The refusal "a promotion names it" does not say which promotion (checked).
9. **Done (#222):** the whole instance shares one tree, and an operator of one organisation no longer renames a
   province for all.
10. **Fixed:** a skipped row says why. The preview's skip sample carries `reason`, and the apply's
    `skips` lists each skipped row with its number, a `transfer.import.division.skip.*` key (nothing
    to change, edited in the panel, kept its own names, deleted, deleted with its parent, taken over
    by a pack) and the column it concerns (src/services/import/definitions/divisions.import.ts).
11. **Fixed:** a spreadsheet and a pack that name one place: the operator's data wins. A pack
    installed after a spreadsheet that holds a place of the same name under the same parent is
    refused, listing every such place in `install.conflicts`, and writes nothing. Installed with
    `?adopt=true`, it takes them over: the pack's key, the spreadsheet's names kept, only a missing
    name or coordinates filled, and a later version never overwrites them. A re-import of the
    spreadsheet skips them (`skip.adopted`) and still finds the places under them, through the
    import's own record of the key that went (`division-imports.adopted`). A spreadsheet imported
    after the pack still refuses that row `name_taken`: name the pack's place as `parent` instead.

## Operations told here

| Operation                                         | Journey | Scenario document                                                                                   |
| ------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------- |
| `GET /admin/divisions/`                           | J1      | [scenario](../../endpoints/scenarios/admin-divisions/GET_admin_divisions.md)                        |
| `GET /admin/divisions/search`                     | J1      | [scenario](../../endpoints/scenarios/admin-divisions/GET_admin_divisions_search.md)                 |
| `GET /admin/divisions/{id}`                       | J1      | [scenario](../../endpoints/scenarios/admin-divisions/GET_admin_divisions_id.md)                     |
| `POST /admin/divisions/`                          | J2      | [scenario](../../endpoints/scenarios/admin-divisions/POST_admin_divisions.md)                       |
| `PATCH /admin/divisions/{id}`                     | J3, J7  | [scenario](../../endpoints/scenarios/admin-divisions/PATCH_admin_divisions_id.md)                   |
| `PATCH /admin/divisions/{id}/move`                | J4      | [scenario](../../endpoints/scenarios/admin-divisions/PATCH_admin_divisions_id_move.md)              |
| `PATCH /admin/divisions/reorder`                  | J4      | [scenario](../../endpoints/scenarios/admin-divisions/PATCH_admin_divisions_reorder.md)              |
| `PUT /admin/divisions/{id}/translations/{locale}` | J5      | [scenario](../../endpoints/scenarios/admin-divisions/PUT_admin_divisions_id_translations_locale.md) |
| `DELETE /admin/divisions/{id}`                    | J6      | [scenario](../../endpoints/scenarios/admin-divisions/DELETE_admin_divisions_id.md)                  |
