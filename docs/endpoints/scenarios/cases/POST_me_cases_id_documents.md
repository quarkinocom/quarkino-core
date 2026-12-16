---
id: POST /me/cases/{id}/documents
auth: user
feature: "—"
test: test/endpoint/cases/case-documents.test.ts
dependsOn:
  - POST /me/cases/
settings:
  - "upload policy: ugc_attachment"
i18n: n/a
notes: "🔴 The allowlist reads the CONTENT — a renamed executable is refused and leaves no Asset row."
---

# POST /me/cases/{id}/documents — scenarios

- **Auth:** user
- **Depends on:** `POST /me/cases/`
- **Test:** `test/endpoint/cases/case-documents.test.ts`

## What is being uploaded decides how the scenarios are written

A passport scan, a birth certificate, a bank statement. The access boundary is the feature, so
almost every row here is a refusal, and the ones that are not are checked for what they left behind.

## 🔴 AC 1 — the check is on the content, and the failure leaves nothing

The file in S2 is named `passport.pdf`, declares `application/pdf`, and begins `MZ`. An allowlist
reading the extension or the declared type accepts it, and a case file becomes a way to park an
executable where an officer will later download it. This was the path where the magic-byte sniff was
invented (M36 T36.1c), and it now answers to the same policy as the other three upload paths — which
is what makes "the same file is accepted or refused identically" assertable rather than hopeful.

The second half of the criterion is the one a status-code assertion misses: **no `Asset` row
survives the attempt**, and nothing reached storage. A refusal that had already written leaves a row
nothing references and bytes nothing will ever sweep — which is exactly the state #893 describes
arriving by a different route.

S3 refuses an honest file of the wrong kind (a real PNG, declared as one; the policy allows
documents only), and **S3b uploads a PDF successfully** — without it, S2 and S3 would both pass for
an allowlist that refused everything, which is a broken product rather than a security feature.

## AC 4 — the answer names nothing that could be fetched

The DTO is six fields and none of them is the asset. The assertion is written against the row's own
`storageKey` and `id` values, plus a check that no `http` URL appears at all, rather than against a
list of key names — a pre-signed URL arriving under a new name would pass a key check.

| #   | Given / When                                         | Then                                                                 | Class      |
| --- | ---------------------------------------------------- | -------------------------------------------------------------------- | ---------- |
| S1  | a PDF on the caller's own case                       | 201 `pending`; the row, the asset and the stored object all exist    | round-trip |
| S2  | 🔴 `MZ` bytes named `.pdf` and declared PDF (AC 1)   | 422; **no asset row, no document row, nothing in storage**           | validation |
| S3  | a **different** input: a real PNG, honestly declared | 422 — the policy allows documents only                               | validation |
| S3b | a PDF, after both refusals                           | 201 — so the refusals above are the allowlist, not a broken endpoint | happy      |
| S4  | a multipart body with no file part                   | 400                                                                  | validation |
| S5  | 🔴 a stranger uploading into somebody else's case    | 404; nothing written                                                 | ownership  |
| S6  | no credentials                                       | 401                                                                  | unauth     |
| S7  | 🔴 any successful upload (AC 4)                      | the exact key set; no storage key, no asset id, no URL               | pii        |

**Not applicable:** `forbidden` (ownership is expressed as 404), `notfound` beyond S5 (the case id
is the only lookup), `conflict` (a second document of the same type is legitimate — the checklist
takes the best status per type), `feature-gate`, `locale`, `list`, `ratelimit` (app default; the
size cap and the single-file policy are the real bounds).
