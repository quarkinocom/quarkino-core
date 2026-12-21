---
id: DELETE /admin/tax/rates/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/tax-reads-and-zone-delete.test.ts
dependsOn: [POST /admin/tax/rates]
settings: []
perf:
  notBenchable: "a one-row delete of configuration"
i18n: error messages only
notes: "Delete a tax rate. Audited as tax_rate.delete. Experimental."
---

# DELETE /admin/tax/rates/{id} — taking a rate away

- **Auth:** admin · **Permission:** `tax.edit`, for the root organisation
- **Test:** `test/endpoint/admin/tax-reads-and-zone-delete.test.ts`

For a rate made by mistake, and before deleting its zone, which is refused while a rate names it (F-213).
An order keeps the rules it was taxed under, so nothing already sold changes. A sale made afterwards finds
the zone's other rates, or none. To change a rate from a date on, end it with `validTo` and add the next.

The audit row keeps the rate's name, class and zone, since the row itself is gone.

## Not applicable

- **validation**: the only input is an id, and an unknown one is the 404 of S2. **conflict**: nothing names a rate.
- **list**, **ownership**, **ratelimit**, **locale**, **pii**, **feature-gate**.

## Scenarios

| #   | Given / When                                                                                  | Then                                                                   | Class                  |
| --- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ---------------------- |
| S1  | A rate, whose zone was refused deletion                                                       | 204; its read is a 404; one `tax_rate.delete`; the zone can be deleted | `happy` · `round-trip` |
| S2  | An unknown id; the same id twice                                                              | 404; 404 the second time                                               | `notfound`             |
| S3  | No cookie; a garbage token; a customer; an admin without tax; another organisation's operator | 401, 401, 403, 403, 403 `tax.rates_are_the_instances`; the rate stays  | `unauth` · `forbidden` |
