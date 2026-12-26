# Content fields

A content field is a question entries answer: a headline, a price note, a gallery, a link to another
entry. It is defined once for the whole instance and then attached to any number of content types. It
exists as a thing of its own so that "headline" means the same on every type, can be filtered on
everywhere, and can be renamed once. Attaching one to a type is told in
[content-types.md](content-types.md); bundling several into a named shape in
[field-sets.md](field-sets.md).

## Who, and what must be true first

- **Operator** with `content_types.list`, `.view`, `.create`, `.edit`, `.destroy`, reached through
  `content:manage`, read-only through `content:read`, without destroy through `content:author`.
- **Every write** also needs the operator to speak for the instance, asked before anything else
  [src/services/authz/org-reach.ts].
- Nothing must exist beforehand, except what a configuration names: a published instance form for an
  album behind a lead form, a defined upload policy, an active field set.
- The content module must be on. No feature switch, no setting changes the behaviour.
- The sixteen types: TEXT, TEXTAREA, RICHTEXT, NUMBER, BOOLEAN, DATE, SELECT, MULTISELECT, IMAGE,
  GALLERY, ALBUM, VIDEO, URL, REFERENCE, GROUP, TAXONOMY.

## The map

```mermaid
stateDiagram-v2
  [*] --> Active: create
  Active --> Attached: attach to a type
  Attached --> Active: detach from the last type
  Active --> Inactive: deactivate
  Attached --> AttachedInactive: deactivate
  AttachedInactive --> Attached: PATCH isActive true
  Inactive --> Active: PATCH isActive true
  Inactive --> Inactive: attach, 422 field_inactive
  Active --> [*]: delete, 204
  Inactive --> [*]: delete, 204
  note right of Attached
    delete answers 409
    content.field_in_use
  end note
  note right of AttachedInactive
    still on every form and page:
    inactive hides it from the
    picker and facets, and refuses attach
  end note
```

```mermaid
flowchart TD
  e["PATCH a field"] --> q1{"key or type changed?"}
  q1 -->|"no"| save["save, refresh pages"]
  q1 -->|"yes"| q2{"any live entry holds a non-null value?"}
  q2 -->|"no"| save
  q2 -->|"type changed"| q3{"lossless widening?"}
  q3 -->|"no"| dead["409 field_type_has_values<br/>no force: dead end"]
  q3 -->|"yes, and renamed too"| two["409 field_widen_with_rename<br/>do it in two saves"]
  q3 -->|"yes"| wrap["values rewritten, versions too, audited"]
  q2 -->|"key changed"| q4{"force?"}
  q4 -->|"no"| ask["409 field_key_has_values<br/>with the count"]
  q4 -->|"yes"| move["values moved, versions too, audited"]
```

## Journeys

### J1. Find out which fields already exist before inventing another

**Where they are.** The content types screen, the tab of reusable fields. It may be empty.

1. The tab opens → `GET /admin/content-fields/` with `page`, `pageSize` and a sort → the active
   fields, oldest first, with `total`. Each row is the whole definition, its `config` included.
2. They want the retired ones too and tick "show inactive" → the same call with
   `includeInactive=true`.
3. They open one → `GET /admin/content-fields/{id}` → the definition. This answers for an inactive
   field too, so a bookmark to a retired field still opens.

**Result.** They know whether "subtitle" already exists. Nothing changed.

**If, and else.**

| What is different                              | The answer                                     | What the person sees  | What they can do next                                                                               |
| ---------------------------------------------- | ---------------------------------------------- | --------------------- | --------------------------------------------------------------------------------------------------- |
| No fields yet                                  | 200, `total: 0`                                | an empty list         | the screen should offer "create the first field" and the presets, if any were installed by a recipe |
| They type into a search box                    | 400, unknown query field: there is no `q` here | a refusal             | the panel can only filter the page it holds; with 200 fields the box must fetch all pages first     |
| `pageSize` over 100, page 0                    | 400                                            | the message beside it | correct it                                                                                          |
| The field was deleted since the list was drawn | 404 `content.field_not_found`                  | "not found"           | back to the list, reload                                                                            |
| They only hold `content:read`                  | 200; the write buttons should be hidden        | a read-only tab       | —                                                                                                   |

**What else changes.** Nothing. The read is not cached.

**Order and time.** The list is a snapshot; a field made by a colleague appears on reload.

**Can it be taken back.** A read.

### J2. Define a new field

**Where they are.** "New field": label, key, type, and a panel that changes with the type.

1. They type a label; the screen proposes a key (`^[a-z][a-z0-9_]*$`: lower-case letters, digits,
   underscores, starting with a letter) and they accept it. A label in a right-to-left language
   yields no usable proposal, so the key must be typed.
2. They pick SELECT and enter three options, or pick TEXT and set a length, or pick REFERENCE and
   name the type it points at.
3. They press Save → `POST /admin/content-fields/` with `key`, `label`, `type`, optional
   `placeholder`, `helpText`, `config`, `fieldSetKey`, `requiredByDefault`, `minLength`, `maxLength`,
   `isActive` → **201** with the field. The list shows it last.

The server checks in this order, and the first failure answers
[src/services/content/content-field-admin.service.ts:108]: speaking for the instance; the type is one
content accepts; the field set, if named, is applied into the config; the config is legal; an album's
lead form is the instance's and published; the upload policy exists; the vocabulary or type a
REFERENCE or TAXONOMY names exists, nested members included; the length range is possible; the key is
free.

**Result.** A definition attached to nothing. No entry form changes yet.

**If, and else.**

| What is different                                                                        | The answer                                                                                                                                           | What the person sees                 | What they can do next                                                         |
| ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ----------------------------------------------------------------------------- |
| Capital letter, space or hyphen in the key                                               | 400 on `key`                                                                                                                                         | beside the key                       | use underscores; a content **type** key may have hyphens, a field key may not |
| The key is taken, even by an inactive field the list hides                               | 409 `content.field_key_exists`                                                                                                                       | "already exists"                     | show inactive fields, reactivate that one, or choose another key              |
| SELECT with no options                                                                   | 422 `content.field_requires_option` at the config path                                                                                               | beside the options                   | add one, or name an option source                                             |
| An option with no value, or twice                                                        | 422 `content.field_option_value_empty` or `content.field_option_value_duplicate`                                                                     | beside that option                   | correct it                                                                    |
| Options **and** a source                                                                 | 422 `content.field_options_with_source`                                                                                                              | one must go                          | choose                                                                        |
| Facet or variant on a field that draws its options from a source                         | 422 `content.field_facet_needs_own_options` or `content.field_variant_needs_own_options`                                                             | beside the switch                    | give it its own options                                                       |
| Facet or variant on a type that is not a single choice, or inside a group                | 422 `content.field_facet_not_single_choice`, `content.field_variant_not_single_choice`, `content.field_facet_nested`, `content.field_variant_nested` | beside the switch                    | use SELECT at the top level                                                   |
| REFERENCE without a target, TAXONOMY without a vocabulary                                | 422 `content.field_reference_requires_type` or `content.field_taxonomy_requires_key`                                                                 | beside the target                    | pick one                                                                      |
| The named target does not exist (also one named inside `subFields` or `itemFields`)      | 422 `content.field_reference_unknown` at the config path                                                                                             | beside the target                    | pick a type or vocabulary that exists                                         |
| GROUP without members                                                                    | 422 `content.field_group_requires_subfield`                                                                                                          | on the members                       | add one, or apply a field set                                                 |
| A group inside a group inside a group                                                    | 422 `content.field_group_too_deep`                                                                                                                   | on the inner group                   | flatten; two levels is the limit                                              |
| Member keys invalid or repeated                                                          | 422 `content.subfield_key_invalid` or `content.subfield_key_duplicate`                                                                               | on that member                       | correct it                                                                    |
| Album open to "lead" without a form, or with a form another company owns, or unpublished | 422 `content.lead_form_slug_unpublished` on `config.leadFormSlug`                                                                                    | on the form picker                   | publish the instance's form first (08-engagement)                             |
| Album access not `public`, `members` or `lead`                                           | 422 `content.field_album_access`                                                                                                                     | on the access choice                 | choose one                                                                    |
| `min` above `max` in the config                                                          | 422 `content.field_range_impossible`, both ends named                                                                                                | on both                              | correct one                                                                   |
| `checksum` on a type that has no such setting, or no known algorithm                     | 422 `content.field_checksum_invalid` on `config.checksum` (#349)                                                                                     | on the setting                       | `luhn` or `mod11_descending`, on TEXT or TEXTAREA                             |
| `pattern` there, over 200 characters, not compiling or one that could backtrack for ever | 422 `content.field_pattern_invalid` on `config.pattern` (#349)                                                                                       | on the setting                       | a simpler expression; `^` and `$` ask for the whole value                     |
| `minLength` above `maxLength`                                                            | 422 `content.field_length_range_impossible`, both named                                                                                              | on both                              | correct one                                                                   |
| Unique without shared                                                                    | 422 `content.field_unique_requires_shared`                                                                                                           | on the switch                        | turn on shared: a unique value is one per translation family                  |
| Unknown upload policy                                                                    | 422 on `config.uploadPolicyKey`                                                                                                                      | on the policy picker                 | choose one that exists                                                        |
| A field set that is retired or missing                                                   | 422 `field_set.not_found` on `fieldSetKey`                                                                                                           | on the set picker                    | reload the sets                                                               |
| A field set on a TEXT                                                                    | 400 `field_set.type_holds_no_members`                                                                                                                | a banner, **no field path**          | only GROUP, ALBUM and GALLERY hold members                                    |
| A set and hand-written members together                                                  | 409 `field_set.both_sources`                                                                                                                         | a banner                             | keep one                                                                      |
| Second click on Save                                                                     | the second answers 409 on the key                                                                                                                    | looks like a failure after a success | the screen must disable Save and, on 409, look for the key before complaining |

**What else changes.** No audit row, no event, no cache. `requiredByDefault` is the `required` of an
attach that does not say (F-229). The answer carries `fieldSetKey`, the set the field follows, or
null.

**Order and time.** Two people inventing the same key: the database decides, the loser gets 409.

**Can it be taken back.** Yes, J6, as long as nobody attached it.

### J3. Improve a field that is in use: label, help, options, limits

**Where they are.** The field's editor. It is attached to four types and hundreds of entries hold it.

1. They change the label and add an option → `PATCH /admin/content-fields/{id}` with only what
   changed → **200** with the new definition.
2. They remove an option → the same call with the whole new `config`: **`config` is replaced, not
   merged**, so the screen must send every key of it. `config: null` clears it.

**Result.** Every form of every type that attaches it asks the new question. Every composed page of
those types is marked stale and rebuilt on next visit, and the catalogue's facets are refreshed
[content-field-admin.service.ts:475].

**If, and else.**

| What is different                                           | The answer                                                                                 | What the person sees             | What they can do next                                                                                         |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------ | -------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| They drop an option entries hold                            | 409 `content.option_has_values` with the options and the count                             | "4 entries hold this"            | confirm and repeat with `force: true`; the entries keep the value                                             | those entries show the old value and refuse it on their next save: warn before saving |
| They remove a member of a group, and entries hold it        | 409 `content.item_field_has_values` with the member and the count                          | "12 items hold this"             | confirm and repeat with `force: true`: the values stay in the entries, unreadable, and the removal is audited |
| They remove a member of a group **inside** the group        | 409 `content.item_field_has_values` naming the path (`place.street`) and the count         | "3 items hold this"              | confirm and repeat with `force: true`                                                                         |
| They name a set again                                       | the members are taken fresh from the set, replacing whatever is there; removal rules apply | the members change               | expected when the set has moved on                                                                            |
| They detach from a set (`fieldSetKey: null`)                | 200; the members stay as they are, now the field's own                                     | nothing                          | —                                                                                                             |
| New limits that today's entries break                       | 200                                                                                        | nothing                          | those entries are refused on their next save, by 06-editorial                                                 |
| A patch with `maxLength` only, below the stored `minLength` | 422 `content.field_length_range_impossible`: judged on the merged result                   | on both                          | correct one                                                                                                   |
| Only `force: true` is sent                                  | 200, nothing changes                                                                       | nothing                          | harmless                                                                                                      |
| A REFERENCE or TAXONOMY target that names nothing           | 422 `content.field_reference_unknown` at the config path                                   | beside the target                | pick one that exists                                                                                          |
| A colleague saved a moment earlier                          | 200                                                                                        | their colleague's config is gone | **no version is asked for**: reload before editing                                                            |

**What else changes.** Audit only for a forced removal: of a member (`ContentItemFieldRemoved`, with
`fieldKey`, `removed`, `forced`) or of an option (`content.field_option_removed`, the same metadata).
Field metadata reflects it at once; nothing caches it.

**Order and time.** An author with the old form open saves against the new definition: what they typed
is judged by the new rules.

**Can it be taken back.** By editing back. Values orphaned by a removed member return when a member
with the same key is added, unless the entry was saved meanwhile.

### J4. Rename a field's key, or change its type

**Where they are.** The same editor, the key or the type.

1. They change `key` from `subtitle` to `strapline` → `PATCH /admin/content-fields/{id}` → 409
   `content.field_key_has_values` with the number of live entries, in every organisation, that hold a
   non-null value under the old key.
2. The screen says the number and asks. They confirm → the same body with `force: true` → **200**. In
   one transaction the definition is renamed and the value is moved in every entry, the trash
   included, and in **every saved version**, and everything that names the key follows it (see "Seen
   as a product", F-173). If an entry already held the new key from some earlier rename, the moved
   value wins.
3. Or they change TEXT to TEXTAREA → **200** straight away; or SELECT to MULTISELECT → 200 and each
   stored value becomes a list of one, entries and versions, in one transaction.

**Result.** The field has its new name or type and the values followed.

**If, and else.**

| What is different                                                       | The answer                                                             | What the person sees                     | What they can do next                                                        |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------- |
| No entry holds it                                                       | 200 without asking                                                     | nothing                                  | —                                                                            |
| Any other type change with values                                       | 409 `content.field_type_has_values` with the count, `force` ignored    | "cannot"                                 | make a new field and move the content by hand: a **dead end** for this field |
| Widening and renaming in one save                                       | 409 `content.field_widen_with_rename`                                  | a banner                                 | two saves                                                                    |
| The new key is taken                                                    | 409 `content.field_key_exists`                                         | on the key                               | choose another                                                               |
| The stored "values" are all empty                                       | not counted: a stored `null` is no value (F-342)                       | 200 without asking                       | —                                                                            |
| A GROUP, ALBUM or GALLERY that follows a set is retyped to another type | 200; its `fieldSetKey` is cleared, since the new type holds no members | the set link gone                        | —                                                                            |
| Thousands of entries                                                    | the widening reads and rewrites row by row in one transaction          | a long wait, perhaps a timed-out request | reload: either all of it happened or none                                    |
| The lost answer, then Save again                                        | 200 and nothing to do: the key already is the new one                  | fine                                     | —                                                                            |

**What else changes.** The forced rename is audited (`ContentFieldKeyRenamed`: from, to,
entriesMoved, forced). The widening is audited too (`content.field_widened`: fieldKey, from, to,
entriesMigrated, versionsMigrated). Pages and facets refresh.

**Order and time.** The count is read inside the transaction that rewrites (F-173), so the 409's
number is the number moved. Whoever integrates with the API by field name breaks at the moment of the
rename: nothing is announced.

**Can it be taken back.** Rename back, again with `force`. A widening cannot be narrowed while values
exist.

### J5. Retire a field

**Where they are.** The editor. They want no one to pick it again, without touching what exists.

1. They press Retire → `POST /admin/content-fields/{id}/deactivate` → **200**, `isActive: false`. A
   second press answers the same.
2. It vanishes from the default list and from the picker. It stays on every type that has it, every
   form still asks it, every page still shows it.
3. To bring it back → `PATCH /admin/content-fields/{id}` with `isActive: true`.

**Result.** The field is out of circulation for new use only.

**If, and else.**

| What is different                   | The answer                                                                       | What the person sees | What they can do next                                         |
| ----------------------------------- | -------------------------------------------------------------------------------- | -------------------- | ------------------------------------------------------------- |
| They expected it to leave the forms | 200, and it does not                                                             | it is still there    | detach it type by type ([content-types.md](content-types.md)) |
| It was a facet in the shop          | 200; the facet cache and the types' composed pages are refreshed at once (F-339) | the filter goes      | —                                                             |
| Unknown id                          | 404 `content.field_not_found`                                                    | not found            | reload                                                        |

**What else changes.** Nothing audited. The composed pages of every type that attaches it and the
catalogue's facets are refreshed.

**Order and time.** Another operator with the picker open who attaches it is refused: 422
`content.field_inactive` on `fieldId`.

**Can it be taken back.** Yes, completely.

### J6. Delete a field made by mistake

**Where they are.** The editor of a field nobody uses.

1. They press Delete, confirm → `DELETE /admin/content-fields/{id}` → **204**. The row leaves.

**Result.** The definition is gone; its key is free again.

**If, and else.**

| What is different                             | The answer                                                                                                    | What the person sees | What they can do next                                                                   |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | -------------------- | --------------------------------------------------------------------------------------- |
| It is attached to a type                      | 409 `content.field_in_use`, without saying which                                                              | "in use"             | open each type and look: the screen must do the search the answer does not              |
| It was detached but entries still hold values | 204                                                                                                           | nothing              | the values stay under a key nothing declares; a new field with the same key adopts them |
| A second press                                | 404 `content.field_not_found`                                                                                 | not found            | treat as done                                                                           |
| Somebody attaches it at the same instant      | the delete and the attach race: what the database's foreign key says wins; the loser's answer is _unverified_ | —                    | reload                                                                                  |

**What else changes.** Nothing audited.

**Order and time.** Detach first, then delete.

**Can it be taken back.** No. Make it again with the same key and the values are readable again.

## Seen as a product

1. **Fixed (F-173):** a rename carries what names the key, in the transaction that renames it:
   conditions that name the field (`visibleWhen.field`), computed inputs, `config.inheritsFrom`,
   `config.breadcrumbParentField`, the reverse relations of any type that read the field through a type
   having it, the uniqueness claims (`EntryFieldClaim.fieldKey`), the reference edges
   (`EntryReference.fieldKey`) and the download grants of an album. The rewrite of the values covers
   `entries` **including the trash**, and `entry_versions`. This holds with or without stored values: a
   rename that moves nothing still re-points conditions and the rest. The options of every variant,
   retired ones too, move with their signature, and so do the saved searches on a type that has it.
2. **Fixed (F-229):** `requiredByDefault` is the `required` of an attach that does not send one
   (`body.required ?? field.requiredByDefault`); a sent `required` still wins.
3. **Fixed (F-338):** the field's answer carries `fieldSetKey`, the set it follows or null
   (`src/services/content/mappers.ts` `toContentFieldDTO`).
4. **Fixed (F-339):** deactivating refreshes the composed pages of every type that attaches the field
   and the catalogue's facets (`src/services/content/content-field-admin.service.ts`
   `deactivateContentFieldDef`, `bustTypesAttaching`).
5. **Fixed (F-229, with F-340):** attaching a deactivated field is refused, 422 `content.field_inactive`
   on `fieldId`.
6. **Fixed (F-341):** a REFERENCE type or TAXONOMY vocabulary that names nothing, at the top or inside
   `subFields` or `itemFields`, is 422 `content.field_reference_unknown` on create and on update
   (`src/services/content/field-targets.ts` `assertFieldTargetsExist`). A recipe installing a whole
   graph may name a type it creates later.
7. **Fixed (F-174):** removing a member of a nested group is counted like one at the first level: the
   comparison walks every level and the count follows the path (`place.street`), so the answer is a 409
   with the count, and `force` keeps the values and audits the removal.
8. **Fixed (F-175):** removing an option that entries hold is a 409 `content.option_has_values`, with the
   options and the count, as it is on a spec key. Unlike a spec key it has the `force` the rest of this
   field's destructive edits have: the entries keep what they hold, and the removal is audited
   (`content.field_option_removed`).
9. **Fixed (F-342):** "has values" counts only non-null stored values
   (`src/repositories/content/content-field.repository.ts` `countEntriesHoldingField`), so a blank
   question left by the entry form no longer blocks a type change.
10. **Fixed (F-173):** the guard's count of a rename or retype is read inside the transaction that
    rewrites, no longer before it.
11. **Fixed (F-343):** a lossless widening is audited as `content.field_widened` with
    `entriesMigrated` and `versionsMigrated` (`src/services/content/content-field-admin.service.ts`
    `editContentFieldDef`).
12. **Fixed (F-600):** the scenario for PATCH now tells the two declared widenings and their audit
    [docs/endpoints/scenarios/admin-content/PATCH_admin_content_fields_id.md:65].
13. Missing: search (`q`), "where is this used", and a dry run that answers the counts without trying
    to save.
14. To decide: whether retiring should also take the field off forms. The word the panel uses will
    promise one or the other.

## Operations told here

| Operation                                    | Journey    | Scenario document                                                                              |
| -------------------------------------------- | ---------- | ---------------------------------------------------------------------------------------------- |
| `GET /admin/content-fields/`                 | J1         | [scenario](../../endpoints/scenarios/admin-content/GET_admin_content_fields.md)                |
| `POST /admin/content-fields/`                | J2         | [scenario](../../endpoints/scenarios/admin-content/POST_admin_content_fields.md)               |
| `DELETE /admin/content-fields/{id}`          | J6         | [scenario](../../endpoints/scenarios/admin-content/DELETE_admin_content_fields_id.md)          |
| `GET /admin/content-fields/{id}`             | J1         | [scenario](../../endpoints/scenarios/admin-content/GET_admin_content_fields_id.md)             |
| `PATCH /admin/content-fields/{id}`           | J3, J4, J5 | [scenario](../../endpoints/scenarios/admin-content/PATCH_admin_content_fields_id.md)           |
| `POST /admin/content-fields/{id}/deactivate` | J5         | [scenario](../../endpoints/scenarios/admin-content/POST_admin_content_fields_id_deactivate.md) |
