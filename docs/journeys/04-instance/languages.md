# Languages

Which languages the instance answers in, and which one it answers in when nobody asked for one. A
developer opens the languages screen to see what this build can speak and how completely, switches a
language on or off, and chooses the default. A shop in Persian is one where `fa` is the default, and
may be one where English is not offered at all. Decided in [D-012](../../decisions/D-012-locales-and-message-overrides.md), decision D.

## Who, and what must be true first

- **Developer (install level)**: `locales:manage`. A super-admin does not hold it, and the screen is
  not in their menu (`system.languages`). The caller must speak for the instance: an operator acting
  inside one organisation is refused with 403 `locale.instance_only`, whatever their role there
  grants [src/controllers/i18n/admin-locales.controller.ts].
- **A language is known before it can be enabled**: English and Persian come with the kernel; a
  module may bring one; the deployment's folder of language files (`QUARKINO_LOCALES_DIR`) brings the
  rest, read once at start ([adding a language](../../locales.md)).
- **The storage** is the two settings of the `locales` group, `i18n_active_locales` and
  `i18n_default_locale`. [Settings](settings.md) J4 tells writing them one by one; this screen writes
  them together.
- No feature switch.

## The map

```mermaid
flowchart TD
  L["GET /admin/i18n/locales"] --> SEE["Every known language: source, direction, enabled, default, catalogue coverage"]
  SEE --> PICK{"change what"}
  PICK -->|"switch languages on or off"| PUT["PUT /admin/i18n/locales {enabled, default}"]
  PICK -->|"a new default"| IMP["GET /admin/i18n/locales/impact?default=xx"]
  IMP --> CONF{"confirm"}
  CONF -->|"yes"| PUT
  CONF -->|"no"| SEE
  PUT -->|"default not enabled"| R1["422 locale.default_not_enabled"]
  PUT -->|"unknown code"| R2["422 settings.locales_unknown"]
  PUT -->|"200"| DONE["Both settings and the brand default stored; the language cache cleared"]
  DONE --> NEG["Every next request negotiates against the new set"]
```

## Journeys

### J1. A developer sees which languages the instance can speak

**Where they are.** System → Languages.

1. The screen opens → `GET /admin/i18n/locales` → 200 with `enabled`, `default`, `fallback` (`en`)
   and one row per known language: `code`, `name`, `nativeName`, `direction`, `source` (`kernel`, a
   module's id, or `directory`), `enabled`, `default`, and `catalogueCoverage`.
2. The screen shows each language by its own name, right to left where `direction` is `rtl`, and its
   coverage as a share: of the system's messages (`keys`, the `en` baseline over every unit
   composed), how many it has (`translated`). The units are listed under it, so a module the
   directory has not translated is visible as such.

**Result.** Nothing changes.

**If, and else.**

| What is different                          | Answer                     | What they see                   | What next                                                         |
| ------------------------------------------ | -------------------------- | ------------------------------- | ----------------------------------------------------------------- |
| Nothing was ever stored                    | 200, `en` + `fa`, `en`     | The seeded pair                 | —                                                                 |
| A language from the directory, partly done | 200, `translated < keys`   | "German, 82 %"                  | Its gaps answer in English; `npm run locales:check` lists them    |
| A super-admin                              | 403 `FORBIDDEN`            | The screen is not in their menu | Ask the developer                                                 |
| Acting inside an organisation              | 403 `locale.instance_only` | —                               | Switch to the instance                                            |
| A language the build does not know         | —                          | Not listed                      | Add its files and restart ([adding a language](../../locales.md)) |

**What else changes.** Nothing. **Order and time.** The list is read live; coverage is what this
process composed at start. **Can it be taken back.** Not applicable.

### J2. A developer makes the shop Persian-only

**Where they are.** The languages screen; `en` and `fa` are on, `en` is the default.

1. They switch English off and mark Persian as the default, and save →
   `PUT /admin/i18n/locales` `{ "enabled": ["fa"], "default": "fa" }` → 200 with the same object as
   the list, now `enabled: ["fa"]`, `default: "fa"`.
2. The screen redraws from the answer.

**Result.** Both settings hold the new values, written in one transaction with a history record for
each; the brand's default language (`default_locale`, which the site reads from `GET /config/`) is
set to `fa` at the instance's level. The next request without a language is answered in Persian, and
`?locale=en` is no longer honoured: it falls back to the default.

**If, and else.**

| What is different                    | Answer                                      | What they see                                    | What next                                    |
| ------------------------------------ | ------------------------------------------- | ------------------------------------------------ | -------------------------------------------- |
| The default is not among the enabled | 422 `locale.default_not_enabled`, `default` | "The default language must be one of the active" | Enable it, or pick another default           |
| A code this build does not know      | 422 `settings.locales_unknown`, `enabled`   | The codes named                                  | Add its files and restart                    |
| Nothing enabled, or no default sent  | 400 `REQUEST_VALIDATION`                    | The field named                                  | —                                            |
| A code sent twice                    | 200, stored once, order kept                | —                                                | —                                            |
| The same values as stored            | 200, nothing written                        | —                                                | —                                            |
| No right, or inside an organisation  | 403                                         | —                                                | As J1                                        |
| Lost network after the save          | —                                           | Unknown                                          | Read the list again; the write is idempotent |

**What else changes.**

- One audit row `setting.update` per setting that changed, with `via: "locales"`; a history record
  per changed setting, restorable from the record kit like any setting.
- The language cache (shared, 60 s) is cleared, so every API process answers in the new set on its
  next request.
- **Nothing is deleted.** Entries in English stay and are no longer picked by negotiation. A person
  whose stored language was English is answered in the default; their stored value is kept. English
  stays the language every missing message falls back to (`fallback`), enabled or not.
- An organisation's own brand default, where it has one, is left as it is.

**Order and time.** Last write wins between two developers; the second sees the first's values in
its answer only if it read them. E-mails not yet sent are written in the language at the moment of
sending. **Can it be taken back.** Yes: enable English again and everything that was in it is
offered again.

### J3. A developer checks what a new default would leave behind

**Where they are.** The languages screen, about to make Persian the default of a shop that wrote in
English.

1. Before asking for confirmation, the screen calls → `GET /admin/i18n/locales/impact?default=fa` →
   200 with `isDefault`, `enabled`, and one row per type translated as whole rows (today `entry`):
   `groups` (live translation groups across the instance) and `withoutLocale` (those with no live
   record in Persian).
2. The screen says: "312 of 480 entries have no Persian version. Readers asking for a language they
   lack will get nothing instead of the English version." The developer confirms → J2.

**Result.** Nothing changes; the read is advisory.

**If, and else.**

| What is different                 | Answer                         | What they see      | What next |
| --------------------------------- | ------------------------------ | ------------------ | --------- |
| It is the default already         | 200, `isDefault: true`         | Nothing to confirm | —         |
| An instance with no entries       | 200, `groups: 0`               | —                  | —         |
| A type whose owner does not count | 200, `groups: null`            | "Not counted"      | —         |
| A code this build does not know   | 422 `settings.locales_unknown` | —                  | —         |
| No `default`                      | 400 `REQUEST_VALIDATION`       | —                  | —         |

**What else changes.** Nothing. **Order and time.** A count of the moment; an entry written between
the read and the save is not in it. **Can it be taken back.** Not applicable.

## Seen as a product

1. **Fixed (D-012 D):** the default could be set, through the settings PATCH, to a language that is
   not enabled: the select offered every known language, and the reader then answered with the first
   enabled one. Both doors now refuse it with `locale.default_not_enabled`
   (`src/services/i18n/locale-rules.ts`, asked by `settings.service.ts` and `locale-admin.service.ts`).
2. **Fixed (D-012 D):** going from English to Persian-only took two PATCHes in one order only, and
   could end half done. One write now takes the pair.
3. The brand default (`default_locale`) is moved with the default at the instance's level only. A
   brand setting of an organisation, or a PATCH of `default_locale` itself, can still differ from the
   instance's default ([site bootstrap](site-bootstrap.md), item 6).
4. Coverage counts the system's messages, not content. Content coverage is per type, under
   [translating records](translating-records.md).
5. Overriding a system message (the wording of an error, a label) is the [messages](messages.md)
   screen (D-012 C and E). A regional language with no message of its own answers in its parent
   before English (`pt-br` → `pt` → `en`).

## Operations told here

| Operation                        | Journey | Scenario document                                                                    |
| -------------------------------- | ------- | ------------------------------------------------------------------------------------ |
| `GET /admin/i18n/locales`        | J1      | [scenario](../../endpoints/scenarios/admin-locales/GET_admin_i18n_locales.md)        |
| `PUT /admin/i18n/locales`        | J2      | [scenario](../../endpoints/scenarios/admin-locales/PUT_admin_i18n_locales.md)        |
| `GET /admin/i18n/locales/impact` | J3      | [scenario](../../endpoints/scenarios/admin-locales/GET_admin_i18n_locales_impact.md) |
