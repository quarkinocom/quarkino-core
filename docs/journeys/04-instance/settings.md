# Settings

Several hundred named values that decide how the instance behaves: the shop's title, how long a
session lives, which languages exist, whether machine translations need a review. One screen, one row
per value, each with a type, a group and a meaning. An organisation inside the instance may keep its
own value for some of them.

## Who, and what must be true first

- **Operator**: `settings.list`, `.view`, `.create`, `.edit`, `.destroy` (all inside
  `settings:manage`).
- Two groups have a second lock: `instance` needs `instance:manage`, `locales` needs `locales:manage`
  (the developer tier). To anybody else their rows do not exist in lists.
- **Where the operator acts** decides what a save means: at the instance it changes the value for
  all; inside an organisation it writes that organisation's override, where the key may have one
  [src/services/settings/setting-overrides.ts].
- No feature switch. Values of other features stay visible when the feature is off.

## The map

```mermaid
flowchart TD
  L["GET /admin/settings/"] --> ONE["GET /admin/settings/{key}"]
  ONE --> W{"acting where"}
  W -->|"the instance"| PATCH["PATCH: value, label, group, type, config, isPublic, sortOrder"]
  W -->|"an organisation"| OV{"may this key be overridden"}
  OV -->|"yes"| OVW["PATCH value only: the override"]
  OV -->|"no"| REF["403 settings.this_setting_belongs_to_the_instance"]
  OVW --> CLR["DELETE .../override: back to the instance's"]
  PATCH --> EFF["Caches cleared, composed pages rebuilt, public answers within 1 to 5 minutes"]
  W -->|"the instance"| NEW["POST: define a setting"]
  W -->|"the instance"| DEL["DELETE: the shipped default applies, or a new secret is made"]
```

**What else it tells.** A write of a setting `GET /settings/public` serves, at the instance or as an
organisation's override (written or removed), states `kernel.setting.changed` with the key, its
group and, for an override, the organisation, in the same transaction. Never the value, and never
for a secret or a private key: a receiver reads the value back from the public read
([webhooks](../../webhooks.md#the-events-a-storefront-rebuilds-on)).

## Journeys

### J1. An operator looks for the setting that does X

**Where they are.** Settings, with groups on the left and a search box.

1. → `GET /admin/settings/?group=general&page=1` → the headings of the groups they may open (`groups`,
   in their language), then rows in order: key, group, label in their
   language, type, value, options, whether it is public, whether an organisation may override it,
   whether theirs does, and the instance's value beside it. The security engine's settings, the operations
   settings and the provisioned secrets are labelled in their language too, as every other setting (#221).
2. They type "session" → `?q=session`. They open one → `GET /admin/settings/{key}`.
3. They read the value **with** its type: a number, a yes/no, a choice with labels, an image id. A
   secret is `isSecret: true` with no value: `isSet` says whether there is one, `clearable` whether it may be emptied (#349).

**Result.** They know what is set, and whose value it is.

**If, and else.**

| What is different                  | Answer                                                                                                          | What they see                                                                               | What next                                                                                                                            |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| No right to the group              | Rows absent; the one is 404 `settings.setting_not_found`                                                        | Nothing                                                                                     | Ask the developer. The **write** to it answers 403: the asymmetry says it exists                                                     |
| Nothing found                      | 200, empty                                                                                                      | "No setting"                                                                                | Clear the search                                                                                                                     |
| A key that was never given a value | A declared key is a row with its default (about seventy were added, F-217); a key no spec declares is not a row | A key the code reads and nobody declared is missing                                         | Define it (J5) or restore it by the installation's seed                                                                              |
| Persian panel                      | Labels, option labels and group headings in Persian, values as stored                                           | The code's words for its own settings (#20 D14); an operator's own setting stays as written | Translate an operator's own labels in [translating records](translating-records.md); the instance's translation wins over the code's |
| A secret                           | 200, `isSecret: true`, no `value` and no `instanceValue`                                                        | "Set" or "not set" (`isSet`)                                                                | Type a new one; leave `value` out of a change to keep it. Fixed (#349): it was the stored envelope                                   |
| Session ended                      | 401                                                                                                             | Sign-in                                                                                     | —                                                                                                                                    |

**What else changes.** Nothing. Reading is not audited.

**Order and time.** From the database: always current.

**Can it be taken back.** Not applicable.

### J2. An operator changes the shop's title and logo

**Where they are.** The "general" group at the instance, two fields changed.

1. Save → one `PATCH /admin/settings/{key}` per changed field; there is no save of many.
   `site_title` first → 200 with the row; then `logo` with an image's id → 200.
2. The panel marks each field saved as its answer arrives. Each answer carries `version` (of the
   override where there is one), which the next save of that field may send back.
3. A visitor sees the new title within a minute ([site bootstrap](site-bootstrap.md)).

**Result.** Two rows, two history entries, two audit rows (with the key and never the value).

**If, and else.**

| What is different                                    | Answer                                                                                                          | What they see            | What next                                        |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------ | ------------------------------------------------ |
| The second of two fails                              | 200, then a refusal                                                                                             | Half a form saved        | Keep the failed field open; say which were saved |
| Wrong type                                           | 422 `validation.failed`, `fields.value`                                                                         | Message on the field     | Correct it                                       |
| The image is gone, or another organisation's         | 422 `settings.image_asset_not_found`                                                                            | —                        | Choose another                                   |
| Number out of its range (codes, sessions, passwords) | 422 `settings.value_out_of_bounds` with the problem                                                             | Which bound              | Correct it                                       |
| Publishing a secret                                  | 422 `settings.this_setting_holds_a_secret`                                                                      | —                        | Not possible, by design                          |
| Publishing a key that may not be public              | 422 `settings.this_setting_is_not_on_the_public`                                                                | —                        | A code change: the list is in the source         |
| Emptying a secret the instance made for itself       | 422 `settings.a_value_is_required`                                                                              | —                        | Delete it to have a new one made (J6)            |
| The group is gated                                   | 403 `settings.you_do_not_have_permission_to`                                                                    | —                        | —                                                |
| Somebody else saved it meanwhile, `version` sent     | 409 `common.changed_since_read`                                                                                 | Their save is refused    | Read it again and redo the change (#95)          |
| The same, without `version`                          | 200                                                                                                             | Theirs is gone, silently | The last save wins; history has both             |
| The row was deleted meanwhile                        | 404 `settings.setting_not_found`                                                                                | —                        | Define it again                                  |
| Pressed twice                                        | 200, 200                                                                                                        | —                        | Two history entries, same value                  |
| Network lost after sending                           | none                                                                                                            | Unknown                  | Read the one again                               |
| Step-up needed                                       | 403 `STEP_UP_REQUIRED`                                                                                          | Confirm                  | Once per window, not per field                   |
| Another `group` than the row's                       | 422 naming `group`: `settings.key_belongs_to_its_group` for a declared key, else `settings.group_cannot_change` | Nothing saved            | A group is not moved by an edit (F-330)          |
| A new `type` or `config` without `value`             | 422 naming `value` when the stored value does not fit them; a new type is held to the allowed types             | Nothing saved            | Send a value that fits (F-331)                   |
| Not signed in from the panel's address               | 403 `auth.origin_not_allowed`                                                                                   | —                        | Deployment                                       |

**What else changes.** The change history of the row, written with it. The audit entry. Caches by
group: languages (`locales`), sale rules (`commerce`), app versions (`clients`). Every composed page
filed under that key, and for the site's address the stored sitemap, rebuilt by a queue job
[src/services/settings/settings.service.ts]. The site: 60 s for its configuration, 300 s for its
settings, and what its own pages keep.

**Order and time.** The row first, then the caches. Other API processes keep some values up to 30 or
60 s: for half a minute two processes answer differently.

**Can it be taken back.** Yes: the change history (03-governance) can restore a setting to an earlier
state, the only record in the system that can [src/services/history/restore.service.ts]; or type the
old value again. A value changed inside an organisation has no history (checked: overrides are not
captured). A restore updates a row that exists; it does not bring back a deleted one.

### J3. A developer raises the oldest version of the app that is served

**Where they are.** Group `clients`, a text with one line per app.

1. They write a line per app: id, minimum, recommended version, the store's address, with `-` for "none" and `#` for a comment →
   `PATCH /admin/settings/client_versions` → 200.
2. From that moment the process that saved refuses older apps with 426 `client.upgrade_required`; the
   others within 30 s.

**Result.** Old apps are told to update.

**If, and else.**

| What is different                | Answer                                               | What they see          | What next                      |
| -------------------------------- | ---------------------------------------------------- | ---------------------- | ------------------------------ |
| A line that cannot be read       | 422 `clients.invalid_versions` with the line and why | The line is marked     | Correct it                     |
| A minimum above the last release | 200                                                  | Every phone is refused | Lower it at once: 30 s at most |
| Empty                            | 200                                                  | Nobody is refused      | —                              |
| An organisation's operator       | 403 `settings.this_setting_belongs_to_the_instance`  | —                      | —                              |

**What else changes.** People in the middle of something get 426 on their next call; what they had on
the server stays. **Order and time.** Above. **Can it be taken back.** Yes, the same way.

### J4. A developer adds a language to the instance

**Where they are.** Group `locales`, seen only with `locales:manage`. The
[languages screen](languages.md) writes both settings at once and is the way the panel does it; this
journey is the same change one setting at a time.

1. They check that the code is known to this build: English, Persian, those a module brings, and those
   in the folder of language files the deployment names. The boot log lists messages a language lacks.
2. `PATCH /admin/settings/i18n_active_locales` with a JSON list in text, `["en","fa"]` → 200.
3. `PATCH /admin/settings/i18n_default_locale` with one of them → 200.
4. The panel shows a second tab on every translatable field; entries can have a version in it
   (06-editorial); coverage starts near zero ([translating records](translating-records.md), J2).

**Result.** The site may be asked for that language, and answers in it where words exist.

**If, and else.**

| What is different                      | Answer                                           | What they see                                | What next                                                             |
| -------------------------------------- | ------------------------------------------------ | -------------------------------------------- | --------------------------------------------------------------------- |
| `en,fa` instead of a JSON list         | 422 `settings.locales_not_a_list`                | Nothing saved                                | Write a JSON list (Fixed, F-332)                                      |
| An empty list                          | 422 `settings.locales_empty`                     | Nothing saved                                | Keep one language                                                     |
| A code this build does not know        | 422 `settings.locales_unknown`, naming the codes | Nothing saved                                | Add its files and restart first                                       |
| The list leaves out the default        | 422 `settings.locales_missing_default`           | Nothing saved                                | Change the default first, or use the [languages screen](languages.md) |
| A default that is not in the list      | 422 `locale.default_not_enabled`                 | "Activate it first"                          | Enable it first, or use the [languages screen](languages.md)          |
| A language is taken away               | 200                                              | Its pages are no longer offered; rows remain | Put back, everything is there again                                   |
| A person whose preferred language went | —                                                | The default language                         | Their stored preference is ignored, not changed                       |
| No right                               | 404 on reading, 403 on writing                   | —                                            | —                                                                     |

**What else changes.** The language cache (60 s, shared) is cleared. E-mails not yet sent are written
in the language at the moment of sending. **Order and time.** Extend the list before the default.
**Can it be taken back.** Yes.

### J5. A developer defines a setting for a project

**Where they are.** At the instance, "New setting".

1. They fill key (lower case, digits, underscores, starting with a letter), group, label, type,
   options, whether public → `POST /admin/settings/` → 201 with the row.

**Result.** A row a project's code can read. No code of the core reads it.

**If, and else.**

| What is different                                                           | Answer                                                                                                | What next                                           |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| Inside an organisation                                                      | 403 `settings.only_the_instance_may_define_settings`                                                  | Switch to the instance                              |
| A gated group                                                               | 403 `settings.you_do_not_have_permission_to`                                                          | —                                                   |
| A key the kernel declares, in another group                                 | 422 naming `group`, `settings.key_belongs_to_its_group`; 403 first without the declared group's right | File it in its own group (F-044)                    |
| A bad key, a label over 120                                                 | 400 `REQUEST_VALIDATION`                                                                              | —                                                   |
| The key exists                                                              | 409 `settings.a_setting_with_that_key_already`                                                        | Open that one (it may be in a group you cannot see) |
| A type settings may not have                                                | 422                                                                                                   | —                                                   |
| Value against its type                                                      | 422 `validation.failed`                                                                               | —                                                   |
| `i18n_active_locales` that is not a list of known codes holding the default | 422 (the keys of J4)                                                                                  | —                                                   |
| Public, not on the list                                                     | 422 `settings.this_setting_is_not_on_the_public`                                                      | Keep it private                                     |
| Pressed twice                                                               | 201, then 409                                                                                         | It was made                                         |

**What else changes.** History, audit, caches of its group. **Order and time.** At once. **Can it be
taken back.** Delete it (J6).

### J6. An operator goes back to the default

**Where they are.** A setting somebody set years ago.

1. They delete it → `DELETE /admin/settings/{key}` → 204. From now on whatever reads it uses the value
   shipped in the code.

**Result.** The row is gone. "Reset" and "delete" are the same act: there is no other reset.

**If, and else.**

| What is different                     | Answer                                               | What they see                           | What next                                                                                      |
| ------------------------------------- | ---------------------------------------------------- | --------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Inside an organisation                | 403 `settings.only_the_instance_may_define_settings` | —                                       | Clear the override (J7)                                                                        |
| Gated                                 | 403                                                  | —                                       | —                                                                                              |
| Not there                             | 404 `settings.setting_not_found`                     | —                                       | —                                                                                              |
| A secret the instance made for itself | 204, a new one is made when next needed              | Previews and signed hooks stop matching | Tell the site's developer. `address_hash_key`: every stored block on an address stops matching |
| Organisations had overrides           | 204                                                  | Their values go quiet, not away         | Defining the key again brings them back to life (checked: no foreign key)                      |
| They want it back                     | —                                                    | It is not in the list                   | Define it again by hand with the same key, group and type (J5)                                 |

**What else changes.** History, audit, caches, pages. **Order and time.** At once, caches as in J2.
**Can it be taken back.** Only by hand.

### J7. An organisation sets its own value, and gives it up

**Where they are.** Acting inside an organisation; the row says "overridable".

1. They change it → `PATCH /admin/settings/{key}` with `value` alone → 200, `overridden: true`, the
   instance's value beside it.
2. Later, "use the instance's" → `DELETE /admin/settings/{key}/override` → 200 with the instance's
   row.

**Result.** The organisation follows the instance again, including its later changes.

**If, and else.**

| What is different                | Answer                                               | What next                                     |
| -------------------------------- | ---------------------------------------------------- | --------------------------------------------- |
| The key is the instance's        | 403 `settings.this_setting_belongs_to_the_instance`  | Show such rows read-only: the list says which |
| They send a label too            | 403 `settings.only_the_instance_may_define_settings` | Value only                                    |
| No value                         | 422 `settings.a_value_is_required`                   | —                                             |
| An image of a third organisation | 422 `settings.image_asset_not_found`                 | —                                             |
| Clearing twice                   | 404 `settings.this_organization_has_no_override`     | It is already clear                           |
| Clearing at the instance         | 403 `settings.there_is_no_override_at_the_instance`  | —                                             |
| A gated or unknown key           | 404                                                  | —                                             |

**What else changes.** Audit (`setting.override`, `setting.override_clear`), caches. No history. The
public site shows the instance's value all the same. **Order and time.** At once. **Can it be taken
back.** Setting and clearing undo each other; the previous override value is not kept.

## Seen as a product

1. **Fixed (F-330):** a key the kernel declares keeps the group it was declared in: `assertKeepsDeclaredGroup` in `src/services/settings/settings.service.ts` refuses a re-group of such a key on update, so moving `site_title` out of `general` is a 422.
2. **Fixed (F-044):** creating a setting is held to the group the key is declared in, and the capability of that group is asked too (`createSettingForAdmin` in `src/services/settings/settings.service.ts`), so `i18n_active_locales` cannot be created under `general`.
3. **Found:** changing `type` or `config` without `value` leaves the stored value unchecked, and the
   write does not repeat the check of allowed types that creation makes
   (`settings.service.ts:536-572` against `:342`).
4. **Fixed (F-332):** `i18n_active_locales` is refused unless it is a non-empty JSON list of known
   codes holding the default (`assertLocalesRule` in `src/services/settings/settings.service.ts`), and
   since D-012 the default is refused unless it is enabled (`src/services/i18n/locale-rules.ts`).
5. **Found:** the scenario documents of these addresses still say there is no list of keys that may
   be public and that a secret can be wedged; both are fixed in the code
   (`settings.service.ts:459` and `:416` against `docs/endpoints/scenarios/admin-settings/PATCH_admin_settings_key.md:25` and `:50`). Stale.
6. **Fixed (F-045):** the `setting` translatable asks the group of each row (`allows: canAccessGroup(...)` in `src/services/i18n/kernel.translatables.ts`), so labels of gated groups are not read or written with `settings:manage` alone.
7. A version travels with a save only if the panel sends it back (#95): without it two people editing one setting still lose one edit silently.
8. No save of several at once. A screen of twelve fields is twelve calls, twelve audit rows, and may
   end half done.
9. No "what would change": a setting does not say what reads it, or which pages it will rebuild.
10. Overrides have no history and their previous value is lost (checked).
11. Deleting a self-made secret is one click from breaking previews; nothing says so.

## Operations told here

| Operation                               | Journey        | Scenario document                                                                          |
| --------------------------------------- | -------------- | ------------------------------------------------------------------------------------------ |
| `GET /admin/settings/`                  | J1             | [scenario](../../endpoints/scenarios/admin-settings/GET_admin_settings.md)                 |
| `POST /admin/settings/`                 | J5             | [scenario](../../endpoints/scenarios/admin-settings/POST_admin_settings.md)                |
| `GET /admin/settings/{key}`             | J1             | [scenario](../../endpoints/scenarios/admin-settings/GET_admin_settings_key.md)             |
| `PATCH /admin/settings/{key}`           | J2, J3, J4, J7 | [scenario](../../endpoints/scenarios/admin-settings/PATCH_admin_settings_key.md)           |
| `DELETE /admin/settings/{key}`          | J6             | [scenario](../../endpoints/scenarios/admin-settings/DELETE_admin_settings_key.md)          |
| `DELETE /admin/settings/{key}/override` | J7             | [scenario](../../endpoints/scenarios/admin-settings/DELETE_admin_settings_key_override.md) |
