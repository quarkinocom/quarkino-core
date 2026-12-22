---
id: GET /admin/layout-templates/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/layout-templates.test.ts
dependsOn:
  - GET /admin/layout-templates/
settings: []
i18n: n/a
notes: "Serves a template's whole structure to any admin in the instance. A template holds no organisation's words: capture carries structure only (#976, closed)."
---

# GET /admin/layout-templates/{id} — scenarios

- **Auth:** admin · **Permission:** `layout_templates.view` · **Feature:** none
- **Depends on:** `GET /admin/layout-templates/`
- **Test:** `test/endpoint/admin/layout-templates.test.ts`

## The whole structure, and no one's words

The payload is the template and its full tree: rows with their shapes, columns with their widths,
and each block's `blockTypeId` plus its default `data`. A hand-written template's `data` is whatever
the author typed on purpose. A captured template carries **no** data at all: `POST
/admin/layout-templates/capture` no longer takes `includeData` (a request that sends it is refused),
so the page's words cannot reach a template and this read cannot serve them to another organisation
(#976, closed).

`LayoutTemplate` is classified `global_`, so this read narrows by nothing and every admin of the
instance may read every template. That is sound because a template is a shape, and the classification
reason, _"holds no organisation's data"_, is now true of every row the API can create.

## A deleted template is gone from this read

`deletedAt` is a soft delete — the row survives so a re-seed cannot resurrect a preset the owner
threw away — and this read answers `404` for one. That pair is worth asserting together: the API
says gone, the database says remembered, and both are correct for different readers.

## Scenarios

| #   | Given / When                           | Then                                                                 | Class       |
| --- | -------------------------------------- | -------------------------------------------------------------------- | ----------- |
| 1   | A template with two rows               | 200; both rows, their columns and their widths                       | `happy`     |
| 2   | A template carrying default block data | 200; the `data` is present on the block                              | `happy`     |
| 3   | An id no template has                  | 404 `NOT_FOUND`                                                      | `notfound`  |
| 4   | A template that has been deleted       | 404, while `layout_templates.deleted_at` is set and the row survives | `notfound`  |
| 5   | No cookie, then a garbage token        | 401 both times                                                       | `unauth`    |
| 6   | An admin without `content:manage`      | 403 `FORBIDDEN`                                                      | `forbidden` |
| 7   | Any successful read                    | no `passwordHash`, `twoFactorSecret`, `recoveryCodes` or token       | `pii`       |

**Not applicable.** `validation` — no body and no querystring. `round-trip`, `conflict` — a read.
`list` — a single template. `locale`, `ratelimit`, `feature-gate`.
