# Privacy: a copy of my data, and what is deleted by age

A person may have everything the instance holds about them, as a file, once and for a short time. An
operator watches that these requests and the postponed erasures are kept. The owner sees what the clock
deletes, what it would delete tonight, and may run that deletion now.

## Who, and what must be true first

- The copy: any signed-in person with a fresh step-up; never in a support visit. A worker and an object
  store. The setting `security_data_export_ttl_hours` (72 unless set) says how long it may be fetched.
- The desk: `users.list`, and speaking for the whole instance, not from inside an organisation.
- The retention report and its dry run: `settings:manage`, and speaking for the instance, since they count and name rows
  of every organisation; anyone else is 403 `organization.instance_only` and has no menu item (#222). Windows come from settings, never below the policy's floor.
- Purging now: `settings:manage`, a fresh step-up whatever the instance's two-factor policy says, and
  acting in the root organisation. A company's operator with the same capability is refused.

## The map

```mermaid
stateDiagram-v2
  [*] --> Pending: POST /me/data-export
  Pending --> Building: the worker claims it
  Building --> Ready: file stored, link mailed
  Building --> Failed: recorded, nobody told
  Pending --> Failed: unfinished after an hour, the sweep
  Building --> Failed: unfinished after an hour, the sweep
  Ready --> Collected: the link, once
  Ready --> Expired: the hours passed, the file is removed
  Collected --> Expired: the same sweep; still told as collected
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
4. The mailed link opens a page of the site, `{storefront_url}/account/data-export/{token}`, which the
   front end owes; the page calls `GET /me/data-export/{token}/download` → signed in as the same person,
   the file comes as an attachment, not cached, sandboxed. The link is spent **before** the first byte.

**Result.** The file is on their device. The copy here goes when its hours are over.

**If, and else.**

| What is different                                     | The answer                                                                                                                  | What the person sees          | What next                                            |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ---------------------------------------------------- |
| No fresh proof                                        | 403 code `STEP_UP_REQUIRED`                                                                                                 | The proof                     | Repeat                                               |
| One is on its way                                     | 409 `account.export_already_pending`                                                                                        | "We are preparing it"         | Wait                                                 |
| The fourth in 24 hours, failed ones counted           | 429 `account.export_rate_limited`                                                                                           | —                             | Tomorrow                                             |
| The sixth try in an hour                              | 429                                                                                                                         | —                             | —                                                    |
| The queue could not be reached after the row was made | 500, and the row is PENDING                                                                                                 | "Already pending" for an hour | After an hour the sweep marks it `FAILED`; ask again |
| The worker dies while building                        | PENDING to the person, for an hour                                                                                          | A spinner, and 409 meanwhile  | Then `FAILED` by the sweep; ask again                |
| The build fails                                       | `FAILED` with a short reason; no message is sent                                                                            | Only if they look             | Ask again                                            |
| The database fails after the file was stored          | `FAILED`, and the file is removed                                                                                           | —                             | Ask again                                            |
| The link, not signed in                               | The site's page; its call is 401 until the person signs in there                                                            | The site's sign-in            | Sign in, and the page calls again                    |
| Somebody else's link, an unknown one                  | 404 `account.export_not_found`, one answer; not spent                                                                       | —                             | —                                                    |
| A second time                                         | 410 `account.export_already_collected`, written down as a replay                                                            | "It was already fetched"      | Ask again, within the limits                         |
| The download breaks half way                          | The link is spent                                                                                                           | Half a file                   | Ask again                                            |
| The hours are over                                    | 410 `account.export_expired`; after the sweep 404, but 410 `account.export_already_collected` for a copy that was collected | —                             | Ask again                                            |
| The twenty-first try in an hour                       | 429                                                                                                                         | —                             | —                                                    |
| A mail scanner opens the link                         | It opens the site's page, with no session: 401. Not spent                                                                   | —                             | —                                                    |
| An account without email                              | The notice goes to the phone, with a long link                                                                              | —                             | —                                                    |
| The site's address is not configured                  | A link without a host (_unverified_)                                                                                        | Cannot be opened              | The owner sets the storefront address                |

**What else changes.** `data_export.collected` and `data_export.replayed` in the audit, with the address. The
request itself is not audited. The desk shows it (J2).

**Order and time.** One build at a time for the whole instance. Two requests in the same instant may both
pass the check for a pending one (it is a read): two copies. The sweeps run hourly: one expires READY
copies past their hours, one marks a request unfinished after an hour (`DATA_EXPORT_STALE_MS`) as
`FAILED` and removes a file a failed row still names.

**Can it be taken back.** It cannot be cancelled. An erasure removes the copies first.

### J2. An operator keeps the promises that were made

**Where they are.** The privacy desk of the people pages.

1. → `GET /admin/privacy/requests` → newest first, both kinds in one list: `export` (status, until when,
   whose id) and `erasure` (the masked address, the document's number, when it may be executed, `overdue`).
   Not cached.
2. They filter by `kind`, `status`, `userId`, `dueBefore`.
3. Something overdue → there is nothing to press. They tell the
   developers.

**Result.** It is known what is open. Nothing can be done from here.

**If, and else.**

| What is different                       | The answer                                                                                            | What the operator sees           | What next                |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------- | ------------------------ |
| Acting in an organisation               | 403 `privacy.requests_instance_only`                                                                  | —                                | Switch to the instance   |
| Nothing                                 | 200, empty                                                                                            | —                                | —                        |
| `kind=export&status=DISCHARGED`         | 200, empty: the pair does not exist                                                                   | —                                | —                        |
| Beyond ten thousand rows                | 400 `list.page_too_far`                                                                               | —                                | Narrow                   |
| A bad date, an unknown key              | 400 naming it                                                                                         | —                                | —                        |
| A copy past its hours, before the sweep | EXPIRED, by the clock, as the person sees it; `status=READY` and `status=EXPIRED` filter the same way | —                                | —                        |
| A request with no date yet              | Left out by `dueBefore`                                                                               | The stuck ones are exactly these | Filter by status instead |
| Whose export it is                      | An id, no name                                                                                        | —                                | Open the person          |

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
| Acting for one organisation of several    | 403 `organization.instance_only`                                    | No menu item                   | Act in the instance's own  |

**What else changes.** Nothing: no audit row for either read. The sweep itself writes `retention.purge` per
job, with table, window, cutoff and count.

**Order and time.** One instant for the whole dry run. The sweep runs on its own clock, whatever the
feature switches say, so the number at night is a little larger.

**Can it be taken back.** The windows can be changed. Purged rows are gone, but for backups.

### J4. An owner runs tonight's purge now

**Where they are.** `system.retention`, after the dry run of J3, because a window was shortened, or
because a table must shrink before a backup or a migration.

1. "Purge now" → the proof ([`POST /me/security/step-up`](../../endpoints/scenarios/account-security/POST_me_security_step-up.md),
   `01-access`), asked every time, whatever the two-factor policy.
2. → `POST /admin/retention/purge`, no body → the purge runs **inside the request**, not on the queue:
   every job of the purge registry (the kernel's, from login attempts and one-time codes to
   notification deliveries and report runs, then each composed module's), in the registry's order,
   each deleting the rows older than its window as the settings say it today, floors applied. The
   same function the daily schedule runs.
3. → 200 `{startedAt, finishedAt, totalDeleted, rows: [{key, model, windowDays, cutoff, deleted}]}`:
   one row per job, `deleted` the rows that job's own delete took. Rows a parent's delete took by
   cascade are not counted.
4. They press the dry run again (J3): what is left is what is younger than its window.

**Result.** The rows past their windows are deleted from the database, as the night's sweep would have
done; the night's sweep then finds little or nothing. Nothing that is not in the registry is touched:
retained tables (orders, payments, ledger, audit, cases, subscribers), tables bounded by count, the
purgeable tables that have no job, and what J3's "not covered" list names (export files and the
others swept elsewhere).

**If, and else.**

| What is different                                     | The answer                                                      | What the owner sees                                 | What next                                                    |
| ----------------------------------------------------- | --------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------ |
| Without `settings:manage`                             | 403 `auth.you_do_not_have_permission_to`                        | —                                                   | Ask for the capability                                       |
| No fresh step-up                                      | 403 code `STEP_UP_REQUIRED`                                     | The proof                                           | Prove, press again                                           |
| Acting in a company, not the root organisation        | 403 `retention.purge_is_the_instances`, after the proof         | "The instance's, not a company's"                   | Switch to the root organisation                              |
| The night's sweep or another owner's purge is running | 409 `retention.purge_running`; nothing was deleted by this call | "Already running"                                   | Wait and press again                                         |
| Nothing is past its window                            | 200, `totalDeleted: 0`, every job listed                        | Zeros                                               | —                                                            |
| A job fails half way                                  | 500; the jobs before it have deleted                            | An error, and no list of what was taken             | Read `retention.purge` rows in the audit, then press again   |
| A very large backlog                                  | 200, late; one request deletes it all                           | A long wait; a proxy may close the connection first | Do not press again: the purge goes on, and the second is 409 |
| The connection is lost after the press                | The purge goes on to the end                                    | No answer                                           | The audit, or the dry run                                    |

**What else changes.** Each job writes its own `retention.purge` audit row with no actor (table,
window, cutoff, count), as at night. Then one `retention.purge_now` row names the operator, the total
and each job's count; it is written only when every job finished. No event, no notification, no job is
enqueued. The report of J3 shows this run as the last run of each job. A purged helpdesk conversation
takes its files, their rows and their stored objects, with it (#182 C12); the guest backstop is not part
of this call: it is the helpdesk's nightly `helpdesk.retention`, after a notice to the organisation.

**Order and time.** One purge at a time for the instance: this call and the daily sweep take the same
lock (`retention:purge`, held at most 30 minutes); the one that finds it held does not run, the sweep
silently, this call with 409. Pressing twice is safe: a second purge takes only what crossed its window
in between. A window changed in the settings applies from the next job that reads it.

**Can it be taken back.** No. The rows are deleted, not marked, and no operation brings them back; only
a database backup taken before holds them. The audit rows say what was taken by count, never which rows.

## Seen as a product

1. **Fixed (F-258):** `sweepAbandonedExports` (`src/services/privacy/data-export.service.ts`) marks a copy stuck in PENDING or BUILDING as FAILED after `DATA_EXPORT_STALE_MS`, so the person can ask again.
2. **Fixed (F-071):** a failure after the file was stored removes the file in `src/services/privacy/data-export.service.ts`, and `sweepAbandonedExports` removes a file a failed row still names.
3. **Fixed (F-259):** the mailed link of a data copy leads to a page of the site, not to the API route (`src/services/privacy/data-export.service.ts`).
4. **Fixed (F-288):** `sweepExpiredExports` keeps the token of a collected copy and writes no "not
   collected" reason for it, so its link stays `410 account.export_already_collected`
   (`src/services/privacy/data-export.service.ts`).
5. **Fixed (F-289):** the desk shows an export by the clock: READY past its `expiresAt` reads EXPIRED,
   and the status filter reads the same way (`exportStatusByTheClock`, `exportStatusWhere` in
   `src/services/privacy/privacy-request.service.ts`).
6. A retried job is a no-op: the row is FAILED before the retry, and only PENDING is claimed
   (`src/services/privacy/data-export.service.ts:173`). The queue's retries look like safety and are none.
7. A failure is told to nobody, for a request the law gives a term. Checked.
8. The desk has no term for an export (a month in many laws): `dueAt` is the end of the link. And no action:
   retry, cancel, mark as done.
9. The reason of a failure is an English sentence with a class name in every language
   (`src/services/privacy/data-export.service.ts:148`).
10. The link lets one file out once. A broken download costs a new request and one of three a day.
11. A settings screen could show the dry run's number beside each window. Both calls are there.
12. **Found:** a purge started by an operator that fails part way leaves the deletions of the jobs
    before the failure with their `retention.purge` rows but no `retention.purge_now` row, so the audit
    does not say who started it. [src/services/retention/purge-now.service.ts:29-32] Read, not run.
13. **Found:** purging now decides "the instance's operator" by the acting organisation being the root
    (`isRoot`), not by `speaksForTheInstance` with the operator's grants; an operator holding
    `settings:manage` for all organisations, acting in a company, is refused, where other instance
    rows let them through. [src/controllers/retention/retention-purge.controller.ts:10-11] Read.
14. The step-up is asked before the organisation is checked, so a company's operator proves themselves
    and is then refused (`src/routes/admin/retention.routes.ts:236`, `purge-now.service.ts:27`).
15. **Found:** [docs/retention.md:126](../../retention.md) still says the purge is scheduled and not
    operator-invoked, so it has no second step; `POST /admin/retention/purge` is that second step,
    without a token tying it to the dry run's count. Its table of what is purgeable today
    (docs/retention.md:64-77) lists fewer jobs than the registry has. Read.
16. Purging runs in the request: a long backlog holds a connection for minutes. A queued run whose
    progress the report shows would not.

## Operations told here

| Operation                              | Journey | Scenario document                                                                    |
| -------------------------------------- | ------- | ------------------------------------------------------------------------------------ |
| `GET /me/data-export`                  | J1      | [scenario](../../endpoints/scenarios/profile/GET_me_data_export.md)                  |
| `POST /me/data-export`                 | J1      | [scenario](../../endpoints/scenarios/profile/POST_me_data_export.md)                 |
| `GET /me/data-export/{token}/download` | J1      | [scenario](../../endpoints/scenarios/profile/GET_me_data_export_token_download.md)   |
| `GET /admin/privacy/requests`          | J2      | [scenario](../../endpoints/scenarios/admin-privacy/GET_admin_privacy_requests.md)    |
| `GET /admin/retention/`                | J3      | [scenario](../../endpoints/scenarios/admin-retention/GET_admin_retention.md)         |
| `GET /admin/retention/dry-run`         | J3      | [scenario](../../endpoints/scenarios/admin-retention/GET_admin_retention_dry_run.md) |
| `POST /admin/retention/purge`          | J4      | [scenario](../../endpoints/scenarios/admin-retention/POST_admin_retention_purge.md)  |
