# The frame of the admin panel: menu and search

What surrounds every screen of the panel: the menu with its counts, the operator's own arrangement of
it, and one search box over people, orders, entries and the rest. It is the same for nobody: what
each operator sees is what their role, the switched-on features and their own wishes leave.

## Who, and what must be true first

- **Any operator** (an account that may enter the panel, its session live, its two-factor step done).
- The menu has no feature switch. The search has one, `admin_search`, on by default; off, its address
  is 404 `feature.not_found` **before** anybody is asked who they are.
- Menu items are filtered one by one by permission, capability or a rule of their own, then by their
  feature [src/services/admin-nav/registry.ts]. Search groups are filtered by a coarser capability
  [src/services/admin-search].
- The operator acts in one organisation at a time; counts and hits are that organisation's, with the
  exceptions named below.

## The map

```mermaid
flowchart TD
  IN["Signed in"] --> NAV["GET /admin/navigation/"]
  NAV --> TREE["Groups, items, badges, quick create"]
  TREE -->|"hide, reorder, pin"| PREF["PUT /admin/navigation/preferences"]
  PREF -->|"400 unknown item"| STUCK["The whole save is refused"]
  PREF --> NAV
  TREE -->|"types in the box"| Q["GET /admin/search/"]
  Q -->|"feature off"| NONE["404: no search box"]
  Q --> HITS["Groups of hits"] --> REC["The record's screen"]
  Q -->|"no capability for the kind"| EMPTY["Nothing, although the menu lists it"]
```

## Journeys

### J1. An operator signs in and the panel takes shape

**Where they are.** The panel has their session; the frame is empty.

1. → `GET /admin/navigation/` → `groups`, each with a label in the operator's language and items
   `{key, label, icon, path, creatable, readOnly, badge?}`, and `quickCreate`: what the "+" button offers
   (the items the operator may create in). `readOnly` is true where every organisation shares what the
   screen shows and the operator acts in one of them: the list without its buttons, and one line above
   it saying where it is changed. Never true for whoever acts for the instance.
2. The panel draws it; a leading group `pinned` with a star if they pinned anything.
3. Badges are small counts: unread leads, open cases, documents waiting, posts to moderate, reports,
   orders to handle, failed messages. They are worked out at the same time, kept 30 seconds per
   organisation, and an unavailable one is left out rather than failing the menu
   [src/services/admin-nav].
4. The panel asks again when the window is focused, with the last `ETag` → 304 when nothing moved.
   With `?badges=false` it skips the counts, for a first paint.

**Result.** Only doors that open.

**If, and else.**

| What is different                               | Answer                                                             | What they see                                                                                                                        | What next                                                                    |
| ----------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| Not signed in, or the session ended             | 401 `auth.missing_or_invalid_access_token`                         | The sign-in page                                                                                                                     | Sign in; come back to the same address                                       |
| A customer's account                            | 403                                                                | "Not for you"                                                                                                                        | —                                                                            |
| A role with nothing                             | 200 with only what states no condition                             | A nearly empty menu                                                                                                                  | Ask whoever manages roles (03-governance)                                    |
| A module is not installed, a feature is off     | Its items are absent; an empty group goes                          | Less menu                                                                                                                            | A bookmark to the screen still opens the panel's page: its calls answer 404  |
| Content or engagement module off                | Media and broadcasts move to "System"                              | The same item in another place                                                                                                       | —                                                                            |
| Panel in Persian                                | Labels in Persian                                                  | Right to left                                                                                                                        | `key` is the stable name; never match on a label                             |
| They switch organisation                        | Same address, other answer                                         | Other counts, some screens read only, and the instance's own screens gone (storage, webhooks, languages, messages, users and others) | Drop the cached menu on switching                                            |
| The helpdesk, `helpdesk:configure` alone (#183) | "Helpdesk settings" (`engagement.helpdesk_settings`), not the desk | Teams' routing and limits, an operator's chat limit, the widgets                                                                     | The desk (`engagement.helpdesk`) needs `helpdesk:work` or `helpdesk:oversee` |
| A count's query fails                           | 200, no `badge` on the item                                        | No number, which reads as "nothing to do"                                                                                            | See "Seen as a product" 5                                                    |
| Network lost                                    | none                                                               | The last menu                                                                                                                        | It is only a menu: the server checks every call again                        |

**What else changes.** Nothing. A read.

**Order and time.** A permission taken away a moment ago is gone from the next answer; a count may be
30 s old.

**Can it be taken back.** Not applicable.

### J2. An operator arranges the menu

**Where they are.** "Customise menu": the groups as lists, with an eye and a star on each item.

1. They hide "Newsletter", drag "Orders" first, pin "Cases".
2. Save → `PUT /admin/navigation/preferences` with what changed: `hidden`, `order` (item keys by group), `pinned`. Each one sent replaces what is stored for it, an empty one clears it, and one left out is kept. The menu's answer carries `hidden` and the saved `order`, so the screen opens on what is there.
3. → 200 with the menu as it now is. The order of work on the server: take out hidden ones, reorder,
   then move pinned ones into the first group (and out of their own).

**Result.** Their menu, on every device, in every organisation: the arrangement is the operator's.
`quickCreate` does not follow it.

**If, and else.**

| What is different                                      | Answer                                       | What they see                                           | What next                                     |
| ------------------------------------------------------ | -------------------------------------------- | ------------------------------------------------------- | --------------------------------------------- |
| An item they may not reach, or that does not exist     | 400 `admin.unknown_nav_item` with the key    | Nothing saved, not even the rest                        | Remove that key and send again                |
| A group unknown, in the order                          | 400 `admin.unknown_nav_group`                | The same                                                | —                                             |
| The same item hidden and pinned                        | 200                                          | It is hidden                                            | —                                             |
| A right was taken away after they pinned               | The menu leaves it out; the stored pin stays | A panel that sends back its own list gets the 400 above | It has to send only what the last menu showed |
| They want to see what they have hidden                 | 200, `hidden` in the menu's answer (F-228)   | A "hidden" list with a way to show each again           | Send the arrangement without that key         |
| Two tabs                                               | 200, 200                                     | The last one wins, silently                             | —                                             |
| Step-up required for writes                            | 403 `STEP_UP_REQUIRED`                       | The confirmation dialog                                 | Confirm, send again (01-access)               |
| Cookie session from an address that is not the panel's | 403 `auth.origin_not_allowed`                | —                                                       | A deployment setting                          |

**What else changes.** Nothing: no audit row, no event.

**Order and time.** At once.

**Can it be taken back.** An empty arrangement (`{}`) puts the original menu back, all of it.

### J3. An operator looks for a person, an order, a page

**Where they are.** Any screen; they press the search shortcut and type "sara".

1. → `GET /admin/search/?q=sara` after a short pause in typing → groups in a fixed order: entries,
   users, orders, coupons, terms, submissions, media, spec forms, cases, helpdesk conversations
   (where the helpdesk runs), posts from users. Each up to
   `limit` (1 to 20, 5 by default) hits `{title, subtitle, adminPath}`.
2. They choose "orders" to see more → the same call with `types=orders&limit=20`.
3. They press Enter on a hit → the panel goes to `adminPath`.

**They look for a place and not a record.** They type "logo" or «ساعت کاری». The menu's items are found at once by their
`keywords`, with no request; the answer brings `settings` (a setting by its name in any language of the instance, by what
people call it, or by its key) and `site_fields` (a field of a page the shop has one of). Each opens the very field. A
setting is named only to whoever may list it, and its value is never in the answer.

**Result.** They are on the record. The search left no trace.

**If, and else.**

| What is different                          | Answer                                                   | What they see                                                       | What next                                                                                                                                   |
| ------------------------------------------ | -------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Only spaces                                | 400 `search.query_required`                              | —                                                                   | Do not send it                                                                                                                              |
| `limit=50`                                 | 400 `REQUEST_VALIDATION`                                 | —                                                                   | 20 at most; the rest is on the list screen                                                                                                  |
| `types=somethingelse`                      | 200, no groups                                           | "No results"                                                        | —                                                                                                                                           |
| Feature off                                | 404 `feature.not_found`                                  | No box                                                              | Hide it: the key is in the panel's feature list                                                                                             |
| A read-only role                           | 200, groups missing                                      | Nothing, though the menu lists the screen                           | The list screen's own filter (Found 4)                                                                                                      |
| One kind's query fails                     | 200 without that group                                   | "No orders" when orders could not be read                           | Nothing says so; try the list                                                                                                               |
| The page is in Persian                     | 200; entries are searched in every enabled language      | Their Persian page is found                                         | Fixed (F-257)                                                                                                                               |
| A case by an account with no e-mail        | 200, subtitle is the status alone                        | "OPEN"                                                              | Fixed (F-597)                                                                                                                               |
| An email or phone of the helpdesk's        | 200; only what the organisation's own conversation holds | "No results" for an address held elsewhere, as for one nobody holds | The marketplace rule (#182 C13): [the handbook](../../helpdesk-operator-api.md#the-marketplace-rule-an-organisation-sees-its-own-customers) |
| More hits than shown                       | `total` is the number returned                           | "5" where there are 500                                             | Offer "open the list"                                                                                                                       |
| A very long paste                          | 200 or 429                                               | Slow                                                                | The server sets no length limit; the panel should                                                                                           |
| A faster second answer overtakes the first | —                                                        | Hits of the older word                                              | Drop answers that are not for the present text                                                                                              |

**What else changes.** Nothing. Not audited, `private, no-store`.

**Order and time.** Kinds are asked at the same time; the slowest decides. Help is not
searched, nor a menu's links.

**Can it be taken back.** Not applicable.

## Seen as a product

1. **Fixed (F-228):** the menu's answer, and the answer of the save, carry `hidden`: the items the operator hid
   that they may still reach (key, label, icon, path and the key of their group), taken from the filtered tree,
   so an item their rights or a disabled feature already dropped is never listed. A "show hidden" screen can be
   built; the write still replaces the whole arrangement, so showing one again is a save without its key.
2. **Fixed (F-257):** the panel's search looks in every enabled language, each with its own text-search
   configuration, so entries in a language other than `en` are found. [src/services/admin-search/entries.search.ts]
3. **Fixed (F-597):** a case whose account has no e-mail has the status alone as its subtitle (`src/services/admin-search/cases.search.ts`). Still true: the code number and the e-mail are matched anywhere in the text (`contains`), not by prefix.
4. The menu is filtered by the fine permission, the search by the coarse capability (checked). A role
   with `orders.list` only sees "Orders" in the menu and never an order in the search.
5. A failed badge and a badge of zero look the same. For "documents waiting" that hides work.
6. **Fixed:** the labels of the search's groups are in the reader's language, as the menu's are.
7. The menu names a screen's path and the search names a record's path; both are decided on the
   server. A panel that renames a route must be released with it.
8. The menu of a role can list an item whose data belongs to the whole instance (failed messages):
   an organisation's operator sees a count they cannot act on (checked: the count is instance-wide).

## Operations told here

| Operation                           | Journey | Scenario document                                                                         |
| ----------------------------------- | ------- | ----------------------------------------------------------------------------------------- |
| `GET /admin/navigation/`            | J1      | [scenario](../../endpoints/scenarios/admin-dashboard/GET_admin_navigation.md)             |
| `PUT /admin/navigation/preferences` | J2      | [scenario](../../endpoints/scenarios/admin-dashboard/PUT_admin_navigation_preferences.md) |
| `GET /admin/search/`                | J3      | [scenario](../../endpoints/scenarios/admin-observability/GET_admin_search.md)             |
