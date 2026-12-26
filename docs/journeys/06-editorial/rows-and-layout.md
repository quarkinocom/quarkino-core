# Rows, columns and layout templates

Where a type allows layout, a page is a stack of rows, each row one to four columns, each column a
stack of blocks; a container block may hold rows of its own, one level deep. An editor builds rows,
drags blocks between columns, copies a row from another page, or starts from a ready template.

## Who, and what must be true first

- **Page builder** with `content.*.view` to see rows, `content.*.edit` to add, copy, reshape, reorder,
  arrange or apply a template, `content.*.destroy` to remove a row: the entry's own grants, as the
  blocks ask (F-399) [src/routes/admin/content-entry-layout.routes.ts:46].
- **The type has layout enabled**, otherwise every call is 400 `layout.not_enabled`.
- **Shapes:** `12`, `6-6`, `4-4-4`, `3-3-3-3`, `8-4`, `4-8`, `9-3`, `3-9`. **Limits:** 50 rows, 50
  blocks, one level of nesting.
- **Templates** are made in `05-content-model`.

## The map

```mermaid
flowchart TD
  open["Open the composition"] -->|"rows and version"| edit["Edit"]
  edit --> add["Add a row"]
  edit --> shape["Change its shape"]
  shape -->|"a column would go with blocks in it"| no1["400: move them first"]
  edit --> drag["Drag rows or blocks"]
  drag -->|"someone rearranged: 409"| open
  drag -->|"someone added or removed: 400 mismatch"| open
  edit --> copy["Copy a row from a page"]
  edit --> tpl["Apply a template"]
  tpl -->|"page not empty"| ask["Append or replace?"]
  ask -->|"replace"| gone["Present rows and blocks are destroyed"]
  edit --> del["Remove a row"]
  del -->|"not empty"| force["Ask, then force"]
```

## Journeys

### J1. Open the composition and add a row

**Where they are.** The editor, tab "Layout", with the blocks already loaded from the entry.

1. Open → `GET /admin/entries/{id}/rows` → `{rows, version}`; every row with shape, depth, the block
   that holds it, and its columns with block ids. The screen joins the ids with the blocks it has.
2. Plus, pick a shape → `POST /admin/entries/{id}/rows` `{shape, parentBlockId?}` → 201 with the row,
   at the end of its level. Its columns are the targets for adding blocks ([blocks](blocks.md)).

**Result.** An empty row.

**If, and else.**

| What is different                         | The answer                                 | What the person sees        | What they can do            |
| ----------------------------------------- | ------------------------------------------ | --------------------------- | --------------------------- |
| Layout off for the type                   | 400 `layout.not_enabled`                   | The tab should not be there | Ask whoever keeps the types |
| A page made before layout was switched on | Rows exist: each block in a full-width row | A stack                     | Start arranging             |
| Unknown shape                             | 400 `layout.shape_unknown`                 |                             |                             |
| 51st row                                  | 400 `layout.too_many_rows`                 | "50 at most"                | Remove one                  |
| Inside a block that is not a container    | 400 `layout.block_type_not_a_container`    |                             | Another block               |
| A second level of nesting                 | 400 `layout.nesting_too_deep`              |                             | Put it outside              |
| The block is gone                         | 404 `block.not_found`                      |                             | Reload                      |
| Lacks `content.*.edit`                    | 403                                        | The tab must be hidden      | Ask for the grant           |
| Second click                              | Two rows                                   |                             | Remove one                  |

**What else changes.** The page is refreshed; no version, no audit. **Order and time.** Adding does not
move `version`. **Can it be taken back.** Remove the row.

### J2. Change the shape of a row, or remove it

1. Choose another shape → `PATCH /admin/entries/{id}/rows/{rowId}` `{shape}` → 200. Columns keep their
   blocks from the left.
2. Bin → `DELETE /admin/entries/{id}/rows/{rowId}` → 204; not empty → 400 `layout.row_not_empty` with
   the number → "remove with 3 blocks?" → the same with `force=true`.

**Where they are.** A row's menu. **Result.** The new widths, or no row.

**If, and else.** Fewer columns and blocks in one that would vanish → 400
`layout.reshape_would_discard_blocks` with the number; move them first. Row gone or of another page →
404 `layout.row_not_found`. Unknown shape → 400 `layout.shape_unknown`. Lacking `content.*.destroy` → 403. A
forced removal takes nested rows with it, and the count in the refusal is only of the row's own
columns.

**What else changes.** The page is refreshed. A removal recomputes the entry's references and attachments,
so nothing is left on record for a block that no longer exists, and writes the audit row
`entry_row.write` (operation `delete`, the row, the number of blocks, whether forced) (F-398). Its
`destroyed` holds every block that went, nested rows' included: type, place, dates and data (#263), as
`entry_block.write` holds one block. There is no version.

**Order and time.** Two people on one row: the last wins, or the second meets 404.
**Can it be taken back.** Shape, yes. Removal, no; it can be rebuilt by hand from the audit row.

### J3. Drag rows and blocks around

1. Drag a row → `PATCH /admin/entries/{id}/rows/reorder` with the row ids of that level, the level's
   block if nested, and the `version` from J1 → 200 with rows and a new version.
2. Drag a block to another column → `PATCH /admin/entries/{id}/layout/arrange` with the columns that
   changed, their block ids in order, and the version → 200 the same.

**Where they are.** The composition. **Result.** What was dropped is what is stored; keep the new
version for the next drag.

**If, and else.**

| What is different                                       | The answer                          | What the person sees                                 | What they can do                                             |
| ------------------------------------------------------- | ----------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------ |
| Somebody rearranged, or saved the entry's fields, since | 409 `layout.rearrangement_conflict` | "Somebody changed this page", with their layout      | Drag again                                                   |
| Somebody added or removed a block or row since          | 400 `layout.arrangement_mismatch`   | The same sentence would be right; the status differs | Reload, drag again                                           |
| Version unreadable                                      | 400 `layout.version_invalid`        | A bug                                                |                                                              |
| A column whose row does not add up                      | 400 (from the guard)                |                                                      | Reshape the row                                              |
| The editor's own field save in another tab              | 409                                 | A conflict with themselves                           | Reload; the screen should take the version from every answer |
| Retry after a lost answer                               | 409, though the first went through  | A conflict with themselves                           | Reload and see that it is done                               |

**What else changes.** The page is refreshed; the entry's `updatedAt` moves, so the entry list re-sorts.
**Order and time.** A long drag-and-drop session should send one arrange per drop: each needs the
version of the last. **Can it be taken back.** Drag back.

### J4. Copy a row from another page

1. "Copy a row", find the page, pick the row → `POST /admin/entries/{id}/rows/copy` `{sourceRowId,
version, position?, targetBlockId?}` → 201 with how many rows and blocks were made.

**Where they are.** The composition of the receiving page. **Result.** An independent copy, nested rows
included.

**If, and else.** Source unknown, or on an entry the person may not see → the same 404. The blocks do
not satisfy the receiving organisation's rules (files of another organisation) → 422. Version old →
409 as J3. Too deep or not a container → as J1.

**What else changes.** Audit `LayoutRowCopied`. **Order and time.** The position is worked out again at
the destination. **Can it be taken back.** Remove the row.

### J5. Start from a template

1. "Templates" → choose → on an empty page `POST /admin/entries/{id}/layout/apply` `{templateId}` →
   200 `{rowsCreated, blocksCreated, mode, replacedRows, replacedBlocks}`.
2. On a page that has something the same call is 400 `layout.template_mode_required`, with how many
   rows and blocks are there → the screen asks "add below, or replace these 6 blocks?" → again with
   `mode` append or replace.

**Where they are.** The composition. **Result.** The template's rows with its sample data copied; a
later edit of the template does not reach the page.

**If, and else.** Template of another type → 400 `layout.template_not_applicable`. Template gone → 404.
Appending over the limit → 200, and a page of more than 50 rows or blocks that then refuses every
further addition. A second click on append → the template twice; on replace → once, the second replacing
the first. Network lost → read the rows before deciding.

**What else changes.** Replacing writes an audit row `LayoutReplaced` with the template and the counts,
after the write and without who did it. References and attachments are recomputed and the page is
refreshed.

**Order and time.** The removal and the building are one transaction (F-182): a failure in the middle
leaves the page as it was, and nothing is audited. A visitor never sees half a page. **Can it be taken back.** No. Duplicate the entry
first if it matters.

## Seen as a product

1. **Fixed (F-052):** `writeRow` in src/repositories/content/entry-layout.repository.ts copies a block's `requiresEntitlement`, `visibleFrom` and `visibleUntil` with its type and data, so a copy is gated as the original.
2. **Fixed (F-182):** applying a template writes in one transaction: the delete of a replace and the
   copy of every row and block, at every depth, either all happen or none does. The audit row is written
   after the write, so a replace that failed is not recorded as one that happened, and references and
   attachments are recomputed. Still true: the audit row has no actor and limits are not checked.
3. **Fixed (F-182):** a template's nested rows (those whose `parentBlockId` names a template block) are
   copied under the copy of that block, to any depth, instead of being dropped.
4. **Fixed (F-398, #263):** `deleteEntryRow` recomputes references and attachments and writes the audit
   row `entry_row.write` with the row, the number of blocks and whether it was forced
   (src/services/content/layout/layout-admin.service.ts). `destroyed` keeps every block that
   went, so the row can be rebuilt from it.
5. **Fixed (F-399):** rows ask for `content.*` grants, as blocks do
   (src/routes/admin/content-entry-layout.routes.ts:46), so a role that may add blocks sees the rows they
   are in.
6. The version is the entry's `updatedAt`: it moves for things that are not layout (a title) and does
   not move for things that are (a new row). A counter of its own would make both refusals one.
7. Missing: undo. Everything here is live on a published page.

## Operations told here

| Operation                                  | Journey | Scenario document                                                                            |
| ------------------------------------------ | ------- | -------------------------------------------------------------------------------------------- |
| `GET /admin/entries/{id}/rows`             | J1      | [scenario](../../endpoints/scenarios/admin-content/GET_admin_entries_id_rows.md)             |
| `POST /admin/entries/{id}/rows`            | J1      | [scenario](../../endpoints/scenarios/admin-content/POST_admin_entries_id_rows.md)            |
| `PATCH /admin/entries/{id}/rows/{rowId}`   | J2      | [scenario](../../endpoints/scenarios/admin-content/PATCH_admin_entries_id_rows_rowId.md)     |
| `DELETE /admin/entries/{id}/rows/{rowId}`  | J2      | [scenario](../../endpoints/scenarios/admin-content/DELETE_admin_entries_id_rows_rowId.md)    |
| `PATCH /admin/entries/{id}/rows/reorder`   | J3      | [scenario](../../endpoints/scenarios/admin-content/PATCH_admin_entries_id_rows_reorder.md)   |
| `PATCH /admin/entries/{id}/layout/arrange` | J3      | [scenario](../../endpoints/scenarios/admin-content/PATCH_admin_entries_id_layout_arrange.md) |
| `POST /admin/entries/{id}/rows/copy`       | J4      | [scenario](../../endpoints/scenarios/admin-content/POST_admin_entries_id_rows_copy.md)       |
| `POST /admin/entries/{id}/layout/apply`    | J5      | [scenario](../../endpoints/scenarios/admin-content/POST_admin_entries_id_layout_apply.md)    |
