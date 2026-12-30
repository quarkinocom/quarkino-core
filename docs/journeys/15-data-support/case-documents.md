# Case documents

The papers behind a case: a passport scan, a bank statement, a certificate. The applicant hands them in against a checklist, an officer opens each, approves or rejects it. A document never has an address of its own: every look at it needs a fresh ticket that works once, for two minutes, for one person, from one network address.

## Who, and what must be true first

- **Applicant**: the case is theirs. Uploading needs no status: it works in a draft, in review and after the decision.
- **Officer**, per action [src/routes/admin/cases.routes.ts]: list the documents waiting `cases.list`, read `cases.view`, mint a ticket `cases.edit`, spend it `cases.view`, decide `cases.edit`. The coarse `cases:manage` holds all; `cases:author` holds all but `process`, and since opening a document asks the permission that decides on it, it can open what it decides on.
- **Switch** `cases`.
- **Upload policy** `ugc_attachment` (the one of review attachments): by default PDF, Word, Excel, PowerPoint, text, CSV, zip, up to 25 MB, stored privately [src/services/media/policy-defaults.ts]. **No images**: a photograph taken with a phone is refused.
- **Scanner**: when one is configured, a file is unreadable until its verdict is clean.
- **Checklist**: the type's `requiredDocTypes` (key, label, required).

## The map

```mermaid
stateDiagram-v2
  [*] --> missing: the type asks for it
  missing --> pending: upload
  pending --> [*]: the owner deletes it
  pending --> approved: officer
  pending --> rejected: officer, with a note
  rejected --> approved: officer changes their mind
  approved --> rejected: officer changes their mind
  rejected --> pending2: the owner uploads another
  state "a second document, pending" as pending2
```

```mermaid
flowchart LR
  M["Mint a ticket (201)"] --> T{"Within 2 minutes, same person, same address, first time?"}
  T -->|"yes"| F["The file, as an attachment"]
  T -->|"spent"| G["410"]
  T -->|"late or other address"| X["403"]
  T -->|"other person, no longer allowed, or not clean"| N["404, ticket not spent"]
  G --> M
  X --> M
```

## Journeys

### J1. The applicant hands in three papers

**Where they are.** Their case's page, block "Documents".

1. → `GET /me/cases/{id}/documents` → `checklist` (each asked paper with its best status: `approved` over `pending` over `rejected`, or `missing`) and `documents`, newest first. A type with no checklist answers `checklist: []`: the page offers a free upload.
2. They choose a file for "Identity" → `POST /me/cases/{id}/documents?type=identity`, multipart, one file → 201 `pending`. The page sets the row to "waiting".
3. They see the wrong page was scanned → `DELETE /me/cases/{id}/documents/{docId}` → 204. Row, file and thumbnails go. They upload again.
4. They check what arrived: "View" → `POST /me/cases/{id}/documents/{docId}/download-token` → 201 `token`, `expiresInSeconds: 120`; at once `GET /me/cases/{id}/documents/{docId}/download?token=…` → the file, always as a download, never shown inside the page.

**Result.** Three rows, pending. The officers' "Document reviews" badge is three higher, and `GET /admin/cases/documents` lists the three.

**If, and else.**

| What is different                                           | Answer                                                                           | What the person sees                         | What next                                                                                                        |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------- | -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| A photograph (JPEG, PNG)                                    | 422 `upload.type_not_allowed` with the type                                      | "This kind of file is not accepted"          | Make a PDF of it; on a phone nearly a **dead end**. Or an operator widens the policy, for review attachments too |
| A renamed file (bytes are not what it says)                 | 422 `upload.content_mismatch`                                                    | —                                            | Nothing was stored                                                                                               |
| Over the policy's size                                      | 422 (media too large)                                                            | The limit                                    | Over the parser's own ceiling the upload is cut off earlier, before any policy                                   |
| No file                                                     | 400 `media.file_required`                                                        | —                                            | —                                                                                                                |
| `type` left out, or a word the type does not know           | 201 with `other`, or with that word                                              | It is not on the checklist; only in the list | Not validated, not bounded [src/controllers/case/case-document.controller.ts]                                    |
| Two files for one paper, or a double click                  | 201 twice                                                                        | Two pending rows                             | Delete one                                                                                                       |
| The network dropped after the upload                        | Stored                                                                           | Unknown                                      | Read the list before sending again                                                                               |
| Upload to a decided case                                    | 201                                                                              | A pending paper on a closed case             | Nothing forbids it; nobody is told                                                                               |
| Delete an approved or rejected paper                        | 403 `case.only_a_pending_document_can_be`                                        | —                                            | Upload a better one beside it                                                                                    |
| Delete twice                                                | 404 `case.document_not_found`                                                    | Treat as gone                                | —                                                                                                                |
| The file is also used elsewhere                             | 204; the row goes, the bytes stay, the audit row says `assetRetained`            | Nothing                                      | —                                                                                                                |
| Ticket spent (reload, download manager, link preview)       | 410 `case.download_link_used`                                                    | —                                            | Mint a new one; offer a button, not a link                                                                       |
| Ticket older than two minutes                               | 403 `case.download_link_expired`                                                 | —                                            | Mint a new one                                                                                                   |
| The phone changed from wifi to mobile between the two calls | 403 `case.download_link_network_bound`                                           | —                                            | Mint a new one; behind addresses that change per request a **dead end**                                          |
| No ticket · an invented one                                 | 400 `case.download_token_required` · 403 `case.download_token_invalid`           | —                                            | —                                                                                                                |
| Somebody else's ticket                                      | 404 `case.document_not_found`                                                    | —                                            | —                                                                                                                |
| Not scanned yet, or infected                                | 404 `media.media_not_found`; the ticket is not spent and no audit row is written | Indistinguishable from "gone"                | Try later with the same ticket, within its two minutes (Seen as a product, 2)                                    |
| Another person's case or document                           | 404                                                                              | —                                            | —                                                                                                                |

**What else changes.** Audit: `case_document.uploaded`, `.deleted`, `.token_minted`, `.downloaded`, with the actor; a delete also writes the media layer's `media.deleted` for the file, with `cause: "owner"`, its type and size, and never its name; `.downloaded` is written only once the file is clean and the ticket spent. **No timeline row** for an upload or a delete, and no notice to the officers. The panel's badges `cases.pending_docs` and the widget follow (30 to 60 s late). Privacy export: the papers are listed with the path that leads to them, never embedded. Minted tickets are removed after 30 days.

**Order and time.** An officer may decide between the applicant's list and their delete: 403, and the page shows the decision. The delete and the decision are both conditional on their own row only: a decision that read the document before it was deleted answers an error, not a lost paper (_the exact status is unverified_; `update` on a missing row). One ticket, two simultaneous requests: exactly one gets the file, the other 410.

**Can it be taken back.** Deleting: no. The file is removed from storage.

### J2. An officer works through the papers of a case

**Where they are.** The case's page in the panel ([case desk](case-desk.md)); `documents` is in `GET /admin/cases/{id}` as a list.

1. From "Document reviews" (`GET /admin/cases/documents`, the pending papers oldest first; `?status=approved`, `rejected` or `any` lists the others newest first) they open a case. They open the first paper: `POST /admin/cases/{id}/documents/{docId}/download-token` → 201; `GET /admin/cases/{id}/documents/{docId}/download?token=…` → the file.
2. It is fine: `PATCH /admin/cases/{id}/documents/{docId}/review` `{status: "approved"}` → 200 with `reviewedAt`.
3. The second is cut off: `{status: "rejected", note: "The second page is missing"}` → 200.
4. Many at once, all seen: the bulk actions `approve` and `reject` of `case_documents` ([bulk actions](../03-governance/bulk-actions.md)); one note for all.

**Result.** The checklist shows approved and rejected; the applicant knows why.

**If, and else.**

| What is different                                                   | Answer                                                                                | What the officer sees            | What next                                                |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | -------------------------------- | -------------------------------------------------------- |
| The audit row of a download cannot be written                       | 503 `case.document_not_recorded`; no byte                                             | "Could not be recorded"          | Ask for a new token: that one is spent                   |
| Holds `cases.view` but not `cases.edit`                             | Mint 403; view allowed, decide 403                                                    | Can read the case, not the paper | A grant, or a colleague                                  |
| Another organisation's case                                         | 404 `case.document_not_found`                                                         | —                                | —                                                        |
| The document is of another case than the address says               | 404, and the ticket is **not** spent                                                  | —                                | Correct the address                                      |
| Rights were taken away in the two minutes                           | 404 or 403                                                                            | —                                | —                                                        |
| Status not `approved` or `rejected`                                 | 400                                                                                   | —                                | A review cannot be set back to `pending`                 |
| Already decided                                                     | 200: overwritten; the earlier reviewer, note and date are only in the case's timeline | —                                | —                                                        |
| Rejected without a note                                             | 200                                                                                   | —                                | The applicant gets an empty reason; the panel should ask |
| The second time the same decision on the same paper (a better note) | 200; timeline row; **no message** (same dedupe key)                                   | —                                | Write to the person another way                          |
| Every paper approved                                                | Nothing more happens                                                                  | —                                | The officer moves the case by hand                       |

**What else changes.** Timeline row `document_reviewed` with the note (the owner sees it) and, in its metadata, which paper. `case.document_reviewed` to the owner: email and inbox, with type, status and note. Audit: `case_document.reviewed`, with the verdict and the note. The bulk actions send one message per paper.

**Order and time.** Two officers on one paper: the last one wins; both notices go out, when the decisions differ. No claim, no version. The applicant may delete a pending paper while the officer reads it: the decision then fails.

**Can it be taken back.** By the opposite decision; not to "pending".

## Seen as a product

1. **Fixed (F-246):** the menu's "Document reviews" (`/engagement/cases/documents`) now has its list: `GET /admin/cases/documents` pages the documents waiting for review in the acting organisation, oldest first, each with its type, upload time, `caseId`, the case's number (`trackingCode`) and the customer's e-mail, behind `cases.list` (the menu item's own; deciding still needs `cases.edit`). Its total is the badge's count. A `status` query (`pending` by default, `approved`, `rejected`, `any`) lists the decided ones too, newest first (`src/routes/admin/cases.routes.ts`). An officer opens the case from a row and decides there; the bulk actions can select from this list.
2. **Fixed (F-562):** `redeemDownloadToken` reads the scan verdict before it spends the ticket and before it writes `case_document.downloaded`; a file that is not clean is a `404 media.media_not_found` with nothing spent or recorded (`src/services/case/case-document.service.ts`).
3. **Fixed (F-563):** minting a ticket for an officer needs `cases.edit`, the permission that decides on the document, so `cases:author` can open what it can decide on; status moves and assignment stay `cases.process` (`src/routes/admin/cases.routes.ts`).
4. **Fixed (F-040):** a decision writes `case_document.reviewed`, with the verdict and the reason given (`src/controllers/case/admin-case.controller.ts`).
5. **Not a defect (F-652):** the upload declares 413 and 415 (src/routes/case/me-cases.routes.ts), and
   both can be answered: 413 when the body passes the multipart ceiling, 415 for a body that is not
   multipart (src/plugins/errorHandler.plugin.ts, the multipart branch). A file the policy refuses is
   422 (`MediaTooLargeError`, src/utils/app-error.ts). **Found:** the same route's description says
   "an image or a PDF" while the `ugc_attachment` policy refuses images.
6. Photographs are refused by default, and the policy is shared with review attachments (checked). Give case documents a policy of their own.
7. `type` is free text (checked): bound it to the checklist plus `other`.
8. Upload after the decision, with nobody told (checked): refuse in terminal statuses or notify.
9. No file name or size in the document rows; three "other" papers look the same. No preview.
10. The ticket is bound to one address; behind a rotating carrier address it may never match. _Unverified in practice._

## Operations told here

| Operation                                                 | Journey | Scenario document                                                                                       |
| --------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------- |
| `GET /me/cases/{id}/documents`                            | J1      | [scenario](../../endpoints/scenarios/cases/GET_me_cases_id_documents.md)                                |
| `POST /me/cases/{id}/documents`                           | J1      | [scenario](../../endpoints/scenarios/cases/POST_me_cases_id_documents.md)                               |
| `DELETE /me/cases/{id}/documents/{docId}`                 | J1      | [scenario](../../endpoints/scenarios/cases/DELETE_me_cases_id_documents_docId.md)                       |
| `POST /me/cases/{id}/documents/{docId}/download-token`    | J1      | [scenario](../../endpoints/scenarios/cases/POST_me_cases_id_documents_docId_download_token.md)          |
| `GET /me/cases/{id}/documents/{docId}/download`           | J1      | [scenario](../../endpoints/scenarios/cases/GET_me_cases_id_documents_docId_download.md)                 |
| `POST /admin/cases/{id}/documents/{docId}/download-token` | J2      | [scenario](../../endpoints/scenarios/admin-cases/POST_admin_cases_id_documents_docId_download-token.md) |
| `GET /admin/cases/{id}/documents/{docId}/download`        | J2      | [scenario](../../endpoints/scenarios/admin-cases/GET_admin_cases_id_documents_docId_download.md)        |
| `PATCH /admin/cases/{id}/documents/{docId}/review`        | J2      | [scenario](../../endpoints/scenarios/admin-cases/PATCH_admin_cases_id_documents_docId_review.md)        |
| `GET /admin/cases/documents`                              | J2      | [scenario](../../endpoints/scenarios/admin-cases/GET_admin_cases_documents.md)                          |
