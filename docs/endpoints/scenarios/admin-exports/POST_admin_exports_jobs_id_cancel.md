---
id: POST /admin/exports/jobs/{id}/cancel
auth: admin
feature: "—"
test: test/endpoint/admin/exports.test.ts
dependsOn:
  - POST /admin/exports/
  - POST /admin/auth/login
settings: []
i18n: n/a
notes: "A cancelled export holds no collection credential — the guarantee is a fact about the row, not a branch in the resolver."
---

# POST /admin/exports/jobs/{id}/cancel — scenarios

- **Auth:** admin · **Permission:** none beyond being an administrator; a job is the requester's own
- **Test:** `test/endpoint/admin/exports.test.ts`

## Cancelling asks for a state; being already in it is not an error

A second cancel answers 200 with `cancelled: false`. The operator asked for a state the system is
already in, and an idempotent retry is the normal shape of a button clicked twice on a slow
connection.

The runner checks the flag **between batches**, which is the only safe point — a mid-page abort would
leave a half-written page the writer has already accepted.

## 🔴 "A cancelled export leaves nothing downloadable" is a fact about the row

The obvious way to test this is to cancel a job and then present its token. That test cannot be
written, and the reason is the guarantee itself: `tokenHash`, `objectKey` and `expiresAt` are written
in the **same update** that sets `READY`, so a job that never reached READY holds no credential at
all. There is nothing to present.

So S2 asserts the columns are null and that storage is empty, which is the structural form of the
statement, and the download document's S5 carries the behavioural half — presenting any token after a
cancellation is byte-identical to presenting a token that never existed, because that is what it is.

Issuing the credential at queue time instead reddens S2 and nothing else in the file. That is the
regression shape worth guarding: it would look like a harmless reordering, and it would put a working
download link on a job whose file does not exist.

The engine suite's failure test is titled "records a failure the requester can read, and **downloads
nothing**" and never attempts a download. The claim in the title was not being asked of anything.

## Scenarios

| #   | Given / When                                             | Then                                                                                                                                         | Class      |
| --- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | A queued job is cancelled by its requester               | 200 with `cancelled: true`; a second cancel is 200 with `cancelled: false`, not an error                                                     | happy      |
| S2  | 🔴 The same job, read from the database after the cancel | `cancelRequestedAt` set, `tokenHash` null, `objectKey` null, and nothing in storage — the round trip, in the row rather than in the response | round-trip |
| S3  | 🔴 Another operator's job id                             | 404, not 403 — a refusal that confirmed the id would let somebody walk a colleague's history                                                 | ownership  |
| S4  | A job id that never existed                              | 404 in the standard envelope                                                                                                                 | notfound   |
| S5  | No session; a signed-in customer                         | 401; 403                                                                                                                                     | unauth     |

**Not applicable.** `validation` — no body, and the path parameter is a bare string; there is no
querystring schema. `conflict` — the double submit is the idempotent case above and is a success, not
a 409. `feature-gate` — not behind a flag. `locale` — no translatable content. `list` — a single
row. `pii` — the response carries a boolean. `ratelimit` — not rate-limited.

## Perf

`pending`. Benchmarking is serial and belongs to the coordinator.
