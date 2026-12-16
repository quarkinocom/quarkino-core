---
id: PATCH /admin/saved-views/{id}
auth: admin
feature: n/a
test: test/endpoint/admin/saved-views.test.ts
dependsOn:
  - POST /admin/saved-views/
settings: []
i18n: n/a
notes: "🔴 `updateSavedView` never calls `assertResourceAllowed`, whose own comment says callers use it before any read/write (#940). The 404-not-403 on a stranger's private view is deliberate and asserted."
---

# PATCH /admin/saved-views/{id} — editing one

- **Auth:** admin (owner only) · **Feature:** none
- **Test:** `test/endpoint/admin/saved-views.test.ts`

## Already covered elsewhere

M21 T21.4 proves that only the owner may mutate a shared view and that another's private view is a 404. Both are re-asserted here with the row read back, because the failure worth catching is a
refusal that mutated anyway, and a status code cannot see it.

## The two refusals say different things on purpose

`requireOwnedView` answers **404** for a view the caller cannot see and **403** for a shared one they
can see but do not own. That asymmetry is the whole privacy property of a `PRIVATE` view: a 403 would
confirm the view exists, which is the one thing it must not tell a stranger.

Measured: making the private branch answer 403 reddens exactly the three scenarios that assert the
404, one on each mutating endpoint — so the distinction is carried in three places and would not be
lost by an edit to one.

## 🔴 The gate is not called here (#940)

`assertResourceAllowed` documents itself as:

> Callers use this before any read/write so a shared saved view or bulk action can't touch a screen
> the admin can't reach.

`listSavedViews` and `createSavedView` call it. `updateSavedView` does not. So an owner whose
capability was revoked — the state a narrowed role leaves behind, with the views still there — can
still rename and re-query their own view on a resource they can no longer open.

On this endpoint alone the impact is small: they own the row, and nothing is revealed that was not
already theirs. It is on the other two mutating endpoints that the same gap bites, and the three are
one fix. S2 asserts the 403 on the read path first, so the scenario cannot be misread as "this admin
has no restrictions".

## Scenarios

| #   | Class              | Expect                                                                                                   |
| --- | ------------------ | -------------------------------------------------------------------------------------------------------- |
| S1  | happy · round-trip | 200 — name, query and scope all persist                                                                  |
| S2  | forbidden 🔴       | 200 — the owner may still edit without the capability (#940)                                             |
| S3  | notfound           | 404 — a stranger's PRIVATE view, unchanged                                                               |
| S4  | forbidden          | 403 — a SHARED view the caller does not own, unchanged                                                   |
| S5  | validation         | 400 — a whitespace-only name, unchanged                                                                  |
| S6  | notfound           | 404 — an id that is not a view                                                                           |
| S7  | unauth             | 401 — no cookie, unchanged                                                                               |
| S8  | notfound           | 🔴 404 — a favourite whose report the owner can no longer run, the body of an unknown id (#406 R3)       |
| S9  | validation         | 422 on `query.reportKey` — re-pointing a favourite at a report the owner cannot run, unchanged (#406 R6) |
