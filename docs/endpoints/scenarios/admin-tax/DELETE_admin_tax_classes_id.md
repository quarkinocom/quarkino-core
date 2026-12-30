---
id: DELETE /admin/tax/classes/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/tax-class-lifecycle.test.ts
dependsOn: [POST /admin/tax/classes]
settings: []
perf:
  notBenchable: "a one-row delete of configuration behind four counts of what names it"
i18n: error messages only
notes: "Delete a tax class nothing names. Audited as tax_class.delete. A named class is retired with PATCH isActive: false. Experimental."
---

# DELETE /admin/tax/classes/{id} — taking a class away

- **Auth:** admin · **Permission:** `tax.edit`
- **Test:** `test/endpoint/admin/tax-class-lifecycle.test.ts`, `test/endpoint/admin/tax-class-delete-race.test.ts`

A class is named by its KEY from places no foreign key reaches: a product's `tax_class`, a shipping
method's `taxClassKey` and a content type's sale config. A rate names it by id with `onDelete: Restrict`.
The service counts all four first and answers 409 `tax.class_in_use`, whose message says which and how many
(`rates:1, shippingMethods:1, products:1`, and `trashedProducts:1` for one in the trash, which can be restored). The default class is refused (`tax.default_class_required`).
A class is the instance's, like a zone: an operator acting for one organisation is refused with 403
`tax.classes_are_the_instances`. Retire a named class with `PATCH` and `isActive: false` instead.

One audit row, `tax_class.delete`, targeting the class's key, is written only when the class went.

## Not applicable

- **list**, **ownership**, **ratelimit**, **locale**, **pii**, **feature-gate**.

## Scenarios

| #   | Given / When                                                                     | Then                                          | Class                   |
| --- | -------------------------------------------------------------------------------- | --------------------------------------------- | ----------------------- |
| S1  | A class nothing names                                                            | 204; the row is gone; one `tax_class.delete`  | `happy` · `round-trip`  |
| S2  | A class a rate, a method and a product name                                      | 409 `tax.class_in_use` naming the three; kept | `conflict`              |
| S3  | The default class; an unknown id                                                 | 409 `tax.default_class_required`; 404         | `conflict` · `notfound` |
| S4  | An operator acting in another organisation                                       | 403 `tax.classes_are_the_instances`; kept     | `forbidden`             |
| S5  | A product or a method being saved with it, the save first; then the delete first | 409 counting it, kept; the save is 422        | `conflict` · `race`     |
