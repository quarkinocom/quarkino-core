---
id: POST /admin/cases/{id}/documents/{docId}/download-token
auth: admin
feature: cases
test: test/endpoint/admin/cases-and-documents.test.ts
dependsOn:
  - GET /admin/cases/{id}
settings: []
i18n: n/a
notes: "AC4 holds since #945: the grant records its minter and redemption requires it, plus a re-check that the officer may still see the document. The case id in the path is checked too (#946)."
perf:
  notBenchable: "mints a credential per request and writes an audit row — a load test would fill the grant table with live tokens"
---

# POST /admin/cases/{id}/documents/{docId}/download-token — scenarios

- **Auth:** admin · **Permission:** `cases.process` · **Feature:** `cases`
- **Depends on:** `GET /admin/cases/{id}`
- **Test:** `test/endpoint/admin/cases-and-documents.test.ts`

## What the token is, and it is carefully made

A 32-byte random, returned once and stored only as its SHA-256 hash; single-use, guarded by a `usedAt`
column on the consume rather than a read-then-write; 120 seconds; bound to the minting IP; and the mint
is audited with its actor. The response carries `cache-control: private, no-store`. Nothing about that
wants changing, and it is worth stating before the two things that do, so the finding is not read as a
verdict on the design.

## AC4 asks for a binding that is not there

The criterion: _"an admin download token is bound to the admin and the document, expires, and appears
in the audit log; a document from another case 404s."_ Four claims, and two hold.

- **the document** — yes, `documentId` is on the grant;
- **expires** — yes, 120 seconds, and the redeem checks it;
- **the admin** — **no.** The grant has no minter column, and a token minted by one officer is redeemed
  by another with a 200 and the file. That is **#945**;
- **a document from another case 404s** — **no.** `request.params.id` is read and never used, so this
  mints for any document through any case's URL. That is **#946**.

S3 and S4 assert both as they behave today, with links, rather than skipping: the endpoint has to keep
being tested, and a repair has to come past the assertions.

## The audit records the mint, and #945 is why that is not enough

`case_document.token_minted` carries the acting officer. If a token could only be redeemed by its
minter, that row would answer "who saw this customer's passport". It cannot, because the token is not
bound to them and the **download** is audited with a null actor. The mint's actor is therefore evidence
that somebody asked for a link, not that they used it.

## Not applicable

- **conflict** — two mints are two independent grants, deliberately; a second mint does not invalidate
  the first.
- **ownership**, **ratelimit**, **list**, **locale** — no per-actor scoping (that is the finding), no
  limiter, not a collection, nothing translatable.

## Scenarios

| #   | Given / When                                                     | Then                                                                                                                             | Class                  |
| --- | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| S1  | A document of this case                                          | 201 with a token and `expiresInSeconds`; a grant row exists holding only the **hash**, and the response says `private, no-store` | `happy` · `round-trip` |
| S2  | The audit log afterwards                                         | one `case_document.token_minted` row naming the acting officer                                                                   | `round-trip`           |
| S3  | A token minted by officer A, redeemed by officer B (AC4)         | 404 — the grant records `mintedById`; A can still spend their own, so the refusal did not burn it (#945)                         | `ownership`            |
| S4  | 🔴 A document of **another** case, through this case's URL (AC4) | 201 today (#946) — the path's case id is never read                                                                              | `notfound`             |
| S5  | A document id that names nothing                                 | 404 in the envelope, not 500                                                                                                     | `notfound`             |
| S6  | 🔒 The 201 body                                                  | the token and its lifetime, and no storage key, bucket URL, asset id or owner e-mail                                             | `pii`                  |
| S7  | The `cases` feature disabled                                     | 404                                                                                                                              | `feature-gate`         |
| S8  | No cookie, then a garbage token                                  | 401 both; no grant minted                                                                                                        | `unauth`               |
| S9  | An admin holding `content:manage` only                           | 403; no grant minted and no audit row                                                                                            | `forbidden`            |
