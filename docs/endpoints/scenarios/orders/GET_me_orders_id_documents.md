---
id: GET /me/orders/{id}/documents
auth: user
feature: "—"
test: test/endpoint/orders/documents.test.ts
dependsOn:
  - GET /me/orders/{id}
settings:
  - legal_name
  - vat_number
  - "seller registration/postcode/city/phone — stored on the document, never served here"
i18n: n/a
notes: "🔴 The response SCHEMA is what keeps the seller block out, not the mapper — proved by sabotage."
---

# GET /me/orders/{id}/documents — scenarios

- **Auth:** user · **Test:** `test/endpoint/orders/documents.test.ts`
- Invoices and credit notes for one of the caller's own orders, in issue order (M40 T40.3a AC4).

## The scenario class is immutability over time

A fiscal document has to reproduce what was **issued**, not what today's code would compute. Every
field of it has a live source it could plausibly have been read from instead:

| On the document                      | The live source it does not use          |
| ------------------------------------ | ---------------------------------------- |
| `sellerLegalName`, `sellerVatNumber` | the `legal_name` / `vat_number` settings |
| the line titles and references       | the order's own lines                    |
| `netMinor`, `taxMinor`, `grossMinor` | the order's money columns                |
| the buyer block                      | the order's `shipTo`                     |

S3 changes **all four** and requires the response to be byte-identical. An assertion naming today's
values would agree with a recomputing implementation and stop agreeing the day a rate moved — which
is the day it matters and the day nobody is looking.

## 🔴 And the real guarantee is a database trigger, not this endpoint

S3 is a property of `getMyOrderDocuments`, and a refactor could lose it. What cannot be lost is
`legal_documents_no_update`:

```sql
RAISE EXCEPTION
  'legal_documents is immutable once issued: correct it with a credit note, never an edit (M40 T40.2c)';
```

It refuses **every** UPDATE and DELETE on a document and on its lines, with one carve-out for the
GDPR erasure discharge. S11 asserts all three refusals and asserts the **message**, because that is
what a developer meets at 2am and it names the remedy.

This is worth having in an endpoint document rather than only in the migration: a reader asking "what
stops an invoice changing" should find the answer at the layer that actually holds it.

## 🔴 The seller block is kept out by the SCHEMA, not by the mapper (AC 5)

`getMyOrderDocuments` builds `CustomerDocumentDTO` and simply does not select any seller field. That
looks like the guard. It is not.

Sabotage, in two steps:

| What was broken                                                   | Result                                               |
| ----------------------------------------------------------------- | ---------------------------------------------------- |
| the mapper leaks `sellerRegistrationNumber` and `sellerVatNumber` | **all 16 green** — the response schema stripped them |
| the mapper **and** `orderDocumentListResponseSchema` both opened  | S8 red                                               |

`orderDocumentListResponseSchema` is `additionalProperties: false` at both levels, and Fastify's
serialiser drops what a schema does not declare. So **the schema is the net**, and a change that
widened it would find no second line of defence behind it. Same shape as the cart's `contexts` field
in T30.12, and the same conclusion: record which of the two layers is real, because a reviewer
reading the mapper will conclude the wrong one.

S8 is written against the row rather than against an absence: it asserts
`stored.sellerRegistrationNumber` is truthy first, so the check cannot pass because the field
happened to be empty.

## 🔴 AC 5 is right about this endpoint and wrong about its sibling

The criterion reads: _"The seller's registration numbers are NOT in the customer's copy: they are the
instance's own detail and serve no purpose the customer has."_

True here. **Not true of `GET /me/orders/{id}/documents/{documentId}/pdf`**, this bundle's other
endpoint, where `buildRenderModel` puts the registration number into the seller block on the page:

```ts
...(document.sellerRegistrationNumber
  ? [t("invoice.pdf.registration_number", { value: document.sellerRegistrationNumber })]
  : []),
```

That is correct and in most EU jurisdictions required — a legal invoice identifies its issuer. The
criterion's _reasoning_ holds for a JSON list a storefront renders and fails for the printed document
itself. Raised for an amendment scoping AC 5 to the API shape; the code is not the thing to change,
and this document records the behaviour either way.

## A scenario that was vacuous, and how it was caught

S11 was originally "a credit note against another order's invoice cannot name it here". It passed —
and the sabotage that should have broken it (building `numberById` from **every** document in the
database) left all sixteen green.

The reason: my order's list held one invoice with no parent to resolve, so widening the map changed
nothing. The scenario asserted an absence that nothing would have produced.

Trying to construct the state properly then ran into the trigger above: a credit note cannot be
re-pointed at a foreign invoice, because a legal document cannot be edited at all. So the `?? null`
fallback in the mapper is **unreachable through any path**, including a direct write — defensive code
for a state the database forbids. S11 was rewritten to assert the trigger instead, which is the
stronger property and the one that makes the fallback moot.

## What the lenses produced

- **The finance lens** asked whether the customer's copy should carry the document's `contentHash`,
  so a customer could verify it. Dismissed: the hash is the instance's own audit trail, `verifyDocument`
  in `integrity.service.ts` is what reads it, and `test/integration/legal-document-integrity.test.ts`
  covers it. A customer holding a hash they cannot recompute learns nothing. S9 asserts it stays out.
- **The customer lens** asked why a credit note lists every line when only part of the order was
  refunded. A partial credit by amount is spread pro-rata across the lines, so each line's share is
  visible rather than a single opaque total. Recorded, not asserted — it is the credit-note service's
  contract and `test/integration/credit-note.test.ts` owns it.

| #   | Given / When                                                             | Then                                                                             | Class      |
| --- | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------- | ---------- |
| S1  | one issued invoice on a two-line order                                   | 200 with its own frozen money and both lines, each carrying its stored `unit`    | happy      |
| S2  | 🔴 a credit note issued against that invoice                             | listed beside it, naming it **by number**, from a separate series (AC 3)         | happy      |
| S3  | 🔴 the legal entity, the line titles, the money and the address all move | the response is **byte-identical** (AC 2)                                        | round-trip |
| S4  | an order with no stored document                                         | 200 `{documents: []}` — not a 500 (AC 4)                                         | happy      |
| S5  | 🔴 another customer's order, and an id that never existed                | 404 both, byte-identical — and their document really exists (AC 1)               | ownership  |
| S6  | no cookie, then a garbage token                                          | 401 both times                                                                   | unauth     |
| S7  | this customer's own `draft` order                                        | 404 — `customerVisible` is a property of the state                               | notfound   |
| S8  | 🔴 a document whose row **holds** a registration number                  | it appears nowhere, nor does any other seller field (AC 5)                       | pii        |
| S9  | the document's `contentHash` and payment reference                       | neither is served; `expectNoPii` and `expectNoInternalAnnotations` pass          | pii        |
| S10 | two credit notes against one invoice                                     | both listed, both naming the parent, and the list is in issue order              | list       |
| S11 | 🔴 an UPDATE, a line UPDATE and a DELETE against a stored document       | all three refused by the database, with the message that names the remedy (AC 2) | conflict   |
| S12 | the empty case beside the populated one                                  | the same response shape — no client has to special-case an empty record          | list       |

**Not applicable:** `forbidden` (no capability to lack; S5 is the ownership refusal), `validation`
(the only input is a path id), `feature-gate` (not gated), `locale` (a document is served as stored;
its localisation happens in the PDF, whose own document covers it), `ratelimit` (the
`authenticated-read` tier default, with no bespoke ceiling).
