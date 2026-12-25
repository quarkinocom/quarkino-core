# Adding a language

A language is catalogue files plus configuration. No code changes, and no build (M72 T72.6).

The core ships English, the baseline every message is written in, and Persian. Each unit (the kernel
and every module) carries its own messages in both. A language of your own lives in a directory
you keep outside the code and name with `QUARKINO_LOCALES_DIR`.

## The directory

One folder per locale, named by its code: a lower-case language subtag, then any region or variant
subtags (`de`, `pt-br`, `zh-hant`). Each folder holds the locale's metadata and one catalogue per
unit it translates:

```
locales/
  de/
    locale.json       { "name": "German", "nativeName": "Deutsch", "direction": "ltr" }
    kernel.json       { "user.not_found": "Benutzer nicht gefunden.", … }
    content.json      the content module's messages
    commerce.json     the commerce module's messages
    engagement.json   the engagement module's messages
```

- **`locale.json`** declares a language no unit brings. It holds `name` (English), `nativeName` (the
  language's own name) and `direction`, which is `ltr` or `rtl`. A folder for a language a unit
  already brings (`fa`) has no `locale.json`, and may only translate a unit that does not ship that
  language itself, such as a module from outside the core: every core unit ships `fa`.
- **`<unit>.json`** is one unit's messages in this language: an object of message key to message.
  Placeholders are written `{name}`, as in the English. A catalogue for a module this instance does
  not run is skipped, not loaded.
- The keys are the English catalogue's. Start from the unit's `en` files, under `src/i18n/messages/en/`
  for the kernel and `src/modules/<id>/messages/en/` for a module. `test/fixtures/locales/` is a
  small worked example.

## What the boot refuses, and what it only says

The API and the worker read the directory once, at start. Anything the directory holds that it
cannot load stops the boot, and the message names the file. Every problem is listed at once:

- a folder whose name is not a locale code, or a file where a folder should be;
- a `locale.json` with a direction other than `ltr` or `rtl`, a missing name, a field a locale does
  not have, or a `code` that is not its folder's;
- a `locale.json` for a language a unit already brings (`fa`);
- a catalogue for a unit the core does not have, a file that is not JSON, or a catalogue in a
  language nobody declares;
- a key in another unit's namespace. A key's namespace is the part before its first dot, and it
  has one owner. `user.not_found` belongs in `kernel.json`, never in `commerce.json`;
- a key whose message is blank or not a string.

**A message a catalogue leaves out is not an error.** It answers in English, never as its key, and
the boot logs a warning naming each unit and locale with gaps. To see every gap, run:

```bash
npm run locales:check -- /etc/quarkino/locales
```

It composes the directory with the modules `QUARKINO_MODULES` selects, exactly as the boot does,
and lists each message not translated, and each key the English does not have (a typo translates
nothing), by unit, locale and key. It exits non-zero while there is any, so a deploy can refuse an
incomplete translation.

## Turning it on

1. Set `QUARKINO_LOCALES_DIR` to the directory, for the API **and** the worker. The worker renders
   notifications, and both must carry the same value.
2. Restart both. A changed directory also needs a restart.
3. Enable the language on the panel's languages screen (`PUT /admin/i18n/locales`, developer tier),
   which also shows how much of the system's messages it translates (`GET /admin/i18n/locales`).
   Once it is enabled, `?locale=de` and `Accept-Language: de` are answered in it.
4. To make it the default, choose it on the same screen, which first says how many entries have no
   version in it (`GET /admin/i18n/locales/impact`). The default must be one of the enabled
   languages. The language selects of the settings screen (`i18n_default_locale`,
   `default_locale`) list a new language only after the reference sync (`npm run data:sync`;
   `quarkino upgrade`).

## A regional language, and the operator's own sentences

- **A regional language falls back to its parent first.** A message `pt-br` lacks is answered from
  `pt` when the build knows `pt`, and only then from English (RFC 4647 lookup, D-012 B). A directory
  can therefore ship `pt` complete and `pt-br` with only the words that differ.
- **An operator rewords one sentence on the panel's messages screen**
  (`PUT /admin/i18n/messages/{locale}/{key}`, `messages:manage`; [the journey](journeys/04-instance/messages.md)).
  The override is a row, not a file: it survives a deploy, wins over the base in its language, and
  reaches every API and worker process within two seconds. It must keep the English base's
  placeholders (or those of the base it replaces in its language) and carries no markup; an instance holds at most 5,000. After an upgrade,
  `quarkino doctor` names any override whose base changed (`outdated`), whose key is gone
  (`orphaned`), or whose placeholders no longer match (`invalid`, and the base answers).

## Limits

- **A directory adds; it does not override.** Replacing one of the core's English or Persian
  messages is refused as a second catalogue for that unit and locale. An operator's override, above,
  is how one sentence is reworded.
- The install's `site.defaultLocale` input, and a recipe's `locale` input, know the core's
  languages only for now. The `quarkino` CLI (M74) composes the directory before it validates them.

## What the install writes in the instance's language

The install names a few rows the code seeds: the system roles (their names and descriptions) and the
default customer group. Their words are messages (`role.seed.*`, `customer_group.seed.*`), written in
the instance's default language, and in English for a language that has no words for them (#221).

- An instance installed in Persian is seeded in Persian.
- A row an operator has edited is theirs: no sync rewrites it.
- A row nobody has edited follows the default language. Change `i18n_default_locale` later, and the
  next sync (`quarkino upgrade`, or the boot's) writes those rows in the new language. The sync tells
  an untouched row by the hash of what it last wrote, as for every `default` field.

A recipe writes its own words once, when it is applied, in the default language of that moment
(#305): a shop installed in Persian opens with a Persian shipping method, zones, tax preset and menus,
and its shipping method's title is also written in every other enabled language. A later change of
default language does not rewrite them: they are the shop's rows from then on, not reference data.
How a recipe gives words per language is in
[the data lifecycle](data-lifecycle.md#a-recipes-words-in-several-languages).
`install --site-name` is passed on to a recipe that declares a `siteName` input, unless `--input`
gives it one.

The words Persian uses for each thing are in [the Persian glossary](persian-glossary.md).
