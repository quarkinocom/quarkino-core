---
id: GET /me/documents
auth: user
feature:
test: test/endpoint/documents/documents.test.ts
dependsOn:
  - GET /documents/{key}
settings: []
i18n: error messages only
notes: "M80 T80.15. `acceptedVersion` is the LAST version this person accepted, which after a new version takes effect is an older one; `accepted` is about the current version."
---

# GET /me/documents — where I stand on each document

- **Tier:** 2 · **Auth:** user · **Area:** documents
- **Test:** `test/endpoint/documents/documents.test.ts`

Every document that has a version in force, with that version and what this person has
accepted. A document with only a draft is not listed: there is nothing to accept yet.

Two fields answer two questions. `acceptedVersion` and `acceptedAt` say what the person last
agreed to. `accepted` says whether that is the **current** version, and `acceptanceRequired` is
true where it is not and the document is required: a route behind `requiresAcceptance` then
answers `403 documents.acceptance_required`. Sent `private, no-store`.

| #   | Given / When                                                | Then                                                                              | Class       |
| --- | ----------------------------------------------------------- | --------------------------------------------------------------------------------- | ----------- |
| S1  | a required document not accepted, and one with only a draft | 200; one row: owed, nothing accepted; the drafted one absent; no credential field | happy + pii |
| S2  | after accepting; and an optional document                   | accepted and nothing owed; the optional one never owed                            | happy       |
| S3  | 🔴 a newer version takes effect after I accepted            | `currentVersion` 2, `acceptedVersion` 1, `accepted` false, owed again             | conflict    |
| S4  | 🔒 another person accepted                                  | my row shows nothing accepted                                                     | ownership   |
| S5  | no session; a garbage token                                 | 401 both                                                                          | unauth      |

**Not applicable:** `notfound`, `validation` (no input), `list` (unpaged: a handful of rows), `locale`.
