---
id: GET /admin/layout-templates/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/layout-templates.test.ts
dependsOn:
  - GET /admin/layout-templates/
settings: []
i18n: n/a
notes: "The read that serves a captured template's contents to any admin in the instance — which is where #976's leak is actually collected."
---

# GET /admin/layout-templates/{id} — scenarios

- **Auth:** admin · **Permission:** `layout_templates.view` · **Feature:** none
- **Depends on:** `GET /admin/layout-templates/`
- **Test:** `test/endpoint/admin/layout-templates.test.ts`

## The whole structure, including any captured data

The payload is the template and its full tree: rows with their shapes, columns with their widths,
and each block's `blockTypeId` plus its default `data`. That last field is the one that matters
here. A hand-written template's `data` is whatever the author typed, and a captured template's
`data` is whatever was on the page it was taken from.

`LayoutTemplate` is classified `global_`, so this read narrows by nothing. In the reproduction on
#976 a third, unrelated organisation's editor reads this endpoint and receives the words from
another tenant's published page. The capture route created the situation; this is the endpoint that
serves it, and the scenario documenting it lives on the capture rather than here because that is
where the decision has to be made.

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
