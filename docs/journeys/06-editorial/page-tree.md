# The page tree

Some types nest: a company page with "About" under it and "Team" under that. An editor moves a page in
the tree, and the pages below come along. With composed addresses the address moves too, and the old
one must lead to the new. Reading the trail is told in [reading the site](reading-the-site.md).

## Who, and what must be true first

- **Writer** with `content.*.edit`.
- **The type has hierarchy enabled** (`05-content-model`), with a depth limit (6 unless set) and
  perhaps composed addresses. The parent is of the same type, locale and organisation.

## The map

```mermaid
flowchart TD
  pick["Pick a new parent, or none"] --> check{"Allowed?"}
  check -->|"itself, below itself, other type, locale or organisation, too deep"| no["400, says which"]
  check -->|"already there"| same["200, moved 0"]
  check -->|"yes"| move["Page and everything below move in one statement"]
  move --> addr{"Composed addresses?"}
  addr -->|"yes"| red["A redirect for every published page moved"]
  addr -->|"no"| done["Trail changes only"]
```

## Journeys

### J1. Move a page under another

**Where they are.** A tree view of one type, drawn from the list's parent ids; or the editor's "parent"
field.

1. Drag "Team" onto "About" → `PUT /admin/entries/{id}/parent` `{parentId}` (null for the top) → 200
   `{moved, path, depth, redirects}`.
2. The screen says "3 pages moved, 2 addresses redirected".

**Result.** The page and its subtree hang there.

**If, and else.**

| What is different                  | The answer                                                                                    | What the person sees                                      | What they can do    |
| ---------------------------------- | --------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ------------------- |
| Type does not nest                 | 400 `entry.hierarchy_not_enabled`                                                             | No tree at all                                            |                     |
| Onto itself / onto something below | 400 `entry.parent_is_self` / `entry.parent_would_cycle`                                       | The drop is refused                                       | Elsewhere           |
| Other type, locale, organisation   | 400 `entry.parent_wrong_type`, `entry.parent_wrong_locale`, `entry.parent_wrong_organization` | The same                                                  |                     |
| The subtree would be too deep      | 400 `entry.hierarchy_too_deep`                                                                | "At most 6 levels"                                        | Fewer levels        |
| Page or parent gone                | 404 `entry.not_found`                                                                         | Reload                                                    |                     |
| Second click, retry                | 200, moved 0                                                                                  | Nothing                                                   | Safe                |
| A draft parent                     | 200                                                                                           | The public trail of everything below shows the page alone | Publish the parent  |
| A translated site                  | 200, this locale only                                                                         | The Persian tree does not follow                          | Move the sister too |

**What else changes.** In the same transaction, redirects for the published pages whose address
changed (`07-site`); afterwards the pages are refreshed, the storefront told. **No version, no audit,
no change record.**

**Order and time.** The checks run inside the transaction without locking rows: two opposite moves in
the same instant may both pass (_unverified_ by a run). Deleting a page lifts its children to their
grandparent ([versions and trash](versions-trash-and-restore.md)); that lift writes the redirects of the
composed addresses it changes and refreshes every page below, as a move does.

**Can it be taken back.** Move it back: the redirects made for the first move are folded, not left as
a chain (_unverified_ for a full round trip).

## Seen as a product

1. **Fixed (F-385):** the lift of children at a delete computes the new composed paths and writes their
   redirects in the same transaction (`recordPathMoves`), and returns every row that was below so their
   pages are refreshed (`src/services/content/entry-hierarchy.service.ts`). Deleting a hub no longer
   breaks the addresses below it.
2. Missing: who moved a page. Nothing records it.
3. Missing: an order among siblings on the move; `sortOrder` is a separate save of the entry.
4. To decide: should sisters move together, or the screen offer it?

## Operations told here

| Operation                        | Journey | Scenario document                                                                  |
| -------------------------------- | ------- | ---------------------------------------------------------------------------------- |
| `PUT /admin/entries/{id}/parent` | J1      | [scenario](../../endpoints/scenarios/admin-content/PUT_admin_entries_id_parent.md) |
