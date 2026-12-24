---
id: GET /admin/menus/
auth: admin
feature: menus
test: test/endpoint/admin/menus-and-items.test.ts
dependsOn:
  - POST /admin/menus/
settings: []
i18n: n/a
notes: "Summaries only — no item tree. Paginated; the tree is the detail read's job, and a list that assembled every menu's tree would be N+1 by construction."
---

# GET /admin/menus/ — scenarios

- **Auth:** admin · **Permission:** `menus.list` · **Feature:** `menus`
- **Depends on:** `POST /admin/menus/`
- **Test:** `test/endpoint/admin/menus-and-items.test.ts`

## A row here is a summary, and the absence of `items` is the design

`toMenuSummary` returns the menu's own columns and nothing else. The item tree belongs to
`GET /admin/menus/{id}`, and keeping it out of the list is what stops the navigation screen from
assembling every menu's tree to render a table of names — an N+1 by construction, on a page nobody
needed the trees for.

S2 asserts the absence rather than trusting it, because adding `items` to the summary mapper is a
one-line change that would look like an improvement.

## Inactive menus stay listed

An inactive menu is invisible to the public read and present here, for the same reason a retired spec
form stays in its list: hiding it would hide the only way to bring it back.

## Not applicable

- **round-trip**, **conflict**, **validation** — a read whose only inputs are paging.
- **ownership**, **ratelimit**, **locale** — no per-actor scoping, no limiter, nothing translatable.

## Scenarios

| #   | Given / When                           | Then                                                | Class            |
| --- | -------------------------------------- | --------------------------------------------------- | ---------------- |
| S1  | Three menus, one inactive              | 200; all three, with `total`, `page` and `pageSize` | `happy` · `list` |
| S2  | 🔴 Any row of that body                | carries no `items` — the tree is the detail read's  | `list`           |
| S3  | `?page=2&pageSize=2` on three          | one row, `total: 3`                                 | `list`           |
| S4  | An instance with no menus              | `200 {menus: [], total: 0}` — not a 404             | `list`           |
| S9  | `?isActive=true`, then `false`         | only the menus that are on, then off; `total` too   | `list`           |
| S5  | The `menus` feature disabled           | 404                                                 | `feature-gate`   |
| S6  | No cookie, then a garbage token        | 401 both                                            | `unauth`         |
| S7  | An admin holding `content:manage` only | 403                                                 | `forbidden`      |
| S8  | The body                               | no `passwordHash`, token or e-mail                  | `pii`            |
