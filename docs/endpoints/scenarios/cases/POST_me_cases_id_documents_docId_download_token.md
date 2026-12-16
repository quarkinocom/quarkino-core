---
id: POST /me/cases/{id}/documents/{docId}/download-token
auth: user
feature: "—"
test: test/endpoint/cases/case-documents.test.ts
dependsOn:
  - POST /me/cases/{id}/documents
settings: []
i18n: n/a
notes: "Two minutes, single-use, and only the hash is stored — the raw token exists in one response."
---

# POST /me/cases/{id}/documents/{docId}/download-token — scenarios

- **Auth:** user
- **Depends on:** `POST /me/cases/{id}/documents`
- **Test:** `test/endpoint/cases/case-documents.test.ts`

## Why a token exists at all

A case document cannot be a URL somebody keeps. The download endpoint is authenticated, but a
long-lived link to an identity document is a link that ends up in a chat message, a bookmark or a
support ticket — so the grant is minted per download, lives **two minutes**, and is spent on first
use.

## Only the hash is stored

`createCaseDownloadToken` stores `sha256(token)`; the raw value exists in exactly one response and
nowhere else. A leaked database row is therefore not a download, which is the same reasoning the
email-verification and data-export tokens use. S1 asserts the stored hash is not the token.

## The mint is scoped and the redemption is not

`accessibleDocument` refuses a document that is neither the caller's nor reachable by a
`cases:manage` admin, so a stranger cannot mint. That is asserted here, and it is **also** the check
the redemption endpoint does not run — see `GET …/download` and **#894**.

| #   | Given / When                                     | Then                                                                       | Class      |
| --- | ------------------------------------------------ | -------------------------------------------------------------------------- | ---------- |
| S1  | the owner mints for their own document           | 201 `{ token, expiresInSeconds: 120 }`; the stored value is a **hash**     | happy      |
| S2  | 🔴 a stranger mints for somebody else's document | 404; no grant row created                                                  | ownership  |
| S3  | a **different** input: a document id nobody has  | 404                                                                        | notfound   |
| S4  | no credentials                                   | 401                                                                        | unauth     |
| S5  | 🔴 a mint, read back from the grant row          | the document id, the minting address, an unused grant, a two-minute expiry | round-trip |

**Not applicable:** `validation` (no body; the ids are path parameters), `forbidden` (ownership is
a 404), `conflict`
(minting twice is legitimate — a person may retry), `feature-gate`, `locale`, `list`,
`ratelimit` (app default; the two-minute life is the real bound).
