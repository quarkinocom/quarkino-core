# Proposal: division packs

Status: **proposal, waiting for the maintainer's approval.** Nothing here is built yet.

A shop needs a province, a city and often a neighbourhood when a customer signs up or adds an
address at checkout. The core ships countries and the first-level subdivisions of 35 countries. Every
level below that has to be typed in by hand. This proposal adds **division packs**: optional,
versioned data sets such as "Iran: provinces and cities" that an operator installs from the panel,
from an install flag, or from a spreadsheet. An instance carries only the depth it uses.

## Contents

1. [What the code does today](#1-what-the-code-does-today)
2. [What the old product's files hold](#2-what-the-old-products-files-hold)
3. [How mature systems do it](#3-how-mature-systems-do-it)
4. [Trade-offs](#4-trade-offs)
5. [Recommended design](#5-recommended-design)
6. [API and panel shape](#6-api-and-panel-shape)
7. [Plan, step by step, with tests](#7-plan-step-by-step-with-tests)
8. [Questions for the maintainer](#8-questions-for-the-maintainer)
9. [Sources](#9-sources)

---

## 1. What the code does today

### 1.1 The model

- `Division` is one self-referencing tree, from continent to neighbourhood
  (`prisma/schema/kernel/places.prisma:83`). It has six levels: `CONTINENT`, `COUNTRY`, `PROVINCE`,
  `CITY`, `TOWN` and `NEIGHBOURHOOD` (`places.prisma:37-46`). A child must be **deeper** than its
  parent but does not have to be the next level down, so a `CITY` directly under a `PROVINCE`, or
  even under a `COUNTRY`, is legal (`src/services/geo/division-validation.ts`).
- The tree is a materialised path: `path` and `depth` (`places.prisma:104-105`), with an index on
  `path` for subtree reads and `(parentId, sortOrder)` for child lists (`places.prisma:148-153`).
- `name` holds the authoring-locale name. Other languages are stored as rows in `Translation` under
  `entityType: "division"` (`places.prisma:76-82`, `src/services/i18n/kernel.translatables.ts:75`).
  There are no `name_fa` or `name_en` columns, by design.
- `@@unique([parentId, level, name])` (`places.prisma:146`) prevents two places with the same name
  under one parent.
- The only stable codes are `countryCode`, set on `COUNTRY` rows (`places.prisma:124`), and `isoCode`,
  set on ISO 3166-2 rows such as `IR-07` (`places.prisma:119`). **Nothing below a province has a
  stable key.** That matters for everything in §5.

### 1.2 How an address points at a place

`Address.divisionId` is a nullable foreign key with `onDelete: SetNull`
(`prisma/schema/kernel/identity.prisma`, the `Address` model, the `divisionId` field). Beside it,
the free-text `city`, `province` and `countryCode` columns are **kept**, and `city` is required
(`src/models/account/address.schemas.ts:49`). The rule written into the model is:

- a **machine** decision (zone matching, a coupon gate, a report) reads the division first;
- anything **shown to a person** or frozen onto a document reads the free text.

The address service checks only that the division **exists** (`src/services/account/address.service.ts:37-45`).
It does not check that the division lies inside the address's `countryCode`, or that it sits at a
useful level. Addresses live at `/me/addresses` (`src/modules/kernel/module.ts:168`).

Checkout takes the same shape. The checkout address has an optional `divisionId`, and an id the
tree does not know is **degraded, not refused**: the destination then matches on free text as it
did before M54, so a stale saved address never stops a checkout
(`src/models/checkout/checkout.schemas.ts:16-22`). The shipping quote takes `?divisionId=`
(`src/routes/cart/cart.routes.ts:51`), and the order desk's address carries one too
(`src/models/order/order.schemas.ts:103-122`). So once the storefront can find a division id,
checkout and zone pricing already use it.

### 1.3 Routes

Admin routes are under `/admin/divisions` (`src/routes/admin/divisions.routes.ts`, mounted at
`src/modules/kernel/module.ts:214`), each behind its own `divisions.*` permission:

| Route                                           | Operation                | What it does                                                                                                                                                                                                        |
| ----------------------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/divisions`                          | `listDivisions`          | Paginated list. `?parentId=` with an empty value gives the roots, `?parentId=<id>` one parent's children. Also filters by `level` and `countryCode`. **This is how the panel draws the tree, one level at a time.** |
| `GET /admin/divisions/search`                   | `searchDivisions`        | Name search in any locale, each hit returned with its ancestors (`division-admin.service.ts:175`)                                                                                                                   |
| `GET /admin/divisions/:id`                      | `getDivision`            | One place with its ancestor path                                                                                                                                                                                    |
| `POST /admin/divisions`                         | `createDivision`         | Create under a parent, at any level deeper than the parent's                                                                                                                                                        |
| `PATCH /admin/divisions/:id`                    | `updateDivision`         | Name, level, coordinates, codes. A name that clashes with a sibling's is a 409                                                                                                                                      |
| `PATCH /admin/divisions/:id/move`               | `moveDivision`           | Re-parent a subtree in one transaction                                                                                                                                                                              |
| `PATCH /admin/divisions/reorder`                | `reorderDivisions`       | Reorder one set of siblings                                                                                                                                                                                         |
| `PUT /admin/divisions/:id/translations/:locale` | `setDivisionTranslation` | A name in another locale                                                                                                                                                                                            |
| `DELETE /admin/divisions/:id`                   | `deleteDivision`         | Hard delete, refused if the place has children, is named by a published promotion, or is named by a shipping zone (`division-admin.service.ts:362-393`). An address pointing at it is set to null.                  |

There is **no** bulk import, export or pack install for divisions, and no "retire" (soft off). The
generic importer (`/admin/imports`, `src/services/import/definitions/`) has no `divisions` definition.

The public routes are under `/reference` (`src/routes/reference/reference.routes.ts`, mounted at
`module.ts:181`):

| Route                                      | What it returns                                                                                                                                                                                  |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /reference/countries`                 | All 252 countries: `code`, `name`, `region`, `isEu`                                                                                                                                              |
| `GET /reference/countries/:code/provinces` | A country's `PROVINCE`-level rows: `code` (the ISO code, or the division id when there is none) and a localised `name`. **No `id`.** (`reference.routes.ts:19-26`, `reference.service.ts:47-75`) |

There is no public route for children of a place, for search, or for a place by id.

### 1.4 What ships by default, and how it syncs

- The data is a vendored JSON extract, `src/services/reference/data/geo.json` (135 KB). Its
  `provenance` block names its sources (`countries-list` 3.4.1 and `country-region-data` 4.1.0, both
  MIT), the retrieval date (2026-09-06) and the generating script, `scripts/geo/build-geo-seed.mjs`.
- It holds 7 continents, 252 countries, and 1,280 first-level subdivisions for a 35-country
  "footprint": the EU 27, GB, CH, NO, US, CA, AE, TR and IR. 7 + 252 + 1,280 = **1,539 rows**, which
  matches the rc.2 count.
- **Iran today has 31 provinces, and nothing below them.** Their names are scholarly
  transliterations ("Āz̄arbāyjān-e Sharqī", "Eşfahān"). There are **no Persian names**: no `fa`
  translation rows are shipped.
- **Iran's ISO codes in `geo.json` are the old numbering.** The extract has `IR-07` = Tehran,
  `IR-14` = Fars and `IR-61` = North Khorasan. ISO 3166-2:IR was renumbered in 2020, and today's
  codes, which Wikidata carries, run from `IR-00` (Markazi) to `IR-30` (Alborz), with `IR-07` = Fars
  and `IR-23` = Tehran. `ShippingZone.regionCodes` stores these codes too, so a zone written against
  today's ISO list and a division carrying the old code name different provinces with the same
  string. The upstream package, `country-region-data` 4.1.0, is the source of the old numbering.
- Two reference-data definitions write it: `reference.countries` and `reference.divisions`
  (`src/services/reference/reference-data.ts:32`, `:222`). Decision D54.6
  (`docs/milestones/M54-person-and-place-data.md:221`) fixed the depth at province and said that
  everything below is an operator's job.
- The sync runs on install (`src/data/install.ts:78-88`, called at `:142`), during bootstrap
  (`src/data/bootstrap/bootstrap.ts:263`), on every upgrade as its `sync` phase
  (`upgradeInstance`, `src/data/install.ts:245-254`, reached from `quarkino upgrade`,
  `src/cli/upgrade.ts:185`), and on demand through `quarkino sync` (`src/cli/sync.ts:15`).
- **Operator edits survive an upgrade.** The ledger, `reference_data_ledger`, stores a hash of what
  the sync last wrote (`src/data/reference/apply.ts:14-31`). For divisions, `level`, `countryCode` and
  `isoCode` converge to the code's values. `name` and `parentKey` are defaults: a later sync changes
  them only while the row is still as the sync last wrote it (`reference-data.ts:229-232`). A row the
  sync wrote and an operator then deleted stays deleted (`deletedByOperator`). Renaming or moving a
  province is kept; a newer dataset that would move one is refused with an error instead of done
  half-way (`reference-data.ts:162-170`).
- **Versioning** is per definition (`since: "1.0.0"`) plus the extract's own provenance. The data
  carries no version number. A change ships as a new `geo.json` in a new release.

### 1.5 What a storefront can do today

Not enough for an Iranian shop:

1. **Province:** listable with `GET /reference/countries/IR/provinces`, but without the division
   `id` an address needs, and with transliterated rather than Persian names.
2. **City and neighbourhood:** no data, and no public route to list children or search.
3. **Type-ahead:** only the admin search exists. It runs `ILIKE '%q%'` over `divisions.name` and
   over every `Translation.value`, with no trigram index (`src/repositories/geo/division.repository.ts:361-397`).
   That is fine for 1,500 rows, slow at 50,000, and it does not fold Arabic and Persian letter
   variants (`ي`/`ی`, `ك`/`ک`), the zero-width non-joiner, or Persian and Arabic digits.
4. **Sign-up:** sign-up is a one-time code, `POST /auth/otp/request` then `POST /auth/otp/verify`
   (`src/routes/auth/auth.routes.ts:86`, `:126`). Its bodies carry an email or phone, a challenge
   and the code, and nothing about place (`src/models/auth/auth.schemas.ts:62-67`). Profile fields
   are filled afterwards, and the `profile` surface accepts no place-typed field
   (`src/services/fields/surfaces.ts:62-75`).
5. **Address:** `divisionId` is accepted but only checked for existence (§1.2). Because `city` is
   required free text, the front end has to copy the chosen city's name into it.

### 1.6 What the journeys and panel docs say today

Today's operations are told in these journeys (`docs/journeys/manifest.json` puts all of them in
`04-instance`, except the address book in `02-people` and imports in `15-data-support`):

| Document                                                            | What it tells                                                                                                                                      |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docs/journeys/04-instance/places.md`                               | J1 to J6: walk the tree, add, correct, move and reorder, translate, delete. All nine `/admin/divisions` operations                                 |
| `docs/journeys/04-instance/site-bootstrap.md`, J4                   | A customer fills in an address: countries, then provinces. It already records the gap: "The address cannot name the city's node from here"         |
| `docs/journeys/02-people/address-book.md`, J1                       | Adding an address. "A division of another country" is marked _unverified_. The code answers it: accepted, because only existence is checked (§1.2) |
| `docs/journeys/12-buying/checkout.md`                               | A stale `divisionId` is ignored and the address is matched by its text                                                                             |
| `docs/journeys/15-data-support/imports.md`                          | The generic importer, which has no divisions definition                                                                                            |
| `docs/admin-panel/screens.md:173-175`, `screens.json` (`divisions`) | One line: "Countries to cities, as a tree with move, reorder and translation", matching `/admin/divisions`                                         |

**`places.md` is stale in three places.** Each was fixed in the code after the journey was written:

| Journey says                                                               | The code now                                                                                   |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Found 1: moving under a parent with a sibling of the same name answers 500 | 409 (F-321, `divisions.routes.ts:214-215`)                                                     |
| Found 4 and J6: deleting a place a shipping zone names answers 204         | 409 `geo.named_by_shipping_zone` naming the zones (F-323, `division-admin.service.ts:377-384`) |
| Found 6: deleting leaves translation rows behind                           | They go with it, and the cache is busted (F-325, `division-admin.service.ts:386-387`)          |

Step 0 of the plan corrects these, because every later step edits the same file.

---

## 2. What the old product's files hold

Two files were read, read-only: an SQL dump of the old `divisions` table and a `world.xlsx`
spreadsheet. The analysis scripts parsed every row.

### 2.1 The SQL dump: 24,961 rows

| Type          | Rows (world) | Of which in Iran |
| ------------- | -----------: | ---------------: |
| continent     |            7 |                — |
| country       |          204 |                — |
| province      |        3,998 |               31 |
| city          |       20,186 |              442 |
| neighbourhood |          566 |              566 |
| **total**     |   **24,961** |        **1,039** |

The "about 27,000" from memory is close: 24,961 in the SQL, 26,381 data rows in the spreadsheet.

The Iran rows are clean in a narrow sense:

- every row has both an English and a Persian name;
- no row is missing its parent;
- no Persian name repeats under one parent;
- the Persian text already uses Persian `ی` and `ک`, not the Arabic letters;
- provinces and cities have coordinates; neighbourhoods have none.

But four problems stop them becoming the Iran pack as they are:

1. **The "cities" are counties.** The 442 rows are _shahrestan_ (county) seats, not the _shahr_
   (municipalities). Tehran province has exactly 16 of them, its 16 counties (Eslamshahr, Pardis,
   Qarchak, Shemiranat, ...), and cities such as Andisheh, Lavasan, Fasham or Kahrizak are missing.
   The Statistical Centre of Iran counted 1,245 cities in 2016, and Iran had 488 counties in 2023
   ([Wikipedia: Counties of Iran](https://en.wikipedia.org/wiki/Counties_of_Iran),
   [Administrative divisions of Iran](https://en.wikipedia.org/wiki/Administrative_divisions_of_Iran)).
   A customer in Andisheh cannot find their city.
2. **The data is dated, and has at least one doubtful pair.** Every Iran row was written on
   2023-04-25. Under Gilan, two rows are both named "Talesh" in English, with different Persian
   names (تالش and طوالش) and coordinates about 90 km apart. Which of them is right was not
   established.
3. **The neighbourhoods are Tehran only, and the district is folded into the name**: "District 21-
   Tehransar", "District 5 -Central Jannat Abad", with inconsistent separators. A neighbourhood list
   for one city is a per-city pack, not part of a national one.
4. **The source is unknown, so the licence is unknown.** The spreadsheet has no Iran rows and an
   empty `title_fa` column, so the Persian names and the Iran rows came from somewhere else. The
   file's history shows only "add divisions sql file", and the seeders cite no source. A public,
   white-label core cannot ship data it cannot show it may redistribute (AGENTS.md rule 7 and the
   #711 precedent, where a GPL dataset had to be replaced).

The **spreadsheet** has 26,381 rows with the columns `city, city_ascii, lat, lng, country,
admin_name, capital, title_fa`. This is the layout of the free "Basic" edition of the SimpleMaps
World Cities Database, which is CC BY 4.0 ([simplemaps.com/data/world-cities](https://simplemaps.com/data/world-cities),
[licence](https://simplemaps.com/data/license)). The match is inferred from the columns, not proven.
It has no Iran rows and no Persian names, so it adds nothing for Iran.

**Verdict.** Neither file should be shipped in the core. The maintainer can still load the old
neighbourhoods into **their own shop's** instance with the spreadsheet import from §5.6: that is the
instance's data, not the core's. The Iran pack is built from a source with a clear licence (§5.7).

---

## 3. How mature systems do it

| System                       | Where subdivisions live                                                                                                                                                                                                                                                                                                                                                                                                                              | Depth                                                                                                                                                                                                          | How it stays small and how it updates                                                                                                                                                                        |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **WooCommerce**              | A PHP array of states keyed by country, extended through the `woocommerce_states` filter ([docs](https://developer.woocommerce.com/docs/code-snippets/add-or-modify-states/))                                                                                                                                                                                                                                                                        | First level only. Cities are free text; plugins such as "States, Cities and Places" add a city list per country ([plugin](https://wordpress.org/plugins/states-cities-and-places-for-woocommerce/))            | Data ships in code and updates with a release. Deeper data is a **per-country add-on the merchant installs**.                                                                                                |
| **Magento / Adobe Commerce** | `directory_country_region` table: `country_id`, `code`, `default_name`, with locale names in a companion table. Rows are added by **data patches** that run on install and upgrade ([Adobe KB](https://experienceleague.adobe.com/en/docs/commerce-knowledge-base/kb/how-to/how-to-add-a-new-country-to-magento-2)). A REST API manages custom regions ([Adobe](https://developer.adobe.com/commerce/webapi/rest/saas-integrations/custom-regions/)) | First level. Cities are free text                                                                                                                                                                              | Per-country regions come in **separate modules** a merchant installs (for example [eriocnemis/m2.Directory](https://github.com/eriocnemis/m2.Directory)). A data patch runs once and is recorded as applied. |
| **Shopify**                  | Countries and their "zones" (provinces) come from Shopify's own data, published openly as the `worldwide` gem ([GitHub](https://github.com/Shopify/worldwide)); `Worldwide.region(code: "CA").zones`                                                                                                                                                                                                                                                 | First level, with per-country address rules (for example a neighbourhood field where a country needs one, [Shopify help](https://help.shopify.com/manual/international/shipping/international-considerations)) | The data is a versioned package, and cities stay free text. We did not confirm the gem's licence.                                                                                                            |
| **Saleor**                   | No table: `countryArea` is validated against Google's i18n address metadata through `google-i18n-address` ([Saleor docs](https://docs.saleor.io/developer/address), [PyPI](https://pypi.org/project/google-i18n-address/))                                                                                                                                                                                                                           | First level (`countryArea`), plus whatever further levels Google's metadata holds for a country                                                                                                                | The data ships inside a library pinned by version.                                                                                                                                                           |
| **Medusa**                   | `region` holds countries, keyed by lower-case ISO alpha-2 ([Medusa docs](https://docs.medusajs.com/resources/references/region/models/Country)); an address's `province` is a free string                                                                                                                                                                                                                                                            | Countries only                                                                                                                                                                                                 | No subdivision data at all.                                                                                                                                                                                  |
| **GeoNames**                 | Tab-separated dumps: `admin1CodesASCII.txt`, `admin2Codes.txt`, populated-place files by population threshold, per-country files, and `alternateNamesV2` for other languages ([export](https://www.geonames.org/export/), [readme](https://download.geonames.org/export/dump/readme.txt))                                                                                                                                                            | Admin1, admin2, populated places                                                                                                                                                                               | **CC BY 4.0.** Stable integer `geonameid` per place. The dumps are refreshed regularly.                                                                                                                      |
| **CLDR**                     | `subdivisions.xml` and per-locale subdivision names; codes in BCP 47 form (`irtt`) ([CLDR](https://cldr.unicode.org/development/updating-codes/updating-subdivision-codes))                                                                                                                                                                                                                                                                          | ISO 3166-2 levels                                                                                                                                                                                              | Unicode licence, as an open mirror states it. **Never removes an id**: retired codes are marked deprecated. Most non-English names come from Wikidata.                                                       |
| **ISO 3166-2**               | The standard itself is sold by ISO and not openly licensed. Open copies (CLDR, Wikidata, datahub) repeat the codes ([datahub](https://datahub.io/core/iso-3166-2))                                                                                                                                                                                                                                                                                   | First level and sometimes second                                                                                                                                                                               | Updated through newsletters; codes change rarely.                                                                                                                                                            |
| **Wikidata**                 | Every Iranian province, county and city is an item with Persian and English labels, the ISO code where there is one, coordinates and "located in"                                                                                                                                                                                                                                                                                                    | All levels                                                                                                                                                                                                     | **CC0** ([Wikidata:Licensing](https://www.wikidata.org/wiki/Wikidata:Licensing)). Stable `Q` ids; extracted with a SPARQL query or from the dumps.                                                           |

**What they agree on:**

1. The **first level ships with the platform**, keyed by ISO 3166-2.
2. **Deeper data is optional, per country, installed by the merchant**, as a WooCommerce plugin or
   a Magento module. Nobody ships the world at city depth by default.
3. Every source that updates cleanly has a **stable id per place** (`geonameid`, Wikidata `Q`, the
   CLDR code), and **never re-uses or silently deletes one**.
4. The data is a **versioned file** the platform applies **idempotently**, not a SQL dump.

---

## 4. Trade-offs

### 4.1 Where a pack lives: inside the image, or downloaded

|                                              | Inside the image                                                                              | Downloaded from a release asset                          |
| -------------------------------------------- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Install with no network                      | yes                                                                                           | no                                                       |
| Reaching GitHub from a server in Iran        | not needed                                                                                    | **often slow or blocked**                                |
| Reviewed in the pull request that changes it | yes, as a diff                                                                                | only if the asset is built in CI from a file in the repo |
| Image size                                   | grows by the compressed pack size: an Iran pack of ~1,800 rows is ~150 KB raw, ~30 KB gzipped | does not grow                                            |
| Integrity                                    | the image's own                                                                               | needs a checksum pinned in the image                     |
| Updating the data without a release          | no                                                                                            | yes                                                      |

**Recommendation: in the image**, as files under `src/modules/kernel/division-packs/` that `tsc`
copies to `dist/`, as `geo.json` already is. A national pack is tens of kilobytes. Leave the door
open for a later _remote_ source, a URL plus a SHA-256 checksum, for packs too big to ship, such as
world cities at hundreds of thousands of rows. Iran does not need it, and the network risk from an
Iranian server is the deciding factor.

### 4.2 Format: JSON, CSV or SQL

- **SQL**: refused. It ties the data to one schema version, cannot be validated before it writes,
  and bypasses the services (path, depth, ledger and translations). The old product's dump shows the
  cost: `TRUNCATE TABLE divisions`, which wiped every operator edit.
- **CSV**: right for **operators**. It opens in a spreadsheet, and the importer already reads CSV
  and XLSX and writes templates (§5.6). It is poor for packs: one row type, no provenance block,
  and quoting traps.
- **JSON**: right for **packs**. One file holds a manifest (key, version, licence, source,
  retrieval date) and the rows, and is validated by a JSON Schema. Rows are a flat list with
  `key`, `parent`, `level`, `names` and optional `iso` and `lat`/`lng`, so the file diffs line by
  line.

**Recommendation:** JSON for packs, CSV/XLSX for the operator's import. Both feed the same writer.

### 4.3 Stable keys

The tree has no key below a province today (§1.1), so a re-install cannot tell "this is Andisheh
again" from "this is a new place called Andisheh". Options:

1. **Match by `(parent, level, name)`**: breaks the moment an operator renames a city, and the
   rename turns into a duplicate on the next update.
2. **A `sourceKey` column, unique, set by the pack**: `wd:Q1234` (Wikidata), `gn:112931`
   (GeoNames), or `<pack>:<slug>` for hand-made data. This is the way GeoNames, CLDR and Wikidata
   consumers work.

**Recommendation: option 2.** Add `Division.sourceKey String? @unique`. The existing `isoCode` and
`countryCode` keys stay; the pack's provinces **bind to the existing province rows** rather than
create second ones.

**Binding needs a mapping for Iran** (§1.4). The existing rows carry the old codes, and the pack
should carry today's. So the pack lists, per province, both `iso` (today's code) and `bindIso` (the
code the kernel row has). The pack store finds the row by `bindIso`, then rewrites its `isoCode` to
`iso`. A test asserts that each of the 31 old codes maps to exactly one new code. Correcting
`geo.json` itself, which also touches existing shipping zones' `regionCodes`, is a separate
decision (§8, question 6).

### 4.4 Keeping operator edits and translations

The reference-data engine already solves this, with a hash ledger and the `converge`/`default`
split (§1.4). A pack reuses **its rules and its ledger table**: `readLedger`, `recordLedger` and
`fieldsHash` (`src/data/reference/ledger.ts`), under the ledger key `divisions.pack.<key>`.

A pack does **not** reuse its runner. `applyReferenceData` runs one transaction per definition
(`apply.ts:18`), and the registry is built from the modules' static definitions
(`registry.ts:50`), not from what an instance has installed. A 100,000-row pack in one
transaction, run inside every upgrade, is what §4.9 rules out. So packs get their own applier with
the same decision table, run as a batched job (§4.9). The rules are then:

- an untouched name moves to the newer pack's name;
- a renamed or moved place is kept as the operator left it;
- a place the operator deleted stays deleted;
- a place the newer pack no longer lists is **left alone**, never deleted ("removing reference
  data is a migration's decision, never a sync's", `apply.ts:30-31`).

**Translations need one extension.** Today the ledger covers columns, not `Translation` rows. The
pack store will write the `fa` and `en` names as translation rows and record their hash in the same
ledger row, so an operator's own Persian name is kept, as a column is.

### 4.5 Uninstall

Uninstall removes the pack's rows, deepest first, **only where nothing points at them**:

- **addresses**: `SetNull` would silently unlink them, so we refuse instead;
- **shipping zones** and **published promotions**: they hold bare ids, which the delete route
  already checks;
- **children** the operator added under a pack row;
- the row was **not** edited by the operator.

Anything blocked is **retired instead**: a new `isActive` flag hides it from the storefront but
keeps it for old addresses, orders and reports. The uninstall answers with counts: removed,
retired, and why. A dry run (`?dryRun=true`) shows the same counts first. Retiring is also the
right answer to a real change of borders, for example a county split in two.

### 4.6 Size and search

| Data                                                                   |             Rows |
| ---------------------------------------------------------------------- | ---------------: |
| Today (rc.2)                                                           |            1,539 |
| + Iran cities (municipalities); the 31 provinces bind to existing rows |           ~1,290 |
| + Iran counties, if chosen (§8, Q1)                                    |             ~490 |
| + Tehran neighbourhoods                                                |      ~350 to 570 |
| World cities above 1,000 people (GeoNames `cities1000`)                |         ~150,000 |
| Deep data for many countries                                           | up to ~1,000,000 |

Postgres handles a million narrow rows easily. What decides whether search stays fast is the
**index**, not the size:

- add `pg_trgm` and a **normalised search column** `searchText` on `divisions`, holding every
  locale's name folded: lower-case, Arabic `ي`/`ك` to Persian `ی`/`ک`, the zero-width non-joiner
  and tatweel removed, Persian and Arabic digits to ASCII, diacritics stripped;
- add a GIN `gin_trgm_ops` index on it ([PostgreSQL pg_trgm](https://www.postgresql.org/docs/current/pgtrgm.html)).
  `ILIKE '%q%'` then uses the index for queries of three or more characters;
- for one or two characters, use a prefix match `searchText LIKE 'q%'` with a `text_pattern_ops`
  btree index;
- the service keeps `searchText` up to date on every create, rename, translation and pack write.
  One normalising function is used both when writing and when searching, and it has its own unit
  tests.
- results are always scoped (`countryCode`, or `within=<divisionId>`, or `level`) and capped at 20.
  They are ranked by `similarity()`, then depth, then name.

A trigram index on a short text column costs a few times the column's size, so about 10 MB for
150,000 rows. That is acceptable, and a pack-less instance pays nearly nothing.

### 4.7 Persian and English names

The pack carries `names: { fa: "...", en: "..." }`. Install writes:

- `name` in the **instance's default locale**, if the pack has that locale, else in English;
- the other locales as `Translation` rows.

An Iranian shop with `fa` as its default locale then shows Persian everywhere, and an English page
reads the English translation. The existing provinces' transliterated names ("Eşfahān") are
**defaults**, not converged fields. The Iran pack replaces them with "اصفهان" / "Isfahan" where the
operator has not changed them. That is exactly the ledger rule.

### 4.8 Neighbourhoods: a deeper level, or a separate table

**A deeper level of the same tree.** `NEIGHBOURHOOD` is already in the enum. Addresses, shipping
zones and coupon gates already work by "is X inside Y", which is a prefix test on `path`
(`src/services/tree/materialized-path.ts`). A separate table would need a second answer to that
question in three places, which is the duplication M54 removed. Size is handled by packs (§4.6), not
by splitting tables. Neighbourhood packs are **per city** (`ir-tehran-neighbourhoods`), because no
national open list exists.

### 4.9 Large imports and progress

- An Iran pack of ~2,000 rows installs in about a second, inside one transaction.
- A pack of 100,000 or more rows must not run inside a request. Today the import pipeline's preview
  and apply **run inside the request**, and the transfer worker implements only exports
  (`src/lib/queue/workers/transfer-run.worker.ts`). All-or-nothing imports are capped at 20,000 rows
  (`src/services/import/apply.ts:55`), and best-effort mode uses one transaction per row, which is
  too slow for a pack.
- So a pack install is a **job**, with its own batched applier (§4.4), not the reference sync: `POST /admin/division-packs/:key/install` answers 202 with a job,
  and the worker applies it in batches of 1,000 parents-first, one transaction per batch. It
  records `progress`, `rowCount` and `failedCount` (the fields `TransferJob` already has,
  `prisma/schema/kernel/transfer.prisma:129-140`) and is idempotent, so a retry after a crash
  continues instead of duplicating, because rows are keyed by `sourceKey`.
- Small packs (under 5,000 rows) still go through the job, so there is one code path, and the panel
  polls `GET /admin/division-packs/jobs/:id`.

### 4.10 Licence (AGENTS.md rule 7)

A pack's manifest must carry `license`, `source`, `retrieved` and `attribution`. A test refuses a
pack without them, and refuses any licence outside an allow-list: CC0, CC BY 4.0, ODC-BY, PDDL,
MIT, Unicode-3.0. **ODbL (OpenStreetMap) is not on the list** at first: it is share-alike for
derived databases, which a client's instance would then inherit. The panel shows each pack's
licence and attribution, and the public reference routes return the attribution so a storefront
can show it where CC BY requires it.

---

## 5. Recommended design

### 5.1 The pack file

```jsonc
// src/modules/kernel/division-packs/ir.json
{
  "$schema": "./division-pack.schema.json",
  "key": "ir",
  "version": "2027.1.0",
  "title": { "en": "Iran: provinces and cities", "fa": "ایران: استان‌ها و شهرها" },
  "country": "IR",
  "levels": ["PROVINCE", "CITY"],
  "requires": [],
  "license": "CC0-1.0",
  "source": "Wikidata, SPARQL extract (query in scripts/geo/packs/ir.sparql)",
  "retrieved": "2027-01-10",
  "attribution": null,
  "rows": [
    {
      "key": "iso:IR-07",
      "level": "PROVINCE",
      "parent": "country:IR",
      "iso": "IR-07",
      "names": { "fa": "تهران", "en": "Tehran" },
    },
    {
      "key": "wd:Q3616",
      "level": "CITY",
      "parent": "iso:IR-07",
      "names": { "fa": "تهران", "en": "Tehran" },
      "lat": 35.6892,
      "lng": 51.389,
    },
  ],
}
```

- `key` values `country:XX` and `iso:XX-NN` bind to rows the kernel already has, and any other
  value becomes `Division.sourceKey`.
- `requires` lets `ir-tehran-neighbourhoods` require `ir`.
- A generator script per pack (`scripts/geo/packs/<key>.mjs`) rebuilds the file from its source,
  as `build-geo-seed.mjs` does for `geo.json`. Refreshing next year is then a re-run and a diff to
  review.

### 5.2 Schema changes (one migration)

```prisma
model Division {
  // ...existing fields...
  sourceKey  String?  @unique @map("source_key")   // "wd:Q3616", "gn:112931", "custom:<slug>"
  packKey    String?  @map("pack_key")             // which pack wrote it; null = kernel or operator
  isActive   Boolean  @default(true) @map("is_active")
  searchText String   @default("") @map("search_text")
  @@index([packKey])
}

model DivisionPackInstall {
  key         String   @id                         // "ir"
  version     String
  status      DivisionPackStatus                   // INSTALLING | INSTALLED | FAILED | UNINSTALLING
  rowCount    Int      @default(0) @map("row_count")
  installedAt DateTime? @map("installed_at")
  installedById String? @map("installed_by_id")
  @@map("division_pack_installs")
}
```

Plus `CREATE EXTENSION IF NOT EXISTS pg_trgm`, the GIN index on `search_text`, the
`text_pattern_ops` index, and a backfill of `search_text` for the existing 1,539 rows that ends with
`ANALYZE` (rule 4). The new model owes its registries (rule 3): privacy class `reference`, instance
scope, retention `keep`, an audit entry on install and uninstall, and no export.

### 5.3 Engine

- **Pack registry**: reads every `*.json` under `division-packs/`, validates it against the schema,
  and checks the licence allow-list, that parents are listed before children, and that keys are
  unique.
- **Pack applier**: the reference engine's decision table (§1.4, `apply.ts:20-28`) and its ledger,
  applied in batches by a worker job, keyed by `sourceKey`, `isoCode` or `countryCode`.
  It writes in batches of 1,000 with `createManyAndReturn`, and keeps a key-to-id map in memory
  instead of re-reading tiers (the current `divisionStore` reads all tiers on every update, which
  does not scale past a few thousand rows). It also writes translation rows and `searchText`.
- **Upgrade**: after the sync phase, the upgrade compares each **installed** pack's recorded
  version with the version the new image carries, and **enqueues** an update job for each that
  differs. Its report says which were queued. The upgrade itself never holds a pack's rows in a
  transaction. A pack that was never installed is never touched. The ledger rules make "an
  operator's edit survives an upgrade" true for packs by construction.

### 5.4 Install at project start

Install already takes recipes (`docker compose run --rm install --recipe ...`, `docs/install.md:101-104`;
`InstallOptions.recipes`, `src/data/install.ts`), and a recipe is how a project says "start like
this" (`docs/data-lifecycle.md`). So **no new install flag**: a pack is a recipe step.

- A recipe step kind `divisionPack` (`{ "kind": "divisionPack", "key": "packs.ir", "data": { "pack": "ir" } }`),
  so a product's own recipe can declare the packs it needs. A recipe is data only, and the step
  runs through the same service as the panel button.
- One small first-party recipe per shipped pack, so a new project needs no file of its own:

  ```bash
  docker compose run --rm install --recipe corporate-site --recipe shop --recipe divisions-ir
  ```

- `quarkino division-pack list|install|uninstall <key>` for the command line, the same as
  `quarkino recipe ...`.

### 5.5 Upgrade of a pack

A newer image carrying `ir` at a newer version applies it on the next sync:

- new places are added;
- untouched names follow the new data;
- edits are kept;
- removed places are reported, never deleted, and the panel offers "retire".

The install row records the version.

### 5.6 Spreadsheet import, with a sample file

A `divisions` importer definition in `src/services/import/definitions/`. The generic importer then
gives a template (`GET /admin/imports/divisions/template?format=xlsx`, one example row), a preview,
an all-or-nothing apply and a failure report at no extra cost. Columns:

| Column                              | Required     | Meaning                                                                 |
| ----------------------------------- | ------------ | ----------------------------------------------------------------------- |
| `key`                               | yes          | Stable per row in the operator's own file (`custom:` is added in front) |
| `parent_key`                        | yes          | Another row's `key`, or `iso:IR-07`, or `country:IR`                    |
| `level`                             | yes          | `PROVINCE`, `CITY`, `TOWN`, `NEIGHBOURHOOD`                             |
| `name_fa`, `name_en`, ...           | at least one | One column per enabled locale                                           |
| `iso_code`, `latitude`, `longitude` | no           |                                                                         |

Re-importing the same file updates instead of duplicating, because of `key`. Files up to 20,000 rows
use the existing in-request path. Making imports run in the worker for larger files is a separate
change to the importer, listed under step 9 of the plan.

### 5.7 The Iran data

**Recommended: build the Iran pack from Wikidata (CC0).** Measured against the live query service
on 2026-12-23:

| Wikidata class                                        | Items |
| ----------------------------------------------------- | ----: |
| province of Iran (`Q1344695`) with an ISO 3166-2 code |    31 |
| county of Iran (`Q137535`)                            |   480 |
| city of Iran (`Q56557504`)                            | 1,287 |
| neighbourhood of Tehran (`Q5556082`)                  |   167 |

Of the 1,287 cities:

- all 1,287 have a Persian label;
- 1,279 have an English label;
- 1,280 have coordinates;
- 1,281 reach a province through "located in the administrative territorial entity";
- none is marked dissolved.

The `Q` id is a stable key. The province labels carry the prefix "استان" ("province"), which the
generator strips. The generator runs a SPARQL query, then checks the result:

- 31 provinces, each mapped from the kernel's old code to today's (§4.3);
- a city count within a tolerance of the Statistical Centre's published figure;
- no city without a province;
- no duplicate name under one parent.

**Fallback: GeoNames (CC BY 4.0).** Its admin1 and admin2 codes and populated places, with Persian
names from `alternateNamesV2`, are an alternative if Wikidata's coverage turns out patchy.
Attribution to GeoNames is then required, and the manifest's `attribution` field carries it.

**Tehran neighbourhoods**: Wikidata has 167 items of the class "neighbourhood of Tehran". That is
fewer than the old list's 566, and their Persian labels were not measured. OpenStreetMap has more,
under ODbL. Until
the licence question is settled, the maintainer's shop can import the old list through §5.6 into
its own instance.

### 5.8 What the storefront gets

```text
GET /reference/countries/IR/provinces            (adds `id`, additive)
GET /reference/divisions?parentId=<id>           children, localised, with hasChildren
GET /reference/divisions/search?q=تهر&country=IR&level=CITY&within=<provinceId>
GET /reference/divisions/:id                     one place with its ancestors (to prefill an address form)
```

- They are public and read-only.
- They are cached (`Cache-Control: public, max-age=3600` plus an ETag from the tree's last change).
- Only active places are returned.
- Every route is rate-limited like the other public reads.

Each item looks like this:

```json
{
  "id": "…",
  "level": "CITY",
  "name": "تهران",
  "isoCode": null,
  "hasChildren": true,
  "ancestors": [{ "id": "…", "level": "PROVINCE", "name": "تهران" }]
}
```

**Address**: when `divisionId` is given, the service checks it is active and inside `countryCode`,
and fills `province` and `city` from the division's ancestors when the body leaves them empty. That
makes `city` optional when a division is given, which is a contract change to declare in
`docs/api-versioning.md`.

**Sign-up / profile**: a new field type `division` on the `profile` surface, configured with a
country and a deepest level, storing a division id and validated the same way. A shop can then ask
for "your city" at sign-up or on the profile.

---

## 6. API and panel shape

### 6.1 Admin routes (new)

| Route                                               | Permission              | What it does                                                                                                                              |
| --------------------------------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/division-packs`                         | `divisions.list`        | Every pack the image carries: key, title, version, levels, row count, licence, attribution, and installed version and status if installed |
| `GET /admin/division-packs/:key`                    | `divisions.view`        | One pack, with what installing or updating it would do: created, updated, kept (edited), and retire candidates                            |
| `POST /admin/division-packs/:key/install`           | `divisions.packs` (new) | 202 with a job id. Installs, or updates to the image's version                                                                            |
| `POST /admin/division-packs/:key/uninstall?dryRun=` | `divisions.packs`       | 202 with a job id, or 200 with the counts on a dry run                                                                                    |
| `GET /admin/division-packs/jobs/:id`                | `divisions.list`        | Status, progress, counts, errors                                                                                                          |
| `PATCH /admin/divisions/:id`                        | `divisions.edit`        | Gains `isActive` (retire and restore)                                                                                                     |
| `GET /admin/divisions`                              | `divisions.list`        | Gains `packKey`, `isActive` and `hasChildren` in each row, and a `?packKey=` filter                                                       |

The new `divisions.packs` capability is reached through `settings:manage`, as the existing
`divisions.*` capabilities are.

### 6.2 Panel (`system.divisions`)

- **Tree tab** (as today), plus a badge for pack rows, a "retired" filter and an "add child" action.
- **Packs tab**: one card per pack, showing title, levels, row count, licence and installed version.
  The buttons are Install, Update (when the image carries a newer version) and Uninstall (dry run
  first, then confirm), with a progress bar from the job.
- **Import tab**: download the sample file, upload, preview, apply. This is the generic import
  screen, filtered to `divisions`.

`docs/admin-panel/screens.md` and the admin-panel contract are updated in the same change.

---

## 7. Plan, step by step, with tests

Each step is its own commit, with its tests against the real database and Redis, and each new guard
is seen failing before it is trusted.

**Every step that adds or changes an operation carries its documents in the same pull request:**

- a new operation goes into `docs/journeys/manifest.json` under its folder, and is told in that
  folder's feature file, in the format of `docs/journeys/README.md`;
- a changed operation updates the journey that tells it;
- an `/admin` operation is also described on its screen in `docs/admin-panel/screens.md` and in
  `screens.json`;
- `node scripts/check-journeys.mjs` passes before the push.

Each step below lists its **Docs**.

0. **Bring `places.md` up to date** (§1.6): Found 1, 4 and 6 and J6's table now say what the code
   does. It is documents only.

1. **Normalised search.**
   - Build: `normaliseDivisionName()`, the `searchText` column with a backfill and `ANALYZE`,
     `pg_trgm` and both indexes, and the admin search moved onto `searchText`.
   - Docs: `places.md` J1, the search row (variants now match).
   - Tests: unit tests on the normaliser (ي/ی, ك/ک, ZWNJ, tatweel, ۱۲۳/١٢٣, diacritics). An
     integration test that finds "تهران" by "تهر", "طهران"-style variants and "tehr". An `EXPLAIN`
     test asserting the index is used for 3+ characters.
2. **Stable keys and retirement.**
   - Build: the `sourceKey`, `packKey` and `isActive` columns. `isActive` is honoured by every
     public read and by the address check.
   - Docs: `places.md` gains J7 "An operator retires a place and restores it" (`PATCH` with
     `isActive`) and the new `packKey`/`isActive` filters in J1; `screens.md`/`screens.json`
     `divisions` gains the retired filter.
   - Tests: a unique violation on `sourceKey` gives a 409, a retired place is hidden from the public
     routes but still resolves on an existing address, and the leakage matrix and registries are
     updated.
3. **The pack format and registry.**
   - Build: the JSON Schema, the loader, the licence allow-list, and the parent-before-child and
     unique-key checks.
   - Tests: fixture packs that each break one rule and are refused with a message naming the row,
     and a test that every shipped pack validates.
4. **The pack store on the reference engine.**
   - Build: batched writes, binding to existing ISO provinces, translations recorded in the ledger,
     and installed packs re-applied on sync.
   - Tests: install twice and nothing duplicates; rename a city, update the pack, and the rename is
     kept; delete a city, update, and it stays deleted; an untouched name follows the new version; a
     `fa` translation the operator edited is kept; a place dropped from the pack is reported and not
     deleted.
5. **The job and the admin routes.**
   - Build: install, uninstall and dry run as jobs in the worker with progress; the `divisions.packs`
     capability.
   - Docs: the five `/admin/division-packs` operations go into `manifest.json` under `04-instance`,
     told in a new feature file `docs/journeys/04-instance/division-packs.md`:
     - J1: an operator sees the packs;
     - J2: an operator installs one and watches its progress;
     - J3: a newer image brings an update;
     - J4: an operator uninstalls one, with the dry run first and retiring where needed.

     It also covers the 04-instance `README.md` map, the `divisions` screen in `screens.md` (a
     Packs tab), and `screens.json`, whose `match` adds `/admin/division-packs`.

   - Tests: 202 and polling to completion; a crash in the middle followed by a retry finishes without
     duplicates; uninstall refuses rows named by an address, a zone or a promotion and retires them
     instead; 401/403 for each route; the scenario documents and the inventory.
6. **Recipe kind, first-party recipes and CLI.**
   - Build: the `divisionPack` recipe step, one `divisions-<key>` recipe per shipped pack, and
     `quarkino division-pack ...`.
   - Docs: `docs/data-lifecycle.md` (the new step kind) and `docs/install.md` (the recipe table).
     No new operation.
   - Tests: `install --recipe divisions-ir` produces the rows; a recipe step is idempotent and refused when
     the pack is unknown; `recipe plan` shows the pack.
7. **Public routes and address checks.**
   - Build: children, search and by-id routes; `id` added to provinces; the address check for
     "inside the country" and "active"; `city`/`province` filled from the division.
   - Docs: the three `/reference/divisions` operations go into `manifest.json` under
     `04-instance`, told in `site-bootstrap.md`:
     - J4 is rewritten as "province, then city, then neighbourhood";
     - a new J5, "A customer types the start of their city", covers search.

     The provinces' new `id` is added to J4. `address-book.md` J1 replaces _unverified_ with the
     422, and the `city` row changes. `checkout.md` records an inactive or foreign division.

   - Tests: the ancestors are right; search is scoped by `within`; a division from another country
     gives a 422; a performance budget on search with 150,000 rows loaded (p95 under the public-read
     target); `spec:diff` and the `api-versioning.md` row.
8. **The Iran pack.**
   - Build: the Wikidata generator and its checks, `ir.json` committed with its provenance.
   - Tests: 31 provinces bound through the old-to-new code mapping; city count within tolerance; no orphan; both
     names on every row; `neutrality:check` passes.
9. **The spreadsheet importer** for divisions (template, preview, apply up to 20,000 rows).
   - Docs: `docs/journeys/15-data-support/imports.md` gains "An operator loads a province's cities
     from a spreadsheet" (the template, preview and apply, with `divisions` as the key). The
     `imports` screen in `screens.md` names the divisions importer, and the `divisions` screen gets
     an Import tab that links to it.
   - Tests: re-importing updates and does not duplicate; an unknown `parent_key` refuses the row
     with its line number; the template opens with the right headers.
   - _Separately, later:_ imports running in the worker for larger files.
10. **The profile field type `division`.**
    - Build: the type on the `profile` surface, with options country and deepest level.
    - Docs: `docs/journeys/02-people/profile-fields.md` and the `profile-fields` screen gain the
      `division` type.
    - Tests: an out-of-country or too-shallow value is refused, and the value is shown with its
      localised name.
11. **The decision record.** The journeys and screens travel with steps 1 to 10. This step adds
    only the admin-panel contract's summary and an ADR recording that D54.6 is superseded by "province by default,
    deeper by pack".

Steps 1 to 5 and 7 are the core. Step 8 is the Iranian shop's data. Steps 6, 9 and 10 can follow in
any order.

---

## 8. Questions for the maintainer

1. **Counties.** Should the Iran pack have province → city only (what a customer knows), or
   province → county → city? A county level needs a new enum value, `COUNTY` between `PROVINCE`
   and `CITY`, which is a cheap migration. **Recommendation: province → city**, with counties as an
   optional second pack `ir-counties` only if shipping or reports need them.
2. **Data source.** Wikidata (CC0, recommended) or GeoNames (CC BY 4.0, needs attribution)?
3. **Tehran neighbourhoods.** Import the old list privately into your shop (fine), or look for a
   licensed source for a core pack?
4. **Timing.** After rc.3 as planned, or the core steps (1 to 5, 7, 8) sooner for the shop?
5. **Contract change.** Is making `city` optional when `divisionId` is given acceptable for 1.0
   (§5.8)?
6. **Iran's ISO codes.** The kernel's `geo.json` carries Iran's pre-2020 codes (§1.4). Should the
   Iran pack correct them only when it is installed (recommended, through the mapping in §4.3), or
   should a separate fix correct them for every instance, including the `regionCodes` of existing
   shipping zones?

---

## 9. Sources

- WooCommerce, add or modify states: <https://developer.woocommerce.com/docs/code-snippets/add-or-modify-states/>
- WooCommerce plugin "States, Cities and Places": <https://wordpress.org/plugins/states-cities-and-places-for-woocommerce/>
- Adobe Commerce, adding a country with a data patch: <https://experienceleague.adobe.com/en/docs/commerce-knowledge-base/kb/how-to/how-to-add-a-new-country-to-magento-2>
- Adobe Commerce, custom regions API: <https://developer.adobe.com/commerce/webapi/rest/saas-integrations/custom-regions/>
- A third-party Magento directory module: <https://github.com/eriocnemis/m2.Directory>
- Shopify `worldwide`: <https://github.com/Shopify/worldwide>
- Shopify, international address considerations: <https://help.shopify.com/manual/international/shipping/international-considerations>
- Saleor, address validation: <https://docs.saleor.io/developer/address>
- `google-i18n-address`: <https://pypi.org/project/google-i18n-address/>
- Medusa, Country model: <https://docs.medusajs.com/resources/references/region/models/Country>
- GeoNames export and readme: <https://www.geonames.org/export/>, <https://download.geonames.org/export/dump/readme.txt>
- CLDR, updating subdivision codes: <https://cldr.unicode.org/development/updating-codes/updating-subdivision-codes>
- ISO 3166-2 open copy: <https://datahub.io/core/iso-3166-2>
- Wikidata licensing: <https://www.wikidata.org/wiki/Wikidata:Licensing>
- Wikidata query service, used for the counts in §5.7: <https://query.wikidata.org/>
- SimpleMaps World Cities and licence: <https://simplemaps.com/data/world-cities>, <https://simplemaps.com/data/license>
- PostgreSQL `pg_trgm`: <https://www.postgresql.org/docs/current/pgtrgm.html>
- Counties and administrative divisions of Iran: <https://en.wikipedia.org/wiki/Counties_of_Iran>, <https://en.wikipedia.org/wiki/Administrative_divisions_of_Iran>

These claims were not confirmed from a primary page during this research:

- the `worldwide` gem's licence;
- Medusa's handling of `province`;
- the current (1402/1403) official count of Iranian cities;
- Magento's table for regions' locale names, beyond its existence;
- the GeoNames update files and its feature classes for neighbourhoods;
- how far Saleor's address metadata goes below `countryArea` for Iran;
- the CLDR licence, taken from an open mirror rather than the CLDR repository.

Step 8's generator checks the city count against the figure published at the time.
