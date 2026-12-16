---
id: GET /admin/tax/classes/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/tax-reads-and-zone-delete.test.ts
dependsOn: [GET /admin/tax/classes]
settings: []
perf:
  notBenchable: "a primary-key read of one configuration row; the list beside it is the one measured"
i18n: error messages only
notes: "One tax class by id, in the shape of its list row. Experimental."
---

# GET /admin/tax/classes/{id} — one tax class

- **Auth:** admin · **Permission:** `tax.list`
- **Test:** `test/endpoint/admin/tax-reads-and-zone-delete.test.ts`

The list gives every row and a detail screen opens one; this answers it without paging the list to find
it. The body equals the list's row for the same id (S1 asserts it against the list), so a screen can use
either. Tax tables belong to the instance and carry no organisation.

## Not applicable

- **conflict**, **list**, **ownership**, **ratelimit**, **locale**, **pii**, **feature-gate** — a read of one
  configuration row.

## Scenarios

| #   | Given / When                                                 | Then                         | Class                  |
| --- | ------------------------------------------------------------ | ---------------------------- | ---------------------- |
| S1  | A class and its list                                         | 200, equal to the list's row | `happy` · `round-trip` |
| S2  | An unknown id                                                | 404                          | `notfound`             |
| S3  | No cookie; a garbage token; a customer; an admin without tax | 401, 401, 403, 403           | `unauth` · `forbidden` |
