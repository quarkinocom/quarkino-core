---
id: GET /me/data-export
auth: user
feature: "—"
test: test/endpoint/account/data-export.test.ts
dependsOn:
  - POST /me/data-export
settings: []
i18n: n/a
notes: "Deliberately NOT behind the step-up wall — re-authenticating to learn whether a job finished protects nothing."
---

# GET /me/data-export — scenarios

- **Auth:** user
- **Depends on:** `POST /me/data-export`
- **Test:** `test/endpoint/account/data-export.test.ts`

## Why this one is not walled, stated so it is not "fixed" later

The `POST` beside it carries an unconditional step-up. This does not, and the asymmetry is a
decision rather than an oversight: the read reports a **state** — pending, ready, failed, expired —
and carries no data, no token and no link. Walling it would make somebody re-authenticate to find
out whether their export had finished, which protects nothing and teaches people to step up
reflexively, which is the habit the wall depends on them not having.

## Never asked is `null`, not a 404

The resource is "my most recent request". It always exists as a question, even when the answer is
that there is none, and a 404 would make a client that renders a "request a copy" button treat the
normal case as an error.

## 🔴 A failure has to say something, in words nobody's database wrote

AC 4 asks for a short reason. The scenario asserts the exact sentence **and** that it contains none
of `prisma`, a Prisma error code, `SELECT`, `relation` or `constraint` — a reason that quoted a
driver error would put table and column names in front of the person the export is about, on the one
endpoint whose entire subject is what the instance knows about them.

The status must also never be a spinner forever: a failed job leaves `FAILED`, which is what makes
this endpoint answerable at all.

## A request that cannot finish reads `FAILED` — F-258, F-071

A request still `PENDING` or `BUILDING` an hour after it was made is marked `FAILED` by the sweep
(`sweepAbandonedExports`), and the read then says so with the short reason instead of showing a spinner
that never ends. A build that failed after storing its file has removed the file (F-071); if removal
failed, the key stays on the `FAILED` row until the sweep clears it, and the key is still never in the
response. Tests in `test/integration/data-export-delivery.test.ts`.

| #   | Given / When                                                        | Then                                                         | Class  |
| --- | ------------------------------------------------------------------- | ------------------------------------------------------------ | ------ |
| S1  | an account that has never asked                                     | 200 `{ request: null }` — not a 404                          | happy  |
| S2  | a **different** input: a prepared request                           | 200; the exact key set; `READY` with its size                | happy  |
| S3  | 🔴 a FAILED request (AC 4)                                          | the short reason, and no database vocabulary in it           | happy  |
| S3b | a request left `PENDING` or `BUILDING` for over an hour (**F-258**) | 200; after the sweep it reads `FAILED` with the short reason | happy  |
| S4  | no credentials, then a garbage token                                | 401 both                                                     | unauth |
| S5  | 🔴 a row holding a token hash and an object key                     | neither reaches the caller; the key set is exact             | pii    |

**Also covered, in the criterion-shaped blocks above it:** that the read is not walled, that it
reports the caller's own request and nobody else's, and that a lapsed request reads as `EXPIRED`
without a sweep having run.

**Not applicable:** `validation` (no body, no query), `forbidden`, `notfound` (absence is `null`),
`round-trip` (read-only), `conflict`, `ownership` (asserted in the criterion block — the route
addresses the caller and there is no id to substitute), `feature-gate`, `locale`, `list`,
`ratelimit` (app default; the metered half of the pair is the POST).
