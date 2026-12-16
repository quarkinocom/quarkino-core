---
id: GET /admin/fiscal-documents/{id}/pdf
auth: admin
feature: checkout
test: test/endpoint/admin/fiscal-documents.test.ts
dependsOn:
  - GET /admin/fiscal-documents/{id}
settings: []
i18n: n/a
perf:
  notBenchable: "the cost is the render queue and a PDF engine, which a request-rate measure does not describe; the customer's download of the same mechanism is the one with a record"
notes: "The rendered PDF through the API, by the customer download's mechanism; 202 with the state while it renders. Never a URL. Experimental."
---

# GET /admin/fiscal-documents/{id}/pdf — scenarios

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

## The same mechanism as the customer's download, and no URL

`requestDocumentRender` asks for the page in the language named (default the request's) and the
instance's calendar, the endpoint waits a few seconds, and answers the file, or `202` and the render's
state to ask again on. The bytes are read out of private storage and sent with `Cache-Control: private,
no-store`; no storage or bucket address is ever answered (S11 asserts none). A failed page is retried by
asking again, as on the customer's side, and a queue outage answers the same 202.

A request for a document of another organisation starts **no** render (S13 counts rows): the 404 comes
before the work, so a stranger's id cannot be used to make this server spend CPU on it.

## Not applicable

- **round-trip**, **conflict**, **list**, **locale** beyond the `locale` parameter, **feature-gate** — a read.

## Scenarios

| #   | Given / When                       | Then                                                                                                                                | Class                   |
| --- | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| S11 | No render yet; then the worker ran | 202 with `PENDING` and a job queued; then 200, `application/pdf`, a filename of the number, `%PDF-`, `no-store`, no storage address | `happy`                 |
| S12 | `?locale=fa`; a malformed locale   | a render row for `fa`; 400 naming `locale`                                                                                          | `locale` · `validation` |
| S13 | 🔴 Another organisation's document | 404, and no render row                                                                                                              | `ownership`             |
| S14 | No cookie; an admin without orders | 401, 403; no render row                                                                                                             | `unauth` · `forbidden`  |
