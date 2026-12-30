# The data lifecycle

An instance gets its rows in one of four ways, and each has its own lifecycle. This page is all a
developer or an operator needs to add data the right way. Why each rule is what it is lives in
[D-003](decisions/D-003-data-lifecycle.md); following this page does not require reading it.

## The four layers

| Layer              | What it is                                                                       | When it is written                             | Lives in                                                                               |
| ------------------ | -------------------------------------------------------------------------------- | ---------------------------------------------- | -------------------------------------------------------------------------------------- |
| **Reference data** | Rows the code depends on: system roles, the settings rows, units, countries      | on every install and every upgrade             | `src/services/<domain>/reference-data.ts`, contributed by the owning manifest          |
| **Bootstrap**      | The instance's first identity: the root organisation, the owner, the site        | once, and recorded                             | `src/data/bootstrap/`                                                                  |
| **Recipes**        | Optional starter or sample content: a site's pages and menus, a shop's catalogue | when an operator applies one, never on upgrade | `src/modules/<id>/recipes/*.recipe.json`, `src/recipes/` for the kernel's, or any file |
| **Test fixtures**  | The rows a test asserts on, stated by name                                       | inside a test, never by an install             | `test/fixtures/`                                                                       |

Two things are not layers:

- **Migrations** own the schema. A migration may rewrite rows that exist (a backfill), but a row
  every instance needs is reference data, never a migration's `INSERT`: a database built from a
  squashed migration history would not have it.
- **Volume data** (`npm run dummy`) is generated rows for performance work. Every row it writes is
  tagged, and `--clean` deletes exactly those: orders numbered `ORD-DUMMY-…`, users at
  `@dummy.test`, entries slugged `dummy-entry-…`.
- **A demo instance** (`ALLOW_DEMO_SEED=1 npm run demo`, `scripts/dummy/demo.ts`) is the install
  with the dev profile plus invented records for every admin screen. It runs its own modules,
  `DEMO_MODULES`: the default ones and the opt-in `helpdesk`, whose desk it fills
  (`scripts/dummy/demo-helpdesk.ts`). The API and the worker that serve it read only
  `QUARKINO_MODULES`, so start them with the value the command prints. A real instance runs the
  helpdesk only where its own `QUARKINO_MODULES` names it, as before.

Where does a row go? Ask in this order:

1. Does the code break without it on some instance? **Reference data.**
2. Is it the answer to a question only the person installing can answer (who owns it, what it is
   called, what currency it keeps its money in)? **Bootstrap.**
3. Does one kind of site want it and another not? **A recipe.**
4. Does only a test want it? **A fixture.**

## The commands

`quarkino` is the operator's tool (`src/cli/`, M74 T74.6): `node dist/cli.js <command>` in the
image, `npm run quarkino -- <command>` in a checkout. Each command reads `DATABASE_URL`, and exits 0
when done, 1 when something failed, 2 when preflight refused, and 3 on a command line it does not
read, so a deploy that runs it stops there. With `--json`, stdout is one document
(`src/cli/output.schema.json`) and the text goes to stderr.

| Command                                                                           | Does                                                                                                                                                                                                                                                      |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `quarkino install [--owner-email <e>] [--recipe <id\|file>]… [--allow-demo]`      | Preflight, then migrates, checks the schema, bootstraps, syncs, mints secrets, applies the recipes named                                                                                                                                                  |
| `quarkino upgrade [--backup-file <path>] [--backup-confirmed]`                    | One at a time: preflight, migrates, syncs, mints missing secrets, records the run and tells ops                                                                                                                                                           |
| `quarkino preflight install\|upgrade [--backup-file <path>] [--backup-confirmed]` | The checks alone, read-only: exit 0 with the plan, or 2 naming each refusal and its fix                                                                                                                                                                   |
| `quarkino data:sync [--only <key>,<key>]`                                         | The reference-data sync alone                                                                                                                                                                                                                             |
| `quarkino recipe list`                                                            | The recipes the enabled modules ship                                                                                                                                                                                                                      |
| `quarkino recipe plan\|apply <id\|file> [--input <name>=<value>]…`                | Plans or applies one recipe                                                                                                                                                                                                                               |
| `quarkino recipe remove <id>`                                                     | Takes a recipe back                                                                                                                                                                                                                                       |
| `quarkino recipe draft (--prompt <text> \| --prompt-file <path>) --out <file>`    | A recipe a model drafts from the request, checked and planned, written to the file; applies nothing ([how](content-automation.md#5-a-recipe-drafted-by-a-model))                                                                                          |
| `quarkino doctor`                                                                 | An installed instance, checked where it stands, read-only: exit 1 on what is wrong now, 0 with what to look at ([the checks](#quarkino-doctor))                                                                                                           |
| `quarkino account reset-password <email>`                                         | A new one-time password for a back-office account, printed once: for an instance that sends no mail, or a first password missed in the log. It must be changed at the first sign-in; every session ends; audited. A customer's account is refused, exit 1 |
| `quarkino events dead [--handler <key>]`                                          | The domain event deliveries that used their last attempt ([what to do with one](runbooks/dead-event-deliveries.md))                                                                                                                                       |
| `quarkino events retry <deliveryId>… \| --all [--handler <key>]`                  | Puts dead deliveries back on the queue; exit 1 where an id named is not one                                                                                                                                                                               |
| `quarkino media clean-svg [--dry-run]`                                            | Cleans the SVG files already stored with this build's sanitizer, each under its own key; exit 1 names what it had to leave. Refused while a storage migration runs. A CDN in front of the storage has to be purged after it                               |
| `quarkino division-pack list`                                                     | Each division pack the image carries, its version and its install state                                                                                                                                                                                   |
| `quarkino division-pack install\|uninstall <key> [--dry-run]`                     | Installs, updates or uninstalls a pack in this process, refused as the API refuses; `--dry-run` prints an uninstall's counts ([the journey](journeys/04-instance/division-packs.md#j5-an-operator-installs-and-uninstalls-a-pack-at-the-command-line))    |
| `quarkino version`                                                                | The version, commit and build date this build reports at `/admin/system/info`                                                                                                                                                                             |
| `quarkino secrets:bootstrap [--rotate <KEY>] [--postgres-password]`               | The environment's secrets, generated into `.env` ([rotating one](runbooks/rotate-secrets.md)); with the flag, the compose bundle's database password too                                                                                                  |

`npm run data:install`, `data:upgrade`, `data:sync`, `data:recipe` and `bootstrap:secrets` run the
same commands.
`npm run prisma:seed` is `quarkino install --profile dev`: a development instance, with the four
first-party recipes. There is no `data:bootstrap` any more: bootstrap is the install's first phase,
and an install run again changes nothing and says `Already installed`.

**Preflight** (`src/cli/preflight/`) is what an install or an upgrade must find before it writes,
checked in this order: the environment, as the API validates it; the four generated secrets;
`QUARKINO_MODULES`; Postgres 17 or newer and Redis 7 or newer, reachable; for an install, a
database that is empty, or this instance's; for an upgrade, a path `release-policy.json` allows
(required stops, `minUpgradeFrom`, no downgrade, and a development install judged by its migration
history, D-005 §7); no failed migration and none this build lacks; `QUARKINO_LOCALES_DIR`, when set;
and, for an upgrade with migrations pending, a backup, named with `--backup-file` (a `pg_dump -Fc`
archive written since the instance was installed) or acknowledged with `--backup-confirmed`. It
reads in a read-only transaction and never runs `pg_dump`.

`install` and `upgrade` apply the migrations first, with the local Prisma CLI. Both refuse a
database newer than the code, and a failed migration is named with the database's own error.

**Upgrade** (`src/cli/upgrade.ts`) runs one at a time. It takes an advisory lock on a connection of
its own, under a key that is not Prisma Migrate's, so a second run exits 1 having written nothing,
and a run killed outright frees it with its connection. Each run is a row in `instance_upgrades`:
`RUNNING` while it runs, then `COMPLETED` or `FAILED` with the phase it stopped at, the migration
and the database's error; a row a dead run left `RUNNING` is `INTERRUPTED` by the next. A failed
migration ends the run there: the reference data is not synced onto a schema that is not this
build's. However it ends, ops are told (`system.upgrade_completed`, `system.upgrade_failed`, to
`ops_notification_emails`), and the command delivers the notice itself rather than leaving it to
a worker, which waits for a successful upgrade before it starts: `notification:` says
`delivered`, `queued`, `skipped` (no ops inbox, said in the log) or `failed`.
`/admin/system/info` shows the newest run.

A run with nothing to upgrade, the installed version already this build's and no migration
pending, is a restart rather than an upgrade: the compose bundle
([`deploy/compose/`](../deploy/compose/README.md)) runs `upgrade` on every `docker compose up`. It
still syncs the reference data, since a module or a locale may have been switched on, and marks a
dead run `INTERRUPTED`, but it records no run and tells nobody.

**The boot check.** The API and the worker compare the database's migrations with the image's
before they read anything else, by name, both ways, in one query. A migration pending or failed:
the process refuses to start, "the database is behind this image: run `quarkino upgrade`", naming
it. A migration the image does not ship: the database is ahead, which is a rollback to the
previous image (D-005 §6), and the process starts, logging `schema ahead of code by N (rollback
mode)`.

Bootstrap reads `ADMIN_EMAIL` (required), `ADMIN_PASSWORD`, `DEVELOPER_EMAIL`,
`DEVELOPER_PASSWORD`, `QUARKINO_SITE_NAME`, `QUARKINO_DEFAULT_LOCALE` and
`QUARKINO_BASE_CURRENCY`. The flags `--owner-email`, `--developer-email`, `--site-name`,
`--default-locale` and `--base-currency` win over them; a password is read only from the
environment, so it is in no shell history and no process list. A password not given is generated
and printed once, to stderr (with `--json`, once in the document's `credentials`); nothing else
holds it, and it signs in once: that session may only choose a new password (ASVS 5.0 6.4.1). Once
bootstrap has run, the variables can be removed, passwords first: a second install sees the record
and touches no account.

## Adding reference data

**1. Write the definition** next to the domain that reads it, in
`src/services/<domain>/reference-data.ts`:

```ts
export const stockReasons = defineReferenceData({
  key: "inventory.stock-reasons", // <domain>.<name>, never renamed once shipped
  owner: "commerce", // the unit whose manifest contributes it
  description: "The reasons a stock movement is recorded under.",
  since: "1.0.0", // the release it first shipped in
  converge: ["kind", "isSystem"],
  default: ["name", "isActive", "sortOrder"],
  rows: () =>
    STOCK_REASONS.map((reason, index) => ({
      key: reason.key,
      fields: {
        kind: reason.kind,
        isSystem: reason.isSystem,
        name: reason.name,
        isActive: true,
        sortOrder: index,
      },
    })),
  store: tableStore({
    table: (tx) => tx.stockReason,
    keyColumn: "key",
    fields: ["kind", "isSystem", "name", "isActive", "sortOrder"],
  }),
});
```

**2. Put every field in exactly one list.** `defineReferenceData` refuses a field in both, a field
twice, and a definition with none.

- `converge`: the code owns it. Every sync writes the code's value back, whatever an operator did.
  Use it for what the code relies on: a kind, a conversion ratio, a role's grants.
- `default`: a starting point the operator owns afterwards. The first sync writes it. A later
  sync moves it to a newer default only while the row is exactly as the sync last left it. Use it
  for wording, order and switches.

**3. Key each row naturally.** `key` is what the ledger remembers the row by: a code, a slug, a
`<organisation>:<key>` pair. A renamed key is a new row, and the old one stays.

**4. Store it.** `tableStore` covers a table with a unique key column. A row spread over tables (a
role and its grants), a composite key, or a large table (`createMany`) writes its own
`ReferenceStore`. `pristine` tells the sync that a row older than the ledger is untouched, when the
table already records that (a template's `isCustomized`).

**5. Contribute it** from the owning manifest, `contributes: { referenceData: [stockReasons] }`,
and list in `dependsOn` the definitions whose rows its rows need. When composed, the registry
refuses a key contributed twice, an owner that is not the contributing unit, an unknown or cyclic
dependency, and a dependency on a module the owner does not depend on.

**6. Update the pin.** `test/fixtures/reference-data/kernel.json` and `modules.json` hold exactly
what an install writes. The pin tests fail on any change, and that is the point: a changed default
reaches every instance that never edited the row on its next upgrade. Rerun them with `-u` and read
the diff:

```bash
npx vitest run test/integration/reference-data-kernel.test.ts test/integration/reference-data-modules.test.ts -u
```

**7. Test what the code needs of it.** A test that needs the rows syncs them itself with
`syncReference(stockReasons)` (`test/helpers/reference.ts`). The test reset already restores the
units, the stock reasons, the numbering series and the root organisation's stock location, because
nearly every test assumes them.

What a later release may do:

| Change                         | What every instance gets on its next upgrade                                |
| ------------------------------ | --------------------------------------------------------------------------- |
| a new row                      | the row, unless the operator deleted it before                              |
| a new `converge` value         | the new value, everywhere                                                   |
| a new `default` value          | the new value, on rows nobody edited; edited rows are reported `customised` |
| a row the code stops declaring | nothing: the sync never deletes. Removing it is a migration's decision      |
| a new field                    | added to one of the two lists; the pin shows every row it touches           |

## Writing a recipe

A recipe is JSON, validated by [`src/recipes/recipe.schema.json`](../src/recipes/recipe.schema.json).
It is data only: no code, no SQL, no URL fetched, no password. Every step is written through the
same service the admin API calls, so a recipe is refused whatever the API would refuse. Point
`$schema` at the schema file and an editor completes and checks it as you type.

### The top level

| Field           | Required | What it is                                                                                                                   |
| --------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `$schema`       |          | Where an editor finds the schema. The instance does not read it                                                              |
| `schemaVersion` | yes      | `1`                                                                                                                          |
| `id`            | yes      | Lower-case letters, digits and hyphens, 2 to 63 characters. Stable across versions: what another recipe requires             |
| `version`       | yes      | Semver, the recipe's own                                                                                                     |
| `title`         | yes      | Up to 120 characters                                                                                                         |
| `description`   |          | Up to 2 000 characters                                                                                                       |
| `demo`          |          | `true` for demonstration data. Only a demo recipe may have `user` steps, and production applies one only with `--allow-demo` |
| `requires`      |          | `modules`: modules that must be on. `recipes`: recipes applied first, whose steps this one may override                      |
| `inputs`        |          | What the recipe asks whoever applies it (below)                                                                              |
| `steps`         | yes      | 1 to 1 000 steps, applied in order                                                                                           |

A recipe a module ships must list that module in `requires.modules`, so disabling the module
blocks it.

### A step

| Field         | Required | What it is                                                                                                       |
| ------------- | -------- | ---------------------------------------------------------------------------------------------------------------- |
| `key`         | yes      | Unique in the recipe and stable across its versions: the ledger records rows by it. `a-z`, digits, `.`, `_`, `-` |
| `kind`        | yes      | One of the kinds below                                                                                           |
| `data`        | yes      | The kind's fields                                                                                                |
| `description` |          | Up to 500 characters                                                                                             |
| `onConflict`  |          | A row with the step's natural key exists that this recipe did not create: `stop` (the default) or `skip`         |
| `optional`    |          | Skip the step, and say so, when its module is off, instead of blocking the recipe                                |
| `when`        |          | `{"input": "<name>", "equals": <value>}`: apply only when the input has that value. The only condition there is  |
| `overrides`   |          | `<required recipe>#<step key>`: replace that step with this one, of the same kind                                |

### The kinds

| Kind                                          | Writes                                               | Module     |
| --------------------------------------------- | ---------------------------------------------------- | ---------- |
| `setting`                                     | an existing setting's value (`key`, `value`)         | kernel     |
| `feature`                                     | a feature switch                                     | kernel     |
| `fieldDefinition`                             | a field in the content pool (`key`, `label`, `type`) | content    |
| `formField`                                   | a field in the form pool (`key`, `label`, `type`)    | engagement |
| `contentType`                                 | a content type and its fields, in order              | content    |
| `entry`                                       | an entry, its blocks, terms, parent and translation  | content    |
| `menu`                                        | a menu and its items, nested                         | content    |
| `taxonomy`, `term`                            | a taxonomy, and a term in it                         | content    |
| `form`                                        | a form of form-pool fields                           | engagement |
| `specForm`                                    | a spec sheet an entry type names                     | content    |
| `productType`                                 | fields added to the `product` type                   | commerce   |
| `product`                                     | a product                                            | commerce   |
| `shippingZone`, `shippingMethod`, `taxPreset` | a shop's shipping and tax                            | commerce   |
| `user`                                        | a demonstration account, in a `demo` recipe only     | kernel     |
| `divisionPack`                                | a division pack the image carries, installed (`key`) | kernel     |
| `ugcPost`                                     | a demonstration review or comment                    | engagement |

The schema lists every kind's fields, with a description of each.

**A kind belongs to the unit that owns what it writes** (D76.9), and the list above is what the
kernel and the three first-party modules contribute; the kinds an instance knows, each with its
owner, are in [`docs/extension-points.md`](extension-points.md#recipestepkinds). A module adds one
through three slots of its manifest: `recipeStepKinds` (`defineStepKind`: the data's schema, its
fields, the models it creates and changes, `find` and `apply`), `recipeRecords` (`defineRecordSpec`:
how a row of its model is read back and taken back) and, for a shape several kinds share,
`recipeSchemaDefs`. Each is held to the kernel's rules where the units are composed: closed
objects, bounded strings and arrays, a `$ref` only along `dependsOn`, and a created model with
no `remove` refused. A kind is installed code. A recipe is still only data.

- A step of a kind whose module is **off** plans `blocked`, or `skipped` when it is `optional`.
- A step of a kind **no unit here contributes** is refused by name, or skipped when `optional`,
  and its data is never handed to code.
- A recipe a unit ships is validated when the instance starts. A step that is not `optional` is
  of a kind the recipe's unit reaches, or of a module the recipe lists in `requires.modules`.

### References and inputs

- **Another record is named by its natural key**, never by an id: an entry is `"<type>/<slug>"`, a
  term `"<taxonomy>/<slug>"`, a field, a role or a tax class its key. Inside an entry's `data`,
  write `{"entry": "page/about"}`, `{"term": "category/news"}`, or `{"asset": "logo"}` for a
  placeholder image.
- **A field on a type or a form is named by its key**, and must exist by the time the step runs:
  in the reference data, or from an earlier `fieldDefinition` step of this recipe or one it
  requires. The plan does not check it; the apply stops at that step and says which field.
- **An input** is declared with a `type` (`string`, `enum` with `values`, `integer`, `boolean`,
  `currency`, `locale`, `country`), a `description` and a `default`, and is used as
  `{{inputs.<name>}}`. Inside text it is text. As a whole value it takes the input's type, and only
  a field that offers one accepts it. The validator resolves every placeholder at the defaults and
  checks the result again.

### A recipe's words in several languages

A field the schema types as `$defs/text` takes a plain string, the same in every language, or the
text per language, with `en` required (#305):

```json
{ "key": "standard_delivery", "title": { "en": "Standard delivery", "fa": "ارسال عادی" } }
```

- The row is written in the instance's default language (`i18n_default_locale` when the recipe is
  applied), or in English where the recipe has no words for it.
- A shipping method's title, whose record holds translations, is also written in every other enabled
  language, in English for one the recipe lacks. A zone, a tax preset and its rates, a menu and its
  items hold one text: the default language's.
- An input works inside a localized text as in any text: `{ "en": "VAT {{inputs.vatRate}}%", ... }`.
- A recipe with plain strings works as before.
- Only a field typed `$defs/text` is read this way. A free-form object (a menu item's `config`) that
  looks like `{ "en": ..., "fa": ... }` is the kind's data and is written as it is.
- Applying a recipe again skips a step whose row exists, so an operator's edited title and edited
  translation are kept. Removing the recipe takes back the translations it wrote with the method.
- A kind reads the words per language through `context.texts("/title")`, and the languages through
  `context.languages`; the step's data already holds the default language's words.

The shop and corporate-site recipes give Persian for their shipping method, zones, tax preset and
menus, following [the Persian glossary](persian-glossary.md). Their sample products, pages and posts
stay English: they are there to be replaced.

### An example

A team page type and a footer menu linking to it:

```json
{
  "$schema": "./src/recipes/recipe.schema.json",
  "schemaVersion": 1,
  "id": "team-page",
  "version": "1.0.0",
  "title": "Team page",
  "description": "A type for the people on the team, and a footer menu that links to them.",
  "requires": { "modules": ["content"] },
  "inputs": {
    "menuTitle": {
      "type": "string",
      "description": "The footer menu's name.",
      "default": "Company"
    }
  },
  "steps": [
    {
      "key": "field-role",
      "kind": "fieldDefinition",
      "data": { "pool": "content", "key": "team_role", "label": "Role", "type": "TEXT" }
    },
    {
      "key": "type-team-member",
      "kind": "contentType",
      "data": {
        "key": "team_member",
        "name": "Team member",
        "kind": "COLLECTION",
        "isRoutable": true,
        "fields": [{ "field": "team_role", "required": true }]
      }
    },
    {
      "key": "menu-footer-company",
      "kind": "menu",
      "data": {
        "slug": "footer-company",
        "name": "{{inputs.menuTitle}}",
        "location": "footer",
        "items": [
          { "label": "Team", "href": "/team" },
          { "label": "Contact", "href": "/contact" }
        ]
      }
    }
  ]
}
```

A menu item's `linkType` is `INTERNAL` (a path on this site, the default), `EXTERNAL` (an absolute
URL) or `NONE` (a heading without a link), and `children` nests items. The example is validated by
`test/contract/data-lifecycle-page.test.ts`, so it cannot drift from the schema.

## Applying a recipe

Name a first-party recipe by its id, or any recipe by its file:

```bash
quarkino recipe plan ./team-page.recipe.json --input menuTitle=About
```

- **Plan first.** It writes nothing and reports each step: `create`, `exists`, `conflict`,
  `blocked` (its module is off), `skipped` (`when` or `optional`) or `invalid`. An invalid file is
  refused with every problem listed.
- **Apply** refuses unless the plan is clean, so a conflict stops it before its first write. Each
  recipe it requires and nobody applied yet is applied first. A required recipe is read from
  `<id>.recipe.json` beside the file, and otherwise from the ones the modules ship.
- **A failed apply resumes.** The failed step's own rows are taken back, and running the same
  command again continues from that step. The same recipe with other inputs is refused: remove it
  first.
- **Remove** takes rows back newest first, and only while each is exactly as the recipe left it.
  A row someone edited stays, and is the operator's from then on. A setting gets its old value
  back, and a feature its flag as it was stored: no row where there was none, so it follows its
  default again, and whether or not its module is running at the time. Removing a recipe another applied recipe requires is refused.
- **One run at a time**, instance-wide. A generated password (a demo account's) is printed once.

Every application is recorded (`recipe_applications`, `recipe_records`), audited
(`recipe.applied`, `recipe.failed`, `recipe.removed`), and its history rows carry the
application's id.

A domain event a step stated, such as an entry published, stays stated when the recipe is removed:
the fact happened, and a module that reacted to it is not asked to undo it.

**A division pack** (`divisionPack`, and the recipes `divisions-ir` and
`divisions-ir-tehran-neighbourhoods`) is installed in the recipe's own process, as
`quarkino division-pack install` installs it, with the API's refusals; its row in the ledger is the
pack's install. A pack already installed by somebody else is a conflict, which the first-party
recipes skip (`onConflict: skip`), so removing them leaves it installed. A pack that requires
another needs that one installed by an earlier step or a required recipe; the planner reads every
step before any applies, so the refusal comes when the step runs, and the steps before it stay
applied. Removing the recipe uninstalls what it installed: a place still named by an address, a
zone or a promotion is retired rather than deleted, and a pack another installed pack requires is
kept, `in use`.

## What never happens on upgrade

`quarkino upgrade` applies the migrations, syncs the reference data and mints secrets a new release
added. It never:

- runs a recipe, or writes demo data;
- creates, edits or re-roles an account, or resets a password;
- changes a `default` field an operator edited, or recreates a row an operator deleted;
- deletes a row, reference or otherwise. The one exception is its own bookkeeping: the record of
  a job scheduler that no module in the build declares any more goes with the scheduler (#1283,
  [`upgrade.md`](upgrade.md#the-scheduled-jobs-of-a-module-that-is-gone));
- replaces a secret that exists;
- moves the site's name, default locale or base currency back to the platform's: the sync reads
  them from the bootstrap record;
- syncs after a migration failed, or runs while another upgrade does.

What it does change: every `converge` field goes back to the code's value, and every untouched
`default` moves to the newer default. The job schedulers of a module the build no longer
contains, or under a key a release renamed, are removed from Redis. The report counts `customised` rows, so an operator sees
which of their edits held back a newer default.

An instance installed before the bootstrap record existed is adopted by its first upgrade, once:
the record is written from its site title, default locale, default currency and oldest active
`super_admin`.

## Test data

- A value a test asserts on lives in a fixture that states it: `shippingFixture()`,
  `taxFixture()`, `catalogFixture()`, `sampleCatalogFixture()`, `caseFixture()`,
  `relationsFixture()`. A test reads the fixture's names and ids, never a recipe's copy.
- A test that needs reference data syncs it, as above.
- A recipe's own tests are the only tests that apply it, and each checks its whole output and that
  a second apply changes nothing.

## `quarkino doctor`

Preflight asks whether an install or an upgrade may begin. `doctor` asks whether what is running is
whole. It reads and never writes, and prints one line per check: `✓` fine, `⚠` to look at, `✖` wrong
now, `–` skipped because a check it needs failed. It exits 1 only for `✖`, so a deploy can run it
after an upgrade and stop on what is wrong without stopping on a warning.

| Check              | Wrong now (`✖`)                                                               | To look at (`⚠`)                                                                                                                                                                                |
| ------------------ | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `environment`      | a variable the API would refuse to start with                                 |                                                                                                                                                                                                 |
| `secrets`          | one of the instance's own secrets is not set                                  |                                                                                                                                                                                                 |
| `modules`          | `QUARKINO_MODULES` names a module that is not there                           |                                                                                                                                                                                                 |
| `postgres`         | it does not answer, or is older than 17                                       |                                                                                                                                                                                                 |
| `schema`           | not installed; a migration half-applied; migrations of this build not applied | the database is newer than this build (rollback mode)                                                                                                                                           |
| `redis`            | it does not answer, or is older than 7                                        |                                                                                                                                                                                                 |
| `worker`           |                                                                               | a queue whose oldest job has waited ten minutes: nothing is taking them                                                                                                                         |
| `failed jobs`      |                                                                               | failed jobs, by queue (`quarkino events dead` for the event deliveries)                                                                                                                         |
| `schedulers`       |                                                                               | a scheduler still installed that no enabled module declares                                                                                                                                     |
| `media files`      |                                                                               | media records whose files storage does not hold, the first few named, or a store that does not answer. The newest 200 records are looked up, and every placeholder an install before #192 wrote |
| `real-time stream` |                                                                               | the probe at `PUBLIC_APP_URL` did not answer, or its first event took over two seconds: a proxy that buffers ([`realtime.md`](realtime.md#is-it-working-quarkino-doctor))                       |

No message carries a password: a server is named by host, port and database.
