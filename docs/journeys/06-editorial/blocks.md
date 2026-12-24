# Blocks

A page is a title, its fields, and a stack of blocks: a text, a picture, a call to action, a set of
questions. Each block has a type of its own with its own fields, and may be shown only to members or
only between two dates. This file is adding, editing, ordering and removing them; putting them side by
side is [rows and layout](rows-and-layout.md).

## Who, and what must be true first

- **Writer** with `content.*.edit` to add, change and reorder; `content.*.destroy` to remove.
- **A block type**: a content type of kind block, active (`05-content-model`). A block cannot hold
  blocks; a type declared a container may hold rows.
- **Limits:** 50 blocks an entry.

## The map

```mermaid
flowchart TD
  ed["Editor, tab Content"] --> add["Add a block"]
  add -->|"type has layout, column named"| col["Into that column"]
  add -->|"no column"| own["A full-width row of its own"]
  ed --> edit["Edit a block"]
  ed --> order["Drag to reorder"]
  ed --> del["Remove"]
  del -->|"holds rows"| force["Ask: remove them too?"]
  add --> live["On a published entry: online at once"]
  edit --> live
  order --> live
  del --> live
```

## Journeys

### J1. Add a block to the page

**Where they are.** The entry's editor; the blocks came with `GET /admin/entries/{id}`, told in
[finding and writing](finding-and-writing-entries.md).

1. Press plus, choose a type, fill its small form → `POST /admin/entries/{id}/blocks` with the block
   type, `data`, optionally `columnId`, `visibleFrom`, `visibleUntil`, `requiresEntitlement` → 200 with
   the whole entry. Not 201.
2. The screen replaces its copy of the entry and puts the cursor in the new block.

**Result.** The block is last in its column, or in a new row at the end.

**If, and else.**

| What is different                                                       | The answer                        | What the person sees                  | What they can do                                                               |
| ----------------------------------------------------------------------- | --------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------ |
| Half-filled                                                             | 422 `validation.failed`, by field | Errors in the form; nothing was saved | Complete it. There is no half-done block: a page's draft text can be lost here |
| Unknown, inactive, or not a block type                                  | 400 `block.type_invalid`          | "This kind was removed"               | Reload the list of kinds                                                       |
| 51st                                                                    | 400 `block.too_many`              | "50 at most"                          | Merge, or remove                                                               |
| A block inside a block                                                  | 400 `block.no_nesting`            |                                       | Nest a row instead, if the type is a container                                 |
| The column was removed by somebody                                      | 404 `layout.column_not_found`     | "That column is gone"                 | Reload                                                                         |
| Until before from                                                       | 400 `block.window_backwards`      | Error at the dates                    | Correct                                                                        |
| A file of the root organisation only, on a page of another organisation | 422                               | "This file does not exist"            | Pick a file of the page's own organisation (F-051)                             |
| Entry gone or out of reach                                              | 404 `entry.not_found`             |                                       | Leave                                                                          |
| Second click, retry                                                     | Two blocks                        | The same block twice                  | Remove one. Disable the button                                                 |

**What else changes.** References and attachments of the entry are recomputed; its pages refreshed and
the storefront told. One audit row `entry_block.write` (operation `create`, the block, the data after).
**No version and no change record**: blocks are outside the entry's version snapshot. On a published
entry the block is online when the answer arrives.

**Order and time.** Two editors adding at once both succeed; the order is by arrival.

**Can it be taken back.** Remove it.

### J2. Change a block, or when it is seen

1. Edit and save → `PATCH /admin/entries/{id}/blocks/{blockId}` with the whole `data`; visibility keys
   left out stay, `null` clears → 200 with the entry.

**Where they are.** The block's form. **Result.** The block is what was sent.

**If, and else.** As J1, and: the block is not on this entry → 404 `block.not_found`. A block's fields the
writer may not see are not in what they were given; they keep their stored value, and sending one of
them is refused with 422 `validation.failed` on that field (F-181, below). Two editors of one block → the last save wins, silently. Only one date
sent → judged against the stored other one: a change that would cross it is 400
`block.window_backwards` (F-373).

**What else changes.** As J1; the audit row carries operation `update` with the data before and after. **Order and time.** A block's start or end needs no job: the stored page
expires at the next such moment [src/services/content/content-page.service.ts]. The storefront's own
cache is **not** told at that moment, so a page it keeps shows the block when it next asks.
**Can it be taken back.** By typing the old text, read from the audit row's `before`. Versions do not have
it.

### J3. Put the blocks in another order

1. Drag → `PATCH /admin/entries/{id}/blocks/reorder` with all block ids in order → 200.

**Where they are.** The stack. **Result.** The order sent is the order shown.

**If, and else.** The list is not exactly the present blocks, because somebody added or removed one
meanwhile → 400 `block.id_set_mismatch`; the screen reloads and the drag is lost. Two people drag at
once → the last wins, no conflict: this call has no version, unlike the row calls. Same order again
→ 200.

**What else changes.** As J1; the audit row carries operation `reorder` and the ids in their new order.
**Order and time.** This orders blocks within the entry; with layout on,
moving between columns is the arrange call of [rows and layout](rows-and-layout.md).
**Can it be taken back.** Drag back.

### J4. Remove a block

1. Bin, confirm → `DELETE /admin/entries/{id}/blocks/{blockId}` → 200 with the entry.
2. If it holds rows → 400 `layout.block_contains_rows` with how many → "remove it and everything in
   it?" → the same with `force=true`.

**Where they are.** The stack. **Result.** The block is gone for good. Its row stays, empty.

**If, and else.** Already gone → 404 `block.not_found`; treat as done. Lacking `content.*.destroy` →
403: a writer may add but not remove; hide the bin. A missing session, step-up: see the
[README](README.md).

**What else changes.** As J1; the audit row carries operation `delete` and the data before. **Order and
time.** No trash, no version. **Can it be taken back.** No.
The screen should keep the removed data in memory and offer "undo" by adding it again (at the end, and
with a new id).

## Seen as a product

1. **Fixed (F-051):** a block's files are checked against the page's own organisation, as the entry's other fields are. `addBlockToEntry` and `updateEntryBlock` in src/services/content/entry-block-admin.service.ts pass `entry.organizationId` to `validateBlockData`.
2. **Fixed (F-181):** a block update puts back, from the stored block, every field the editor may not
   write: those the block type's own permissions withhold and the keys the page's type withholds (the
   page read hides blocks' data by those names). A restricted editor's save keeps what they could not
   see; a submitted value for such a key is refused, as on the entry.
3. **Fixed (F-373):** `visibilityOf` judges the period on the dates the block will have after the save,
   the stored ones merged with the body, so a change of one end cannot cross the other
   (`src/services/content/entry-block-admin.service.ts`).
4. **Partly fixed (F-374):** every add, change, removal and reorder writes the audit row
   `entry_block.write` with the operation, the block and the data before and after (`auditBlock` in
   `src/services/content/entry-block-admin.service.ts`), so "who removed the banner" is answered. Left on
   purpose: blocks stay outside the entry's version snapshot, so there is still no version, no change
   record, and rolling the entry back brings no block back (recorded in `docs/api-versioning.md`,
   "entries, blocks, layouts, albums, user posts, prices and reads, round 2").
5. Missing: a draft of the composition. Everything in this file is live editing.
6. Missing: a version token on reorder, as rows have.
7. A row left empty by J4 is invisible on some sites and a gap on others; the screen should offer to
   remove it.

## Operations told here

| Operation                                     | Journey | Scenario document                                                                             |
| --------------------------------------------- | ------- | --------------------------------------------------------------------------------------------- |
| `POST /admin/entries/{id}/blocks`             | J1      | [scenario](../../endpoints/scenarios/admin-content/POST_admin_entries_id_blocks.md)           |
| `PATCH /admin/entries/{id}/blocks/{blockId}`  | J2      | [scenario](../../endpoints/scenarios/admin-content/PATCH_admin_entries_id_blocks_blockId.md)  |
| `PATCH /admin/entries/{id}/blocks/reorder`    | J3      | [scenario](../../endpoints/scenarios/admin-content/PATCH_admin_entries_id_blocks_reorder.md)  |
| `DELETE /admin/entries/{id}/blocks/{blockId}` | J4      | [scenario](../../endpoints/scenarios/admin-content/DELETE_admin_entries_id_blocks_blockId.md) |
