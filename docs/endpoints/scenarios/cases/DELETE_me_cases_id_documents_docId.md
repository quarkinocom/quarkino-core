---
id: DELETE /me/cases/{id}/documents/{docId}
auth: user
feature: "—"
test: test/endpoint/cases/case-documents.test.ts
dependsOn:
  - POST /me/cases/{id}/documents
settings: []
i18n: n/a
notes: "🔴 #893 — the row goes and the bytes stay. Outstanding tokens do die, by cascade."
---

# DELETE /me/cases/{id}/documents/{docId} — scenarios

- **Auth:** user
- **Depends on:** `POST /me/cases/{id}/documents`
- **Test:** `test/endpoint/cases/case-documents.test.ts`

## 🔴 AC 3, first half: an outstanding token dies with the document — by relation

`CaseDownloadToken.document` is `onDelete: Cascade`, so a link minted a minute ago stops working
the moment the document is deleted. Nothing in the delete path mentions tokens, which is precisely
why it is asserted rather than assumed: the invariant lives in the schema, and a change there would
leave a live grant pointing at a document that no longer exists with no test in this path to notice.

## 🔴 AC 3, second half: a reviewed document does not vanish silently — and does not vanish at all

`deletePendingDocument` matches only a `pending` row, and a zero-row result becomes a **403**. So
an approved document cannot be withdrawn: otherwise a case could be assembled, approved, and then
emptied of the evidence it was approved on. S3 asserts the refusal **and** that the row, the asset
and the bytes are all still there — "does not vanish silently" is a claim about what survives, not
about a status code.

## 🔴 The bytes outlive the delete (#893)

`deleteCaseDocumentForUser` calls `deleteAsset(doc.assetId)`, which is `prisma.asset.delete` — the
**row**. There is no storage call anywhere on this path.

Compare `media.service.ts`, which deletes the row and _then_ the objects, with the ordering argued
in a comment and a shared-checksum check before it; and `export/retention.ts`, which does the same
for expired data exports. Case documents are the most sensitive files this instance holds and they
are the one path that does not remove them.

Nothing in the API can serve the bytes afterwards — every read path resolves an asset row for the
storage key — so this is a **retention** failure rather than an access-control one. But a person who
deleted their passport scan has not deleted their passport scan, and every backup taken afterwards
contains it. Filed as **#893**; S1b pins the current behaviour so the fix turns it red.

## The pair has to match

A document id that is the caller's own but belongs to a **different** case is a 404. The handler
checks `doc.caseId !== caseId` as well as ownership, so the route cannot be used to reach across
one's own cases by guessing.

| #   | Given / When                                             | Then                                                               | Class      |
| --- | -------------------------------------------------------- | ------------------------------------------------------------------ | ---------- |
| S1  | the owner deletes a pending document                     | 204; the document and the asset row are gone; the listing is empty | round-trip |
| S1b | 🔴 the same, checking storage (**#893**)                 | the **object is still there** — measured and pinned                | round-trip |
| S2  | 🔴 a token minted before the delete (AC 3)               | the grant is gone by cascade; the outstanding link is dead         | round-trip |
| S3  | 🔴 a document an admin has approved (AC 3)               | 403; the row, the asset and the bytes all stay                     | forbidden  |
| S4  | 🔴 a stranger's document id                              | 404; their row compares **equal**                                  | ownership  |
| S5  | a **different** input: the caller's document, wrong case | 404 — the pair must match                                          | notfound   |
| S6  | no credentials                                           | 401                                                                | unauth     |

**Not applicable:** `validation` (no body), `conflict` (the reviewed case is a 403, which is the
documented answer), `feature-gate`, `locale`, `list`, `pii` (204 has no body), `ratelimit` (app
default).
