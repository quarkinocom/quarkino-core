---
id: GET /admin/fiscal-documents/
auth: admin
feature: checkout
test: test/endpoint/admin/fiscal-documents.test.ts
dependsOn:
  - GET /admin/orders/
settings: []
i18n: n/a
notes: "Invoices and credit notes across orders, by kind, order, issue date and number. Organisation-scoped through the order. Experimental."
---

# GET /admin/fiscal-documents/ — scenarios

- **Auth:** admin · **Permission:** `orders.list`
- **Test:** `test/endpoint/admin/fiscal-documents.test.ts`

## A document belongs to its order's organisation

A fiscal document has no organisation column. It belongs to the organisation of the **order** it was
issued for, and every read here narrows by `order.organizationId`, the way the document reports do. A
document of another organisation is the 404 an unknown id is, byte for byte (S9 compares the two bodies),
and appears in no list, count or search. A document with no order is reached by no organisation-limited
operator.

The guard is the orders' own: `orders.list` and `orders.view` read, `orders.edit` asks for work. A
resource of its own (`invoices.*`) would be a grant that every existing role is given by a migration
before anybody could open an invoice, and the catalogue already treats a document as the order's fiscal
record. Every capability that reaches `orders.view` reaches `orders.edit`, so no operator exists who may
read and not ask; the test holds the two refusals it can build (a role with no orders at all, and one
with only the orders' reports).

## `q` is a number, and a wildcard in it is a character

`q` matches the document's number or its order's number in any case. `%` and `_` are escaped, since
`contains` hands the text to `LIKE` as written (S2). The sort is the declared contract (`issuedAt`,
`number`, `total`); an undeclared one is a 400 naming it.

## Not applicable

- **round-trip**, **conflict**, **notfound**, **ownership** (organisation scope, not actor), **feature-gate**
  beyond the checkout flag the whole group sits behind, **ratelimit**, **locale** — a read of money, with
  no id, no actor scope and nothing translatable.

## Scenarios

| #   | Given / When                                                      | Then                                                                       | Class                  |
| --- | ----------------------------------------------------------------- | -------------------------------------------------------------------------- | ---------------------- |
| S1  | Two invoices and a credit note                                    | 200, newest first, the note naming the order and the invoice it corrects   | `happy` · `list`       |
| S2  | `kind`, `orderId`, `q` (any case, a wildcard), an undeclared sort | each narrows with the filtered total; `%` finds nothing; the sort is a 400 | `list` · `validation`  |
| S3  | `issuedFrom`, `issuedTo`, an unparseable date, an empty result    | bounded; 400 for the date; 200 with no rows                                | `list` · `validation`  |
| S4  | `page=2&pageSize=2`; `pageSize=500`                               | one row, `total: 3`; 400 naming `pageSize`                                 | `list`                 |
| S5  | 🔴 Two organisations, an operator acting in one                   | only its documents, count and search included                              | `ownership`            |
| S6  | No cookie; a garbage token; an admin without orders               | 401, 401, 403                                                              | `unauth` · `forbidden` |
| S7  | The body of every row                                             | no storage key, no internal annotation                                     | `pii`                  |
