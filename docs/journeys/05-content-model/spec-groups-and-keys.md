# Spec groups and keys

A sheet is made of groups ("Case", "Movement") and, in them, keys ("Diameter", a number in mm;
"Water resistant", yes or no; "Strap", one of five). The specialist builds them, orders them, says them
in other languages, and retires or deletes them. Every act here reaches every entry that has answered
the sheet, of every type and organisation. The sheet itself is told in [spec-forms.md](spec-forms.md).

## Who, and what must be true first

- **Operator** with `specs.create` (add a group or key), `.edit` (change, order, translate),
  `.destroy` (delete). Speaking for the instance is not asked.
- The form must exist; the group must be of that form and the key of that group, or the answer is 404,
  whichever id is wrong.
- A key's types: TEXT, TEXTAREA, BOOLEAN, NUMBER, SELECT, MULTISELECT, GROUP. Type and machine key are
  for ever. A machine key is unique in the **form**, not just in its group.
- To take a GROUP key's members from a field set, the set must be active and hold only types a sheet
  accepts ([field-sets.md](field-sets.md)).

## The map

```mermaid
flowchart TD
  f["Form"] --> g["Group: no key, names may repeat"]
  g --> k["Key: type and machine key for ever"]
  g -->|"reorder: all of them"| g
  k -->|"reorder: all of the group"| k
  k -->|"label, unit, limits, options"| k
  k -->|"drop an option entries hold"| no["409 option_has_values<br/>no force"]
  k -->|"isActive false"| off["off the sheet, answers kept<br/>until the entry's next sheet save"]
  off -->|"isActive true"| k
  k -->|"DELETE"| gone["every entry's answer gone"]
  g -->|"DELETE"| gone
```

## Journeys

### J1. Lay out the sections of a sheet

**Where they are.** An open sheet.

1. "Add section" → `POST /admin/spec-forms/{id}/groups` with `name`, perhaps `description` → **201**,
   last, with no keys.
2. They rename one → `PATCH /admin/spec-forms/{id}/groups/{groupId}` → 200 with its keys.
3. They drag sections → `PATCH /admin/spec-forms/{id}/groups/reorder` with **all** group ids → 200 with
   the whole form.

**Result.** Sections in order. One without active keys is not shown to visitors.

**If, and else.**

| What is different                                     | The answer                                          | What the person sees     | What they can do next                                 |
| ----------------------------------------------------- | --------------------------------------------------- | ------------------------ | ----------------------------------------------------- |
| A double click on "Add"                               | **201 twice**: a group has no key to collide on     | two sections of one name | delete the second; the screen must disable the button |
| A group of another form in the address                | 404 `spec.spec_group_not_found`                     | not found                | reload                                                |
| The order misses one, repeats one or holds a stranger | 400 `spec.all_ids_must_be_groups_of`, nothing moves | it snaps back            | reload: a colleague added one                         |
| An empty order list, or more than 500                 | 400 on `orderedIds`                                 | —                        | —                                                     |
| An empty name                                         | 400 on `name`                                       | on it                    | —                                                     |
| Unknown form                                          | 404 `spec.spec_form_not_found`                      | not found                | —                                                     |

**What else changes.** Audit `SpecGroupCreate`, `SpecGroupUpdate`, `SpecGroupReorder`. The sheet's
cached structure is dropped.

**Order and time.** Parallel additions take turns and get distinct positions; gaps left by deletions
are not closed until a reorder.

**Can it be taken back.** Rename or order back; delete (J4).

### J2. Add the questions

**Where they are.** A section of the sheet, "add a key".

1. They enter label, machine key and type, and what the type asks: a unit for NUMBER, options for
   SELECT and MULTISELECT, limits, required, help → `POST
/admin/spec-forms/{id}/groups/{groupId}/keys` → **201**.
2. For a repeated group of small fields they choose GROUP and either write members or name a set.
3. They order the keys → `PATCH /admin/spec-forms/{id}/groups/{groupId}/keys/reorder` with all of the
   group's → 200 with the group.

**Result.** Authors see the question on their next visit; visitors see a row without a value until it
is answered.

**If, and else.**

| What is different                                         | The answer                                                                            | What the person sees     | What they can do next                                                                               |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------ | --------------------------------------------------------------------------------------------------- |
| The machine key is in **any** group of the form           | 409 `spec.a_key_with_that_machine_key`                                                | on the key               | another                                                                                             |
| SELECT without options                                    | 400 `spec.a_select_multiselect_key_requires_at`, no field path                        | a banner                 | add one                                                                                             |
| Options on a TEXT, a unit on anything but NUMBER          | 201, quietly left out                                                                 | the typed unit is gone   | the screen must hide those inputs per type                                                          |
| The same option twice                                     | 201, kept once                                                                        | one option fewer         | —                                                                                                   |
| `min` above `max`                                         | 400 `spec.config_min_must_be_config_max`                                              | a banner                 | correct it                                                                                          |
| GROUP with an empty member list                           | 400 `spec.group_requires_subfield`                                                    | a banner                 | add a member                                                                                        |
| GROUP with no member list at all                          | **201**, a group of nothing                                                           | an unanswerable question | add members before anyone answers                                                                   |
| Member keys badly formed or repeated, or nested too deep  | 400 `spec.subfield_key_invalid`, `spec.subfield_key_duplicate`, `spec.group_too_deep` | a banner                 | correct it                                                                                          |
| A member type a sheet does not take                       | 422 `field.not_on_surface`                                                            | a banner                 | choose another                                                                                      |
| A set on a key that is not GROUP                          | 400 `field_set.type_holds_no_members`                                                 | a banner                 | —                                                                                                   |
| A set **and** members                                     | 409 `field_set.both_sources`                                                          | a banner                 | one                                                                                                 |
| A retired set                                             | 422 `field_set.not_found` on `fieldSetKey`                                            | on the picker            | reactivate it                                                                                       |
| **Required**, on a sheet a thousand entries have answered | 201                                                                                   | nothing here             | each of those entries is refused on its next sheet save until somebody answers; they stay published |
| A stranger in the order list                              | 400 `spec.all_ids_must_be_keys_of`                                                    | it snaps back            | reload                                                                                              |

**What else changes.** Audit `SpecKeyCreate`, `SpecKeyReorder`. The cached structure is dropped.

**Order and time.** Two people adding the same machine key: the database decides.

**Can it be taken back.** Delete it (J4), with any answers.

### J3. Correct a question: label, unit, limits, options; switch it off

**Where they are.** A key's editor.

1. → `PATCH /admin/spec-forms/{id}/groups/{groupId}/keys/{keyId}` with `label`, `unit`, `options`,
   `config`, `isActive` → 200.
2. Add, reorder or re-word options: the whole list is sent. Removing one costs a check.
3. Switch it off: `isActive: false`. A whole section: `PATCH
/admin/spec-forms/{id}/groups/{groupId}` with the same.

**Result.** The sheet follows; answers are untouched until somebody saves.

**If, and else.**

| What is different                                    | The answer                                                                          | What the person sees      | What they can do next                                                        |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------- | ------------------------- | ---------------------------------------------------------------------------- |
| They remove an option that entries hold              | 409 `spec.option_has_values`, naming **all** such options and the total; no `force` | "12 entries use: Leather" | clear it on those entries first, with no list of them: nearly a **dead end** |
| They remove one nobody holds                         | 200                                                                                 | —                         | —                                                                            |
| All options removed                                  | 400 `spec.a_select_multiselect_key_requires_at`                                     | a banner                  | —                                                                            |
| They "re-word" an option by replacing its text       | that is a removal: the 409 above                                                    | refused                   | leave the value, put the new wording in the translation for that language    |
| `config` sent with one limit                         | the **whole** config is replaced: required, help, members are gone                  | nothing                   | the screen sends all of it                                                   |
| `config` without `subFields` on a GROUP              | 200, the members vanish; answers are kept and refused on the next save              | a question with no inputs | put them back with the same keys                                             |
| `key`, `type` or `fieldSetKey`                       | 400, unknown field                                                                  | on it                     | delete and make anew, losing answers: a **dead end**                         |
| Switched off, then an author saves the entry's sheet | the entry's answer to it is deleted                                                 | nothing                   | see "Seen as a product"                                                      |
| Switched off, and the panel sends back what it read  | 400 `spec.value_key_not_in_form`                                                    | an author cannot save     | the panel strips unknown ids                                                 |
| A key of another group                               | 404 `spec.spec_key_not_found`                                                       | not found                 | reload                                                                       |
| An entry turned this key off for itself              | stays so                                                                            | —                         | —                                                                            |

**What else changes.** Audit `SpecKeyUpdate` (which fields is not said). The cached structure.

**Order and time.** Options are counted before the write and not in it: an author choosing "Leather"
at that instant keeps a value the list no longer has; it is shown as stored, and refused on the next
save.

**Can it be taken back.** Yes, by the same call.

### J4. Delete a question or a section

**Where they are.** The same editor. The screen must tell deletion from switching off.

1. A key → `DELETE /admin/spec-forms/{id}/groups/{groupId}/keys/{keyId}` → **204**.
2. A section → `DELETE /admin/spec-forms/{id}/groups/{groupId}` → **204**: its keys too.

**Result.** The answers of every entry are gone, and the ids are removed from every entry's list of
switched-off parts in the same transaction.

**If, and else.**

| What is different              | The answer                 | What the person sees | What they can do next |
| ------------------------------ | -------------------------- | -------------------- | --------------------- |
| Answered by thousands          | 204, no count, no question | nothing              | switch it off instead |
| Second press                   | 404                        | not found            | done                  |
| The wrong group in the address | 404, the key survives      | not found            | reload                |

**What else changes.** Audit `SpecKeyDelete` or `SpecGroupDelete`. Pages keep the old table until they
turn over.

**Order and time.** An author with the sheet open saves an answer to a key that is gone: 400
`spec.value_key_not_in_form`.

**Can it be taken back.** No.

### J5. Say sections, questions and options in another language

**Where they are.** The translations tab of a section or a key.

1. A section → `PUT /admin/spec-forms/{id}/groups/{groupId}/translations/{locale}` with `name`,
   `description` → 200 with the base texts.
2. A key → `PUT /admin/spec-forms/{id}/groups/{groupId}/keys/{keyId}/translations/{locale}` with
   `label`, `unit`, and `options` as value → label → 200 with the base texts.

**Result.** Visitors in that language see the labels; the stored answer stays the value.

**If, and else.**

| What is different                          | The answer                                                                                         | What the person sees | What they can do next                 |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------- | -------------------- | ------------------------------------- |
| A label for an option that does not exist  | 400 `spec.option_label_unknown_value` naming it; **label and unit sent with it are already saved** | "failed", half true  | drop it, repeat                       |
| Only two of five options sent              | 200; the map is **replaced**: the other three fall back to their values                            | three labels lost    | send all                              |
| A unit translated on a key with no unit    | 200, and never shown                                                                               | it looks saved       | give the key a unit first             |
| A language not offered                     | 422 on `locale`                                                                                    | on the language      | enable it                             |
| Too long a label (200) or unit (64)        | 422 `translation.value_too_long` on `value`                                                        | on the form          | shorten                               |
| The section's answer shows `keys: []`      | always, whatever it holds                                                                          | an emptied section   | do not merge the answer into the tree |
| Numbers and units in a right-to-left sheet | stored as typed                                                                                    | "42 mm" may flip     | the site isolates value and unit      |

**What else changes.** Audit `SpecGroupUpdate` or `SpecKeyUpdate` with the locale. No cache is dropped
and none of the sheet's needs to be; composed pages keep the old labels.

**Order and time.** The writes are separate; a failure leaves the earlier ones, unaudited.

**Can it be taken back.** Type it again; a translation cannot be cleared here.

## Seen as a product

1. **Found:** switching a key off is not reversible in practice: the next save of an entry's sheet
   deletes the answer (details in [spec-forms.md](spec-forms.md), 1 and 2)
   [src/repositories/spec/spec.repository.ts:404; src/services/spec/entry-spec.service.ts:110]. The
   scenario for PATCH of a key says the stored value survives.
2. **Found:** translating a section answers `keys: []`, the untruth repaired in its update twin
   [src/services/spec/spec-admin.service.ts:532; compare :202]. The scenario records it as it is.
3. **Found:** translating a key writes label and unit before judging the options [spec-admin.service.ts:559,
   :571]: a 400 after a partial write, with no audit row.
4. **Found:** a unit's translation is ignored when the base unit is empty
   [src/services/spec/spec-read.service.ts:242], while the write accepts it. The form's description
   next door is handled the other way, on purpose.
5. **Fixed (F-174, F-176):** removing members of a GROUP key is counted against answers, at any level:
   409 `spec.subfield_has_values`, with no force. A set edit that removes a member a product sheet answers
   is a 409 `field_set.member_has_values` too, and `force` keeps the answers and audits it.
6. **Found:** a GROUP key without members is accepted: the check returns early when `subFields` is
   absent [spec-admin.service.ts:86].
7. **Found:** the answer does not carry the key's `fieldSetKey`
   [src/models/spec/spec.schemas.ts:99], and the update cannot change it (:264).
8. Refusals here are 400 without a field path, while the twin screen for content fields answers 422
   with one.
9. The number of options has no limit in the schema [spec.schemas.ts:254], only the request's size.
10. To decide: adding a required key to an answered sheet. Today it is silent here and loud later.

## Operations told here

| Operation                                                                        | Journey | Scenario document                                                                                                          |
| -------------------------------------------------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------- |
| `POST /admin/spec-forms/{id}/groups`                                             | J1      | [scenario](../../endpoints/scenarios/admin-specs/POST_admin_spec-forms_id_groups.md)                                       |
| `PATCH /admin/spec-forms/{id}/groups/reorder`                                    | J1      | [scenario](../../endpoints/scenarios/admin-specs/PATCH_admin_spec-forms_id_groups_reorder.md)                              |
| `DELETE /admin/spec-forms/{id}/groups/{groupId}`                                 | J4      | [scenario](../../endpoints/scenarios/admin-specs/DELETE_admin_spec-forms_id_groups_groupId.md)                             |
| `PATCH /admin/spec-forms/{id}/groups/{groupId}`                                  | J1, J3  | [scenario](../../endpoints/scenarios/admin-specs/PATCH_admin_spec-forms_id_groups_groupId.md)                              |
| `POST /admin/spec-forms/{id}/groups/{groupId}/keys`                              | J2      | [scenario](../../endpoints/scenarios/admin-specs/POST_admin_spec-forms_id_groups_groupId_keys.md)                          |
| `PATCH /admin/spec-forms/{id}/groups/{groupId}/keys/reorder`                     | J2      | [scenario](../../endpoints/scenarios/admin-specs/PATCH_admin_spec-forms_id_groups_groupId_keys_reorder.md)                 |
| `DELETE /admin/spec-forms/{id}/groups/{groupId}/keys/{keyId}`                    | J4      | [scenario](../../endpoints/scenarios/admin-specs/DELETE_admin_spec-forms_id_groups_groupId_keys_keyId.md)                  |
| `PATCH /admin/spec-forms/{id}/groups/{groupId}/keys/{keyId}`                     | J3      | [scenario](../../endpoints/scenarios/admin-specs/PATCH_admin_spec-forms_id_groups_groupId_keys_keyId.md)                   |
| `PUT /admin/spec-forms/{id}/groups/{groupId}/keys/{keyId}/translations/{locale}` | J5      | [scenario](../../endpoints/scenarios/admin-specs/PUT_admin_spec-forms_id_groups_groupId_keys_keyId_translations_locale.md) |
| `PUT /admin/spec-forms/{id}/groups/{groupId}/translations/{locale}`              | J5      | [scenario](../../endpoints/scenarios/admin-specs/PUT_admin_spec-forms_id_groups_groupId_translations_locale.md)            |
