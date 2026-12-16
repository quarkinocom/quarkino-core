---
id: GET /documents/{key}
auth: public
feature:
test: test/endpoint/documents/documents.test.ts
dependsOn: []
settings: []
i18n: the body is served in the reader's locale, else the fallback, else the first it has
notes: "M80 T80.15. Public: a sign-up screen shows the text before there is a session. 🔒 An unknown document, a draft and a scheduled version are one 404."
---

# GET /documents/{key} — the current text of a document

- **Tier:** 2 · **Auth:** public · **Area:** documents
- **Test:** `test/endpoint/documents/documents.test.ts`

The version in force now: published, its effective date passed, and the latest such. Not the
newest version, and never a draft. S2 holds that with four versions at once.

**Locale.** `body` is in the reader's language (`Accept-Language`) where the version has it, else
the instance's fallback locale, else the first locale the version has; `locale` says which, and
`availableLocales` lists them all.

**🔒 A draft is not public.** A document that does not exist, one with only a draft, and one whose
only published version is dated in the future answer the same 404 with the same body, so nobody
learns from this endpoint that a new version is being prepared.

| #   | Given / When                                                                        | Then                                                                | Class      |
| --- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ---------- |
| S1  | a document with one effective version, no session                                   | 200; key, title, `isRequired`, version, `effectiveAt`, locale, body | happy      |
| S2  | 🔴 versions effective 20 and 5 days ago, one next week, and a draft dated yesterday | 200; the one from 5 days ago                                        | happy      |
| S3  | `Accept-Language: fa` then `de`, a version in `en` and `fa`                         | the `fa` text; then the `en` fallback                               | locale     |
| S4  | a version in `fa` alone, read in `de`                                               | 200; the `fa` text, `locale: fa`                                    | locale     |
| S5  | 🔒 unknown; draft only; scheduled only                                              | 404 each, with identical bodies                                     | notfound   |
| S6  | a key that is not one                                                               | 400                                                                 | validation |

**Not applicable:** `unauth`/`forbidden` (public), `conflict`, `list`, `pii` (the operator's text, about nobody), `ratelimit` (the public-read tier).
