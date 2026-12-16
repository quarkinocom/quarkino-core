# Field metadata

One description for any field, wherever it lives: on a content type, a form, a person's profile, a
settings group or a specification sheet. A front end reads it and draws the form; it does not need to
know which part of the product the field came from. Five reads, one shape, nothing to write.

## Who, and what must be true first

- **A front end acting for an operator.** Each route asks for the view permission of what it
  describes: `content_types.view`, `specs.view`, `forms.view`, `settings.view`,
  `profile_fields.view`.
- The content and form routes exist only where their modules run.
- What is described must exist: a content type or a spec form, active or not, any form of the
  acting organisation (drafts included), a settings group with at least one setting.
- Nothing is cached: a type made a second ago can be described now.

## The map

```mermaid
flowchart TD
  who["Panel needs a form"] --> k{"what kind?"}
  k -->|"entry"| c["/content/{key}"]
  k -->|"submission or form"| f["/form/{key}"]
  k -->|"person"| p["/profile"]
  k -->|"settings group"| s["/setting/{key}"]
  k -->|"spec sheet"| x["/spec/{key}"]
  c --> shape["fields, groups:<br/>one shape for all"]
  f --> shape
  p --> shape
  s --> shape
  x --> shape
  shape --> r1["unreadable field: absent"]
  shape --> r2["unwritable, computed or unavailable: readOnly"]
  shape --> r3["visibleWhen: show or hide as they type"]
```

Each field carries `key`, `type`, `kind`, `label`, `help`, `control`, `required`, `unique`, `readOnly`,
`unavailable`, `visibleWhen`, `fieldSet`, `computedFrom`, `group`, `config`, `valueSchema` and
`capabilities`; the answer also carries the `groups` in use, in order.

## Journeys

### J1. An author opens "new entry" and the form draws itself

**Where they are.** The entries screen, a type chosen.

1. The panel asks → `GET /admin/field-metadata/content/{key}` with the type's key → the fields this
   person may read, in the type's order, with labels in their language (asked, then default, then
   stored), options expanded from their source, and the tabs.
2. It draws tabs from `groups`, controls from `control`, marks required ones, hides those whose
   `visibleWhen` is not met, and shows read-only ones without an input.
3. The author writes and saves (06-editorial).

**Result.** A form with no release of the panel.

**If, and else.**

| What is different                               | The answer                                                                                   | What the person sees                 | What they can do next                       |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------- |
| The type does not exist                         | 404 `content.type_not_found`; without the permission 403 comes first, so nobody learns which | not found                            | back to the list                            |
| The type is inactive                            | 200, described as usual                                                                      | a normal form                        | the panel must read the type's state itself |
| A type with no fields                           | 200, no fields, no groups                                                                    | an empty form                        | say that the model owner has to add fields  |
| A field they may not read                       | not in the list, and nothing says one is missing                                             | a shorter form                       | their saves keep the hidden value           |
| A field they may not write, or a computed one   | `readOnly: true`                                                                             | shown, not editable                  | —                                           |
| The definition changed after the form was drawn | the save is judged by the new one                                                            | an error on a field that looks right | reload the form, keeping what was typed     |
| Another language                                | labels follow; keys do not                                                                   | —                                    | —                                           |
| The help text the model owner wrote             | `help` is null on content fields                                                             | no help                              | see "Seen as a product"                     |

**What else changes.** Nothing.

**Order and time.** The only state is the model's: read it when opening the form, not when starting
the panel.

**Can it be taken back.** A read.

### J2. An operator fills a product's specification

**Where they are.** The specification tab of an entry, or the preview in the sheet's editor.

1. The panel asks → `GET /admin/field-metadata/spec/{key}` with the form's key → the active keys of
   the active groups in one flat list, with `help` from the key's config. Groups of the sheet are not
   the tabs of this shape, so a panel that wants headings reads the entry's own sheet instead.

**Result.** It can draw one key like any other field.

**If, and else.**

| What is different                | The answer                                                                                                                  | What the person sees                                                                            | What they can do next                        |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------- |
| The form is unknown              | 404 `spec.spec_form_not_found`                                                                                              | not found                                                                                       | reload the sheets                            |
| The form is inactive             | 200, described as usual: "active only" filters its groups and keys, not the form [src/repositories/spec/spec.repository.ts] | a normal sheet, which the entry's own save refuses with 400 `spec.no_spec_form_applies_to_this` | the panel should ask the entry, not the form |
| A key was retired                | absent                                                                                                                      | a shorter sheet                                                                                 | —                                            |
| A colleague added a required key | on the next read                                                                                                            | a new required field                                                                            | fill it, or the sheet cannot be saved        |

**What else changes.** Nothing.

**Order and time.** Fresh on each call, unlike the public sheet, which is cached.

**Can it be taken back.** A read.

### J3. An operator reads or builds a form, a settings page, a profile

**Where they are.** The submissions screen, a settings group, a person's page.

1. Form → `GET /admin/field-metadata/form/{key}`, the key being the form's slug in the acting
   organisation; a draft is described too, so a builder can preview.
2. Settings → `GET /admin/field-metadata/setting/{key}`, the key being the **group**; a setting a
   tenant may not override comes back `readOnly`.
3. Person → `GET /admin/field-metadata/profile` → the questions this instance asks people. What a
   person sees of their own profile is folder 02-people's.

**Result.** Three screens drawn by one renderer.

**If, and else.**

| What is different                     | The answer                                                                       | What the person sees | What they can do next               |
| ------------------------------------- | -------------------------------------------------------------------------------- | -------------------- | ----------------------------------- |
| Another organisation's form slug      | 404 `form.form_not_found`                                                        | not found            | switch organisation                 |
| An empty or unknown settings group    | 404 `settings.setting_not_found`: an empty group and a wrong name are one answer | not found            | list the groups first (04-instance) |
| No profile questions                  | 200, empty                                                                       | an empty section     | hide it                             |
| A field type this build does not know | `unavailable: true`, `readOnly: true`                                            | shown, not editable  | upgrade, or change the field        |
| No `forms.view`                       | 403 whatever the slug                                                            | refused              | ask                                 |

**What else changes.** Nothing.

**Order and time.** A setting changed a moment ago may change which fields are offered: read again on
opening.

**Can it be taken back.** A read.

## Seen as a product

1. **Found:** content fields are described without their help text. The localiser is told where the
   translation of `help` is (`help: "helpText"`) and is never given the value, unlike forms, profiles
   and specs which pass it [src/services/content/field-metadata.service.ts:67 to :95; compare
   src/services/form/field-metadata.service.ts:45 and src/services/fields/metadata.service.ts:97].

2. Nothing in the answer says that the content type or the spec form is inactive
   [field-metadata.service.ts:45, :117]. Checked; a panel draws a form that cannot be saved.
3. The flat spec answer loses the sheet's headings, which the fill screen needs.
4. The answer has no version or ETag, so a panel cannot tell whether its drawn form is stale without
   comparing the whole.
5. Works well: one shape, and an unreadable field is absent rather than marked.

## Operations told here

| Operation                                 | Journey | Scenario document                                                                                  |
| ----------------------------------------- | ------- | -------------------------------------------------------------------------------------------------- |
| `GET /admin/field-metadata/content/{key}` | J1      | [scenario](../../endpoints/scenarios/admin-field-metadata/GET_admin_field-metadata_content_key.md) |
| `GET /admin/field-metadata/form/{key}`    | J3      | [scenario](../../endpoints/scenarios/admin-field-metadata/GET_admin_field-metadata_form_key.md)    |
| `GET /admin/field-metadata/profile`       | J3      | [scenario](../../endpoints/scenarios/admin-field-metadata/GET_admin_field-metadata_profile.md)     |
| `GET /admin/field-metadata/setting/{key}` | J3      | [scenario](../../endpoints/scenarios/admin-field-metadata/GET_admin_field-metadata_setting_key.md) |
| `GET /admin/field-metadata/spec/{key}`    | J2      | [scenario](../../endpoints/scenarios/admin-field-metadata/GET_admin_field-metadata_spec_key.md)    |
