# Menu items

The lines of a [menu](menus.md): a label with an address, or a heading with none, up to three levels
deep. An editor adds them, drags them, hides the winter sale, and takes out what is over.

## Who, and what must be true first

- **Changing a line of a menu is only for an operator who speaks for the instance (#222):** acting in its own organisation, or holding the permission for every one. Anyone else is 403 `organization.instance_only`; reading stays open.
- **Editor**: adding needs `menus.create`, changing and ordering `menus.edit`, removing `menus.destroy`.
- The menu exists, and the `menus` feature is on (404 otherwise).
- A target inside the site is a **path typed as text**, not a link to an entry. A target outside is a
  full `https` address. For an icon from the library, the asset belongs to the root organisation.

## The map

```mermaid
flowchart TD
  kind{"linkType"} -->|"INTERNAL"| int["href is a path of this site"]
  kind -->|"EXTERNAL"| ext["href is a full address"]
  kind -->|"NONE"| head["heading, href must be empty"]
  int --> save["Saved, last among its siblings"]
  ext --> save
  head --> save
  save --> move["Dragged: another parent, or another place"]
  move -->|"below itself, other menu, fourth level"| no["400"]
  move --> save
  save --> hide["isActive false: it and all below vanish"]
  save --> del["Deleted: it and all below, for ever"]
```

**What else it tells.** Each line added, changed, moved, reordered or taken out states
`content.menu.changed` for its menu (`change: items`), in the same transaction
([webhooks](../../webhooks.md#the-events-a-storefront-rebuilds-on)).

## Journeys

### J1. Add a line

**Where they are.** The tree of one menu, with a "plus" at the end of each level.

1. Type "About us", choose "page of this site", type `/about` →
   `POST /admin/menus/{id}/items` `{label, linkType, href, parentId?, target?, rel?, iconSlug? or
iconAssetId?, config?, isActive?}` → 201 with the item, last among its siblings.
2. The screen puts it at the end of its level and keeps the form open for the next.

**Result.** The storefront shows the line at its next read.

**If, and else.**

| What is different                         | The answer                                                                                 | What the person sees        | What they can do                                                                 |
| ----------------------------------------- | ------------------------------------------------------------------------------------------ | --------------------------- | -------------------------------------------------------------------------------- |
| No address given                          | 422 `menu.link_requires_href`                                                              | The address field           | Type one, or make it a heading                                                   |
| A heading with an address                 | 422 `menu.a_none_heading_item_must_not`                                                    | The address field           | Empty it                                                                         |
| A full address as a page of this site     | 422 `menu.href_must_be_internal`                                                           | The address field           | Switch the kind: the screen can guess it                                         |
| A path as an outside link                 | 422 `menu.href_must_be_external`                                                           | The same                    | The same                                                                         |
| `javascript:`, `ftp:`, a name in the host | 422 `menu.href_scheme_not_allowed`, `menu.href_has_userinfo`                               | The same                    | Correct it                                                                       |
| Not an address at all, or too long        | 422 `menu.href_malformed`, `menu.href_not_a_path`, `menu.href_empty`, `menu.href_too_long` | The same                    | Correct it                                                                       |
| Both icons                                | 422 `menu.provide_either_iconslug_or_iconassetid_not`                                      | The icon field              | One of the two                                                                   |
| The icon file is another organisation's   | 422 `menu.iconassetid_does_not_reference_a_known`                                          | The icon field              | Upload it in the root organisation; an editor without access there: **dead end** |
| A fourth level                            | 400 `menu.too_deep`                                                                        | The line is refused         | Put it higher                                                                    |
| A parent of another menu, or gone         | 400 `menu.parent_item_does_not_belong_to`                                                  | Reload                      |                                                                                  |
| The menu is gone                          | 404 `menu.menu_not_found`                                                                  | Back to the list            |                                                                                  |
| A path nobody answers                     | 201                                                                                        | Nothing is checked          | It appears among the [broken addresses](broken-addresses.md) once clicked        |
| Second click, retry after a lost answer   | 201 twice                                                                                  | The line stands there twice | Delete one                                                                       |
| Persian label                             | 201                                                                                        | Shown as written            | The address stays whatever is typed, Persian slugs included                      |

**What else changes.** Audit row with the menu's id; the menu's public answer is dropped.

**Order and time.** Two editors adding at one moment both end up at the end; the place is taken inside a
transaction.

**Can it be taken back.** Delete it, or hide it.

### J2. Change a line, or hide it

1. Edit the label, the address, the window, the icon, or switch off →
   `PATCH /admin/menus/{id}/items/{itemId}` with what changed → 200 with the item.
2. Turn a link into a heading: send `linkType: NONE` **and** `href: null` in one patch.

**Result.** Shown at the next read. Off hides everything below it as well.

**If, and else.**

| What is different                                 | The answer                              | What the person sees                                                      | What they can do             |
| ------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------- | ---------------------------- |
| Link to heading without emptying the address      | 422 `menu.a_none_heading_item_must_not` | An address error on a form that hides the address                         | The screen sends null itself |
| Only the label changes, the stored address is old | 422 as in J1                            | An error about a field not touched: every patch checks the stored address | Correct the address too      |
| Nothing in the patch                              | 400, field `_`                          | Nothing to save                                                           |                              |
| Item of another menu, or gone                     | 404 `menu.menu_item_not_found`          | Reload                                                                    |                              |
| A colleague changed it                            | 200                                     | Last writer wins, per field                                               |                              |

**What else changes.** Audit row, cache dropped.

**Order and time.** When a patch holds both `parentId` and other fields, the move and the fields are one
write in one transaction: it lands whole or not at all [src/services/menu/menu-item-admin.service.ts].

**Can it be taken back.** The opposite patch.

### J3. Drag a line elsewhere

1. Onto another parent → `PATCH /admin/menus/{id}/items/{itemId}` `{parentId}` (null for the top) → it
   goes **last** among its new siblings.
2. To the place dropped at → `PATCH /admin/menus/{id}/items/reorder` `{parentId?, orderedItemIds}` with
   **all** siblings of that level in order → 200 with the whole menu; the screen draws from it.

**Result.** The order is 0, 1, 2 … on that level.

**If, and else.**

| What is different                               | The answer                                   | What the person sees                                     | What they can do                      |
| ----------------------------------------------- | -------------------------------------------- | -------------------------------------------------------- | ------------------------------------- |
| One sibling missing, one extra, one twice       | 400 `menu.all_ids_must_be_existing_siblings` | "The menu changed meanwhile": nothing moved              | Reload the menu and drag again        |
| Onto itself                                     | 400 `menu.an_item_cannot_be_its_own`         | The drop is refused                                      |                                       |
| Below one of its own children                   | 400 `menu.cannot_move_an_item_under_its`     | The drop is refused                                      |                                       |
| With its children it would be too deep          | 400 `menu.too_deep`                          | The drop is refused                                      | Fewer levels                          |
| The first call went through, the second did not | 200, then an error or silence                | The line hangs at the end of the new level               | Drag again: nothing is lost           |
| More than 500 siblings, or none                 | 400 `REQUEST_VALIDATION`                     |                                                          | Never from a drag                     |
| Right to left                                   | 200                                          | "Before" and "after" are reversed on screen, not in data | Map the drop by the writing direction |
| Keyboard only                                   | the same two calls                           | "Move up, move down, move in, move out"                  | Build them beside the drag            |

**What else changes.** Audit: the move under the item; the ordering under the menu (target type menu),
with the parent and the ids in their new order.

**Order and time.** Two editors ordering the same level: the same set of items, the later order stands
silently; a set that differs, the loser is refused.

**Can it be taken back.** Order again. The earlier order is not kept.

### J4. Take a line out

1. Delete, confirm with the number of lines below → `DELETE /admin/menus/{id}/items/{itemId}` → 204.

**Result.** The line and everything below it are gone.

**If, and else.**

| What is different      | The answer                     | What the person sees | What they can do      |
| ---------------------- | ------------------------------ | -------------------- | --------------------- |
| Second click           | 404 `menu.menu_item_not_found` | Treat as done        |                       |
| It had nine lines      | 204, no second question        | All nine gone        | Move them out first   |
| Holder may not destroy | 403                            | No delete button     | Hide the line instead |

**What else changes.** Audit row with item and menu; cache dropped. The icon file remains.

**Order and time.** A colleague's drag at this moment is refused (the set differs).

**Can it be taken back.** No. Hiding is the reversible way; offer it first.

## Seen as a product

1. Works well: a partial or stale order cannot scramble a menu. Checked.
2. **Fixed (F-620):** the ordering is audited against the menu itself, with `parentId` and
   `orderedItemIds` (`src/controllers/menu/admin-menu.controller.ts` `patchReorder`).
3. **Fixed (F-409):** `moveMenuItem` writes the new parent, its position and the patch's other fields in
   one transaction (`src/services/menu/menu-item-admin.service.ts` `updateItemForAdmin`).
4. Trip: an item is a path in text. When the page's slug changes, the menu keeps the old path and lives
   by the automatic [redirect](redirects.md), one extra step for every visitor for ever. When the page is
   unpublished the menu shows a dead line, and nobody is told. The [link check](link-checks.md) does not
   read menus.
5. Missing: a picker of entries, terms and products that stores the reference.
6. Missing: move with a position in one call; today it is two.
7. Missing: a window of time for a line ("until 31 January").
8. To decide: should the icon be allowed from the acting organisation's library?

## Operations told here

| Operation                                 | Journey | Scenario document                                                                       |
| ----------------------------------------- | ------- | --------------------------------------------------------------------------------------- |
| `POST /admin/menus/{id}/items`            | J1      | [scenario](../../endpoints/scenarios/admin-menus/POST_admin_menus_id_items.md)          |
| `PATCH /admin/menus/{id}/items/{itemId}`  | J2, J3  | [scenario](../../endpoints/scenarios/admin-menus/PATCH_admin_menus_id_items_itemId.md)  |
| `PATCH /admin/menus/{id}/items/reorder`   | J3      | [scenario](../../endpoints/scenarios/admin-menus/PATCH_admin_menus_id_items_reorder.md) |
| `DELETE /admin/menus/{id}/items/{itemId}` | J4      | [scenario](../../endpoints/scenarios/admin-menus/DELETE_admin_menus_id_items_itemId.md) |
