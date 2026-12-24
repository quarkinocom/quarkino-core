---
id: GET /admin/campaigns/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/panel-records-get.test.ts
dependsOn: [GET /admin/campaigns/]
settings: []
perf:
  notBenchable: "a primary-key read of one configuration row; the list beside it is the one measured"
i18n: error messages only
notes: "One campaign by id, in the shape of its list row. Experimental (#129)."
---

# GET /admin/campaigns/{id} — one campaign

- **Auth:** admin · **Permission:** `coupons.list` (the list's own)
- **Test:** `test/endpoint/admin/panel-records-get.test.ts`

The panel opens a record from a link: a bookmark, a notification, a link pasted by a colleague. The list
alone made it page through to find the record, and a record past the first pages could not be opened. This
answers one by id, in the item shape of its list, so a screen can use either. The record belongs to the
instance (no organisation), exactly as its list does.

## Not applicable

- **conflict**, **list**, **ownership**, **ratelimit**, **locale**, **pii**, **feature-gate** — a read of one
  configuration row.

## Scenarios

| #   | Given / When                                                                                                                         | Then                                                                          | Class                  |
| --- | ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- | ---------------------- |
| S1  | A record and its list                                                                                                                | 200, equal to the list's item                                                 | `happy` · `round-trip` |
| S4  | A sale on entries, on terms, on a content type; an entry kept from the reader's roles, one of another organisation, one that is gone | `targetNames` in the order of `targets`; null for the last three alike (#222) | `happy` · `ownership`  |
| S2  | An unknown id                                                                                                                        | 404                                                                           | `notfound`             |
| S3  | No cookie; an admin without the list's right                                                                                         | 401, 403                                                                      | `unauth` · `forbidden` |
