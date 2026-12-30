# Invoices and credit notes

The legal paper of a sale: issued once when the order is paid, never changed, corrected only by another paper. The buyer reads and downloads their own; an operator finds any of them.

## Who, and what must be true first

- **Customer**: documents of their own orders. Guests have no route.
- **Operator**: `orders.list` for the list, `orders.view` to open and download, `orders.edit` to ask for a page again. Reach by the order's organisation. These four routes are marked experimental.
- The `checkout` switch. The order was paid. The seller's legal data was set when it was.
- A page is a file made by a worker; it needs the queue and storage.

## The map

```mermaid
flowchart TD
  A["Order paid"] --> B{"Frozen data enough?"}
  B -->|"yes"| C["Invoice stored, number taken"]
  B -->|"no"| D["Order event invoice_not_issued,<br/>operations told"]
  D --> E["Computed for the buyer when asked"]
  C --> F["Return finalised, or desk refund"]
  F --> G["Credit note stored"]
  C --> H{"Page asked for"}
  G --> H
  H --> I["PENDING"] --> J["RUNNING"]
  J --> K["READY: file"]
  J --> L["FAILED"]
  L -->|"asked again"| I
  J -->|"10 minutes without its worker, asked again"| I
  K -->|"90 days"| M["Swept, the next ask makes it again"]
```

## Journeys

### J1. A customer reads and downloads their invoice

**Where they are.** A paid order's page.

1. `GET /me/orders/{id}/invoice` → number, date, seller, buyer, lines with net and tax, tax per rate, places, notes as keys, `refundedCents`. The page may draw it itself.
2. `GET /me/orders/{id}/documents` → the invoice and every credit note, in the order they were issued; a credit note names the invoice it corrects.
3. "Download" → `GET /me/orders/{id}/documents/{documentId}/pdf`. The server writes a row for this language and the instance's calendar, queues the work and waits up to three seconds [src/services/invoice/render.service.ts]. 200: the file, named by its number. 202: `{render: {id, status}}`.
4. On 202 the page shows "being prepared" and asks the same again after a moment.

**Result.** A file that does not depend on today's settings: a reprint says what it said. The language is the reader's, the calendar is the instance's.

**If, and else.**

| What is different                                                                                                                                        | Answer                                                                                | What the person sees                          | What next                                                             |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------- | --------------------------------------------------------------------- |
| Not paid                                                                                                                                                 | 409 `order.invoice_after_paid`                                                        | —                                             | Pay                                                                   |
| Paid, then cancelled or refunded                                                                                                                         | 200 (it looks at `paidAt`)                                                            | The invoice; perhaps no credit note beside it | Support                                                               |
| Paid, and the shop issues the invoice later, at dispatch ([order workflow](../../order-workflow.md#when-the-invoice-is-issued)), or none could be issued | 409 `order.invoice_not_issued_yet`; no number is taken                                | "Not issued yet"                              | Ask again after dispatch                                              |
| An order from before stored invoices that has a number                                                                                                   | 200, computed from the order                                                          | An invoice with no file                       | `documents` is empty: **dead end** for the file                       |
| Paid wholly by store credit                                                                                                                              | The same paper                                                                        | —                                             | —                                                                     |
| A document of another order, another's, none                                                                                                             | 404 `invoice.document_not_found`                                                      | —                                             | —                                                                     |
| Another's order                                                                                                                                          | 404 `order.not_found`                                                                 | —                                             | —                                                                     |
| 31st file in ten minutes                                                                                                                                 | 429                                                                                   | Wait. Polling 202 counts too                  | A page should back off                                                |
| Queue down                                                                                                                                               | 202, `PENDING`                                                                        | "Being prepared"                              | Ask again: each ask queues anew                                       |
| Rendering failed                                                                                                                                         | 202 with `FAILED` when it failed while this request waited; the next ask puts it back | Waits for ever if the fault is the document's | **Dead end**; only an operator's log says why. Operators are not told |
| Two presses                                                                                                                                              | One row, one job                                                                      | —                                             | —                                                                     |
| The worker died while making it                                                                                                                          | 202 for ten minutes, then taken up again                                              | —                                             | —                                                                     |
| An unreadable locale                                                                                                                                     | The page in English                                                                   | —                                             | —                                                                     |
| Persian reader, Gregorian instance                                                                                                                       | Persian words, Gregorian dates                                                        | —                                             | By design                                                             |

**What else changes.** A render row and a private file. No audit row for a read. **Order and time.** A page lives 90 days, is made again at need. **Can it be taken back.** —

### J2. An operator finds a document and opens it

**Where they are.** Orders, the tab "Invoices and credit notes" ([screens](../../admin-panel/screens.md)).

1. `GET /admin/fiscal-documents/` with `q` (part of a document's or an order's number, any case), `kind`, `orderId`, `issuedFrom`/`issuedTo`, `effectiveFrom`/`effectiveTo` (in the calendar named by `dateCalendar`), sorted by issue date, number or total; newest first.
2. They open one → `GET /admin/fiscal-documents/{id}` → seller and buyer as printed, lines, tax per rate, due date, reason of a credit note, its credit notes or the invoice it reverses, and its pages with state and attempts.
3. "Download" → `GET /admin/fiscal-documents/{id}/pdf?locale=` → 200 the file or 202 `{render}`.
4. A failed page: "Try again" → `POST /admin/fiscal-documents/{id}/render?locale=` → 200 when it is ready already, 202 when queued.

**If, and else.**

| What is different                                     | Answer                           | What the person sees                       | What next              |
| ----------------------------------------------------- | -------------------------------- | ------------------------------------------ | ---------------------- |
| No `orders.list` / `orders.view` / `orders.edit`      | 403                              | —                                          | Ask for the role       |
| Another organisation's document, or one with no order | 404 `invoice.document_not_found` | —                                          | An instance-wide role  |
| `%` or `_` in `q`                                     | Taken as letters                 | —                                          | —                      |
| Nothing found                                         | 200, empty                       | Empty                                      | Widen                  |
| A name or an email in `q`                             | 200, empty                       | Nothing, though the list shows `buyerName` | Find the order instead |
| `orders.view` but not `orders.edit`                   | Downloading makes the page too   | The permission is only about the button    | —                      |
| Render pressed twice                                  | 202, 202; one job                | —                                          | —                      |
| Ready or running                                      | 200 or 202, nothing queued       | —                                          | —                      |
| Session of the panel ended                            | 401                              | Sign-in                                    | —                      |
| A total across currencies                             | No totals are answered           | —                                          | Reports (15)           |

**What else changes.** `FiscalDocumentRenderRequested` in the audit log, only when something was queued. No mail to anybody. **Can it be taken back.** Nothing here changes a document. There is no "void" and no "send to the buyer".

## Seen as a product

1. **A paid order may have no document.** By decision: money is never refused for a record that cannot support an invoice. **Fixed (F-135):** the order says so (event `invoice_not_issued`, with what is missing) and operations are sent `order.invoice_not_issued.ops` (`src/services/order/workflow/effects.ts`). checked: the buyer's read still takes a number on a GET (`src/services/order/order-invoice.service.ts:211`).
2. **A buyer's own cancellation leaves the invoice uncorrected on this path.** checked: `cancel_paid` in `src/services/order/workflow/default-workflow.ts:338` has no credit-note effect. Whether law asks for one is the owner's question.
3. A guest, who is owed an invoice as much as anybody, cannot read one; it is not attached to a message either.
4. A page that failed for good looks like one being prepared.
5. The list cannot be searched by buyer, though it shows the buyer.
6. No bulk download for an accountant's month (exports: 15-data-support).
7. Money is `…Cents` on the buyer's invoice and `…Minor` on their documents.
8. **Fixed (#356):** the buyer of an invoice on terms is told that it is overdue, once, within the hour after its due date
   (`invoice.overdue`, the hourly job `invoice-overdue`, `sweepOverdueInvoices` in src/services/invoice/outstanding.service.ts): by
   email, or by text where the invoice has a phone alone and that route is on. A message the queue refused is tried again an hour later. Not where the order is paid, refunded or cancelled,
   nor on immediate terms. What fell due before the upgrade counts as told (`invoice_overdue_notices`), and so does what falls due
   while every route is off. **Nothing else changes:** overdue is not a state that is stored, and no list, report, dashboard or
   page of the customer shows it. **Missing:** a list of overdue invoices for the desk.

## Operations told here

| Operation                                        | Journey | Scenario document                                                                                                                     |
| ------------------------------------------------ | ------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /me/orders/{id}/invoice`                    | J1      | [GET_me_orders_id_invoice.md](../../endpoints/scenarios/orders/GET_me_orders_id_invoice.md)                                           |
| `GET /me/orders/{id}/documents`                  | J1      | [GET_me_orders_id_documents.md](../../endpoints/scenarios/orders/GET_me_orders_id_documents.md)                                       |
| `GET /me/orders/{id}/documents/{documentId}/pdf` | J1      | [GET_me_orders_id_documents_documentId_pdf.md](../../endpoints/scenarios/orders/GET_me_orders_id_documents_documentId_pdf.md)         |
| `GET /admin/fiscal-documents/`                   | J2      | [GET_admin_fiscal-documents.md](../../endpoints/scenarios/admin-fiscal-documents/GET_admin_fiscal-documents.md)                       |
| `GET /admin/fiscal-documents/{id}`               | J2      | [GET_admin_fiscal-documents_id.md](../../endpoints/scenarios/admin-fiscal-documents/GET_admin_fiscal-documents_id.md)                 |
| `GET /admin/fiscal-documents/{id}/pdf`           | J2      | [GET_admin_fiscal-documents_id_pdf.md](../../endpoints/scenarios/admin-fiscal-documents/GET_admin_fiscal-documents_id_pdf.md)         |
| `POST /admin/fiscal-documents/{id}/render`       | J2      | [POST_admin_fiscal-documents_id_render.md](../../endpoints/scenarios/admin-fiscal-documents/POST_admin_fiscal-documents_id_render.md) |
