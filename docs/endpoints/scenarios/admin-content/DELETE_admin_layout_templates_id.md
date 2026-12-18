---
id: DELETE /admin/layout-templates/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/layout-templates.test.ts
dependsOn:
  - GET /admin/layout-templates/{id}
settings: []
i18n: n/a
notes: "A soft delete, and the soft part is load-bearing: a hard delete would remove the only evidence the owner threw the preset away, and the next seed would put it back."
---

# DELETE /admin/layout-templates/{id} — scenarios

- **Auth:** admin · **Permission:** `layout_templates.destroy` · **Feature:** none
- **Depends on:** `GET /admin/layout-templates/{id}`
- **Test:** `test/endpoint/admin/layout-templates.test.ts`

## The soft delete is about the seeder, not about undo

The schema says why, and it is a better reason than "in case somebody regrets it":

> Soft delete, and it is what stops a re-seed resurrecting a preset the owner threw away. A hard
> delete would remove the only evidence that the decision was made, and the next `prisma db seed`
> would put it back — which is a seed overwriting an owner's work, one release later.

So the row surviving is the mechanism by which a deletion **sticks**, and the scenarios assert both
halves in one place: the API answers `404` afterwards, and `layout_templates.deleted_at` is set with
the row still present. Asserting only the first would leave a hard delete passing every test here
and failing a release later, silently, on somebody else's machine.

`test/integration/layout-templates.test.ts` owns the seeded-preset half — that a re-seed neither
overwrites an edited preset nor resurrects a deleted one. This file owns the endpoint.

## Deleting does not free the key, and does not touch pages

Two consequences an operator meets in that order. `POST /admin/layout-templates` with the deleted
template's key is still refused, because the unique constraint is over the whole table. And a page
built from the template is untouched — AC1's third case, owned by the integration file, which
deletes the template outright and asserts the applied page is byte-identical.

## 204, so the proof is a read

The success answer carries no body. Every delete scenario therefore reads back — through the API for
the `404`, and through a direct query for the surviving row — because a `204` is exactly the case
the bundle's risk note names.

## Scenarios

| #   | Given / When                                                                                       | Then                                                                                                                                                        | Class        |
| --- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| 1   | An existing template deleted                                                                       | 204                                                                                                                                                         | `happy`      |
| 2   | 🔴 Read back afterwards                                                                            | `GET /{id}` is 404, and the row survives with `deletedAt` set                                                                                               | `round-trip` |
| 3   | The list afterwards                                                                                | the template is absent                                                                                                                                      | `round-trip` |
| 4   | Creating a template with the deleted one's key                                                     | still refused — deleting does not free the key                                                                                                              | `conflict`   |
| 5   | Deleting the same template twice                                                                   | 404 the second time, not a silent 204                                                                                                                       | `conflict`   |
| 6   | An id no template has                                                                              | 404 `NOT_FOUND`                                                                                                                                             | `notfound`   |
| 7   | No cookie, then a garbage token                                                                    | 401 both times                                                                                                                                              | `unauth`     |
| 8   | An admin without `content:manage`                                                                  | 403 `FORBIDDEN`                                                                                                                                             | `forbidden`  |
| 9   | An operator of another organisation (a tenant) who holds the permission, writing a layout template | 403 `FORBIDDEN`, key `layout.templates_are_the_instances`; every row is unchanged. Acting in the root, or holding the permission with `:all_orgs`, succeeds | `forbidden`  |

**Not applicable.** `validation` — no body; the only querystring would be a force flag and this
delete has none, because nothing depends on a template once a page has been built from it.
`list`, `locale`, `pii`, `ratelimit`, `feature-gate`.
