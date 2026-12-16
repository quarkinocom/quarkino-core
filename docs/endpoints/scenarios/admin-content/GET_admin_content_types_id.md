---
id: GET /admin/content-types/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/content-types.test.ts
dependsOn:
  - POST /admin/content-types/
  - POST /admin/content-types/{id}/fields
settings: []
i18n: error messages only
notes: "The schema the whole CMS reads through: the type plus its ORDERED field assignments. The only endpoint that returns `searchable` and the field list."
---

# GET /admin/content-types/{id} — scenarios

- **Auth:** admin · **Permission:** `content_types.view`
- **Depends on:** `POST /admin/content-types/`, `POST /admin/content-types/{id}/fields`
- **Test:** `test/endpoint/admin/content-types.test.ts`

## The round-trip surface for four other endpoints

Every write in this bundle returns the full type through `getContentType`, so this document's shape
is also the shape of the attach, detach and reorder responses. It carries what the list does not: the
ordered `fields` array and `searchable`.

That makes it the endpoint that proves the others. The order it returns is read from `sortOrder`, so
it is the surface on which #843's duplicate positions become visible — with two fields at position 0
the array's order is decided by the query's tiebreaker rather than by the operator, and this endpoint
is where a reader would notice.

## The list and the record disagree on purpose, and one of the disagreements is worth pinning

The list omits `fields` (weight) and `searchable` (no reason given in the code). Here both are
present. A test that asserts a flag round-tripped by reading the **list** would therefore silently
assert nothing about `searchable`; it has to read the record. S3 does.

## Lenses

- **ui** — claimed one screen builds the whole field editor from this response: order, `required`,
  `labelOverride`, `group`, `visibleWhen`, `computed`. Served — all are on the assignment. S2 asserts
  the per-assignment options survive rather than only the field ids.
- **operator** — claimed a type's fields should say which are inherited from a parent type.
  Dismissed: inheritance is a `config.inheritsFrom` concern resolved at entry-render time, not a
  property of the assignment, and the config is on the response for a client that wants it.
- **customer / super-admin / ux** — dismissed. Admin-only, no user object, no tenant column.

| #   | Given / When                                                  | Then                                                                          | Class     |
| --- | ------------------------------------------------------------- | ----------------------------------------------------------------------------- | --------- |
| S1  | a type with no fields                                         | 200 with `fields: []` — an empty array, never absent                          | happy     |
| S2  | a type with three fields, one carrying per-assignment options | 200; the fields come back in `sortOrder`, with `required` and `labelOverride` | happy     |
| S3  | 🔴 a type created with `searchable: true`                     | 200 with `searchable: true` — the flag the list does not carry                | happy     |
| S4  | a deactivated type                                            | 200 with `isActive: false` — deactivation hides nothing from the admin        | happy     |
| S5  | an id that does not exist; then one that is not a cuid        | 404 `NOT_FOUND` both times, standard envelope, never a 500                    | notfound  |
| S6  | no cookie; then a garbage token                               | 401 both times                                                                | unauth    |
| S7  | an admin holding `media:manage`; then a customer              | 403 both times                                                                | forbidden |
| S8  | any successful read                                           | no `passwordHash` or token material anywhere in the body, at any depth        | pii       |

**Not applicable:** `round-trip` (read-only), `validation` (the only input is a path id, covered by
S5), `conflict`, `list` (single resource), `ownership` (no owner column), `feature-gate` (unflagged),
`locale` (the record echoes the authored `name`; the translated directory is `GET /`), `ratelimit`
(admin default only).
