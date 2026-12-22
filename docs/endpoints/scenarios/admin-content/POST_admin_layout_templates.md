---
id: POST /admin/layout-templates/
auth: admin
feature: "—"
test: test/endpoint/admin/layout-templates.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "AC3 — default block data is validated at SAVE, so the person who finds the mistake is the person who made it. #977 closed: a duplicate key is a 409, on this route and on /capture, and both declare it."
---

# POST /admin/layout-templates/ — scenarios

- **Auth:** admin · **Permission:** `layout_templates.create` · **Feature:** none
- **Test:** `test/endpoint/admin/layout-templates.test.ts`

## AC3 — validated at save, and the reason is about people

A template row may carry default block data. That data is checked against the block type's fields
**here**, when the template is written, and not later when somebody applies it. The criterion states
the reason better than a status code can: _the person who finds the mistake must be the person who
made it._ Validating at apply would surface a template author's error to an unrelated editor,
mid-task, on a page they were trying to build.

`test/integration/layout-templates.test.ts` AC4 owns the refusal itself. This file asserts the wire
contract around it.

## A template's structure is immutable after creation

`updateTemplateBodySchema` accepts `name`, `description` and `contentTypeId` — and nothing else. So
there is **no route that can change a template's rows**. That is worth stating plainly, because it
is the strongest possible form of the bundle's headline guarantee: applying a template is a one-time
copy not merely because the apply code copies, but because the structure a page was built from
cannot afterwards be edited through the API at all. A live-linked implementation would have to be
built on purpose.

The corollary is a real limitation rather than a defect: fixing a typo in a template's structure
means creating a new one, and the old key is held forever by the soft-deleted row.

## The duplicate key was a 400 and its sibling a 409 — #977, closed

```
POST /admin/content-types     {"key":"<taken>"}  → 409 CONFLICT  "A content type with that key already exists."
POST /admin/layout-templates  {"key":"<taken>"}  → 409 CONFLICT  "A layout template with the key “…” already exists."
```

The route declared `201, 400, 401, 403, 422` and no `409`, so the generated document said a key
collision could not happen here. The two endpoints also use different **strategies** — the template
pre-checks and refuses, the content type attempts the insert and translates the constraint error —
and the pre-check is the better of the two, for a reason its own comment gives: soft-deleted rows
keep their keys, so a raw constraint error would be unactionable. So the strategy stayed and only
the class moved. `409` is now declared on this route **and on `/capture`**, which reaches the same
check through `createLayoutTemplate` — a repair that lands on one of two callers because the issue
named one is wave 4's recurring finding.

There is deliberately **no `details.fields`** on this refusal. 409 is not a field error: a panel
branches on the status here — "that key is taken, suggest another" — which is the whole reason the
class mattered.

"Taken means taken, soft-deleted rows included" is deliberate and is asserted separately: deleting a
template does not free its key.

## Scenarios

| #   | Given / When                                                                                       | Then                                                                                                                                                        | Class        |
| --- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| 1   | A two-row template with no blocks                                                                  | 201; both rows with their derived columns                                                                                                                   | `happy`      |
| 2   | A template carrying a block with valid default data                                                | 201; the block and its data are stored                                                                                                                      | `happy`      |
| 3   | Either create, read back through `GET /{id}`                                                       | the rows, columns, blocks and default data persist                                                                                                          | `round-trip` |
| 4   | A row shape outside the allow-list                                                                 | 400 `REQUEST_VALIDATION`, `details.fields["rows.0.shape"]` enumerating the eight                                                                            | `validation` |
| 5   | A presentational property on the body                                                              | 400 `REQUEST_VALIDATION`, "Unknown field."                                                                                                                  | `validation` |
| 6   | A body with no `key`, and one with no `name`                                                       | 400 `REQUEST_VALIDATION` naming each                                                                                                                        | `validation` |
| 7   | A key another template already holds                                                               | 409 `CONFLICT`, the same answer the sibling resource gives (#977 closed)                                                                                    | `conflict`   |
| 8   | A key held by a **deleted** template                                                               | the same refusal — deleting does not free the key                                                                                                           | `conflict`   |
| 9   | A `contentTypeId` no type has                                                                      | 422 `VALIDATION_FAILED`, `details.fields` naming `contentTypeId` (#932)                                                                                     | `notfound`   |
| 10  | No cookie, then a garbage token                                                                    | 401 both times                                                                                                                                              | `unauth`     |
| 11  | An admin without `content:manage`                                                                  | 403 `FORBIDDEN`                                                                                                                                             | `forbidden`  |
| 12  | An operator of another organisation (a tenant) who holds the permission, writing a layout template | 403 `FORBIDDEN`, key `layout.templates_are_the_instances`; every row is unchanged. Acting in the root, or holding the permission with `:all_orgs`, succeeds | `forbidden`  |

**Not applicable.** `list` — a single write. `ownership` — templates are instance-wide by
classification, which is why a template holds no organisation's words (#976, closed: capture carries structure only).
`locale`, `pii`, `ratelimit`, `feature-gate`.
