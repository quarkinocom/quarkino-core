---
id: GET /me/orders/{id}/documents/{documentId}/pdf
auth: user
feature: "—"
test: test/endpoint/orders/order-document-pdf.test.ts
dependsOn:
  - GET /me/orders/{id}/documents
settings:
  - instance_calendar
  - reports_timezone
i18n: per-locale
notes: "🔴 The page carries the seller's registration number — correct, and the opposite of what AC 5 says."
perf:
  notBenchable: "the first download queues a Typst render; a load test measures the renderer and the queue"
---

# GET /me/orders/{id}/documents/{documentId}/pdf — scenarios

- **Auth:** user · **Rate limit:** 30 / 10 minutes, bespoke
- **Tests:** `test/endpoint/orders/order-document-pdf.test.ts` (the surface contract, with a mocked
  media store and real rendered bytes) and `test/endpoint/orders/documents.test.ts` § _the gaps
  T30.92 adds_.

## Two test files, and why the work is not repeated

`order-document-pdf.test.ts` came with T62.5 and already covers the parts that need a rendered file
and a storage double: the content type, the filename, the actual bytes, the enumeration-oracle
equality, the 401, and both retryable-202 paths. Re-implementing any of it here would give two tests
of one rule, which disagree the day the rule changes.

What T30.92 adds is the four cases that need no render at all, and they live in `documents.test.ts`
beside the list they belong with: an order that has no documents, a real document id borrowed from
another order, the unauthenticated pair, and a draft order refusing a document that genuinely exists.

## The refusal is decided before the document is looked up

`getMyDocumentPdf` proves the order is the caller's, then searches **that order's** documents for the
id. So a document id from another customer's order and one that never existed are indistinguishable —
the same 404, which is AC 5 of #316 and is asserted there as an equality between two responses.

The gaps file adds the case that equality does not reach: a real id from another order, requested
against an order the caller **does** own. Same refusal, and the assertion is made non-vacuous by
checking the foreign document really is in the database.

## 🔴 The page carries the seller's registration number, and AC 5 says it must not

This bundle's AC 5 reads: _"The seller's registration numbers are NOT in the customer's copy: they are
the instance's own detail and serve no purpose the customer has."_

`buildRenderModel` disagrees, deliberately:

```ts
const sellerLines = [
  document.sellerLegalName,
  ...(document.sellerVatNumber ? [t("invoice.pdf.vat_number", ...)] : []),
  ...(document.sellerRegistrationNumber ? [t("invoice.pdf.registration_number", ...)] : []),
  ...(document.sellerAddress ? [document.sellerAddress] : []),
];
```

**The code is right.** A legal invoice identifies its issuer, and in most of the jurisdictions this
instance sells into the registration number is a required particular. What the criterion describes is
true of the JSON list one endpoint over — a storefront rendering a table of documents has no use for
it — and false of the printed document itself.

So the criterion is correct about one of its two endpoints. Raised for an amendment scoping it to the
API shape rather than "the customer's copy", which reads as covering both. Nothing in the code should
move.

**Not asserted by a test, deliberately.** The rendered PDF's text is inside compressed content
streams, so a substring check over the bytes proves nothing, and the only cheap alternative is to
call `buildRenderModel` directly from an endpoint test — reaching below the HTTP layer to assert a
property of the HTTP response, which is the exact shape T30.12 filed as #840. The finding is recorded
here and escalated; it is not dressed up as a passing scenario.

## Why it is not benchable

The first download for a (document, locale) pair **queues a Typst compile**; later ones are a cached
read. A load test would measure whichever of those it happened to hit, and mostly it would measure the
renderer and the queue rather than the endpoint. The route's own ceiling says the same thing in
another form — 30 requests per 10 minutes exists to cap render-triggering abuse, so a benchmark would
be measuring the limiter within twenty seconds.

| #   | Given / When                                                  | Then                                                                       | Class     |
| --- | ------------------------------------------------------------- | -------------------------------------------------------------------------- | --------- |
| S1  | a rendered document, downloaded                               | 200 `application/pdf`, the document number as the filename, real PDF bytes | happy     |
| S2  | 🔴 another customer's document id, and one that never existed | the **same** refusal, compared byte for byte                               | ownership |
| S3  | a render still in flight                                      | 202 carrying the state to retry on — never a broken file                   | happy     |
| S4  | the queue is down                                             | 202 with a retryable state, not a 500                                      | conflict  |
| S5  | no session                                                    | 401, like every route in this plugin                                       | unauth    |
| S6  | an order with no documents at all                             | 404 for any document id — the list answers `[]`, this answers nothing      | notfound  |
| S7  | 🔴 a REAL document id from another order, on an order I own   | 404, identical to an invented id, and the foreign document really exists   | ownership |
| S8  | no cookie, then a garbage token                               | 401 both, before any document is looked up                                 | unauth    |
| S9  | a `draft` order whose document exists                         | 404 — order visibility is decided before the document lookup               | notfound  |

S1–S5 are `order-document-pdf.test.ts`; S6–S9 are `documents.test.ts`.

**Not applicable:** `forbidden` (no capability to lack), `validation` (both inputs are path ids),
`round-trip` (a read), `list`, `feature-gate` (not gated), `pii` in the response-body sense — the
response is either a PDF or a render state, and the PDF's contents are the invoice, which is
addressed under AC 5 above.
