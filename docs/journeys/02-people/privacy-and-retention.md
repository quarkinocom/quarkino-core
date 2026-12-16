# Privacy: a copy of my data, and what is deleted by age

A person may have everything the instance holds about them, as a file, once and for a short time. An
operator watches that these requests and the postponed erasures are kept. The owner sees what the clock
deletes, and what it would delete tonight.

## Who, and what must be true first

- The copy: any signed-in person with a fresh step-up; never in a support visit. A worker and an object
  store. The setting `security_data_export_ttl_hours` (72 unless set) says how long it may be fetched.
- The desk: `users.list`, and speaking for the whole instance, not from inside an organisation.
- The retention report: `settings:manage`. Windows come from settings, never below the policy's floor.

## The map

```mermaid
stateDiagram-v2
  [*] --> Pending: POST /me/data-export
  Pending --> Building: the worker claims it
  Building --> Ready: file stored, link mailed
  Building --> Failed: recorded, nobody told
  Building --> Building: the worker died, nothing recovers it
  Ready --> Collected: the link, once
  Ready --> Expired: the hours passed, the file is removed
  Collected --> Expired: the same sweep, with the wrong reason
  Failed --> [*]
  Expired --> [*]
```

## Journeys

### J1. A person asks for everything about them

**Where they are.** "My account", "My data".

1. → `GET /me/data-export` → `{ request: null }`, or the last one: status, when, until when, how large, and
   for a failure a short reason. No token, no file name.
2. "Ask for a copy" → the proof ([`POST /me/security/step-up`](../../endpoints/scenarios/account-security/POST_me_security_step-up.md), `01-access`) → `POST /me/data-export` → 202 `{ request }`, `PENDING`.
3. They may leave. A worker collects the account's records section by section, stores one JSON file, and
   mails `account.data_export_ready` to the address the account has **now**, not to a pending one.
4. The link → `GET /me/data-export/{token}/download` → signed in as the same person, the file comes as an
   attachment, not cached, sandboxed. The link is spent **before** the first byte.

**Result.** The file is on their device. The copy here goes when its hours are over.

**If, and else.**

| What is different                                              | The answer                                                                   | What the person sees            | What next                                                                         |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------- | --------------------------------------------------------------------------------- |
| No fresh proof                                                 | 403 code `STEP_UP_REQUIRED`                                                  | The proof                       | Repeat                                                                            |
| One is on its way                                              | 409 `account.export_already_pending`                                         | "We are preparing it"           | Wait                                                                              |
| The fourth in 24 hours, failed ones counted                    | 429 `account.export_rate_limited`                                            | —                               | Tomorrow                                                                          |
| The sixth try in an hour                                       | 429                                                                          | —                               | —                                                                                 |
| The queue could not be reached after the row was made          | 500, and the row is PENDING                                                  | Then always "already pending"   | **Dead end**                                                                      |
| The worker dies while building                                 | PENDING to the person, for ever                                              | A spinner, and 409 on every try | **Dead end**: no operation frees it                                               |
| The build fails                                                | `FAILED` with a short reason; no message is sent                             | Only if they look               | Ask again                                                                         |
| The database fails after the file was stored                   | `FAILED`, and the file stays in the store                                    | —                               | **Found** below                                                                   |
| The link, not signed in, or the session is past its 15 minutes | 401: the link is the API's, the browser follows it with no chance to refresh | A bare error page               | Sign in on the site, then the mail again. **Dead end** for who does not know that |
| Somebody else's link, an unknown one                           | 404 `account.export_not_found`, one answer; not spent                        | —                               | —                                                                                 |
| A second time                                                  | 410 `account.export_already_collected`, written down as a replay             | "It was already fetched"        | Ask again, within the limits                                                      |
| The download breaks half way                                   | The link is spent                                                            | Half a file                     | Ask again                                                                         |
| The hours are over                                             | 410 `account.export_expired`; after the sweep 404                            | —                               | Ask again                                                                         |
| The twenty-first try in an hour                                | 429                                                                          | —                               | —                                                                                 |
| A mail scanner opens the link                                  | 401: it has no session. Not spent                                            | —                               | —                                                                                 |
| An account without email                                       | The notice goes to the phone, with a long link                               | —                               | —                                                                                 |
| The public address of the site is not configured               | A link without a host                                                        | Cannot be opened                | The owner sets it                                                                 |

**What else changes.** `data_export.collected` and `data_export.replayed` in the audit, with the address. The
request itself is not audited. The desk shows it (J2).

**Order and time.** One build at a time for the whole instance. Two requests in the same instant may both
pass the check for a pending one (it is a read): two copies. The sweep runs hourly.

**Can it be taken back.** It cannot be cancelled. An erasure removes the copies first.

### J2. An operator keeps the promises that were made

**Where they are.** The privacy desk of the people pages.

1. → `GET /admin/privacy/requests` → newest first, both kinds in one list: `export` (status, until when,
   whose id) and `erasure` (the masked address, the document's number, when it may be executed, `overdue`).
   Not cached.
2. They filter by `kind`, `status`, `userId`, `dueBefore`.
3. Something overdue, or a copy that is BUILDING since yesterday → there is nothing to press. They tell the
   developers.

**Result.** It is known what is open. Nothing can be done from here.

**If, and else.**

| What is different                       | The answer                           | What the operator sees           | What next                |
| --------------------------------------- | ------------------------------------ | -------------------------------- | ------------------------ |
| Acting in an organisation               | 403 `privacy.requests_instance_only` | —                                | Switch to the instance   |
| Nothing                                 | 200, empty                           | —                                | —                        |
| `kind=export&status=DISCHARGED`         | 200, empty: the pair does not exist  | —                                | —                        |
| Beyond ten thousand rows                | 400 `list.page_too_far`              | —                                | Narrow                   |
| A bad date, an unknown key              | 400 naming it                        | —                                | —                        |
| A copy past its hours, before the sweep | READY here, EXPIRED to the person    | Two truths for an hour           | —                        |
| A request with no date yet              | Left out by `dueBefore`              | The stuck ones are exactly these | Filter by status instead |
| Whose export it is                      | An id, no name                       | —                                | Open the person          |

**What else changes.** Nothing, and the read is not audited.

**Order and time.** Two tables merged by date on every read; a new row shifts the pages. Experimental.

**Can it be taken back.** Nothing to take back.

### J3. An owner looks at what is deleted by age

**Where they are.** `system.retention`.

1. → `GET /admin/retention/` → a row per table that may be purged by age: its owner module, its job, the
   window in days as it really is (a setting below the floor shows the floor), and the last run with its
   count. Below it, what the report cannot see, in words, in their language.
2. → `GET /admin/retention/dry-run` → the same tables with what a sweep **now** would take: the cutoff, the
   count, how many more go with a parent (`cascaded`, by which job), and at most twenty ids of the oldest.
3. They change a window in the settings (`04-instance`) and press the dry run again.

**Result.** The owner knows tonight's deletion before it happens. Nothing was deleted.

**If, and else.**

| What is different                         | The answer                                                          | What the owner sees            | What next                  |
| ----------------------------------------- | ------------------------------------------------------------------- | ------------------------------ | -------------------------- |
| Never run                                 | `lastRun: null`                                                     | "Not yet"                      | Is the worker running?     |
| It ran and counted nothing readable       | `deleted: null`, with the time                                      | "Ran, count unknown", not zero | —                          |
| A table nobody purges                     | No job, no window, a reason                                         | A dash                         | A decision nobody has made |
| A window of 1 where the floor is 14       | 14                                                                  | Their setting seems ignored    | Say "floor" beside it      |
| More than twenty                          | `sampleTruncated: true`; the count is the truth                     | —                              | —                          |
| A huge instance                           | Counts over every table, in one request                             | Slow                           | Do not poll                |
| The last-run count is under the dry run's | The run counts its own delete, not the cascades                     | Two numbers that differ        | The note says so           |
| A Persian panel                           | Titles in Persian, `Content-Language: fa`; table and job names stay | —                              | —                          |
| Without `settings:manage`; a customer     | 403                                                                 | —                              | —                          |

**What else changes.** Nothing: no audit row for either read. The sweep itself writes `retention.purge` per
job, with table, window, cutoff and count.

**Order and time.** One instant for the whole dry run. The sweep runs on its own clock, whatever the
feature switches say, so the number at night is a little larger.

**Can it be taken back.** The windows can be changed. Purged rows are gone, but for backups.

## Seen as a product

1. **Found:** a copy left in BUILDING, by a worker that died, or in PENDING, by a queue that failed after the
   row was written (`src/services/privacy/data-export.service.ts:172`, `:133`), stops the person for ever with 409. Nothing recovers it, and no operator can.
2. **Found:** a database failure after the file was stored marks the request FAILED and leaves the file
   (`src/services/privacy/data-export.service.ts:224`); the sweep takes READY ones only (`:417`), so a whole
   account's data stays in the store with no end.
3. **Found:** the mailed link is an API address (`PUBLIC_APP_URL` is this API's own, `src/services/notifications/api-base-url.ts:3`) that needs a session of fifteen minutes' life
   (`src/services/privacy/data-export.service.ts:219`). Opened the next morning it is a 401 with no page. It
   should lead to a page of the site that signs in first.
4. **Found:** the sweep tells a collected copy as "not collected before it expired" (`:439`) and empties the
   token, so the second click changes from 410 to 404.
5. **Found:** the desk shows the stored status and not the one by the clock
   (`src/services/privacy/privacy-request.service.ts:106`).
6. A retried job is a no-op: the row is FAILED before the retry, and only PENDING is claimed
   (`src/services/privacy/data-export.service.ts:173`). The queue's retries look like safety and are none.
7. A failure is told to nobody, for a request the law gives a term. Checked.
8. The desk has no term for an export (a month in many laws): `dueAt` is the end of the link. And no action:
   retry, cancel, mark as done.
9. The reason of a failure is an English sentence with a class name in every language
   (`src/services/privacy/data-export.service.ts:148`).
10. The link lets one file out once. A broken download costs a new request and one of three a day.
11. A settings screen could show the dry run's number beside each window. Both calls are there.

## Operations told here

| Operation                              | Journey | Scenario document                                                                    |
| -------------------------------------- | ------- | ------------------------------------------------------------------------------------ |
| `GET /me/data-export`                  | J1      | [scenario](../../endpoints/scenarios/profile/GET_me_data_export.md)                  |
| `POST /me/data-export`                 | J1      | [scenario](../../endpoints/scenarios/profile/POST_me_data_export.md)                 |
| `GET /me/data-export/{token}/download` | J1      | [scenario](../../endpoints/scenarios/profile/GET_me_data_export_token_download.md)   |
| `GET /admin/privacy/requests`          | J2      | [scenario](../../endpoints/scenarios/admin-privacy/GET_admin_privacy_requests.md)    |
| `GET /admin/retention/`                | J3      | [scenario](../../endpoints/scenarios/admin-retention/GET_admin_retention.md)         |
| `GET /admin/retention/dry-run`         | J3      | [scenario](../../endpoints/scenarios/admin-retention/GET_admin_retention_dry_run.md) |
