---
id: DELETE /admin/tax/zones/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/tax-reads-and-zone-delete.test.ts
dependsOn: [POST /admin/tax/zones]
settings: []
perf:
  notBenchable: "a one-row delete of configuration behind a count of its rates"
i18n: error messages only
notes: "Delete a tax zone no rate names. Audited as tax_zone.delete. Experimental."
---

# DELETE /admin/tax/zones/{id} — taking a zone away

- **Auth:** admin · **Permission:** `tax.edit`
- **Test:** `test/endpoint/admin/tax-reads-and-zone-delete.test.ts`

A rate names its zone with `onDelete: Restrict`, so a zone with a rate cannot go: the service counts the
rates first and answers 409 `tax.still_referenced` (S5) instead of letting the database refuse. The
default zone is refused too (`tax.default_zone_required`, S6), as the default class is: without one a
destination that matches nothing has nowhere to land. A rate is retired by `isActive` or an end date,
which keeps what an order was taxed under; the order's own snapshot does not depend on the zone row.

One audit row, `tax_zone.delete`, targeting the zone's key, is written only when the zone went (S4, S5).

## Not applicable

- **list**, **ownership**, **ratelimit**, **locale**, **pii**, **feature-gate**, **round-trip** beyond the
  read-back in S4.

## Scenarios

| #   | Given / When                                                 | Then                                                           | Class                  |
| --- | ------------------------------------------------------------ | -------------------------------------------------------------- | ---------------------- |
| S4  | A zone no rate names                                         | 204; the row is gone, its read is a 404; one `tax_zone.delete` | `happy` · `round-trip` |
| S5  | A zone a rate names                                          | 409 `tax.still_referenced`; kept; no audit row                 | `conflict`             |
| S6  | The default zone                                             | 409 `tax.default_zone_required`; kept                          | `conflict`             |
| S7  | An unknown id; the same id twice                             | 404; 404 the second time                                       | `notfound`             |
| S8  | No cookie; a garbage token; a customer; an admin without tax | 401, 401, 403, 403; the zone is still there                    | `unauth` · `forbidden` |
