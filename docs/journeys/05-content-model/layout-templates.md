# Layout templates

A layout template is a reusable page shape: rows of columns, and which blocks go in them. A designer
makes one from nothing, or from a page that turned out well, and an editor starts the next page from
it. Applying is a one-time copy: a page never changes because its template did. Applying itself is told
in 06-editorial; this file tells the templates.

## Who, and what must be true first

- **Operator** with `layout_templates.view`, `.create`, `.edit`, `.destroy`; in practice everyone with
  `content:manage`, read-only with `content:read`. Not asked to speak for the instance, although every
  organisation sees every template.
- Capturing also needs to reach the **page**: `content.*.view` in the page's organisation.
- Block types must exist; to capture, the page's type must have layout switched on.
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
   `q` over key and name, perhaps `contentTypeId` → whole templates, rows and blocks included, by name.
2. They open one → `GET /admin/layout-templates/{id}` → the same, for one; enough to draw a thumbnail.

**Result.** They can see each shape.

**If, and else.**

| What is different                         | The answer                                                      | What the person sees                  | What they can do next                       |
| ----------------------------------------- | --------------------------------------------------------------- | ------------------------------------- | ------------------------------------------- |
| `contentTypeId` of a page's type          | only those **pinned** to it; the ones for any type are left out | an almost empty picker                | the picker must ask twice, or filter itself |
| All were deleted                          | 200, empty                                                      | an empty screen                       | make one                                    |
| A deleted one                             | 404 `layout.template_not_found`                                 | not found                             | back                                        |
| A block names a type that is now inactive | 200, as ever                                                    | a block that cannot be placed by hand | applying copies it all the same             |
| A block's default data                    | returned whole, to every organisation's operators               | —                                     | do not type confidential text into defaults |

**What else changes.** Nothing.

**Order and time.** A read.

**Can it be taken back.** A read.

### J2. Build a template by hand

**Where they are.** "New template".

1. Key, name, perhaps a type it is for; rows by shape; blocks into columns, perhaps with default data
   → `POST /admin/layout-templates/` → **201** with all rows and their derived widths.

**Result.** It is in everyone's picker. Its rows can never be changed.

**If, and else.**

| What is different                                              | The answer                                                                                                                            | What the person sees                                             | What they can do next                                                |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------------------------------- |
| The key is taken                                               | 409 `layout.template_key_taken`                                                                                                       | on the key                                                       | another                                                              |
| The key belongs to a **deleted** one                           | the same 409, about something they cannot see                                                                                         | "taken", and it is not in the list                               | another: a **dead end** for that key                                 |
| A shape not in the list                                        | 400 on `rows.0.shape`, naming the eight                                                                                               | on that row                                                      | choose                                                               |
| More columns than the shape has                                | 400 `layout.row_column_count`                                                                                                         | a banner                                                         | fewer                                                                |
| Over 50 rows or blocks, or 4 columns                           | 400 on the list                                                                                                                       | —                                                                | —                                                                    |
| An unknown content type                                        | 422 `content.type_not_found` on `contentTypeId`                                                                                       | on the picker                                                    | reload                                                               |
| A type that does not do layout                                 | **201**                                                                                                                               | nothing                                                          | it can never be applied to that type: 400 `layout.not_enabled` there |
| Default data that its block type refuses                       | 422, the block's fields by their keys                                                                                                 | on those fields, of whichever block: the path does not say which | correct it                                                           |
| Default data on a type that is no block, or inactive           | 400 `block.type_invalid`                                                                                                              | a banner                                                         | choose another                                                       |
| A block **without** data whose type does not exist             | not checked by the service; the database's foreign key refuses and the error handler maps no database error, so a 500 (read, not run) | an error with no reason                                          | reload the block types                                               |
| A block without data whose type is not a block, or is inactive | **201**                                                                                                                               | nothing                                                          | applying copies it onto pages                                        |
| Double click, two keys alike at once                           | 409, or a 500 if both passed the check first                                                                                          | a false failure                                                  | look for the key first                                               |

**What else changes.** No audit, no event, no cache.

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

**What else changes.** Nothing audited.

**Order and time.** It takes the page as saved, not as it stands in an unsaved editor.

**Can it be taken back.** Delete it.

### J4. Rename a template, change what it is for, throw it away

**Where they are.** The template's editor.

1. → `PATCH /admin/layout-templates/{id}` with `name`, `description` or `contentTypeId` (`null`: any
   type with layout) → 200.
2. Delete → `DELETE /admin/layout-templates/{id}` → **204**.

**Result.** Pages made from it are the same to the byte.

**If, and else.**

| What is different                            | The answer                                      | What the person sees | What they can do next                                |
| -------------------------------------------- | ----------------------------------------------- | -------------------- | ---------------------------------------------------- |
| `rows` in the body                           | 400, unknown field                              | on it                | a new template: a **dead end** for a typo in a shape |
| `key` in the body                            | 400, unknown field                              | on it                | not possible                                         |
| An unknown type                              | 422 `content.type_not_found` on `contentTypeId` | on it                | reload                                               |
| Deleted meanwhile, or a second delete        | 404 `layout.template_not_found`                 | not found            | done                                                 |
| They delete a preset                         | 204; an upgrade does not bring it back          | —                    | make one like it                                     |
| An editor has the picker open and applies it | 404 for them                                    | not found            | they choose another                                  |
| Another company's operator uses it daily     | 204                                             | it vanished          | no restore                                           |

**What else changes.** Nothing audited. The row stays, hidden.

**Order and time.** Two editors: the later wins field by field.

**Can it be taken back.** The rename, yes. The deletion has no restore operation although the row is
there.

## Seen as a product

1. **Found:** a block without default data is never checked, since the check is inside the default-data
   branch [src/services/content/layout/layout-template.service.ts:331]. Applying then writes the block
   through the repository, past the check that guards placing one by hand
   [src/services/content/entry-block-admin.service.ts:66].
2. **Found:** a recipe's removal of a type counts entries and fields and not templates [src/services/content/content-type-admin.service.ts:153]; a template pinned to that type goes with it, hard, its "stay deleted" memory included [prisma/schema/content/layout.prisma:197].
3. **Found:** the list's `contentTypeId` is an exact match, so "for any type" templates are excluded
   from the question "which may I use here"
   [src/repositories/content/layout-template.repository.ts:68], while applying accepts them.
4. **Found:** the comment says the type must have layout on; the code checks that it exists
   [layout-template.service.ts:272].
5. **Found:** the key is checked and then inserted with no catch for the collision
   [layout-template.service.ts:105], so a race answers 500 (the error handler maps no database error [src/plugins/errorHandler.plugin.ts:431]); and the key has no pattern
   [src/models/content/layout-template.schemas.ts:56]: spaces and capitals are accepted, unlike every
   other key here.
6. **Found:** every organisation's operators with `content:manage` change and delete the same templates
   and no write is audited: the controller records nothing
   [src/controllers/content/layout-template.controller.ts].
7. **Found:** two scenarios promise 400 for an unknown type; it is 422
   [docs/endpoints/scenarios/admin-content/POST_admin_layout_templates.md:75;
   PATCH_admin_layout_templates_id.md:64]. The read's scenario still speaks of captured data, which
   can no longer be captured (GET_admin_layout_templates_id.md). What removing a block type that a template still uses answers is _unverified_; the database restricts it.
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
