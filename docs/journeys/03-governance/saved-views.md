# Saved views

A saved view is a filter with a name: "my open orders", "leads without an answer". An operator keeps it for themselves,
for people who share a role with them, or for everybody, and one of them may be what a list opens with.

## Who, and what must be true first

- Any **operator** may keep views of the lists they may open: the resource's capability decides, or for `reports` the report's own permission.
- **Scope.** `PRIVATE`: its owner. `ROLE`: operators who hold, today, a role its owner holds today. `ALL`: everybody who may open the list.
- Only its owner changes or deletes it. A shared view whose owner's account was erased is changed or deleted by a holder of
  `settings:manage`.
- A view is the person's, not the organisation's: it is there whichever organisation they act in, and the rows it finds are the
  organisation's.
- The query is the panel's own JSON, 8192 bytes at most. The server checks its size and, for reports, the report in it. A query in the
  named shape `{ filters, sort, columns }` is checked against the list it is saved for: each filter must be one the list takes, with a
  value the list would accept. A query with none of the three keys is stored unread.
- Views of the list `users` are for an operator who speaks for the instance, as the list is: 403 `user.instance_only` ([D-013](../../decisions/D-013-whose-people-an-operator-sees.md)). An
  organisation keeps views of its own people as `people`, with the list's `q` as the only filter, for whoever holds `users.list`.

## The map

```mermaid
stateDiagram-v2
  [*] --> Private: POST
  [*] --> Shared: POST, scope ROLE or ALL
  Private --> Shared: PATCH scope
  Shared --> Private: PATCH scope
  Shared --> StarredView: POST default
  Private --> StarredView: POST default, mine only
  StarredView --> Shared: another becomes the default
  Shared --> Orphan: its owner's account is erased
  Orphan --> Orphan: seen by all, changed by a holder of settings:manage
  Orphan --> [*]: DELETE by a holder of settings:manage
  Private --> [*]: DELETE, or its owner is erased
  Shared --> [*]: DELETE
```

## Journeys

### J1. Keep the filter I make every morning

**Where they are.** A list with four filters set.

1. The list opened with the menu of views → `GET /admin/saved-views/?resource=orders` → theirs and those shared with them, the default first, then by
   name; `mine` marks their own. With `withCounts=true` each view also carries `count`, the total its list answers for its filters, got by
   running the list as this operator: at most 20 views of a page are counted, each within two seconds. `count` is null for the rest, on a
   failure or a timeout, for a report favourite, and for a query not in the named shape.
2. _Save view_, a name → `POST /admin/saved-views/` with `resource`, `name`, `query`, `scope`, `isDefault` → 201.

**Result.** It is in the menu on every device.

**If, and else.**

| What is different                                                              | Answer                                                                                                       | What they see                            | What next                                       |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------- | ----------------------------------------------- |
| None                                                                           | 200, empty                                                                                                   | "No saved views"                         | —                                               |
| An unknown list                                                                | 400                                                                                                          | A client fault                           | —                                               |
| A list they may not open                                                       | 403                                                                                                          | —                                        | —                                               |
| A name of spaces                                                               | 400 `admin.a_saved_view_needs_a_name`                                                                        | The field marked                         | —                                               |
| A query of 10 kB (five hundred ids)                                            | 400 `admin.saved_view_query_is_too_large`                                                                    | —                                        | Filter by a rule, not by ids                    |
| A report they may not run                                                      | 422 `admin.saved_view_report_unknown`                                                                        | —                                        | —                                               |
| A filter the list does not take, or paging (`page`, `pageSize`, …) as a filter | 422 `saved_view.filter_unknown` at `query.filters.<name>`                                                    | The filter marked                        | Drop it; on `POST` and `PATCH` alike            |
| A filter value the list would refuse                                           | 422 `saved_view.filter_invalid` at `query.filters.<name>`                                                    | The filter marked                        | Correct it                                      |
| `sort`, `columns` or `filters` of the wrong type                               | 422 `saved_view.sort_invalid`, `saved_view.columns_invalid` or `saved_view.filters_invalid` at `query.<key>` | —                                        | A client fault                                  |
| They have one by that name on that list                                        | 409 `admin.a_saved_view_with_that_name`                                                                      | "Already exists"                         | Offer to overwrite (J2)                         |
| Second click in the same instant                                               | 201 and a server error `_unverified_`                                                                        | An error over a success                  | Reload                                          |
| `isDefault`, and the second write fails                                        | 201 was not sent; the view exists                                                                            | An error                                 | Reload                                          |
| A colleague has one by that name                                               | 201                                                                                                          | Two of one name in the menu              | Draw the owner beside it                        |
| The filter names a status that was renamed since                               | 200                                                                                                          | A list that refuses its own filter (400) | The panel catches it and says which filter died |

**What else changes.** Nothing: no audit row even for `ALL`, which changes everybody's menu. Shared views are not announced.

**Order and time.** Scheduled exports and coupons made from a view keep the query they were given, not the view.

**Can it be taken back.** J2.

### J2. Improve it, share it, rename it, drop it

**Where they are.** The menu's own row.

1. → `PATCH /admin/saved-views/{id}` with `name`, `query`, `scope` → 200. A new `query` in the named shape is checked as on
   save (J1): 422 `saved_view.filter_unknown` or `saved_view.filter_invalid` at `query.filters.<name>`.
2. → `DELETE /admin/saved-views/{id}` → gone.

**Result.** At the next load of everybody who sees it.

**If, and else.**

| What is different                         | Answer                                       | What they see                                 | What next                                                     |
| ----------------------------------------- | -------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------- |
| Not theirs                                | 403 `admin.only_the_owner_may_modify_a`      | No menu                                       | Save a copy                                                   |
| Somebody's who was erased                 | 403, except to a holder of `settings:manage` | No menu, unless they hold it                  | A holder of `settings:manage` changes or removes it (Fixed 1) |
| Gone                                      | 404 `admin.saved_view_not_found`             | Reload                                        | —                                                             |
| They lost the list's right                | 403 at the list                              | It is invisible and still shared with others  | —                                                             |
| A colleague is looking at it              | 200                                          | Their screen keeps the old query until reload | —                                                             |
| Sharing with a role, then losing the role | 200                                          | It leaves those colleagues' menus             | Sharing follows today's roles, not the day it was shared      |

**What else changes.** Nothing recorded. **Order and time.** Last write wins. **Can it be taken back.** A deletion: no.

### J3. Choose what the list opens with

**Where they are.** The star in the menu.

1. → `POST /admin/saved-views/{id}/default` → 200; the one before loses its star.

**Result.** The panel opens the list with it. The server only remembers: it applies nothing by itself.

**If, and else.**

| What is different                         | Answer                                  | What they see                                           | What next                                    |
| ----------------------------------------- | --------------------------------------- | ------------------------------------------------------- | -------------------------------------------- |
| Not theirs                                | 403 `admin.only_the_owner_may_modify_a` | A shared view cannot be **my** default                  | Copy it, star the copy                       |
| They want none                            | —                                       | No way to take a star off: **dead end**                 | Delete the view, or star a "everything" view |
| Shared with all                           | 200                                     | It becomes everybody's default                          | Ask before                                   |
| A private and a shared default together   | 200                                     | Two stars                                               | Private first, by the panel's own rule       |
| A colleague starred one for the same role | 200                                     | Theirs loses its star, without a word                   | —                                            |
| It was starred, then its scope changed    | 200                                     | One star: the new audience's other defaults are cleared | — (Fixed 2)                                  |

**What else changes.** The siblings' stars. **Order and time.** One transaction; two at once: one star or, rarely, two `_unverified_`.
**Can it be taken back.** Only by another star.

## Seen as a product

1. **Fixed (F-306):** `requireOwnedView` (`src/services/admin/saved-view.service.ts`) lets a holder of `settings:manage` change or remove a shared view whose
   owner is gone. Such a view is still shown to everybody who may open the list (a `ROLE` one widened to all): that is deliberate, recorded in the comment
   of src/repositories/admin/saved-view.repository.ts:180 (#689), so that it stays visible and removable rather than invisible.
2. **Fixed (F-307):** `updateView` (`src/repositories/admin/saved-view.repository.ts`) clears the other defaults of the new audience in the same transaction
   when a default view changes scope.
3. **Found (F-308, checked):** src/repositories/admin/saved-view.repository.ts:228-262 — starring a `ROLE` view clears the star of every co-holder's view, an
   act on colleagues' records that only the owner may otherwise change.
4. A default cannot be unset (checked).
5. Sharing with **one** role is not possible: a person with three roles shares with the three (checked).
6. Nothing limits how many views a person may share with all (checked by reading; no bound found).
7. A name clash by a race answers a server error, not the 409 (no handler found in the service or the error plugin; `_unverified_` by running).

## Operations told here

| Operation                              | Journey | Scenario document                                                                            |
| -------------------------------------- | ------- | -------------------------------------------------------------------------------------------- |
| `GET /admin/saved-views/`              | J1      | [scenario](../../endpoints/scenarios/admin-saved-views/GET_admin_saved-views.md)             |
| `POST /admin/saved-views/`             | J1      | [scenario](../../endpoints/scenarios/admin-saved-views/POST_admin_saved-views.md)            |
| `PATCH /admin/saved-views/{id}`        | J2      | [scenario](../../endpoints/scenarios/admin-saved-views/PATCH_admin_saved-views_id.md)        |
| `DELETE /admin/saved-views/{id}`       | J2      | [scenario](../../endpoints/scenarios/admin-saved-views/DELETE_admin_saved-views_id.md)       |
| `POST /admin/saved-views/{id}/default` | J3      | [scenario](../../endpoints/scenarios/admin-saved-views/POST_admin_saved-views_id_default.md) |
