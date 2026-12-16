---
id: POST /admin/fiscal-documents/{id}/render
auth: admin
feature: checkout
test: test/endpoint/admin/fiscal-documents.test.ts
dependsOn:
  - GET /admin/fiscal-documents/{id}
settings: []
i18n: n/a
notes: "Queue a page of the document, or try a FAILED one again, once. Audited. READY and RUNNING pages are answered as they are. Experimental."
---

# POST /admin/fiscal-documents/{id}/render — scenarios

- **Auth:** admin · **Permission:** `orders.edit`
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

## What "re-render" can and cannot mean

The document never changes, so there is no re-issue, and sending it to a customer is not a feature of this
server (no service renders and mails an invoice), so there is no "re-send" here. What an operator can
do is the thing the customer cannot see: ask for a page in a language, and put a FAILED one back in the
queue. A READY or RUNNING page is returned as it is (S16: 200, nothing queued, nothing recorded); a
FAILED one becomes PENDING and is queued once, and the audit log records who asked (S15), with the
document's number, language and calendar and never the failure's text.

## Not applicable

- **conflict** — asking twice for a page that is PENDING collapses onto its one job; **list**,
  **feature-gate**, **locale** beyond the body's `locale`.

## Scenarios

| #   | Given / When                                                                            | Then                                                                                                                   | Class                  |
| --- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| S15 | A new page, then the same one FAILED                                                    | 202 each; the row is PENDING with its error cleared; two audit rows naming the actor and the document, no failure text | `happy` · `round-trip` |
| S16 | A page that is READY                                                                    | 200 with the state; nothing queued; no audit row                                                                       | `round-trip`           |
| S17 | A malformed locale; an unknown property                                                 | 400 naming the field; nothing stored                                                                                   | `validation`           |
| S18 | An id that names nothing                                                                | 404                                                                                                                    | `notfound`             |
| S19 | 🔴 Another organisation's document                                                      | 404; no render, no audit row; one's own is 202                                                                         | `ownership`            |
| S20 | No cookie; a garbage token; an admin without orders; one holding only the order reports | 401, 401, 403, 403; no render                                                                                          | `unauth` · `forbidden` |
