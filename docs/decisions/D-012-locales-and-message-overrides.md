# D-012 — Locales and messages: the catalogues, the overrides, the languages, the registry labels

- **Status:** accepted on 2026-12-23. The maintainer delegated the calls ("do what is standard and
  right"); the four recommendations were accepted as they stand, with two additions (see "The
  answers" at the end).
- **Author:** Quarkino Core maintainers
- **Date:** 2026-12-23
- **Issue:** quarkinocom/quarkino-core#20, item D14, together with backlog 1474
  (`docs/backlog/issues/1474-what-the-panel-shows-from-a-registry-is-english-only-reports.md`)

## The question

The maintainer's first shop is in Persian, and the whole panel must be able to show Persian. His
decision, in his words: do what is standard and right; adding a new language later must not be a
challenge. Four things stand in the way:

1. **An instance cannot manage its languages from the panel.** The enabled set and the default
   already exist as two settings (`i18n_active_locales`, `i18n_default_locale`) in the
   developer-gated `locales` group. They are read and cached by
   `src/services/i18n/locale-settings.ts`. Two things are missing. There is no read that lists the
   languages the instance knows, with their direction and their coverage. And there is no write
   that changes the two settings together. Each is written on its own, through the generic settings
   PATCH. The active set is checked when it is written (a list, not empty, known codes, and holding
   the stored default), but the default is held only to the known languages, so it can name one
   that is not enabled. The reader then quietly answers with the first enabled language instead.
2. **An operator cannot change a system message without a deploy.** A message is an error text, a
   validation text, a label or a notification string that comes from the catalogue. M27 (decision
   4, locked 2026-08-16) put system strings in files and deferred a runtime override as IDEA-27.10.
   `docs/locales.md` says "a directory adds; it does not override."
3. **The registries the panel reads answer in English.** These are dashboard widgets and their
   categories, reports (columns, filters), exporters and importers, settings and their groups,
   features, capabilities, audit actions and bulk actions. Only the sidebar, notification event
   groups and import definitions carry a `labelKey`.
4. **Nothing says how a change made in one process reaches the others.** `resolveMessage`
   (`src/i18n/message-catalog.ts`) is synchronous, has 94 call sites, and runs in the API and in
   the worker. Whatever an override layer is, a lookup cannot wait on Redis or the database.

What is already right, and stays:

- the negotiation chain (`?locale=`, `Accept-Language`, the principal's stored locale, the
  default), resolved once per request;
- the catalogue composition: one catalogue per unit per locale, a namespace with one owner, the
  operator's `QUARKINO_LOCALES_DIR` for languages the core does not ship, and `locales:check`;
- notification templates, which are already rows per `(eventKey, channel, audience, locale)`. They
  are edited in the panel, with their own fallback chain (`resolve-template.ts`). This ADR does not
  touch them. An override covers the catalogue strings a notification uses, such as a digest
  subject, not a template's body.

## What mature systems do **[cited]**

| System                | Base strings                                                                                    | Overrides                                                                                                                                                        | Languages                                                                                                              |
| --------------------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Django [1], [2]       | gettext catalogues per app and per language, in the repository                                  | `LOCALE_PATHS` catalogues take precedence over the apps' and Django's own. They are files, so a change is a deploy                                               | `LANGUAGES` and `LANGUAGE_CODE` in settings. `LANGUAGE_CODE` also supplies the fallback for a literal a language lacks |
| Laravel [3]           | a package's language files                                                                      | `lang/vendor/{package}/{locale}`, holding only the keys to override. The rest still load from the package. Files again                                           | application configuration                                                                                              |
| Odoo [4]              | `.po` files in each module's `i18n/`, loaded when a language is installed or the module updated | terms are stored in the database and edited there, which a module update can rewrite                                                                             | languages are installed, and activated, per database                                                                   |
| Adobe Commerce [5]    | dictionary CSV files per module, theme and language pack                                        | inline translation "overwrite[s] a dictionary" and is saved to the database, not to a file. It is per theme                                                      | locale per store view                                                                                                  |
| Shopify [6], [7], [8] | the platform's own                                                                              | `translationsRegister` stores a translation with the **digest of the original**. A translation answers `outdated` when the original changed after it was written | `shopLocaleEnable` adds a locale **unpublished**, publishing is a separate step, and one locale is the primary         |

On the format of a message:

- ICU MessageFormat 2 is "a Unicode standard for localizable dynamic message strings" and supports
  plural selection [9].
- Fluent is "a separate proposal" with its own syntax, scope and API [10].
- RFC 4647 Lookup truncates a language tag from the end (`zh-Hant-CN`, `zh-Hant`, `zh`), then
  returns a default that the application defines [11].

What they agree on, and this design takes:

- **The base strings are files, versioned with the code.** Every system above does this.
- **An override is a layer above the base.** It holds only the strings it changes, and the base
  answers for the rest. Laravel and Django do this in files. Odoo and Adobe Commerce do it in the
  database, which is what removes the deploy.
- **An override records what it overrode** (Shopify's digest), so a base string changed by an
  upgrade does not hide behind an old override.
- **Enabling a language and choosing the primary are separate, guarded acts** (Shopify), not two
  free-form settings.

Where they disagree, this design chooses as follows:

- **Database overrides of a whole catalogue** (Odoo, Adobe Commerce) **are not taken.** The base
  stays in files. An override can only change a key the base has, and an upgrade never rewrites an
  override. Odoo's module update rewriting edited terms is exactly what a shop does not expect.
- **Django falls back to the default language; this design falls back to `en`** (decision B).
- **The catalogue's message format is not changed now** (decision F).

## The decisions

### A: the base catalogues stay in the repository, and the gate says what a language lacks

- A unit's messages stay in its own tree: `src/i18n/messages/<locale>/` for the kernel,
  `src/modules/<id>/messages/<locale>/` for a module. Languages the core does not ship stay in the
  operator's `QUARKINO_LOCALES_DIR`, as today. The error-code registry stays
  `src/i18n/error-codes.ts`. Adding a language means adding files and enabling it (decision D). No
  code changes.
- `en` is the authoring baseline and is complete by construction. Every first-party locale (today
  `fa`) must have every key of every first-party unit. The parity test already enforces this
  (`catalogueParity`). The gate keeps it as a hard failure that names the unit, the locale and the
  keys.
- **The cost of decision B for a Persian shop is a gap shown in English, so `fa` is held complete
  by a test, not by care.** The parity test fails, naming the unit and the keys, when any key of
  any first-party unit has an `en` message and no `fa` one. Each new registry label of decision G
  adds its `fa` message in the same pull request, or the gate refuses it.
- An operator's directory may be incomplete. The boot logs each gap and `npm run locales:check`
  lists them, exiting non-zero, so a deploy can refuse an incomplete translation. That is as today.
- The language read of decision D answers each known language's coverage (keys present out of
  keys in `en`, by unit). The panel can then say "German, 82 %" before an operator enables it.

### B: the fallback chain

A key is resolved in this order. At each step an instance override wins over the base:

1. the requested locale;
2. its parent, by RFC 4647 truncation (`pt-br` → `pt`), when that parent is known (this was
   IDEA-27.9);
3. `en`, the baseline;
4. the caller's `fallback` (an `AppError`'s own English text);
5. the key itself.

- **An `en` override applies when another locale falls back to `en`.** An operator who corrects an
  English message corrects it wherever English is shown.
- **The pseudo-locale (`en-XA`) pseudoizes the effective `en` text**, override included, so a QA
  pass sees what a reader would see.
- **The instance default is not a step.** Django adds `LANGUAGE_CODE` as a fallback [2]. This
  design does not, for two reasons. First, `en` is the only catalogue complete by construction, so
  a default inserted before it adds a step that guarantees nothing. Second, for a Persian-default
  instance it would answer a gap in a German screen in Persian, which mixes a right-to-left script
  into a left-to-right screen. A reader of an incomplete German translation sees English, as in
  every system above that has a baseline. (Q3 asks the maintainer to confirm.)

### C: overrides live in the database, at instance scope, shaped for organisations later

**The row.** One new model, `MessageOverride` (`message_overrides`), owned by the kernel:

| Column                                                       | Meaning                                                                                             |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| `id`                                                         | uuid                                                                                                |
| `organization_id`                                            | null: the instance. Reserved for organisation scope; a CHECK constraint holds it null until then    |
| `locale`                                                     | a known locale code                                                                                 |
| `key`                                                        | a catalogue key (`domain.reason`)                                                                   |
| `message`                                                    | the replacement text                                                                                |
| `base_digest`                                                | SHA-256 of the base message this replaced, in this locale or the one it fell back to, at write time |
| `created_by_id`, `updated_by_id`, `created_at`, `updated_at` | who and when                                                                                        |

- **Uniqueness** is `UNIQUE NULLS NOT DISTINCT (organization_id, locale, key)` (PostgreSQL 15 and
  later; the core runs on 17). The instance row is unique while the column is null, and stays
  unique beside organisation rows later.
- **Organisation scope later, without a migration of meaning.** Adding it drops the CHECK and adds
  one step before each instance step of decision B: the organisation's override, then the
  instance's, then the base. An existing row keeps its meaning (null is the instance). No row is
  rewritten. The request already carries its organisation, so the lookup gains an argument, not a
  new path.

**What may be overridden.**

- Only a key the composed `en` baseline has, in a locale the instance knows. A key with no `en`
  message is refused (422 `message_override.unknown_key`), and so is a locale nobody declares. A
  locale that is known but not enabled is allowed, so a translation can be prepared before the
  language is switched on.
- **Placeholder parity, as an exact set, by `interpolate`'s own token rule** (`{name}`, `\w+`). The
  override's set of placeholders must equal the `en` base's. A missing placeholder loses data (the
  amount in "minimum is {min}"), and an extra one shows a literal `{x}` (422
  `message_override.placeholders`, naming both sets). Order may differ, because Persian word order
  is not English word order.
- Text only. The message is trimmed, not blank, and at most 1,000 characters. A message containing
  `<` or `>` is refused unless the base message contains them. Catalogue messages reach HTML in
  emails and the panel, and an override is the one way an operator can put text in front of every
  customer, so it must not be able to carry markup. The cap is 5,000 overrides per instance. That
  bounds the snapshot of decision E (around 1 MB at the cap), and an instance needing more is
  translating, which is what the directory is for.

**Audit, history and revert.**

- Every create, change and removal writes an audit row (`message_override.set`,
  `message_override.removed`) with the key, the locale, the old text and the new.
- The model is a tracked history model, and **restorable**. A message is a leaf, and restoring it
  breaks no invariant elsewhere. A restore goes through the owning service, so the key, the
  placeholders and the markup rule are checked again as they stand now.
- **Revert means deleting the override**, which brings the base back. Putting back an earlier
  override is the history restore.

**After an upgrade.**

- A key the new code no longer has, or a key of a module this process does not run, is
  **inert**: it is skipped when loaded. It is listed as `orphaned` and can be deleted.
- An override whose placeholders no longer match the new base is also skipped, so the base
  answers. A broken sentence is worse than an un-customised one. It is listed as `invalid`.
- An override whose `base_digest` no longer matches the base still applies, but is listed as
  `outdated` (Shopify's pattern [8]), so an operator can see that the original changed.
- **An operator is told without going looking.** The panel's override list answers the state of
  each row and a count of `outdated`, `orphaned` and `invalid` rows at its head, and `quarkino
doctor` has a `messages` check that warns (exit 0, as every `warn`) naming how many overrides are
  outdated, orphaned or invalid, with the first keys.
- None of these stops a boot. A process composes only its own modules, so "not in this
  composition" is normal for a worker without commerce, not an error.

### D: language management

The storage stays the two existing settings, so the settings history, the audit and the
`locale-cache` bust keep working. What is new is a surface that holds them to each other:

- **`GET /admin/i18n/locales`** lists every known language with:
  - its `code`, `name`, `nativeName` and `direction`;
  - where it comes from (`kernel`, a module, or the directory);
  - whether it is `enabled`, and whether it is the `default`;
  - its coverage (decision A);
  - its number of overrides.
- **`PUT /admin/i18n/locales`** with `{ enabled: string[], default: string }` replaces both at
  once, in one transaction, with one audit row. It refuses:
  - an unknown code;
  - an empty set;
  - a default outside the set.
    It keeps the public mirror `branding.default_locale` equal to the default, and busts the locale
    cache.
- **`en` may be disabled.** A Persian-only shop does not offer English. `en` stays the internal
  baseline of decision B whatever is enabled, so disabling it changes what a reader can ask for,
  not what a gap falls back to.
- **Disabling a language deletes nothing.**
  - Content rows in it (an entry's sisterhood member, a mapped label) stay, and are no longer
    picked by negotiation.
  - A user whose `preferredLocale` or `panelLocale` is that language falls through the negotiation
    chain to the default. Their stored value is kept, so enabling the language again restores it.
  - Its overrides stay, and become inert until the language is enabled again.
- **Changing the default changes content fallback.** A content read with no sibling in the
  requested locale falls back to the default locale's sibling (the `i18n` skill). So
  `GET /admin/i18n/locales/impact?default=fa` reports, for each translatable surface that is
  translated as rows, how many groups have no member in that language. The panel shows this before
  the operator confirms. The read is advisory; the PUT does not refuse on it.
- **Who may do it:** `locales:manage`, the developer tier, as the `i18n` skill says today (Q1).

### E: how an override reaches every API and worker process

**The constraint.** `resolveMessage` is synchronous and on every hot path: the error handler,
validation, labels, and the worker's notification rendering. `languageOfHeader` must stay free of
I/O. So the override layer is an **in-process snapshot**, a `Map<locale, Map<key, message>>`
consulted before the composed table. A lookup never awaits.

**The version stamp is the truth; a timer reads it.**

- Every override write commits, then `INCR`s one Redis key, `i18n:v1:overrides:version`.
- Each process, API and worker alike, runs a timer every 2 s that does one `GET` of that key, off
  the request path. When the value differs from the one its snapshot was built at, the process
  reloads the instance's overrides (one indexed query, at most 5,000 rows), rebuilds the snapshot
  and swaps it in. Rows that fail decision C's load rules are skipped.
- **The writing process swaps its own snapshot before it answers**, so the operator who saved an
  override sees it on their next request. Other processes see it within one timer period. **The
  staleness bound is 2 s**, plus the reload's own time.
- **The boot awaits the first load** before the API listens and before the worker takes a job. No
  process answers in a state that has never seen the overrides.
- **Redis down.** As every cache here does, the stamp degrades: the timer falls back to the
  database every 30 s and compares `(count(*), max(updated_at))` of the instance's rows. A delete
  changes the count; a create or change moves the maximum. An outage then means a 30 s bound, never
  a stale snapshot forever and never a failed request. Tests run without Redis and take this path,
  or call the loader directly.

**Why not pub/sub.** Redis pub/sub is at-most-once: a process that is reconnecting when the
message is sent never hears it, and keeps the old text until it restarts. The realtime hub has
the subscriber connection to make pub/sub cheap, but correctness cannot rest on it. A stamp that
is read on a timer heals by itself. Pub/sub may later be added as a nudge that triggers an
immediate stamp read, which shortens the 2 s, but it is never the mechanism.

**Why not a Redis read per request.** It would put an `await` and a round trip on every request,
including the 429 path that is designed to cost nothing (`languageOfHeader`, #685). The timer
costs one `GET` per process every 2 s, whatever the traffic.

**Caches that hold resolved text.** The rule stays that caches hold keys and resolve at the edge.
Where a cache does hold resolved text (a registry answer, decision G), its key carries the locale
**and** the overrides version, so a cached answer is never shared between languages or outlives an
override.

**The cost on the hot path, and the budget.** These numbers are **targets**. The override PR
measures them with the `performance-budget` harness on a built server and a perf seed, never with
vitest timings, and records them in `docs/endpoints/perf/`:

- With no overrides, a lookup tests one `size === 0` and goes to the table as today. The target is
  no change to p95 beyond the harness's run-to-run noise, on one tier-1 read (`GET /config/`) and
  on one error path (a 404 resolved through the catalogue).
- With 1,000 overrides, the target is the same: the extra step is one `Map` lookup.
- A reload of 5,000 rows must take under 50 ms, measured, and happens off the request path.

The timer is `unref`'d, so it never holds a process open. A reload error keeps the current
snapshot and logs, rate-limited.

### Override endpoints

All are under `/admin/i18n/messages` and need `messages:manage` (Q2):

- **`GET /admin/i18n/messages?locale=&unit=&q=&state=`** browses the catalogue, which is what an
  operator needs in order to find the message to change. Each row has:
  - the key and its unit;
  - the `en` base, and the base in the locale;
  - the override, if any, and the effective text;
  - the placeholders;
  - a state: `base`, `overridden`, `outdated`, `orphaned` or `invalid`.

  `state=overridden` lists only overrides. The read is paginated by cursor, and `q` searches keys
  and texts.

- **`GET /admin/i18n/messages/{locale}/{key}`** reads one row.
- **`PUT /admin/i18n/messages/{locale}/{key}`** takes `{ message }` and sets or replaces the
  override, idempotently. The rules are decision C's.
- **`DELETE /admin/i18n/messages/{locale}/{key}`** reverts to the base. It answers 404 when there
  is no override.

The history restore is the existing `/admin/history` surface, through the owning service.

### F: the message format stays `{name}`; plurals later, by ICU MessageFormat

- M27 decision 3 deferred plural and gender rules. This design keeps that deferral, and names the
  way out. `{name}` is a valid simple argument in ICU MessageFormat, so moving the catalogue to ICU
  later is a superset: every message written today stays valid. Plural and select would arrive with
  a formatter, and the placeholder-parity check of decision C extends to ICU arguments.
- Fluent [10] is not chosen. Its syntax is its own, so adopting it would rewrite every catalogue
  file of every unit and every operator's directory. That is the "new language is a challenge" the
  maintainer ruled out.

### G: registry labels (backlog 1474)

**The mechanism is the sidebar's.**

- Each entry of a registry the panel reads carries a `labelKey`, plus a `descriptionKey` where the
  entry has a description. The key is in its owner's namespace: `buildCatalogueTable` already
  refuses a namespace with two owners, so a module's report cannot borrow a kernel `report.*` key.
- The key is **explicit, not derived** from the registry and the entry's id. A derived key would
  put a module's entry in a namespace the module does not own. An explicit key can be found by
  grep.
- The response keeps `label`, now resolved in the request's language, with the literal `label` as
  the fallback, and adds `labelKey` so the panel can tell a translated label from a literal one. A
  change of meaning, not of shape, so it gets a `###` note in `docs/api-versioning.md` and no
  `breaking-change` label before 1.0.0.

**The registries,** one or two pull requests at a time:

- dashboard widgets and their categories;
- reports, with their columns and filters;
- exporters and importers, with their columns;
- settings and their groups;
- features;
- capabilities;
- audit actions;
- bulk actions.

**The test, per registry.** Every core entry has a `labelKey`. That key exists in `en`. And it
exists, without fallback, in every shipped locale (`en`, `fa`). The parity test already covers the
last for every catalogue key, so the per-registry test asserts the first two. Each guard is watched
failing once before it is trusted (AGENTS.md rule 2). A module from outside the core may omit
`labelKey`, and then its literal `label` is shown.

**Caches.** A registry answer that is cached, such as the widget catalogue, is keyed by locale and
overrides version (decision E). A test asserts that one cached answer is not served to another
language.

## The registries this model owes (AGENTS.md rule 3)

| Registry     | `MessageOverride`                                                                                                                   |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| privacy      | not personal: operational configuration. `created_by_id` and `updated_by_id` follow the audit rule for actors                       |
| tenant scope | instance-only for now (CHECK on `organization_id`); a leakage-matrix row asserts that an organisation admin cannot read or write it |
| retention    | `retained`: kept while the instance lives; a revert deletes the row                                                                 |
| audit        | the two actions of decision C                                                                                                       |
| history      | tracked, restorable through the owning service                                                                                      |
| export       | part of the instance's configuration export, beside settings                                                                        |

## The pull requests

1. **This ADR.**
2. **Language management** (decision D): the list, the guarded write and the impact read, with
   tests, journeys, panel screens and a versioning note.
3. **Overrides** (decisions C and E): the model and its registries, the snapshot, the stamp, the
   endpoints, history restore, and the measured budget.
4. **Registry labels** (decision G): one pull request per one or two registries, each with its test
   per registry and the Persian messages.

The fallback step of decision B (regional parent) lands with PR 3, because it changes the same
lookup.

## What this does not do

- Edit notification templates: they are already rows, with their own surface.
- Override at organisation scope: designed for, not built.
- Translate content: the sisterhood and mapping surfaces (`/admin/i18n/translatable`) stay as they
  are.
- Add plural rules (decision F).
- Let an override add a key: the base defines what exists.

## The answers

Accepted on 2026-12-23, each as recommended:

- **Q1.** Language management stays at the developer tier (`locales:manage`), as the `i18n` skill
  says. **Accepted.** Enabling a language changes what every visitor can be answered in,
  and changing the default changes content fallback.
- **Q2.** Who may override a message? **Recommendation:** a new capability, `messages:manage`,
  granted by default to the owner or developer tier and to super-admin. Fixing a sentence is an
  operator's job; adding a language is not. **Accepted.**
- **Q3.** The fallback after the requested locale and its parent is `en`, not the instance
  default (decision B). **Accepted.**
- **Q4.** The caps: 1,000 characters per message, 5,000 overrides per instance, and markup refused.
  **Accepted.** Each can be raised later without a change of meaning.

The two additions:

- The `fa` coverage is a test (decision A): the core ships `fa` complete for every key `en` has,
  and the language read reports each language's coverage by unit.
- An outdated, orphaned or invalid override is shown in the panel's list and by `quarkino doctor`
  (decision C, "After an upgrade").

## As built

Recorded on 2026-12-23 with the overrides (decisions C and E). The decisions stand; four details
were settled in the building:

- **The 30 s row comparison runs whatever the stamp says**, not only when Redis does not answer. A
  write whose `INCR` was lost while Redis stayed up would otherwise never reach the other processes.
  This tightens decision E; its bounds are unchanged.
- **The list pages by `page` and `pageSize`**, as every list of the API does (#531), rather than by
  the cursor sketched under "Override endpoints".
- **The history addresses an override as `<locale>:<key>`**, not by its id, so a text removed and
  written again later continues the same history.
- **The row's id is a `cuid`**, as the schema's other ids are.
- **Placeholder parity also accepts the set of the base the override replaces in its language.**
  The Persian of `reference.has_incoming` drops `{noun}`, an English plural Persian does not need;
  under the exact `en` set, a Persian override would have had to put the English word back. A
  sentence still loses nothing its reader was shown. The 5,000-row reload bench found it.
- **A reload reads five columns with one raw query and takes the row fingerprint from the rows it
  read**, so the fingerprint describes exactly the snapshot. Measured: 5,000 rows, a median of 30 ms
  (61 ms through the client's full rows).

Recorded with the registry labels (decision G), from the dashboard and the reports:

- **A cached registry answer holds no language.** Decision G asks for a cached answer keyed by locale
  and overrides version. The widget and report caches hold the English literals and the keys, and
  the words are resolved on the way out, after the cache; one cached answer then serves every
  language and an override applies at once, with no cache to empty. A test per registry reads one
  cached answer in two languages.
- **The widgets name `titleKey`**, not `labelKey`, because their field is `title`; a heading, a
  report, a column and a series name `labelKey`. The key follows the field it translates.
- **Columns share one vocabulary per unit** (`commerce_report.field.net_revenue`): the same English
  header is one message, so it has one Persian word in every report.
- **A file keeps the literal.** The export and import catalogues answer in the reader's language,
  but a column's label is also the header an export writes, the header an import template writes and
  the header an upload is matched on. A file exported in Persian would then be refused by an import
  run in English, so a file's headers stay the English literal and the column's `key` joins the
  panel's word to the file's. The same holds for a report's CSV. An importer's columns inherit their
  exporter's keys, so one column has one word on both screens.
- **A stored label is the code's while it is the literal.** A setting's label is a column the sync
  converges to its spec, so it is answered in the reader's language while the row still carries the
  spec's literal. The instance's own translation wins, and an operator's own setting or rewritten
  label is answered as written. The keys are derived from the spec (`<owner>_setting.<key>.label`)
  because several labels are computed; the test runs over every spec. A label sent back as read is
  not written.

## Sources

1. Django, Translation, "How Django discovers translations":
   <https://docs.djangoproject.com/en/5.2/topics/i18n/translation/>
2. Django, settings, `LANGUAGE_CODE`: <https://docs.djangoproject.com/en/5.2/ref/settings/#language-code>
3. Laravel, Localization, "Overriding package language files":
   <https://laravel.com/docs/11.x/localization>
4. Odoo, Translating modules: <https://www.odoo.com/documentation/17.0/developer/howtos/translations.html>
5. Adobe Commerce, Translations: <https://developer.adobe.com/commerce/frontend-core/guide/translations/>
6. Shopify Admin GraphQL, `shopLocaleEnable`:
   <https://shopify.dev/docs/api/admin-graphql/latest/mutations/shopLocaleEnable>
7. Shopify Admin GraphQL, `ShopLocale`: <https://shopify.dev/docs/api/admin-graphql/latest/objects/ShopLocale>
8. Shopify Admin GraphQL, `Translation` (`digest`, `outdated`):
   <https://shopify.dev/docs/api/admin-graphql/latest/objects/Translation>
9. Unicode, MessageFormat 2: <https://messageformat.unicode.org/>
10. Project Fluent, Fluent and ICU MessageFormat:
    <https://github.com/projectfluent/fluent/wiki/Fluent-and-ICU-MessageFormat>
11. RFC 4647, section 3.4, Lookup: <https://www.rfc-editor.org/rfc/rfc4647#section-3.4>

All read on 2026-12-23.
