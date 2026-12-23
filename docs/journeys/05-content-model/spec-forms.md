# Spec forms

A spec form is the template of a specification sheet: the questions asked about a watch, a camera, a
study programme, in sections. Entries answer it, the public page shows the answers as a table, and two
products can be compared by it. A sheet reaches an entry through one of its terms, or else through its
content type. This file tells the sheet as a whole; its sections and questions are in
[spec-groups-and-keys.md](spec-groups-and-keys.md).

## Who, and what must be true first

- **Operator** with `specs.list`, `.view`, `.create`, `.edit`, `.destroy` (`specs:manage`). Every write
  also asks the operator to speak for the instance, since a sheet belongs to every organisation:
  otherwise 403 `spec.forms_are_the_instances` (F-041).
- **Author** fills it per entry (06-editorial). **Visitor** reads it on the entry's page.
- The content module must be on. Nothing must exist beforehand.
- Which sheet applies to an entry: the first of its terms, by position, then age, whose sheet is
  active; else the type's `config.specFormKey` if active; else none
  [src/services/spec/spec-read.service.ts].

## The map

```mermaid
flowchart TD
  new["Create the form"] --> build["Add groups and keys"]
  build --> at{"attach it"}
  at -->|"term.specFormId"| term["by category"]
  at -->|"type config.specFormKey"| type["by type"]
  term --> r{"resolves for an entry?"}
  type --> r
  r -->|"first active term's form"| fill["author fills, visitor reads"]
  r -->|"else the type's form"| fill
  r -->|"none active"| none["no sheet; a save answers<br/>400 no_spec_form_applies_to_this"]
  build -->|"isActive false"| ret["retired: still attached,<br/>resolves for nobody"]
  ret -->|"isActive true"| build
  build -->|"DELETE"| gone["groups, keys and every answer gone;<br/>terms and types detached"]
```

## Journeys

### J1. Make a sheet and put it to use

**Where they are.** The spec forms screen.

1. It opens → `GET /admin/spec-forms/` with `page`, `pageSize`, `sort` (`createdAt`, `key`), `q` over
   key and name → rows without their tree; retired ones included.
2. "New": key and name → `POST /admin/spec-forms/` → **201**, active, empty.
3. They open it → `GET /admin/spec-forms/{id}` → the form with groups and keys, inactive ones
   included; empty now. They build it.
4. They attach it: to a category by the term's `specFormId` ([terms.md](terms.md)), or to a type by
   `config.specFormKey` ([content-types.md](content-types.md)).

**Result.** Authors of those entries have a specification tab; the public page has a section once it
has a key.

**If, and else.**

| What is different                                         | The answer                                             | What the person sees | What they can do next                          |
| --------------------------------------------------------- | ------------------------------------------------------ | -------------------- | ---------------------------------------------- |
| The key is taken, by a retired one too                    | 409 `spec.a_spec_form_with_that_key`                   | on the key           | another; keys are for ever                     |
| Capitals, spaces                                          | 400 on `key`                                           | on it                | lower case, digits, `-`, `_`                   |
| A type config names it before it exists, or while retired | 422 `content.spec_form_key_unknown` on the type's save | on the type's picker | create or activate it first                    |
| A term names it while retired                             | 400 `term.spec_form_unknown`                           | on the term          | the same                                       |
| Entries under two categories with two sheets              | the first term's, silently                             | one sheet            | order the terms so that the right one is first |
| No forms                                                  | 200, empty                                             | an empty screen      | offer the first                                |

**What else changes.** Audit `SpecFormCreate`.

**Order and time.** Attach last: a sheet attached while half built shows half built. `isActive: false`
at creation avoids that, but then it cannot be attached yet.

**Can it be taken back.** J4.

### J2. Rename a sheet, say it in another language

**Where they are.** The sheet's header.

1. → `PATCH /admin/spec-forms/{id}` with `name` or `description` → 200.
2. Translations tab → `PUT /admin/spec-forms/{id}/translations/{locale}` with `name`, `description` →
   200 with the **base** texts.

**Result.** The entry's own sheet read shows them at once, and the composed pages that show the sheet
are refreshed.

**If, and else.**

| What is different                                | The answer                                  | What the person sees | What they can do next            |
| ------------------------------------------------ | ------------------------------------------- | -------------------- | -------------------------------- |
| `key` in the body                                | 400, unknown field, nothing written         | on it                | not possible                     |
| An empty body on PATCH                           | 400                                         | —                    | —                                |
| A language not offered                           | 422 on `locale`                             | on the language      | enable it (04-instance)          |
| A translated description where the base has none | 200, and it is shown in that language       | —                    | —                                |
| A name over 200 characters in translation        | 422 `translation.value_too_long` on `value` | on the form          | the base name's own limit is 160 |
| A good name, a bad description                   | 422, the name saved                         | "failed", half true  | correct and repeat               |
| They look at the answer to confirm               | the base text                               | "it did not save"    | the screen keeps what was typed  |

**What else changes.** Audit `SpecFormUpdate`, with the locale for a translation. PATCH drops the
sheet's cached structure; both PATCH and the translation refresh the composed pages that depend on the
sheet (page dependency `spec_form`, F-359).

**Order and time.** Immediate, composed pages included.

**Can it be taken back.** Type it again.

### J3. Retire a sheet and bring it back

**Where they are.** The sheet's header, "active".

1. Off → `PATCH /admin/spec-forms/{id}` with `isActive: false` → 200. Entries resolve to another sheet
   or none; answers stay on the rows.
2. On → they are read again.

**Result.** Out of circulation, with nothing lost, as long as nobody saves another sheet meanwhile.

**If, and else.**

| What is different                                                           | The answer                                                 | What the person sees                         | What they can do next                     |
| --------------------------------------------------------------------------- | ---------------------------------------------------------- | -------------------------------------------- | ----------------------------------------- |
| An author saves the sheet of an entry that now resolves to **another** form | 200; this form's answers stay on that entry's rows (F-179) | nothing                                      | they are read again when the form is back |
| An author saves where none applies                                          | 400 `spec.no_spec_form_applies_to_this`                    | refused, nothing lost                        | —                                         |
| Somebody saves the settings of a type that names it                         | 422 `content.spec_form_key_unknown`                        | a refusal about something they did not touch | clear `specFormKey`, or reactivate first  |

**What else changes.** Audit `SpecFormUpdate`. The composed pages that show the sheet are refreshed.

**Order and time.** Immediate.

**Can it be taken back.** Yes, with the exception in the table.

### J4. Delete a sheet

**Where they are.** The sheet's header, Delete.

1. → `DELETE /admin/spec-forms/{id}` → **204**. Groups, keys and **every answer of every entry** go;
   the per-entry lists of switched-off groups and keys are cleaned in the same transaction; terms lose
   the sheet, and every type that named it in `config.specFormKey` has the pointer cleared.

**Result.** Entries have no sheet, or the type's, if their category named this one.

**If, and else.**

| What is different                   | The answer                                       | What the person sees  | What they can do next                     |
| ----------------------------------- | ------------------------------------------------ | --------------------- | ----------------------------------------- |
| A thousand entries have answered it | 204, no count, no question                       | nothing               | retire instead; the screen must ask twice |
| A type names it                     | 204; the type's `specFormKey` is cleared (F-360) | the type has no sheet | name another sheet on the type            |
| Second press                        | 404 `spec.spec_form_not_found`                   | not found             | done                                      |

**What else changes.** Audit `SpecFormDelete`. The cached sheet and the composed pages that show it are
refreshed, and so are the composed pages and sale-rule cache of each type whose pointer was cleared.

**Order and time.** An author saving at that instant meets 400 or a conflict at the database; which is
_unverified_.

**Can it be taken back.** No.

## Seen as a product

1. **Fixed (F-179):** answers survive what the documents call reversible. Saving an entry's sheet
   replaces only the values of the keys of the sheet that applies now; the answer of a key, a group or
   a form that was retired, or of the sheet the entry had before it moved to another category, stays on
   its row and is back when the key is. The scenario for PATCH was right.
2. **Fixed (F-358):** the entry's sheet returns only the values of the keys of the form as it stands;
   a retired key's answer stays in the table but is not handed out, so sending the sheet back is
   accepted (`src/services/spec/entry-spec.service.ts` `getEntrySpecForAdmin`). The public sheet
   leaves retired keys out too.
3. **Fixed (F-359):** every spec admin write and every translation of a form, group or key refreshes
   the cached sheet and the composed pages that show it, through the page dependency `spec_form`
   (`src/services/spec/spec-refresh.ts` `refreshSpecForm`; `spec-admin.service.ts`).
4. **Fixed (F-360):** deleting a sheet clears `config.specFormKey` on every type that named it, and
   refreshes those types' pages (`src/services/spec/spec-admin.service.ts` `deleteSpecFormForAdmin`).
5. **Fixed (F-041):** every write of this family takes the caller's reach and refuses one who does not speak for the instance (`assertSpeaksForTheInstance` in `src/services/spec/spec-admin.service.ts`).
6. **Found (F-607), partly fixed:** the list's scenario now says the public sheet serves the translated
   name [docs/endpoints/scenarios/admin-specs/GET_admin_spec-forms.md:46]. Still behind: the key
   reorder scenario's note says that, unlike it, a group's PATCH does not answer the group's real keys
   [docs/endpoints/scenarios/admin-specs/PATCH_admin_spec-forms_id_groups_groupId_keys_reorder.md:10];
   the code answers them.
7. Missing: "where is this used" (terms, types, how many entries answered), and a copy of a sheet.

## Operations told here

| Operation                                          | Journey | Scenario document                                                                                |
| -------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------ |
| `GET /admin/spec-forms/`                           | J1      | [scenario](../../endpoints/scenarios/admin-specs/GET_admin_spec-forms.md)                        |
| `POST /admin/spec-forms/`                          | J1      | [scenario](../../endpoints/scenarios/admin-specs/POST_admin_spec-forms.md)                       |
| `DELETE /admin/spec-forms/{id}`                    | J4      | [scenario](../../endpoints/scenarios/admin-specs/DELETE_admin_spec-forms_id.md)                  |
| `GET /admin/spec-forms/{id}`                       | J1      | [scenario](../../endpoints/scenarios/admin-specs/GET_admin_spec-forms_id.md)                     |
| `PATCH /admin/spec-forms/{id}`                     | J2, J3  | [scenario](../../endpoints/scenarios/admin-specs/PATCH_admin_spec-forms_id.md)                   |
| `PUT /admin/spec-forms/{id}/translations/{locale}` | J2      | [scenario](../../endpoints/scenarios/admin-specs/PUT_admin_spec-forms_id_translations_locale.md) |
