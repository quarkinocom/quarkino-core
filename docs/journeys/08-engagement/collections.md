# Collections

A collection is a shelf somebody arranged by hand: "start here", "our authors", "five pieces on one
subject". It holds entries, taxonomy terms and people, in an order, and the site reads it by its key.
It is not the shop's collection of products, which is in
[browsing the shop](../09-catalogue/browsing-the-shop.md).

## Who, and what must be true first

- **Curator** with `collections.list`, `.view`, `.create`, `.edit`, `.destroy`. Adding, removing and
  reordering members are edits. The content capabilities carry these.
- **No switch, no draft, no schedule.** A collection is live from the moment it exists.
- **Scope:** the acting organisation, or all with `:all_orgs`; a foreign one is 404
  `collection.not_found`. A member must be of the collection's organisation and visible to the curator.
- **Visitor:** nobody needs a session. The site's storefront key decides whose shelf a key names; without
  one it is the root organisation's.

## The map

```mermaid
flowchart TD
  C["Make: key, title, purpose"] --> A["Add members"]
  A --> O["Arrange"]
  O -->|"somebody else changed it"| RE["Reload, arrange again"]
  RE --> O
  O --> S["Site reads by key"]
  S --> V{"per member: visible to this reader, in this language"}
  V -->|"yes"| SHOW["Shown, numbered without gaps"]
  V -->|"no"| SKIP["Left out, and not counted"]
  E["Entry unpublished, deleted, gated"] --> V
```

**What else it tells.** Every write here (make, rename, delete, add, remove, arrange) states
`content.collection.changed` with the collection's id, key and organisation and which kind of
change, in the same transaction; a write refused or rolled back states nothing. A subscribed
storefront rebuilds the shelf on it ([webhooks](../../webhooks.md#the-events-a-storefront-rebuilds-on)).

## Journeys

### J1. Make a shelf and fill it

**Where they are.** In "Collections".

1. See what exists → `GET /admin/collections/?q=start&sort=title` → key, title, purpose, number of members.
2. Make one → `POST /admin/collections/` with `key` (`start-here`, up to 64), `title` (200), `purpose`
   (1 000) → 201.
3. Pick the first member in the entry picker, the term picker or the people picker →
   `POST /admin/collections/{id}/items` with its type and id → 201, at the end.
4. Repeat. Each is one call.
5. See the shelf → `GET /admin/collections/{id}/items?page=1&pageSize=100` → in order: `id`, `position`,
   `memberType`, `memberId`, `name`, `visible`. `name` is an entry's title, a term's name in the reader's
   language, or a person's name for a curator who may read accounts. It is null for a member that is gone or
   that the curator may not read.

**Result.** The site shows what is visible at once. `visible: false` is a mark for "a visitor cannot see
this now": a draft may be added in advance.

**If, and else.**

| What is different                                                        | Answer                                        | What the curator sees                           | What they can do next                |
| ------------------------------------------------------------------------ | --------------------------------------------- | ----------------------------------------------- | ------------------------------------ |
| The key is taken in this organisation                                    | 409 `collection.key_exists`                   | Taken                                           | Another key: it can never be changed |
| The member is missing, deleted, a template, foreign, or hidden from them | 422 `collection.member_not_found`, `memberId` | Not a member                                    | Choose another                       |
| Already there                                                            | 409 `collection.member_exists`                | Already there                                   | —                                    |
| The same piece in another language                                       | 409 `collection.member_exists`                | The piece is already on the shelf, by a sister  | —                                    |
| Two curators add at once                                                 | 201, 201                                      | The order is whichever came first               | Arrange                              |
| More than 100 members                                                    | 200                                           | Pages, and the screen needs every id to arrange | Read all pages                       |

**What else changes.** Audit `CollectionCreated`, `CollectionMemberAdded`.

**Order and time.** The end is the highest position plus one; a collision is tried again three times.

**Can it be taken back.** By removing.

### J2. Arrange, rename, take one out

**Where they are.** On the shelf, dragging.

1. Open → `GET /admin/collections/{id}` → with `version`, an opaque mark of the arrangement; and its members (J1).
2. Drop → `PATCH /admin/collections/{id}/order` with `{version, itemIds: [every member, in the
new order]}` → 200 with the new version.
3. Rename → `PATCH /admin/collections/{id}` with `title` or `purpose` → 200; the version moves.
4. Take one out → `DELETE /admin/collections/{id}/items/{itemId}` → 204; the rest close up, from the
   position read under the collection's row lock.

**Result.** The order is whole or unchanged, never half.

**If, and else.**

| What is different                      | Answer                                 | What the curator sees                     | What they can do next |
| -------------------------------------- | -------------------------------------- | ----------------------------------------- | --------------------- |
| Somebody arranged or renamed meanwhile | 409 `collection.version_conflict`      | Reload; the drag is lost                  | Reload, drag again    |
| Somebody added one meanwhile           | 400 `collection.arrangement_missing`   | The arrangement is not complete           | Reload                |
| Somebody removed one meanwhile         | 400 `collection.arrangement_unknown`   | One is unknown                            | Reload                |
| One id twice                           | 400 `collection.arrangement_duplicate` | A fault of the client                     | —                     |
| The version is not a date              | 400 `collection.version_invalid`       | A fault of the client                     | —                     |
| The item is gone                       | 404 `collection.item_not_found`        | Done already                              | Reload                |
| The text is cached                     | 200                                    | The site shows the old order for a minute | Wait                  |

**What else changes.** Audit `CollectionReordered`, `CollectionUpdated`, `CollectionMemberRemoved`. The
earlier order is not kept.

**Order and time.** Adding and removing do not move the version; the completeness check catches them
instead, so a conflict can look like a mistake (400) and be one only sometimes.

**Can it be taken back.** By arranging again. A removal, by adding: to the end.

### J3. Remove a shelf

1. `DELETE /admin/collections/{id}` → 204.

**Where they are.** In the list. **Result.** The shelf and its membership are gone; the members are not
touched. The site's call answers 404.

**If, and else.**

| What is different           | Answer                     | What the curator sees                           | What they can do next           |
| --------------------------- | -------------------------- | ----------------------------------------------- | ------------------------------- |
| A page of the site reads it | 204                        | Nothing: a collection does not know its readers | Make it again with the same key |
| Pressed twice               | 404 `collection.not_found` | Done                                            | —                               |

**What else changes.** Audit `CollectionDeleted` with the key and the number of members.
**Order and time.** At once. **Can it be taken back.** No: hard, without a trash.

### J4. The site shows a shelf

**Where they are.** On the home page, in Persian.

1. `GET /collections/start-here?page=1&pageSize=20` with the reader's language → the collection (`key`,
   `title`; the editor's `purpose` is not published) and items: `ordinal`, and an entry
   `{id, title, slug, locale, typeKey, path, image}` (`path` its address as the
   sitemap states it; `image` the picture its card shows as an asset, else its social image, or null; a product also
   carries `price`, `priceFrom`, `pricesVary` and `availability`, its card's, in the shop's currency), a term `{id, name, slug, taxonomyKey}`, or a person
   `{id, displayName, avatarUrl, deleted}`; `total`.

**Result.** Only what this reader may see, numbered 1, 2, 3 without gaps, with a total that counts the
same set: how many are hidden cannot be read from it.

**If, and else.**

| What is different                                                  | Answer                     | What the reader sees                                                                 | What they can do next |
| ------------------------------------------------------------------ | -------------------------- | ------------------------------------------------------------------------------------ | --------------------- |
| A piece is not translated                                          | 200                        | It is left out, not shown in another language                                        | —                     |
| Two sisters of one piece are members (stored before the check)     | 200                        | The piece once, at the place of the member stored first, in the reader's language    | —                     |
| A piece for members                                                | 200                        | Left out for a guest, shown to who holds the entitlement in the piece's organisation | Sign in               |
| A piece in early access, or published after a lapsed member's term | 200                        | Left out for whoever its own page refuses, and not in `total` (#336)                 | Wait, or renew        |
| A person without an approved, public profile                       | 200                        | Left out                                                                             | —                     |
| Everything is hidden                                               | 200, empty                 | An empty rail; the client should draw nothing                                        | —                     |
| No such key in this organisation                                   | 404 `collection.not_found` | The client draws nothing                                                             | —                     |
| The piece itself was deleted, its translation lives                | 200                        | The shelf was re-attached to the living one                                          | —                     |

**What else changes.** Nothing; reads are not counted. **Order and time.** A guest's answer may be cached
for a minute, separately per language and storefront; a signed-in one never. **Can it be taken back.** —

## Seen as a product

1. **Fixed (F-432):** an entry member carries `typeKey`, `path` and `image`, by the rule the saved
   list uses too (src/services/content/entry-listing.ts).
2. **Fixed (F-433):** `purpose` is left out of `PublicCollection`; the admin read keeps it
   (src/services/content/collection-read.service.ts).
3. **Fixed (F-434):** adding an entry whose sister (same translation group) is already a member is 409
   `collection.member_exists`, and the public read shows one piece once, from the member stored first
   (src/repositories/content/collection.repository.ts, src/repositories/content/collection-read.repository.ts:157).
4. **Fixed (F-435):** the removal locks the collection's row and reads the item's position under the lock
   before closing the gap (src/repositories/content/collection.repository.ts:302–316). Two removals of one
   item: the second's answer (404 or 500) is _unverified_.
5. A visible mark "in the first language only" is what `visible` says; the curator cannot see that the
   Persian page has two of eight.
6. Title and purpose cannot be translated; the name of a term is not either.
7. **Done (#222):** each member in the panel's list carries its `name` (`src/services/content/record-names.ts`).
8. No schedule, no preview, no draft, no undo of a deletion, no "where is this read".
9. Reordering 300 members needs reading four pages and sending 300 ids.

## Operations told here

| Operation                                       | Journey | Scenario document                                                                                   |
| ----------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------- |
| `GET /admin/collections/`                       | J1      | [scenario](../../endpoints/scenarios/admin-collections/GET_admin_collections.md)                    |
| `POST /admin/collections/`                      | J1      | [scenario](../../endpoints/scenarios/admin-collections/POST_admin_collections.md)                   |
| `GET /admin/collections/{id}`                   | J2      | [scenario](../../endpoints/scenarios/admin-collections/GET_admin_collections_id.md)                 |
| `PATCH /admin/collections/{id}`                 | J2      | [scenario](../../endpoints/scenarios/admin-collections/PATCH_admin_collections_id.md)               |
| `DELETE /admin/collections/{id}`                | J3      | [scenario](../../endpoints/scenarios/admin-collections/DELETE_admin_collections_id.md)              |
| `GET /admin/collections/{id}/items`             | J1      | [scenario](../../endpoints/scenarios/admin-collections/GET_admin_collections_id_items.md)           |
| `POST /admin/collections/{id}/items`            | J1      | [scenario](../../endpoints/scenarios/admin-collections/POST_admin_collections_id_items.md)          |
| `DELETE /admin/collections/{id}/items/{itemId}` | J2      | [scenario](../../endpoints/scenarios/admin-collections/DELETE_admin_collections_id_items_itemId.md) |
| `PATCH /admin/collections/{id}/order`           | J2      | [scenario](../../endpoints/scenarios/admin-collections/PATCH_admin_collections_id_order.md)         |
| `GET /collections/{key}`                        | J4      | [scenario](../../endpoints/scenarios/collections/GET_collections_key.md)                            |
