# Migrating places from an older system's divisions export

For an operator who has their places in an older system and wants them in this one's tree, through
the places import (`geo.divisions`, told in [places](../journeys/04-instance/places.md) J8). It maps
the columns of an older system's divisions export to the import's, and says what has no equivalent.
It carries none of that export's data: its licence is not known, so the file is the operator's to
bring, and the rows below are only shapes.

The import's columns, for reference:

| Column                  | What it holds                                                                                |
| ----------------------- | -------------------------------------------------------------------------------------------- |
| `key`                   | Your key for the place: lower-case letters, digits, `.`, `_`, `-`. Stored as `custom:<key>`. |
| `parent`                | The parent's key, or a country code (`IR`), a province's ISO code (`IR-23`) or a pack's key. |
| `level`                 | `PROVINCE`, `CITY`, `TOWN` or `NEIGHBOURHOOD`.                                               |
| `name`                  | The English name.                                                                            |
| `name_<locale>`         | The name in another enabled language: `name_fa` for Persian. Required for a place in Iran.   |
| `iso`                   | A province's ISO 3166-2 code. Blank for anything else.                                       |
| `latitude`, `longitude` | Decimal degrees. Blank when not known.                                                       |

Every column is in the file; an optional value is a blank cell. A parent comes before the places
under it. The [sample](divisions-sample.csv) is twelve rows in this shape.

## The table export (one row a place, with ids)

The older system keeps one table of places, every level in it, with numeric ids and one id column
per ancestor level.

| Old column                                             | Import column | How                                                                                                                                                                                                                                                      |
| ------------------------------------------------------ | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                                   | `key`         | The id as text (`32`), or with a prefix of your own (`old-32`) so the keys stay yours if you import from a second source later.                                                                                                                          |
| `type`                                                 | `level`       | `province` → `PROVINCE`, `city` → `CITY`, `neighbourhood` → `NEIGHBOURHOOD`. Rows of type `continent` and `country` are not imported: the tree's continents and countries are the installation's reference data, and a file names a country by its code. |
| `continent_id`, `country_id`, `province_id`, `city_id` | `parent`      | The deepest of them that is not `0` (the export writes `0`, not an empty cell, for "none"). A province's parent is its country: write the country's two-letter code (`IR`), not its old id.                                                              |
| `title_en`                                             | `name`        | As it is.                                                                                                                                                                                                                                                |
| `title_fa`                                             | `name_fa`     | As it is.                                                                                                                                                                                                                                                |
| `latitude`, `longitude`                                | same          | As they are; an empty cell stays empty.                                                                                                                                                                                                                  |
| `deleted_at`                                           | none          | A row with a date here was deleted in the older system: leave it out of the file.                                                                                                                                                                        |

**A province binds only by its ISO code.** The old table has no ISO codes, so a province row
imported as it is becomes a second province beside the installation's. Add its code (`IR-23` for
Tehran, from ISO 3166-2) in `iso`, and the row binds to the installation's province: it takes your
key, so your cities find it, and your Persian name if it has none. Its English name stays the
installation's.

**A country's id is not a country code.** The export's `country_code` column holds a dialling code
(`+93`), not ISO 3166-1. Map the old country ids to two-letter codes once, by hand, for the
countries you import places of.

### Columns with no equivalent

Leave them in the file if that is easier: the import ignores a column it does not know, and names
it under "ignored columns" in the preview, so a misspelt header is still noticed.

| Old column                                                           | Why there is none                                                                                                      |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `uuid`                                                               | A second identifier of the same row; the place is named by your key, which you may make from `id`.                     |
| `slug`                                                               | The tree has no slugs: a place is shown by its name in the reader's language, and found by searching any of its names. |
| `capital_id`                                                         | The tree does not record which city is a province's capital.                                                           |
| `language`                                                           | A fact about a country. The languages a place is named in are the instance's enabled languages, one column each.       |
| `currency`                                                           | A fact about a country. The currencies are the instance's settings, not the tree's.                                    |
| `timezone`                                                           | The tree keeps no time zone; dates are shown in the instance's.                                                        |
| `country_code`                                                       | A dialling code, not a place's code. A country is named by its ISO 3166-1 code in `parent`.                            |
| `meta`                                                               | The older system's own bookkeeping, with no meaning a place here could carry.                                          |
| `converted`                                                          | The older system's own flag for rows it had migrated once; nothing here reads it.                                      |
| `created_at`, `updated_at`, `created_by`, `updated_by`, `deleted_by` | Written by this system when the row is imported; the history of the old one does not carry over.                       |

## The world spreadsheet (cities, named by name)

The older system also ships a spreadsheet of the world's cities, one sheet, with no ids.

| Old column   | Import column           | How                                                                                                                                         |
| ------------ | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `city`       | `name`                  | The name as written locally.                                                                                                                |
| `city_ascii` | `name`, or nothing      | The same name without diacritics. Use one of the two for `name`, the same one every time.                                                   |
| `lat`, `lng` | `latitude`, `longitude` | As they are.                                                                                                                                |
| `country`    | `parent`, indirectly    | A country's English name. Turn it into the province's parent code (`Iran` → `IR`).                                                          |
| `admin_name` | `parent`, indirectly    | The province's name. Make one `PROVINCE` row per distinct province, with its ISO code, and give the cities that province's key as `parent`. |
| `title_fa`   | `name_fa`               | As it is, where it is filled.                                                                                                               |
| `capital`    | none                    | Whether a city is a national or a provincial capital: the tree does not record it.                                                          |

The spreadsheet has no keys. Make them from what does not change, for example the province key and
the ASCII name (`teh-varamin`), and keep them: the key is what makes a second import of the same file
update the places rather than add them again.

## How big a file

**Up to 50,000 rows in one file**, run in the worker: preview and apply with `?background=true`
(the panel's "big file" option), and watch the job's progress. The older system's table, about
27,000 rows, goes in as one file. Measured with `scripts/perf/import-divisions.ts` on a development
machine, 30,000 places (a province, 300 cities, 99 neighbourhoods each) in one all-or-nothing run:

| Step                                    | Time    | Per row |
| --------------------------------------- | ------- | ------- |
| Parse the 1.6 MB CSV                    | 0.1 s   | —       |
| Preview (one rolled-back transaction)   | 5.5 min | 11 ms   |
| Apply, all-or-nothing (one transaction) | 7.4 min | 15 ms   |

The worker's transaction holds up to 30 minutes, and all-or-nothing takes up to 50,000 rows there.
While an all-or-nothing apply runs (about seven minutes for 30,000 rows), a place created or moved in
the panel waits for it. A preview does not hold the tree: only the places it would update, until it
ends. If that wait matters, apply with `best_effort`: each row is its own transaction, and a
refused row is left out and reported rather than undoing the file.

Without `?background=true` the preview and the apply run inside the request, which stops at two
minutes: keep such a file to about 5,000 rows. Split a larger file by level, parents first (all the
provinces, then their cities, then their neighbourhoods), and import the files in that order. A row
names a parent another file already loaded by its key, as it would one on an earlier row.

## Before applying

Preview the file first. Every refused row comes back with the column at fault, and the preview writes
nothing. A re-import of a corrected file updates the places it wrote, and leaves alone any place
somebody has edited in the panel since.
