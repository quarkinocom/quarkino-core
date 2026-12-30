# Content types

A content type says what kind of thing an entry is: an article, a product, a landing page, a home
page there is only one of, a block that can be placed on pages. It holds an ordered list of fields and
a set of behaviour switches: whether it has addresses, whether it is searched, whether customers may
review it, whether it is a case people file, whether it can be laid out, whether it is sold. Products
grow by adding types, so this is the screen that decides what the product can become.

## Who, and what must be true first

- **Operator** with `content_types.list`, `.view`, `.create`, `.edit`, `.destroy` (the last is asked
  for detaching a field). `content:read` sees, `content:author` edits but cannot detach.
- Every write also needs the operator to speak for the instance: the first thing asked.
- Fields must exist before they can be attached ([content-fields.md](content-fields.md)).
- What a switch names must exist first: an active spec form, a published instance form for a case, an
  upload policy, a REFERENCE field for inheritance and breadcrumbs.
- Three kinds, chosen once: COLLECTION (many entries), SINGLETON (one), BLOCK (placed inside others).

## The map

```mermaid
flowchart TD
  new["New type<br/>key and kind, for ever"] --> empty["Active, no fields"]
  empty -->|"attach"| shaped["Has fields"]
  shaped -->|"attach, reorder, detach"| shaped
  shaped -->|"PATCH config"| behaves["Behaviour on:<br/>layout, reviews, cases, sale, hierarchy"]
  behaves -->|"PATCH config again"| q{"every section sent back?"}
  q -->|"yes"| behaves
  q -->|"no"| lost["missing sections erased,<br/>sale rules kept"]
  shaped -->|"isActive false"| off["Inactive: still readable,<br/>entries still public"]
  off -->|"isActive true"| shaped
  shaped -->|"delete"| none["no such route: dead end"]
  shaped -->|"edit one attached field's settings"| shaped
```

## Journeys

### J1. Look over the types and open one

**Where they are.** The content types screen.

1. It opens → `GET /admin/content-types/` with `page`, `pageSize`, perhaps `kind=BLOCK` → rows with
   key, kind, description, whether routable, whether active, and the name in the operator's language.
   Inactive types are in the list too. Fields, `searchable` and `config` are not.
2. They open one → `GET /admin/content-types/{id}` → the whole type: `config` and the fields in order,
   each with its label, override, group, condition, permissions and computation. The name here is the
   stored one, so it can differ from the list's in another language.

**Result.** They see the type as authors' forms see it.

**If, and else.**

| What is different         | The answer                                              | What the person sees             | What they can do next                                     |
| ------------------------- | ------------------------------------------------------- | -------------------------------- | --------------------------------------------------------- |
| An instance with no types | 200, `total: 0`                                         | empty                            | offer "new type"; recipes may install a starter           |
| `kind=PAGE`               | 400 on `kind`                                           | beside the filter                | one of the three                                          |
| Unknown id                | 404 `content.type_not_found`                            | not found                        | reload                                                    |
| A tenant operator         | 200: reading is allowed, only writing is the instance's | buttons that will all answer 403 | the panel must read the acting organisation and hide them |

**What else changes.** Nothing.

**Order and time.** A read.

**Can it be taken back.** A read.

### J2. Make a new type and give it its fields

**Where they are.** "New type": name, key, kind, description, routable, searchable.

1. They fill it → `POST /admin/content-types/` with `key` (a lower-case letter first, then letters,
   digits, `_` or `-`), `name`, `kind`, and optionally `description`, `isRoutable`, `searchable` →
   **201**, active, no fields. `config` cannot be sent here.
2. The screen warns that **key and kind are for ever**, and opens the field list, which is empty.
3. They pick "Headline" and tick required → `POST /admin/content-types/{id}/fields` with `fieldId`,
   `required: true` → **200** with the whole type. They repeat for each field; each goes last.
4. For one they set more: a label of its own (`labelOverride`), a tab (`group`: general, contact,
   address, billing, preferences, internal), "only when" another field has a value (`visibleWhen`),
   who may read or write it (`readPermission`, `writePermission`: asked of what the writer holds in the
   organisation they act in, and in a translation run of what its requester holds over the entry's
   organisation), or that it is computed from others
   (`computed`: concat, sum, coalesce).
5. They drag the list into order → `PATCH /admin/content-types/{id}/fields/reorder` with **every**
   attached field id → 200.

**Result.** Authors can open a new entry of this type at once (06-editorial), and
[field metadata](field-metadata.md) describes the form.

**If, and else.**

| What is different                                                                 | The answer                                                                                                            | What the person sees  | What they can do next                                                                                               |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------- |
| The key is taken                                                                  | 409 `content.type_key_exists`                                                                                         | on the key            | another key; keys of inactive types count                                                                           |
| Network lost after Save                                                           | unknown                                                                                                               | —                     | reload: if the key is there, it worked                                                                              |
| They chose the wrong kind                                                         | no route changes it, no route deletes it                                                                              | a type that will stay | deactivate and make another under another key: a **dead end** for that key                                          |
| The picked field was deleted meanwhile                                            | 422 `content.field_id_unknown` on `fieldId`                                                                           | on the picker         | reload the fields                                                                                                   |
| The field is already attached                                                     | 409 `content.field_already_attached`                                                                                  | a banner              | reload; a second click ends here too                                                                                |
| The condition names the field itself, a field not attached, or goes in a circle   | 422 `field.condition_self`, `field.condition_unknown_field`, `field.condition_cycle` on `visibleWhen`                 | on the condition      | attach the controlling field first                                                                                  |
| A permission nobody could hold, or that does not exist                            | 422 `field.permission_unreachable` or `field.permission_unknown`                                                      | on the permission     | choose from the catalogue                                                                                           |
| A computation that is circular, names itself, an unattached field, or sums a text | 422 `field.computed_cycle`, `field.computed_self`, `field.computed_unknown_input`, `field.computed_input_not_numeric` | on the computation    | correct the inputs; more than 4 levels or 64 inputs answers `field.computed_too_deep` or `field.computed_too_large` |
| A position another field holds                                                    | 200, placed last instead                                                                                              | not where they put it | reorder                                                                                                             |
| A group the product does not know                                                 | 200; metadata shows the field under "general"                                                                         | in the wrong tab      | change it (J3)                                                                                                      |
| The reorder misses one, repeats one or names a stranger                           | 400 `content.field_reorder_not_a_permutation`                                                                         | the list snaps back   | reload: a colleague attached one meanwhile                                                                          |
| More than 500 fields                                                              | 400 on the list                                                                                                       | —                     | not reachable by a sane model                                                                                       |

**What else changes.** Each attach and reorder marks every composed page of the type stale. None is
audited. Creating is not audited either.

**Order and time.** Attach order matters for conditions and computations: the named field first. Two
operators attaching different fields at once both succeed and get different positions: the free
position is chosen inside the inserting transaction, under the type's position lock (F-345).

**Can it be taken back.** Fields can be detached (J4). The type itself cannot be removed from the
panel: only a recipe's uninstall removes one, and refuses with `content.type_in_use` while it has
entries, fields or layout templates pinned to it (F-353).

### J3. Change one attached field's settings: required, tab, condition, permission

**Where they are.** The field row of a type. They want "Headline" to stop being required.

1. They change it → `PATCH /admin/content-types/{id}/fields/{fieldId}` with only what changed of
   `required`, `labelOverride`, `group`, `visibleWhen`, `readPermission`, `writePermission` (`null`
   clears) → 200 with the type (#349).

**Result.** The field has its new settings, in its place; no value is touched.

**If, and else.**

| What is different                                                             | The answer                                             | What the person sees | What they can do next                                |
| ----------------------------------------------------------------------------- | ------------------------------------------------------ | -------------------- | ---------------------------------------------------- |
| Another field's condition, a computation or a relation names it               | 200: it stays attached                                 | —                    | —                                                    |
| A new condition names the field itself, one not attached, or goes in a circle | 422 as on attach (J2)                                  | on the condition     | choose another field                                 |
| A permission nobody could hold, or that does not exist                        | 422 as on attach (J2). Only one that is sent is judged | on the permission    | choose from the catalogue                            |
| It was detached meanwhile                                                     | 404 `content.field_not_attached`                       | —                    | reload                                               |
| Nothing in the body                                                           | 400 `REQUEST_VALIDATION`                               | —                    | —                                                    |
| The computation, or the position                                              | not taken here                                         | —                    | detach and attach for the one; reorder for the other |
| Entries saved without a field now required                                    | 200; each is refused at its next save                  | —                    | say so before the click                              |

**What else changes.** The type's composed pages are refreshed. One audit row,
`content_type.config_update`, with the field and which settings changed.

**Order and time.** At once. Of two edits of one setting the last wins; edits of different settings
both stand.

**Can it be taken back.** Yes, the same way.

### J4. Take a field off a type

**Where they are.** The same row.

1. They press Remove. The screen should first tell them how many entries hold it; the count is only
   in the answer of the act itself, so it can be shown **after** → `DELETE
/admin/content-types/{id}/fields/{fieldId}` → 200 with the type and `orphanedValues`.

**Result.** Forms and pages lose it. The values lie in the entries, unread, until each entry's next
save drops them.

**If, and else.**

| What is different                                                                                                    | The answer                                                                                                                    | What the person sees           | What they can do next                                                                                                             |
| -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| It is not attached                                                                                                   | 404 `content.field_not_attached`                                                                                              | gone already                   | reload; the second click ends here                                                                                                |
| A condition names it                                                                                                 | 409 `content.field_controls_another`                                                                                          | the names                      | detach those first                                                                                                                |
| A computation reads it, or `config.inheritsFrom`, the breadcrumb parent, or another type's reverse relation names it | 409 `content.field_referenced_by_type` with the places (`computed:<key>`, `config.inheritsFrom`, `reverse:<type>/<relation>`) | what stands in the way         | change those first (F-344)                                                                                                        |
| A facet or a variant axis depends on it                                                                              | **200**                                                                                                                       | nothing                        | the facet or axis stops working for this type; not checked [src/services/content/content-type-admin.service.ts:placesNamingField] |
| No `content_types.destroy`                                                                                           | 403                                                                                                                           | the button should not be there | ask                                                                                                                               |

**What else changes.** Pages of the type are refreshed. Other types with the same field are untouched.

**Order and time.** At once.

**Can it be taken back.** Re-attach. Entries saved in between have lost the value except in their
versions.

### J5. Change how a type behaves

**Where they are.** The type's settings: name, description, routable, searchable, active, and the
sections of `config`.

1. They turn on layout and reviews and name a spec form → `PATCH /admin/content-types/{id}` with
   `config` **whole**: `reverseRelations`, `inheritsFrom`, `breadcrumbParentField`, `specFormKey`,
   `case`, `ugc`, `layout`, `engagement`, `hierarchy`, `autoShortLink`, `card`, `pathPattern`, and the `version` the screen
   read → 200 with the type and its new `version`. `pathPattern` (e.g. `/collections/{slug}`) is where the
   type's entries live on the storefront: the canonical, the sitemap and the path lookup follow it from
   the next read. Changing it leaves one redirect rule for the whole pattern, so every old address
   keeps answering; `redirectOldAddresses: false` beside `config` leaves none; switching `hierarchy.composedUrls` on does the same, and switching it off leaves none whatever is sent (#304, [redirects J5b](../07-site/redirects.md)). A routable collection type with a
   pattern is how collections reach the sitemap, through the one entries contributor. The `sale` section is not written here: it may be
   left out or sent back unchanged, and the row keeps the one it holds ([sale-rules.md](sale-rules.md)).
2. They change only the name → PATCH with `name` alone; `config` is left as it was.

**Result.** Pages of the type gain or lose whole sections on their next visit.

**If, and else.**

| What is different                                                                                                                                                                             | The answer                                                                                                                                                                                         | What the person sees            | What they can do next                                                                        |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- | -------------------------------------------------------------------------------------------- |
| The screen sends only the section it edits                                                                                                                                                    | 200, and **every other section is erased**: reviews, cases, layout and the rest; the sale rules are kept                                                                                           | nothing                         | there is no undo; only the audit log says config changed, not what it was                    |
| `config.sale` differs from the stored sale rules                                                                                                                                              | 422 `content.sale_rules_have_their_own_endpoint` on `config.sale` (F-042)                                                                                                                          | on the sale section             | save sale rules through `PUT /admin/content-types/{key}/sale-rules`                          |
| `config.autoShortLink` is not a boolean                                                                                                                                                       | 422 on `config.autoShortLink`                                                                                                                                                                      | beside the switch               | send `true` or `false`                                                                       |
| `config.pathPattern` does not start with `/`, names a placeholder other than `{slug}` and `{key}`, does not end with `/{slug}`, or is set while `hierarchy.composedUrls` is on                | 422 on `config.pathPattern`: `config.path_pattern_not_a_pattern`, `config.path_pattern_unknown_placeholder`, `config.path_pattern_slug_last`, `config.path_pattern_with_composed_urls`             | beside the box                  | end the pattern with `/{slug}`, or turn composed URLs off                                    |
| `config.card.fields` names a field this type lacks, one a card cannot show (an image, a group, rich text), one with a read permission or a members-only gate, twice the same, or more than 12 | 422 on `config.card.fields[n]`: `content.card_field_unknown`, `content.card_field_type_not_allowed`, `content.card_field_not_public`, `config.card_field_duplicate`, `config.card_too_many_fields` | beside that field in the picker | offer only the fields a card can carry                                                       |
| A section nobody knows, or a mistyped one                                                                                                                                                     | 200, silently dropped                                                                                                                                                                              | nothing                         | compare the answer with what was sent                                                        |
| Several sections are wrong                                                                                                                                                                    | one 422 with every path, `config.case.statuses` and the like                                                                                                                                       | each beside its own input       | correct all at once                                                                          |
| `inheritsFrom` or the breadcrumb names a field that is not a REFERENCE of this type                                                                                                           | 422 `content.inherits_from_not_reference` or `content.breadcrumb_parent_not_reference`                                                                                                             | on the path                     | attach the reference first                                                                   |
| The spec form is unknown or **inactive**                                                                                                                                                      | 422 `content.spec_form_key_unknown` on `config.specFormKey`                                                                                                                                        | on the picker                   | also when it was the form's retirement, months ago, that broke it: clear it or reactivate it |
| A case whose form is not the instance's, or not public                                                                                                                                        | 422 `content.case_form_slug_unpublished`                                                                                                                                                           | on the form                     | publish it                                                                                   |
| A reverse relation to an unknown type or a field that is no REFERENCE                                                                                                                         | 422 `content.reverse_relation_unknown_type` or `content.reverse_relation_not_reference`, with its index                                                                                            | on that row                     | correct it                                                                                   |
| The upload policy does not exist                                                                                                                                                              | 422 on `config.ugc.uploadPolicyKey`                                                                                                                                                                | on the picker                   | correct it                                                                                   |
| Depth, rating or review rules out of range                                                                                                                                                    | 422 on the path: hierarchy depth 1 to 20, reply depth 1 to 5, rating scale from 2                                                                                                                  | beside it                       | correct it                                                                                   |
| `key` or `kind` in the body                                                                                                                                                                   | 400, unknown field                                                                                                                                                                                 | beside it                       | not possible                                                                                 |
| `config: null`                                                                                                                                                                                | 200, everything off except the sale rules                                                                                                                                                          | all other sections off          | dangerous: ask twice                                                                         |
| Two operators, two sections, each sending the `version` it read                                                                                                                               | the later save answers 409 `common.changed_since_read`                                                                                                                                             | "changed since you opened it"   | reload, merge, save again                                                                    |
| Two operators, two sections, without `version`                                                                                                                                                | the later save wins whole                                                                                                                                                                          | the first one's section is gone | reload before editing; the panel should always send `version`                                |

**What else changes.** The sale-rules cache of the type and all its composed pages. One audit row,
`ContentTypeConfigUpdate` with the key only, and only when `config` was in the body. Turning
`searchable` on changes what `GET /search` finds; turning `isRoutable` on changes the sitemap and
canonical addresses (07-site).

**Order and time.** Configuration-time checks bind only then: a case form unpublished the next day
refuses at reading time instead. Saving sale rules at the same moment no longer takes either change
back: the config save keeps the `sale` section the row holds under the type's lock, and the sale-rules
save writes only that section, so both are kept (F-177, [sale-rules.md](sale-rules.md)).

**Can it be taken back.** By sending the earlier config, which the operator must have kept.

### J6. Retire a type

**Where they are.** The type's settings, "active".

1. They turn it off → `PATCH /admin/content-types/{id}` with `isActive: false` → 200.

**Result.** Less than the word says. Reviews and cases of the type answer 404 `content.type_not_found`;
a block type can no longer be placed, and can no longer be given default data in a layout template.
Reading entries and creating entries have no check on it: neither
`src/services/content/content-read.service.ts` nor `entry-admin.service.ts` nor the two repositories
mention the type's `isActive`. So public pages stay up and authors can still add.

**If, and else.**

| What is different             | The answer                       | What the person sees | What they can do next                                                          |
| ----------------------------- | -------------------------------- | -------------------- | ------------------------------------------------------------------------------ |
| They expected the pages to go | 200, pages stay                  | pages still up       | unpublish the entries (06-editorial), or turn `isRoutable` off for the sitemap |
| A block type on live pages    | 200; what is placed stays placed | unchanged pages      | remove the blocks page by page                                                 |
| They look for Delete          | there is none                    | —                    | a **dead end**; a half-finished type stays in the list for ever                |

**What else changes.** Pages refreshed; no audit row, since no `config` was sent.

**Order and time.** At once.

**Can it be taken back.** `isActive: true`.

## Seen as a product

1. **Fixed (F-042):** PATCH `config` no longer writes the `sale` section: `editContentTypeDef` refuses a changed one with 422 `content.sale_rules_have_their_own_endpoint`, so sale rules are written only through the sale-rules save, which checks panel, range, capability and audits.
2. **Fixed (F-177):** a config save and a sale-rules save at the same moment both keep their change: the
   config save leaves out `sale` and keeps the section the locked row holds, and the sale-rules save
   merges only its own section (`src/repositories/content/content-type.repository.ts`
   `updateContentTypeKeepingSale`, `mergeContentTypeSale`). What is left: every other section of the
   config is still replaced whole and unsent sections are dropped
   [src/services/content/content-type-admin.service.ts:editContentTypeDef]; a client that sends the
   `version` it read gets 409 `common.changed_since_read` instead of overwriting a colleague (#95), one
   that does not still overwrites. Better would be a section-wise PATCH.
3. **Fixed (F-178):** `autoShortLink`, read by the short-link service when an entry is created
   [src/services/seo/short-link.service.ts:660, :692], is a validated section of the config
   (`config.autoShortLink`, a boolean; anything else is a 422 on that path). It is set through the API,
   kept by a config save that sends it and by every sale-rules save, and an entry created afterwards
   gets its link.
4. **Fixed (F-344):** detaching also refuses a field that a computed input, `config.inheritsFrom`, the
   breadcrumb parent or another type's reverse relation names: 409 `content.field_referenced_by_type`
   with the places (`src/services/content/content-type-admin.service.ts` `placesNamingField`). A facet
   or a variant axis is not among the places checked.
5. **Fixed (#349):** an attached field is edited where it stands (J3).
6. `isActive` promises more than it does (J6). Checked by reading; to decide: should it stop new
   entries, hide public pages, or be renamed.
7. **Fixed (F-345):** attach chooses the position inside the transaction that inserts, under the
   lock every writer of the type's positions takes, so two attaches no longer share one
   (`src/services/content/content-type-admin.service.ts` `attachFieldToType`).
8. **Fixed (F-601):** the attach scenario tells the positions as the code chooses them, the create
   scenario accepts underscores in type keys, and the PATCH scenario tells reference errors as 422 with
   the path inside the config.
9. Creating, attaching, detaching, reordering and retiring leave no audit row. Checked: the content
   controller writes one, for config [src/controllers/content/content-admin.controller.ts:143].

## Operations told here

| Operation                                           | Journey | Scenario document                                                                                   |
| --------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------- |
| `GET /admin/content-types/`                         | J1      | [scenario](../../endpoints/scenarios/admin-content/GET_admin_content_types.md)                      |
| `POST /admin/content-types/`                        | J2      | [scenario](../../endpoints/scenarios/admin-content/POST_admin_content_types.md)                     |
| `GET /admin/content-types/{id}`                     | J1      | [scenario](../../endpoints/scenarios/admin-content/GET_admin_content_types_id.md)                   |
| `PATCH /admin/content-types/{id}`                   | J5, J6  | [scenario](../../endpoints/scenarios/admin-content/PATCH_admin_content_types_id.md)                 |
| `POST /admin/content-types/{id}/fields`             | J2, J3  | [scenario](../../endpoints/scenarios/admin-content/POST_admin_content_types_id_fields.md)           |
| `PATCH /admin/content-types/{id}/fields/reorder`    | J2      | [scenario](../../endpoints/scenarios/admin-content/PATCH_admin_content_types_id_fields_reorder.md)  |
| `PATCH /admin/content-types/{id}/fields/{fieldId}`  | J3      | [scenario](../../endpoints/scenarios/admin-content/PATCH_admin_content_types_id_fields_fieldId.md)  |
| `DELETE /admin/content-types/{id}/fields/{fieldId}` | J4      | [scenario](../../endpoints/scenarios/admin-content/DELETE_admin_content_types_id_fields_fieldId.md) |
