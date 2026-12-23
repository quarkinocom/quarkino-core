---
id: GET /admin/exports/jobs/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/exports.test.ts
dependsOn:
  - POST /admin/exports/
  - POST /admin/auth/login
settings: []
i18n: n/a
notes: "Polled every second by an open panel — so whatever it carries, it hands to whoever can read the status."
---

# GET /admin/exports/jobs/{id} — scenarios

- **Auth:** admin · **Permission:** none beyond being an administrator; a job is the requester's own
- **Test:** `test/endpoint/admin/exports.test.ts`

## 404 for somebody else's job, never 403

A 403 would confirm the id exists, and that is enough to walk another operator's export history by
id. Not-found is the answer that says nothing, and it is the same answer an id that never existed
gets.

## 🔴 The credential must not ride on a polled surface — and the guard is a PAIR

This is the response an open panel requests every second while a job runs. If it carried the
collection token, the binding on the download link would be pointless: the credential would be handed
to anybody who could read the status.

The interesting part is **which layer actually stops it**, and the answer is neither one alone.
Measured, over the whole file:

| Sabotage                                               | Reddens |
| ------------------------------------------------------ | ------- |
| `toJobDto` returns `tokenHash` and `objectKey`         | nothing |
| `transferJobSchema` admits `tokenHash` and `objectKey` | nothing |
| both together                                          | S1      |

The mapper's comment says the row is "deliberately NOT" returned, and a reviewer reads that as the
control. It is the **statement of intent**; the enforcement is `additionalProperties: false` on the
response schema, which strips a field the mapper produces. And the schema alone enforces nothing,
because the mapper does not produce the field.

So a refactor that removes either one sees no test fail. The second removal is the one that leaks.
Worth recording because the usual reading of a green sabotage — "the test is blind" — is wrong here:
the test is watching the wire, which is the right place, and a single-layer sabotage cannot reach it.

S1 therefore asserts the premise too: the job really does have an object key at the moment of the
read, so the assertions are not passing over an empty row.

## What it does carry

`errorKey` and not `errorDetail`. The requester reads a message-catalogue key the client localizes;
the redacted detail is written for operations, and an export's own data must not leak through the
account of what went wrong while building it.

## Scenarios

| #   | Given / When                                                                                                                       | Then                                                                                                                                                                                                     | Class      |
| --- | ---------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | 🔴 A finished export is polled by its requester                                                                                    | 200; the body contains neither the plaintext token, nor the stored hash, nor the object key, and names none of `tokenHash`, `objectKey`, `errorDetail` — while the row demonstrably holds an object key  | pii        |
| S2  | The same read                                                                                                                      | `status` READY, `rowCount` the real count, `progress` within 0–100 — so S1 is not passing over an empty body                                                                                             | happy      |
| S3  | A queued job, read by its requester                                                                                                | 200 with `status` QUEUED and the key it was created with — the write read back                                                                                                                           | round-trip |
| S4  | 🔴 Another operator's job id                                                                                                       | 404, not 403 — for the status read and the cancel alike                                                                                                                                                  | ownership  |
| S5  | A job id that never existed                                                                                                        | 404 in the standard envelope, never a 500                                                                                                                                                                | notfound   |
| S6  | No session; a signed-in customer                                                                                                   | 401; 403                                                                                                                                                                                                 | unauth     |
| S7  | An import run with `?background=true`, polled by its requester (`test/integration/import-divisions.test.ts`, "runs in the worker") | `RUNNING` with `progress`; then `PREVIEWED` with `importPreview` (the summary), then `READY` with `importResult` (mode, counts, `skips`, `skipCounts`); both null on an export, and absent from the list | round-trip |

**Not applicable.** `validation` — the only input is a path parameter typed as a string; there is no
body and no querystring schema, so an unknown query key is accepted (the third case, recorded on
`GET /admin/exports/`). `conflict` — a read. `feature-gate` — not behind a flag. `locale` — the
failure reason is a key, not a message. `list` — a single row. `ratelimit` — not rate-limited, and
deliberately so: this is the endpoint a panel polls.

## Perf

`pending`. Benchmarking is serial and belongs to the coordinator.
