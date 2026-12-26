# Layout templates

A layout template is a reusable page shape: rows of columns, and which blocks go in them. A designer
makes one from nothing, or from a page that turned out well, and an editor starts the next page from
it. Applying is a one-time copy: a page never changes because its template did. Applying itself is told
in 06-editorial; this file tells the templates.

## Who, and what must be true first

- **Operator** with `layout_templates.view`, `.create`, `.edit`, `.destroy`; in practice everyone with
  `content:manage`, read-only with `content:read`. Every write also asks the operator to speak for the
  instance (acting in the root organisation, or holding the permission with `:all_orgs`), since every
  organisation sees every template; otherwise 403 `layout.templates_are_the_instances` (F-041).
- Capturing also needs to reach the **page**: `content.*.view` in the page's organisation.
- Block types must exist; to capture, or to pin a template to a type, the type must have layout
  switched on.
- Eight shapes, of twelve columns: `12`, `6-6`, `4-4-4`, `3-3-3-3`, `8-4`, `4-8`, `9-3`, `3-9`. At most
  50 rows, 50 blocks a column.
- A fresh instance has four presets, marked `isSeeded`; a preset that was deleted is not brought back.

## The map

```mermaid
flowchart LR
  scratch["Built by hand"] -->|"POST"| tpl["Template"]
  page["A page that worked"] -->|"capture: shape only, top level"| tpl
  seed["Presets"] --> tpl
  tpl -->|"PATCH name, description, type"| tpl
  tpl -->|"change its rows"| none["no operation"]
  tpl -->|"apply, in 06-editorial"| copy["rows copied into a page"]
  copy -.-|"never linked back"| tpl
  tpl -->|"DELETE"| gone["hidden for ever;<br/>its key stays taken"]
```

## Journeys

### J1. Choose among the templates

**Where they are.** The layout templates screen, or the picker when starting a page.

1. It opens → `GET /admin/layout-templates/` with `page`, `pageSize`, `sort` (name, key, createdAt),
   `q` over key and name, perhaps `contentTypeId` (what may be used for that type), `forAnyType` or
   `isSeeded` (shipped with the instance, or made here) → whole templates, rows and blocks included, by
   name, each with its type's name.
2. They open one → `GET /admin/layout-templates/{id}` → the same, for one; enough to draw a thumbnail.

**Result.** They can see each shape.

**If, and else.**

| What is different                         | The answer                                        | What the person sees                  | What they can do next                       |
| ----------------------------------------- | ------------------------------------------------- | ------------------------------------- | ------------------------------------------- |
| `contentTypeId` of a page's type          | those pinned to it and those for any type (F-354) | every template that may be applied    | —                                           |
| All were deleted                          | 200, empty                                        | an empty screen                       | make one                                    |
| A deleted one                             | 404 `layout.template_not_found`                   | not found                             | back                                        |
| A block names a type that is now inactive | 200, as ever                                      | a block that cannot be placed by hand | applying copies it all the same             |
| A block's default data                    | returned whole, to every organisation's operators | —                                     | do not type confidential text into defaults |

**What else changes.** Nothing.

**Order and time.** A read.

**Can it be taken back.** A read.

### J2. Build a template by hand

**Where they are.** "New template".

1. Key, name, perhaps a type it is for; rows by shape; blocks into columns, perhaps with default data
   → `POST /admin/layout-templates/` → **201** with all rows and their derived widths.

**Result.** It is in everyone's picker. Its rows can never be changed.

**If, and else.**

| What is different                                                                  | The answer                                                                                        | What the person sees                                             | What they can do next                       |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------- |
| The key is taken                                                                   | 409 `layout.template_key_taken`                                                                   | on the key                                                       | another                                     |
| A key with a capital, a space or another sign                                      | 400 on `key`: lower-case letters, digits, `_` and `-`, a letter first                             | beside the key                                                   | correct it                                  |
| A tenant operator, not acting for the instance                                     | 403 `layout.templates_are_the_instances`                                                          | a refusal                                                        | ask an operator of the root organisation    |
| The key belongs to a **deleted** one                                               | the same 409, about something they cannot see                                                     | "taken", and it is not in the list                               | another: a **dead end** for that key        |
| A shape not in the list                                                            | 400 on `rows.0.shape`, naming the eight                                                           | on that row                                                      | choose                                      |
| More columns than the shape has                                                    | 400 `layout.row_column_count`                                                                     | a banner                                                         | fewer                                       |
| Over 50 rows or blocks, or 4 columns                                               | 400 on the list                                                                                   | —                                                                | —                                           |
| An unknown content type                                                            | 422 `content.type_not_found` on `contentTypeId`                                                   | on the picker                                                    | reload                                      |
| A type that does not do layout                                                     | 422 `layout.not_enabled` on `contentTypeId` (F-602)                                               | on the picker                                                    | turn layout on for the type, or pin to none |
| Default data that its block type refuses                                           | 422, the block's fields by their keys                                                             | on those fields, of whichever block: the path does not say which | correct it                                  |
| Default data on a type that is no block, or inactive                               | 400 `block.type_invalid`                                                                          | a banner                                                         | choose another                              |
| A block **without** data whose type does not exist, is not a block, or is inactive | 400 `block.type_invalid`: every block is checked (F-352)                                          | a banner                                                         | choose another                              |
| Double click, two keys alike at once                                               | the second answers 409 `layout.template_key_taken`, also when both passed the check first (F-355) | a false failure                                                  | look for the key first                      |

**What else changes.** Audit `layout_template.write` (`operation: create`, the key and the name). No event, no cache.

**Order and time.** Block types first. All rows are written in one go.

**Can it be taken back.** Delete it, losing the key.

### J3. Make a template from a page

**Where they are.** A page they like (06-editorial), "save layout as template".

1. Key and name → `POST /admin/layout-templates/capture` with `entryId` → **201**, pinned to the page's
   type. Structure only: which block types, in which columns; none of the words.

**Result.** A template. The page is untouched.

**If, and else.**

| What is different                                       | The answer                                     | What the person sees  | What they can do next                                 |
| ------------------------------------------------------- | ---------------------------------------------- | --------------------- | ----------------------------------------------------- |
| The page is another organisation's, or hidden from them | 404 `entry.not_found`, not 403                 | not found             | —                                                     |
| The type has no layout                                  | 400 `layout.not_enabled`                       | a banner              | turn it on ([content-types.md](content-types.md), J5) |
| Rows inside container blocks                            | left out: the container is captured as a shell | fewer rows            | place them again after applying                       |
| An empty page                                           | 201, an empty template                         | a template of nothing | delete it                                             |
| `includeData`                                           | 400, unknown field                             | —                     | by design: a template is everybody's                  |
| The key is taken, or was                                | 409 `layout.template_key_taken`                | on the key            | another                                               |
| It should serve any type                                | it is pinned                                   | —                     | J4, set the type to none                              |

**What else changes.** Audit `layout_template.write` (`operation: capture`, and the page it came from).

**Order and time.** It takes the page as saved, not as it stands in an unsaved editor.

**Can it be taken back.** Delete it.

### J4. Rename a template, change what it is for, throw it away

**Where they are.** The template's editor.

1. → `PATCH /admin/layout-templates/{id}` with `name`, `description` or `contentTypeId` (`null`: any
   type with layout) → 200.
2. Delete → `DELETE /admin/layout-templates/{id}` → **204**.

**Result.** Pages made from it are the same to the byte.

**If, and else.**

| What is different                              | The answer                                      | What the person sees | What they can do next                                |
| ---------------------------------------------- | ----------------------------------------------- | -------------------- | ---------------------------------------------------- |
| `rows` in the body                             | 400, unknown field                              | on it                | a new template: a **dead end** for a typo in a shape |
| `key` in the body                              | 400, unknown field                              | on it                | not possible                                         |
| An unknown type                                | 422 `content.type_not_found` on `contentTypeId` | on it                | reload                                               |
| A type with layout off                         | 422 `layout.not_enabled` on `contentTypeId`     | on it                | turn layout on for the type first                    |
| Deleted meanwhile, or a second delete          | 404 `layout.template_not_found`                 | not found            | done                                                 |
| They delete a preset                           | 204; an upgrade does not bring it back          | —                    | make one like it                                     |
| An editor has the picker open and applies it   | 404 for them                                    | not found            | they choose another                                  |
| A tenant operator, not acting for the instance | 403 `layout.templates_are_the_instances`        | a refusal            | ask an operator of the root organisation             |

**What else changes.** Audit `layout_template.write` (`operation: update` with the fields sent, or
`delete`). The row stays, hidden.

**Order and time.** Two editors: the later wins field by field.

**Can it be taken back.** The rename, yes. The deletion has no restore operation although the row is
there.

## Seen as a product

1. **Fixed (F-352):** every block's type is checked at save, with or without default data, and again
   when the template is applied: a block type that is missing, not a block, or inactive is 400
   `block.type_invalid` (`src/services/content/layout/layout-template.service.ts` `resolveRows`,
   `applyTemplateToEntry`).
2. **Fixed (F-353):** a recipe's removal of a type counts the templates pinned to it: 409
   `content.type_in_use` with `templates` (`src/services/content/content-type-admin.service.ts`
   `removeContentType`).
3. **Fixed (F-354):** the list's `contentTypeId` also lists the "for any type" templates
   (`src/repositories/content/layout-template.repository.ts`, `OR contentTypeId null`).
4. **Fixed (F-602):** pinning a template to a type with layout off is 422 `layout.not_enabled` on
   `contentTypeId` (`layout-template.service.ts` `requireApplicableType`).
5. **Fixed (F-355):** the insert's collision is caught and answers 409 `layout.template_key_taken`, and
   the key follows the type-key pattern `^[a-z][a-z0-9_-]*$`
   (`src/models/content/layout-template.schemas.ts`).
6. **Fixed (F-041):** writes ask the operator to speak for the instance: 403
   `layout.templates_are_the_instances` for a tenant's operator. **Fixed (#341):** every write to a
   template is audited, `layout_template.write` with its `operation`
   (`src/controllers/content/layout-template.controller.ts`); only a replacing apply was.
7. **Fixed (F-603):** the create and update scenarios say 422 for an unknown type, and the read's
   scenario says capture carries structure only. What removing a block type that a template still uses
   answers is _unverified_; the database restricts it.
8. Applying is gated by `content_types.edit`, not by the right to edit pages
   [src/routes/admin/content-entry-layout.routes.ts:46]: an editor of pages who may not edit types
   cannot start from a template. Told in 06-editorial; noted because it decides who these are for.
9. To decide: editing rows, and a restore for deleted ones. Both are cheap beside making anew under an
   ever-worse key.

## Operations told here

| Operation                              | Journey | Scenario document                                                                          |
| -------------------------------------- | ------- | ------------------------------------------------------------------------------------------ |
| `GET /admin/layout-templates/`         | J1      | [scenario](../../endpoints/scenarios/admin-content/GET_admin_layout_templates.md)          |
| `POST /admin/layout-templates/`        | J2      | [scenario](../../endpoints/scenarios/admin-content/POST_admin_layout_templates.md)         |
| `POST /admin/layout-templates/capture` | J3      | [scenario](../../endpoints/scenarios/admin-content/POST_admin_layout_templates_capture.md) |
| `DELETE /admin/layout-templates/{id}`  | J4      | [scenario](../../endpoints/scenarios/admin-content/DELETE_admin_layout_templates_id.md)    |
| `GET /admin/layout-templates/{id}`     | J1      | [scenario](../../endpoints/scenarios/admin-content/GET_admin_layout_templates_id.md)       |
| `PATCH /admin/layout-templates/{id}`   | J4      | [scenario](../../endpoints/scenarios/admin-content/PATCH_admin_layout_templates_id.md)     |
