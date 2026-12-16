---
id: GET /admin/fiscal-documents/{id}
auth: admin
feature: checkout
test: test/endpoint/admin/fiscal-documents.test.ts
dependsOn:
  - GET /admin/fiscal-documents/
settings: []
i18n: n/a
notes: "One invoice or credit note: lines, seller and buyer as values, credit notes that correct it, and each rendered page's state. Experimental."
---

# GET /admin/fiscal-documents/{id} — scenarios

- **Auth:** admin · **Permission:** `orders.view`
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

## What the body leaves out

A failed render's `error` is kept for the server's log and is not answered: it names paths and
libraries. The page's `status` and `attemptCount` are what an operator needs to decide to try again.
The content hash (tamper evidence) is not answered either; the integrity check is its own surface.

## Not applicable

- **validation**, **conflict**, **round-trip**, **list**, **ratelimit**, **locale**, **feature-gate** — a
  read of one record with a path parameter and nothing else.

## Scenarios

| #   | Given / When                                        | Then                                                                                                 | Class                  |
| --- | --------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ---------------------- |
| S7  | An invoice with a credit note and a render          | 200: lines, seller and buyer, `creditNotes`, `renders`; the note's own read has `reversesDocumentId` | `happy` · `pii`        |
| S8  | An id that names nothing                            | 404 in the envelope                                                                                  | `notfound`             |
| S9  | 🔴 Another organisation's document                  | 404, identical to the unknown id's; one's own is 200                                                 | `ownership`            |
| S10 | No cookie; a garbage token; an admin without orders | 401, 401, 403                                                                                        | `unauth` · `forbidden` |
