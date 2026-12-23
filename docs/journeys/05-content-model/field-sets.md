# Field sets

A field set is a named list of members, such as "opening hours: day, from, to", that several
definitions take as their own. Without it, five types that each hold a list of opening hours drift
apart. A set is **applied, not referenced**: its members are copied into each definition, and changing
the set copies them again, everywhere, in one transaction. Operators who build the model use it;
authors never see it by name.

## Who, and what must be true first

- **Operator** with `content_types.*`, speaking for the instance for every write.
- Somewhere to apply it: a content field of type GROUP, ALBUM or GALLERY, or a spec key of type GROUP
  ([spec-groups-and-keys.md](spec-groups-and-keys.md)).
- A few sets are bound by the code to attachment groups (the certificate of a stock item, for one).
  Those can be edited, but not renamed, retired or deleted.
- At most 50 members. A member has a key, a label, a type, whether it is required, a config and a
  condition; it has no permissions of its own.

## The map

```mermaid
flowchart LR
  set["Field set"] -->|"named at write time"| gf["GROUP field<br/>config.subFields"]
  set -->|"named at write time"| al["ALBUM or GALLERY<br/>config.itemFields"]
  set -->|"named at write time"| sk["Spec GROUP key<br/>config.subFields"]
  set -.->|"bound in code"| att["Attachment group"]
  edit["PATCH the set"] -->|"one transaction"| gf
  edit --> al
  edit --> sk
  edit --> q{"a member removed<br/>that records hold?"}
  q -->|"no force"| no["409 member_has_values"]
  q -->|"force"| keep["values kept, unreadable, audited"]
  edit --> r{"a member's type changed?"}
  r -->|"always"| dead["422 member_retyped: no force"]
```

## Journeys

### J1. See the sets and what depends on each

**Where they are.** The field sets tab.

1. It opens → `GET /admin/field-sets/` → active sets by key, each with its members and `usedBy`: the
   number of content fields, spec keys and bound groups that use it. `includeInactive=true` adds the
   retired.
2. They open one → `GET /admin/field-sets/{id}` → the same, for one; also when retired.

**Result.** They know how wide an edit would reach, as a number.

**If, and else.**

| What is different                | The answer                | What the person sees | What they can do next                                                        |
| -------------------------------- | ------------------------- | -------------------- | ---------------------------------------------------------------------------- |
| No sets                          | 200, empty                | an empty tab         | explain what a set is and offer the first                                    |
| Unknown id                       | 404 `field_set.not_found` | not found            | reload                                                                       |
| They ask **which** fields use it | not answered here         | a number             | list the content fields and spec keys: each answer carries its `fieldSetKey` |

**What else changes.** Nothing.

**Order and time.** `usedBy` is counted per row at the time of the read.

**Can it be taken back.** A read.

### J2. Make a set and use it

**Where they are.** "New set".

1. They enter key, name and members → `POST /admin/field-sets/` → **201** with `usedBy: 0`.
2. They go to a field of type GROUP and choose the set
   ([content-fields.md](content-fields.md), J2 and J3): the members appear in the field.

**Result.** The set exists; the field has a copy of its members.

**If, and else.**

| What is different                                                                                     | The answer                                                                                  | What the person sees | What they can do next                                       |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | -------------------- | ----------------------------------------------------------- |
| The key is taken                                                                                      | 409 `field_set.key_exists`                                                                  | on the key           | choose another; retired ones count                          |
| A member key badly formed or used twice                                                               | 422 `field_set.member_key_invalid` or `field_set.member_key_duplicate`, with both positions | on those rows        | correct it                                                  |
| A member whose config a field would be refused for (a SELECT with no options, a reference to nothing) | 422 at `members[i].config…`, the key a field gets (F-350)                                   | on that member       | correct it                                                  |
| A member type no surface accepts                                                                      | **201**                                                                                     | nothing              | the refusal comes when it is applied, to whoever applies it |
| A retired or unknown set is applied                                                                   | 422 `field_set.not_found`                                                                   | on the picker        | reactivate it                                               |
| A member the surface does not take (an album inside a spec sheet)                                     | 422 `field_set.member_not_on_surface`, naming the member                                    | on the picker        | take the member out, or make a second set                   |

**What else changes.** Nothing audited.

**Order and time.** The set must exist before it can be named.

**Can it be taken back.** J4.

### J3. Change a set that is used in many places

**Where they are.** The set's editor: "used by 7".

1. They add a member and relabel another → `PATCH /admin/field-sets/{id}` with the **whole** member
   list → 200. In one transaction the set and every definition that uses it get the new members.
2. They remove a member → the same call → 409 `field_set.member_has_values`, naming the member, the
   field and the number of records. They confirm → the same body with `force: true` → 200.
3. They rename the set's key → 200; every definition's pointer follows.

**Result.** Seven forms ask the new question.

**If, and else.**

| What is different                                         | The answer                                        | What the person sees         | What they can do next                                        |
| --------------------------------------------------------- | ------------------------------------------------- | ---------------------------- | ------------------------------------------------------------ |
| They change a member's type                               | 422 `field_set.member_retyped`, no `force`        | on that member               | add a new member and remove the old one                      |
| A member's config a field would be refused for            | 422 at `members[i].config…`, as on a field        | on that member               | correct it                                                   |
| The set is bound by the code and they rename or retire it | 409 `field_set.bound_to_group`, naming the groups | a banner                     | not possible: a **dead end**, by design                      |
| Two fields hold the removed member                        | 409 names the first only                          | one name                     | after `force`, all; without it, one at a time                |
| A member type one of the surfaces does not accept         | 422 `field_set.member_not_on_surface`             | on the member                | the set is used on a spec sheet too: keep to its types       |
| The new key is taken                                      | 409 `field_set.key_exists`, and nothing changed   | on the key                   | another                                                      |
| More than 20 saves a minute                               | 429                                               | wait                         | the save rewrites definitions: do not save on each keystroke |
| They edited the members **in the field** earlier          | 200; the field's hand edits are overwritten       | those edits gone             | detach the field from the set first (`fieldSetKey: null`)    |
| Two operators edit the set                                | the later list wins whole                         | a member returns or vanishes | reload before editing                                        |

**What else changes.** A forced removal leaves one audit row, `content.item_field_removed`, against
target type `field_set` and the set's id, listing `field.member` pairs (and `spec.<key>.<member>` for a
product sheet). The composed pages and facets of every type that attaches a field following the set
are refreshed, and so are the spec forms whose keys carry it (F-347). A field that follows the set but
was retyped away from GROUP, ALBUM or GALLERY has its `fieldSetKey` cleared by the update (F-349).

**Order and time.** Counts are taken before the transaction.

**Can it be taken back.** Add the member again with the same key and type: kept values are read again.

### J4. Retire or delete a set

**Where they are.** The set's editor.

1. Retire → `PATCH /admin/field-sets/{id}` with `isActive: false` → 200. What already uses it keeps
   its copy; nobody new can name it.
2. Delete → `DELETE /admin/field-sets/{id}` → **204**, only when nothing uses it.

**Result.** Gone, or out of the picker.

**If, and else.**

| What is different | The answer                          | What the person sees | What they can do next                                                                       |
| ----------------- | ----------------------------------- | -------------------- | ------------------------------------------------------------------------------------------- |
| Bound by the code | 409 `field_set.bound_to_group`      | the group names      | not possible                                                                                |
| Used              | 409 `field_set.in_use` with a count | "used by 3"          | detach each content field and spec key (`fieldSetKey: null`; the members stay as their own) |
| Already gone      | 404 `field_set.not_found`           | not found            | done                                                                                        |

**What else changes.** Nothing audited.

**Order and time.** A field written with the set's name between the count and the delete keeps a name
that leads nowhere; its members stay.

**Can it be taken back.** Retiring, yes. Deleting, no: make it again and name it again.

## Seen as a product

1. **Fixed (F-347):** a set edit refreshes the composed pages and facets of the types attaching a field
   that follows it, and the spec forms of the keys that carry it
   (`src/services/content/field-set.service.ts` `updateFieldSetForAdmin`).
2. **Fixed (F-176):** removing a member counts the answers on product sheets as well as the values of
   content fields and bound groups: refused with the count, and with `force` the answers stay and the
   audit row names `spec.<key>.<member>`.
3. **Fixed (F-348):** the audit row of a forced removal targets `field_set` with the set's id.
4. **Fixed (F-349):** a definition retyped away from GROUP, ALBUM or GALLERY has its pointer cleared by
   the set's update, so it neither names a renamed key nor blocks deletion; retyping the field itself
   clears it too (`src/services/content/content-field-admin.service.ts` `editContentFieldDef`).
5. **Fixed (F-350):** members are held to `validateFieldConfig` and to the target check on create and
   on update (`field-set.service.ts` `assertMembersConfigValid`).
6. **Fixed (F-351):** `PATCH /admin/spec-forms/{id}/groups/{groupId}/keys/{keyId}` takes `fieldSetKey`: a key applies the set, null
   leaves it and keeps the members (`src/models/spec/spec.schemas.ts`,
   `src/services/spec/spec-admin.service.ts`).
7. Missing: the list of users behind `usedBy`, and a preview of what an edit will touch.

## Operations told here

| Operation                       | Journey | Scenario document                                                                    |
| ------------------------------- | ------- | ------------------------------------------------------------------------------------ |
| `GET /admin/field-sets/`        | J1      | [scenario](../../endpoints/scenarios/admin-field-sets/GET_admin_field_sets.md)       |
| `POST /admin/field-sets/`       | J2      | [scenario](../../endpoints/scenarios/admin-field-sets/POST_admin_field_sets.md)      |
| `DELETE /admin/field-sets/{id}` | J4      | [scenario](../../endpoints/scenarios/admin-field-sets/DELETE_admin_field_sets_id.md) |
| `GET /admin/field-sets/{id}`    | J1      | [scenario](../../endpoints/scenarios/admin-field-sets/GET_admin_field_sets_id.md)    |
| `PATCH /admin/field-sets/{id}`  | J3, J4  | [scenario](../../endpoints/scenarios/admin-field-sets/PATCH_admin_field_sets_id.md)  |
