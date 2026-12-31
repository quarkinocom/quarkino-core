# Menus

A menu is a named tree of links the storefront draws in its header, footer or side. An editor makes it
once, fills it, and switches it on; every page of the site then carries it. The links inside are told in
[menu items](menu-items.md).

## Who, and what must be true first

- **Making, changing or removing a menu is only for an operator who speaks for the instance (#222):** acting in its own organisation, or holding the permission for every one. Anyone else is 403 `organization.instance_only`; reading stays open.
- **Editor** with `menus.list`, `menus.view`, `menus.create`, `menus.edit`, `menus.destroy` (one
  capability, `menus:manage`, grants all).
- **The `menus` feature is on.** Off, every address here, public ones too, answers 404.
- **Visitor**: nothing. The storefront reads by slug.
- A menu belongs to the instance, not to an organisation.
- A menu may also arrive with a site recipe, already filled.

## The map

```mermaid
flowchart TD
  none["No menu"] -->|"POST /admin/menus/"| draft["Menu, active unless said otherwise, no items"]
  draft -->|"add items"| live["Menu with items"]
  live -->|"isActive false"| off["Hidden from the site"]
  off -->|"isActive true"| live
  live -->|"DELETE"| gone["Gone with every item, no way back"]
  off -->|"DELETE"| gone
  live --> cache["Public answer, kept for an hour, dropped at every write"]
  cache --> site["Storefront draws it"]
  off --> absent["404 alone, left out of a batch"]
```

**What else it tells.** Making, changing or deleting a menu states `content.menu.changed` with its
id, slug and the kind of change, in the same transaction; a refused write states nothing. A menu is
the instance's, so the event names no organisation
([webhooks](../../webhooks.md#the-events-a-storefront-rebuilds-on)).

## Journeys

### J1. Make the header menu

**Where they are.** Content, Menus. An empty instance shows no row and one button.

1. Open the list → `GET /admin/menus/` → the menus, page by page, with name, slug, place, layout,
   locale, active. `?isActive=true` or `false` keeps the ones that are on, or off.
2. "New menu": name "Main", slug `main`, a place such as `header` (free text), a layout of `STANDARD`,
   `MEGA` or `MULTI_COLUMN`, a locale → `POST /admin/menus/` → 201 with the menu.
3. Open it → `GET /admin/menus/{id}` → the menu and its whole tree, inactive items included.
4. Add items ([menu items](menu-items.md)).

**Result.** A menu that the storefront can ask for by its slug. It is live at once unless made inactive.

**If, and else.**

| What is different                       | The answer                               | What the person sees                 | What they can do                           |
| --------------------------------------- | ---------------------------------------- | ------------------------------------ | ------------------------------------------ |
| The slug is taken                       | 409 `menu.a_menu_with_that_slug_already` | The slug field                       | Another slug; switched-off menus count too |
| Capitals, spaces or Persian in the slug | 400 `REQUEST_VALIDATION`                 | Only `a-z`, `0-9` and single hyphens | A Latin slug, also on a Persian site       |
| Second click on Save                    | 409 for the second                       | An error under a menu that was made  | Reload: the menu is there                  |
| Network lost after Save                 | no answer                                | Nothing                              | Reload the list first; the repeat is a 409 |
| Feature switched off meanwhile          | 404                                      | The screen is gone                   | Ask the operator                           |
| A place the storefront does not know    | 201                                      | Saved, and nowhere on the site       | Nothing here knows the list of places      |
| Half-built menu on a live site          | 201, active                              | Visitors see it as it grows          | Make it inactive first                     |

**What else changes.** One audit row. The public answer for that slug is dropped from the cache, so an
earlier "no such menu" ends at once on the server; a browser or a proxy may hold it up to five minutes.
No notification, no job, no search.

**Order and time.** Two people with one slug: the first wins by the unique index, the second reads 409.

**Can it be taken back.** Delete it (J3).

### J2. Change or switch it off

**Where they are.** The menu's head, above the tree.

1. Rename, move to another place, change the layout or the locale, or turn it off →
   `PATCH /admin/menus/{id}` with only what changed → 200.

**Result.** The next reader sees it. Off means: alone 404, in a batch simply absent.

**If, and else.**

| What is different            | The answer                | What the person sees                        | What they can do                                               |
| ---------------------------- | ------------------------- | ------------------------------------------- | -------------------------------------------------------------- |
| A new slug                   | 400, unknown field        | The slug is fixed for ever                  | Make a second menu and move by hand: **dead end** for renaming |
| Nothing changed              | 400, field `_`            | Nothing to save                             |                                                                |
| Gone meanwhile               | 404 `menu.menu_not_found` | Reload                                      |                                                                |
| Another editor saved earlier | 200                       | No warning; the last writer wins, per field | The audit log shows both                                       |
| Layout from mega to standard | 200                       | Items keep their depth and their `config`   | The storefront decides what it draws                           |

**What else changes.** Audit row, cache dropped. Every page with this menu changes: nobody is warned.

**Order and time.** The server side is at once. Clients may keep the old answer for 300 seconds; with the
entity tag they ask again and get 304 while it is unchanged.

**Can it be taken back.** Yes, the opposite patch. There is no version of a menu to return to.

### J3. Remove a menu

1. Delete, and confirm → `DELETE /admin/menus/{id}` → 204.

**Result.** The menu and all its items are gone.

**If, and else.**

| What is different          | The answer                | What the person sees           | What they can do                    |
| -------------------------- | ------------------------- | ------------------------------ | ----------------------------------- |
| Already gone, second click | 404 `menu.menu_not_found` | Treat as done                  |                                     |
| The site still draws it    | 204                       | Nothing; the header goes empty | Switch off first, look, then delete |
| It has forty items         | 204, no second question   | Forty items gone               | None: **dead end**                  |

**What else changes.** Audit row with the id, the slug and the name; cache dropped; icon files remain and may turn up as
[orphans](media-library.md) a week later.

**Order and time.** An editor with the tree open gets 404 on the next save of an item.

**Can it be taken back.** No.

### J4. The storefront draws the menus of a page

**Where they are.** A visitor opens any page.

1. The storefront asks for all it needs at once → `GET /menus/?slugs=main,footer` → an object with the
   slug as key and the tree as value.
2. Or for one → `GET /menus/{slug}` → the tree.
3. Only active menus and active items; an item under an inactive parent is not there. An icon comes as
   `{slug}`, or as a picture: `{url, width, height, variants}`, `url` its full-size WebP and `variants` each
   size with its own address. A heading has no address.

**Result.** The visitor sees the navigation.

**If, and else.**

| What is different               | The answer                | What the visitor sees              | What the storefront does                        |
| ------------------------------- | ------------------------- | ---------------------------------- | ----------------------------------------------- |
| No such menu, or off (one slug) | 404                       | No menu                            | Draw the page without; never fail the page      |
| No such menu in a batch         | 200, key absent           | The others                         |                                                 |
| No `slugs` at all               | 200 `{}`                  |                                    | Not a way to list the menus                     |
| More than ten different slugs   | 400 `menu.too_many_slugs` |                                    | Two calls                                       |
| A stored address no longer safe | 200, `href` null          | A label without a link             | Draw as a heading                               |
| Unchanged since last time       | 304                       |                                    | Use its copy                                    |
| The visitor reads Persian       | 200, the same menu        | Labels as written, in one language | Ask for the slug made for that language         |
| Right to left                   | 200                       | The same order of items            | Mirror by its own layout; order is not reversed |
| Cache store down                | 200 from the database     | Slower                             |                                                 |

**What else changes.** Nothing. Reading is not counted.

**Order and time.** Kept an hour on the server, dropped by every menu write and by a change of an icon's
file; `max-age=300` outside.

**Can it be taken back.** Not applicable.

## Seen as a product

1. Works well: one batch read for a page, with entity tags, and unsafe addresses never leave the server.
   Checked.
2. **Fixed (F-621):** the audit row of a deleted menu holds its `slug` and `name` beside the id, so "who
   removed the footer" is answered after the row is gone (`src/controllers/menu/admin-menu.controller.ts`
   `deleteMenuHandler`).
3. Missing: a locale on the menu is a label only. No translation group ties "Main, English" to "Main,
   Persian", no negotiation picks one. The storefront must know a slug for every language.
4. Missing: duplicate a menu, and a draft of a menu. A large rebuild is done live, or in a second menu
   whose slug the storefront does not know.
5. Missing: the list of places. `location` is free text; a typing error is a menu nobody sees.
6. Missing: undo after deletion, and a count in the confirmation. Ask "36 items" before deleting.
7. Menus are instance-wide, and one organisation cannot change them (#222). Two organisations with two sites share one header.

## Operations told here

| Operation                  | Journey | Scenario document                                                          |
| -------------------------- | ------- | -------------------------------------------------------------------------- |
| `GET /admin/menus/`        | J1      | [scenario](../../endpoints/scenarios/admin-menus/GET_admin_menus.md)       |
| `POST /admin/menus/`       | J1      | [scenario](../../endpoints/scenarios/admin-menus/POST_admin_menus.md)      |
| `GET /admin/menus/{id}`    | J1      | [scenario](../../endpoints/scenarios/admin-menus/GET_admin_menus_id.md)    |
| `PATCH /admin/menus/{id}`  | J2      | [scenario](../../endpoints/scenarios/admin-menus/PATCH_admin_menus_id.md)  |
| `DELETE /admin/menus/{id}` | J3      | [scenario](../../endpoints/scenarios/admin-menus/DELETE_admin_menus_id.md) |
| `GET /menus/`              | J4      | [scenario](../../endpoints/scenarios/menus/GET_menus.md)                   |
| `GET /menus/{slug}`        | J4      | [scenario](../../endpoints/scenarios/menus/GET_menus_slug.md)              |
