---
id: POST /admin/saved-views/{id}/default
auth: admin
feature: n/a
test: test/endpoint/admin/saved-views.test.ts
dependsOn:
  - POST /admin/saved-views/
settings: []
i18n: n/a
notes: "🔴 The sharpest of the three #940 cases: `setDefaultView` clears the whole audience, so an admin who cannot open the screen changes what every admin who can gets by default."
---

# POST /admin/saved-views/{id}/default — the audience's default

- **Auth:** admin (owner only) · **Feature:** none
- **Test:** `test/endpoint/admin/saved-views.test.ts`

## Already covered elsewhere

M21 T21.4 proves that team and private defaults are independent and single per audience. S1 and S2
re-assert it in a stronger form, for the reason below.

## AC 3, asserted as a count

> Setting a team default clears the previous default for that resource, leaving exactly one.

S1 promotes a second view and asserts three things: the new row is default, the old one is not, and
**the count of defaults for that audience is one**. The count is the invariant. Two rows read
individually cannot see a third, and "exactly one" is what the acceptance criterion says.

S2 keeps the two audiences apart: promoting a team default must not demote the caller's own private
one. The sibling sets are genuinely different queries in `setDefaultView`, and nothing else in the
suite asserts they stay different.

Measured: making the demotion update its own row instead of its siblings reddens S1 and the #940
scenario, and nothing else — so the demotion is carried by exactly those two.

## 🔴 The write that reaches other people's screens (#940)

`setDefaultView`'s sibling set for an `ALL`-scoped view is `{ resource, scope: "ALL" }` — every team
default for that resource, **regardless of owner**. That is correct for the feature: a team default
is meant to be singular.

It is also why the missing capability check matters most here. `makeSavedViewDefault` calls
`requireOwnedView` and nothing else, so an admin who:

- gets a **403** listing this resource's views, and
- gets a **403** creating one,

can still promote their own leftover `ALL` view and, in doing so, demote the team default that every
admin who _can_ see the resource was getting. S3 walks exactly that: the 403 first, then the 200,
then the colleague's row flipped to `isDefault: false` without the colleague acting.

It is not a data leak — nothing is read that could not already be read. It is an integrity gap
against other admins' screens, and the gate's own comment claims it is closed.

## Scenarios

| #   | Class              | Expect                                                                   |
| --- | ------------------ | ------------------------------------------------------------------------ |
| S1  | happy · round-trip | 200 — exactly one default survives for the audience                      |
| S2  | happy              | 200 — a private default and a team default are independent               |
| S3  | forbidden 🔴       | 200 — an admin who cannot see the screen demotes its team default (#940) |
| S4  | notfound           | 404 — a stranger's PRIVATE view, still not default                       |
| S5  | forbidden          | 403 — a SHARED view not owned, still not default                         |
| S6  | unauth             | 401 — no cookie, still not default                                       |
| S7  | notfound           | 🔴 404 — a favourite whose report the owner can no longer run (#406 R3)  |
