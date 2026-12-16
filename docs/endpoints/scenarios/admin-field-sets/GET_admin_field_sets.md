---
id: GET /admin/field-sets/
auth: admin
feature: "—"
test: test/endpoint/admin/field-sets.test.ts
dependsOn:
  - POST /admin/field-sets/
settings: []
i18n: n/a
notes: "Ordered by KEY, not by creation — a set is picked from a list by name."
---

# GET /admin/field-sets/ — scenarios

- **Auth:** admin · **Permission:** `content_types.list` (expanded from `content:manage`)
- **Test:** `test/endpoint/admin/field-sets.test.ts`

## The default sort is `key`, and that is a decision

Every neighbouring list defaults to `-createdAt`. This one does not: a field set is picked from a list
by NAME, and an operator looking for "address" is not looking for the set they happened to declare
third. `createdAt` stays available for anyone who wants to see what was added recently.

🔴 **The fixture for that scenario has to make the two orders disagree, and the first version did not.**
It declared `zebra` then `address`, where newest-first and alphabetical give the same answer — so
switching the default sort to `-createdAt` left the suite green. The sabotage landed at a unique anchor
and changed nothing observable, which reads exactly like a test that works. The order of the two
`makeSet` calls is now load-bearing and says so.

## A retired set is absent, not flagged

`isActive: false` takes a set out of the list until `includeInactive=true` asks for it, and the `total`
follows the same rule as the page — a total counting rows the page cannot show is how a grid ends up
with an empty page two.

| #   | Given / When                                                           | Then                                                                  | Class              |
| --- | ---------------------------------------------------------------------- | --------------------------------------------------------------------- | ------------------ |
| S1  | `address` declared first, `zebra` second                               | 200; `address` first — alphabetical, not newest-first; page meta      | happy · list       |
| S2  | nothing declared                                                       | 200 with an empty list and `total` 0                                  | list               |
| S3  | one set retired                                                        | absent by default; present with `includeInactive=true`, and `total` 1 | list               |
| S4  | three sets, two pages of two; then `?sort=-createdAt`                  | 2 then 1, `total` 3; the newest first when asked                      | list               |
| S5  | `?page=0` · `?pageSize=101` · `?sort=members` · `?fieldSetKey=address` | 400 each; the bad sort names `key`; the unknown key is refused        | validation         |
| S6  | an admin without `content:manage`, then no cookie                      | 403, then 401                                                         | forbidden · unauth |

**Not applicable.** `round-trip` (a read), `conflict`, `notfound`, `feature-gate`, `locale`,
`ratelimit`, `pii` (a set carries no person; the only PII-shaped risk on this surface is the row's own
timestamps, asserted on the detail).

## Audit

Nothing covered this list before the bundle: `test/integration/field-sets.test.ts` works through the
create/apply/edit lifecycle and never reads the collection.
