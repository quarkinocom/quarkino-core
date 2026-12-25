---
id: GET /admin/commerce/groups/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/panel-records-get.test.ts
dependsOn: [GET /admin/commerce/groups]
settings: []
perf:
  notBenchable: "a primary-key read of one configuration row; the list beside it is the one measured"
i18n: error messages only
notes: "One customer group by id, in the shape of its list row, with its `memberCount`. Experimental (#129)."
---

# GET /admin/commerce/groups/{id} — one customer group

- **Auth:** admin · **Permission:** `customer_groups.list` (the list's own)
- **Test:** `test/endpoint/admin/panel-records-get.test.ts`
- **For one organisation:** `memberCount` is left out, since it counts everybody's (#222; `test/endpoint/_meta/instance-writes.test.ts`).

The panel opens a record from a link: a bookmark, a notification, a link pasted by a colleague. The list
alone made it page through to find the record, and a record past the first pages could not be opened. This
answers one by id, in the item shape of its list, so a screen can use either. The record belongs to the
instance (no organisation), exactly as its list does.

## Not applicable

- **conflict**, **list**, **ownership**, **ratelimit**, **locale**, **pii**, **feature-gate** — a read of one
  configuration row.

## Scenarios

| #   | Given / When                                 | Then                          | Class                  |
| --- | -------------------------------------------- | ----------------------------- | ---------------------- |
| S1  | A record and its list                        | 200, equal to the list's item | `happy` · `round-trip` |
| S2  | An unknown id                                | 404                           | `notfound`             |
| S3  | No cookie; an admin without the list's right | 401, 403                      | `unauth` · `forbidden` |
