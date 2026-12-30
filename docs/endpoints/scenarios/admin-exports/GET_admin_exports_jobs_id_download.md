---
id: GET /admin/exports/jobs/{id}/download
auth: admin
feature: "—"
test: test/endpoint/admin/exports.test.ts
dependsOn:
  - POST /admin/exports/
  - GET /admin/exports/jobs/{id}
  - POST /admin/auth/login
settings: []
i18n: n/a
notes: "The way the panel collects the file the worker built (F-249). The session is the binding, as `requestedById` is for the token; the checks after it, and the audit, are the token route's own."
perf:
  notBenchable: "each request consumes a single-use fixture — a job, a file in storage and a run by the worker; a load test would measure the fixture builder"
---

# GET /admin/exports/jobs/{id}/download — scenarios

- **Auth:** admin · **Permission:** none beyond being an administrator; a job is the requester's own
- **Depends on:** `POST /admin/exports/`, `GET /admin/exports/jobs/{id}`
- **Test:** `test/endpoint/admin/exports.test.ts`

## 🔴 Why a second way to collect a file — F-249

The collection token is minted with the file and returned once, to the runner that built it. A panel
export answers 202 and is built by the worker, which has nobody to hand the token to: the row keeps a
hash, `GET /admin/exports/jobs/{id}` rightly carries nothing, and `GET /admin/exports/download/{token}`
was the only way out. The file the panel asked for could not be collected.

Handing the token over on the polled status would make the binding pointless (see that route's
document). Collecting by the job, for its requester, keeps it: the session is the credential, and it
cannot be forwarded. The test requests through the endpoint and builds through `runTransferJob`, the
worker's own function, so it is the path that dropped the token.

## The refusals

| Presented                                | Answer                                                                     |
| ---------------------------------------- | -------------------------------------------------------------------------- |
| another operator's job                   | 404 `transfer.not_found`, byte-identical to an id that never existed       |
| an import job of the caller's own        | 404, the same: the table is shared, the route collects exports             |
| the caller's job, still queued or failed | 403 `transfer.download_refused`                                            |
| the caller's job, past its seven days    | 404 `transfer.download_expired` — deliberately different, as for the token |

## Scenarios

| #   | Given / When                                                                 | Then                                                                                                       | Class     |
| --- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | --------- |
| S1  | 🔴 A panel export built by the worker, collected by its owner                | 200, the file as an attachment with `Cache-Control: private, no-store`, and one `TransferDownloaded` entry | happy     |
| S2  | 🔴 The same job asked for by another operator                                | 404, byte-identical to an id that never existed, while its owner gets 200 in the same test                 | ownership |
| S3  | The owner's job while still queued                                           | 403 `transfer.download_refused`, not "expired": a queued job has no expiry yet                             | forbidden |
| S4  | The owner's job after its `expiresAt`                                        | 404 `transfer.download_expired`                                                                            | notfound  |
| S5  | No session; a signed-in customer                                             | 401; 403                                                                                                   | unauth    |
| S6  | 🔴 the audit row cannot be written; the file has personal columns, then none | 503 `transfer.download_not_recorded`, no byte; 200                                                         | failure   |

**Not applicable.** `validation` — one path parameter and no body. `conflict` — a read; collecting
twice is two disclosures, each audited, as on the token route. `feature-gate` — not behind a flag.
`locale` — the response is a file. `list` — a single object. `ratelimit` — not rate-limited, for the
token route's reason: the control is the binding and the file's life.

## Perf

`notBenchable` — each request consumes a single-use fixture built by a run.
