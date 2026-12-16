# T30.92 — Customer fiscal documents: invoices and their credit notes

Closes #659.

Two endpoints, two scenario documents, 21 scenarios. **All five acceptance criteria are met by the
product.** One of them is met in a way the criterion did not anticipate, and needs amending rather
than fixing.

## ⚠️ AC 5 is right about one of its two endpoints

> The seller's registration numbers are NOT in the customer's copy: they are the instance's own
> detail and serve no purpose the customer has.

True of `GET /me/orders/{id}/documents`, and asserted there. **Not true of
`GET /me/orders/{id}/documents/{documentId}/pdf`**, where `buildRenderModel` puts the registration
number in the seller block on the page — correctly, because a legal invoice identifies its issuer and
in most jurisdictions this instance sells into, that particular is required.

The criterion's reasoning holds for a JSON list a storefront renders and fails for the printed
document. **The code is not the thing to change.** Requesting an amendment scoping AC 5 to the API
shape, on the #584 precedent.

It is **not** asserted by a test, deliberately: the PDF's text sits in compressed content streams, so
a substring check over the bytes proves nothing, and the only cheap alternative is calling
`buildRenderModel` from an endpoint test — reaching below the HTTP layer to assert a property of the
HTTP response, which is the shape T30.12 filed as #840. It is recorded in the scenario document and
escalated, not dressed up as a passing scenario.

## Acceptance criteria

| AC                                                                                               | Verdict                                                              | Where                                        |
| ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- | -------------------------------------------- |
| 1 — another customer's order is a 404, with a second customer's id                               | ✅ met                                                               | `documents.test.ts` S5, and the sibling's S7 |
| 2 — moving the legal entity, tax rates, address and product titles leaves every document unmoved | ✅ met, **twice over**                                               | S3 (the endpoint) and S11 (the database)     |
| 3 — a credit note names the invoice it reverses by NUMBER                                        | ✅ met                                                               | S2, S10                                      |
| 4 — an order with no stored document still answers rather than 500ing                            | ✅ met                                                               | S4, and the PDF's S6                         |
| 5 — the seller's registration numbers are not in the customer's copy                             | ⚠️ met by the list; **the PDF carries it, correctly** — amend the AC | S8, and the PDF document's §🔴               |

## Two findings about where the guarantees actually live

**🔴 The response schema keeps the seller block out, not the mapper.** `getMyOrderDocuments` simply
does not select any seller field, which looks like the guard. Sabotage says otherwise:

| What was broken                                                   | Result                                      |
| ----------------------------------------------------------------- | ------------------------------------------- |
| the mapper leaks `sellerRegistrationNumber` and `sellerVatNumber` | **all 16 green** — the schema stripped them |
| the mapper **and** `orderDocumentListResponseSchema` both opened  | S8 red                                      |

`additionalProperties: false` at both levels is the net. Same shape as the cart's `contexts` field in
T30.12, and the same conclusion: record which layer is real, because a reviewer reading the mapper
will conclude the wrong one.

**🔴 Immutability is a database trigger, and this bundle now asserts it.** S3 proves the endpoint does
not follow the live sources; that is a property of one function. `legal_documents_no_update` refuses
**every** UPDATE and DELETE on a document and on its lines, with one carve-out for the GDPR erasure
discharge:

```
legal_documents is immutable once issued: correct it with a credit note, never an edit (M40 T40.2c)
```

S11 asserts all three refusals and asserts the message, because that is what a developer meets at 2am
and it names the remedy.

## A scenario of mine that was vacuous, and the sabotage that said so

S11 was originally "a credit note against another order's invoice cannot name it here". It passed.
The sabotage that should have broken it — building the `reversesDocumentNumber` lookup from **every**
document in the database — left all sixteen green, because my order's list held one invoice with no
parent to resolve. The scenario asserted an absence nothing would have produced.

Constructing the state properly then hit the trigger: a credit note cannot be re-pointed, because a
legal document cannot be edited at all. So the mapper's `?? null` fallback is unreachable through any
path including a direct write. S11 was rewritten to assert the trigger, which is the stronger property
and the one that makes the fallback moot.

Both facts are in the scenario document. The first draft is recorded there too — a scenario that was
weak and is now not is more useful to the next reader than one that was always right.

## The fast check

```
npm run typecheck                      clean — tsc across four tsconfigs
npx vitest run test/endpoint/orders     6 files · 48 tests
npx vitest run test/endpoint/_meta/    21 files · 146 tests
```

The 48 includes the five pre-existing files in this area; this bundle adds 16.

## Sabotage

| Sabotage                                                         | Went red                                    |
| ---------------------------------------------------------------- | ------------------------------------------- |
| the mapper leaks the seller block                                | **nothing** — the schema is the guard       |
| the mapper **and** the schema both leak it                       | S8                                          |
| `getMyOrderDocuments` drops its owner check                      | S5                                          |
| the document reports the ORDER's money instead of its own        | S3                                          |
| the `reversesDocumentNumber` map reaches every order's documents | **nothing** — see above; scenario rewritten |

The fifth row is the one worth keeping. It also had to be run twice: the first attempt referenced
`prisma` in a file that does not import it, so five tests failed on a module error rather than on the
behaviour. A sabotage that breaks the module proves nothing about the guard, and the tell is that
_too much_ went red rather than too little.

## No second `_fixtures.ts`

This bundle's tests live in `test/endpoint/orders/`, which the unmerged T30.21 branch also writes to.
The fixtures here are local to `documents.test.ts` rather than a second `_fixtures.ts`, so the two
branches add disjoint files and cannot conflict on merge. The shared fiscal kit
(`test/helpers/fiscal.ts` — `makeFiscalOrder`, `seedSellerIdentity`) is used rather than re-rolled.

## Files

```
docs/endpoints/scenarios/orders/GET_me_orders_id_documents.md                    12 scenarios
docs/endpoints/scenarios/orders/GET_me_orders_id_documents_documentId_pdf.md      9
test/endpoint/orders/documents.test.ts                                           16 tests
```

`GET /me/orders/{id}/documents/{documentId}/pdf` keeps `test/endpoint/orders/order-document-pdf.test.ts`
as its front-matter `test:` — that file owns the rendered-bytes contract and this bundle adds only
the four cases needing no render, beside the list they belong with. Both files are named in the
scenario document.

No file outside lane L2 was touched. `perf.notBenchable` is declared on the PDF (the first download
queues a Typst compile, and the route's own 30-per-10-minutes ceiling would be what a benchmark
measured); `perf` is omitted on the list, which is benchable and unbenched.
