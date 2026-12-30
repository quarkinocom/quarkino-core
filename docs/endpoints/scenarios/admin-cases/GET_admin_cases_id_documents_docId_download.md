---
id: GET /admin/cases/{id}/documents/{docId}/download
auth: admin
feature: cases
test: test/endpoint/admin/cases-and-documents.test.ts
dependsOn:
  - POST /admin/cases/{id}/documents/{docId}/download-token
settings: []
i18n: n/a
notes: "The one action this whole surface exists to control. Since #945 the row names the officer who took the bytes, and the token is spendable only by the officer it was issued to. Every response header is a hardening decision worth asserting."
perf:
  notBenchable: "streams a private object and consumes a single-use token — a load test would need one freshly minted grant per request"
---

# GET /admin/cases/{id}/documents/{docId}/download — scenarios

- **Auth:** admin · **Permission:** `cases.view` · **Feature:** `cases`
- **Depends on:** `POST /admin/cases/{id}/documents/{docId}/download-token`
- **Test:** `test/endpoint/admin/cases-and-documents.test.ts`

## Two gates, and the second one is not decorative

The route needs `cases.view`, and the query needs a live token. Either alone would be weaker in a
different way: the capability alone would make every document one URL away from any viewer, and the
token alone would make a leaked link enough. Together, a link that escapes is useless without a
session and a session is useless without a fresh link.

The refusals are distinct and each says something true:

|                          |                                                       |
| ------------------------ | ----------------------------------------------------- |
| no `token` at all        | `400` — the request is malformed                      |
| unknown or expired token | `403`                                                 |
| a token already used     | `410` — gone, not forbidden: it existed and was spent |
| minted from another IP   | `403`                                                 |

`410` for reuse rather than `403` is the interesting choice, and it is right: it distinguishes "you
never had this" from "you had it and it is spent", which is the difference between an attack and a
double-click.

## The headers are the hardening, and they are asserted

```
Content-Disposition: attachment; filename="<sanitised>"
X-Content-Type-Options: nosniff
Content-Security-Policy: default-src 'none'; sandbox
Cache-Control: private, no-store
```

A customer's identity document must never render in the browser, never be sniffed into a type it did
not claim, never execute, and never sit in a shared cache. Four headers, four different ways this goes
wrong, and none of them is visible in a 200. S2 asserts all four.

The scan verdict is checked separately: the token established that this person may see this _file_, and
says nothing about the bytes, so an infected document is still refused — only the privacy half of the
gate is waived.

## The one thing missing is who did it

```json
{ "action": "case_document.downloaded", "actorId": null }
```

`redeemDownloadToken(token, ip)` takes no actor, and the handler has `request.adminUser` in hand. So
for the single action this surface exists to control — a member of staff opening a customer's identity
document — the system records that it happened and not who did it. With **#945**'s other half (the
token is not bound to its minter) there is no proxy for it either. S5 asserts today's behaviour with a
link.

## Not applicable

- **round-trip** — the response is a byte stream; the round trip is the grant's `usedAt` and the audit
  row, both asserted.
- **conflict**, **ownership**, **ratelimit**, **list**, **locale** — reuse is the `410` row, there is no
  per-actor scoping (#946), no limiter, not a collection, nothing translatable.

## Scenarios

| #   | Given / When                                                     | Then                                                                                                        | Class          |
| --- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | -------------- |
| S1  | A fresh token                                                    | 200 with the document's bytes; the grant's `usedAt` and `usedIp` are set                                    | `happy`        |
| S2  | 🔒 That response's headers                                       | attachment with a sanitised filename, `nosniff`, a sandbox CSP and `private, no-store`                      | `pii`          |
| S3  | The same token again                                             | `410` — spent, not forbidden                                                                                | `conflict`     |
| S4  | No token; an unknown token; an expired one                       | `400`, `403`, `403`; nothing streamed                                                                       | `validation`   |
| S5  | The audit log after a successful download (AC4)                  | one `case_document.downloaded` row naming the officer; the grant records `mintedById` and `usedById` (#945) | `pii`          |
| S6  | 🔴 A document of **another** case, through this case's URL       | 200 today (#946) — the path's case id is never read                                                         | `notfound`     |
| S7  | A document id that names nothing, with a valid token for another | the token's own document decides; the path's `docId` is not what is streamed (#946)                         | `notfound`     |
| S8  | The `cases` feature disabled                                     | 404                                                                                                         | `feature-gate` |
| S9  | No cookie, then a garbage token                                  | 401 both, before the download token is even looked at                                                       | `unauth`       |
| S10 | An admin holding `content:manage` only                           | 403; nothing streamed and no audit row                                                                      | `forbidden`    |
| S11 | 🔴 the audit row cannot be written                               | 503 `case.document_not_recorded`, no byte; the token is spent and a new one opens it                        | failure        |
