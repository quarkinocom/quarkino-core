# Link checks

The texts of a site link to other sites, and other sites vanish. An editor starts a check; the system
reads the addresses in the content and asks each one, slowly, then shows which do not answer.

## Who, and what must be true first

- **Editor** with `links.create` to start, `links.list` and `links.view` to read.
- A running worker with a way out to the internet.
- A run is of the acting organisation. Which runs somebody sees follows the reach of the permission
  the route itself asks for: `links.list` for the list, `links.view` for a run and its rows
  [src/controllers/admin/admin-link-check.controller.ts].

## The map

```mermaid
stateDiagram-v2
  [*] --> PENDING: started
  PENDING --> RUNNING: worker takes it
  RUNNING --> COMPLETED: all asked, totals written
  RUNNING --> FAILED: an unexpected error, reason kept
  RUNNING --> FAILED: still running two hours after it started (link_check.stalled)
  PENDING --> PENDING: no worker takes it
```

## Journeys

### J1. Start a check

**Where they are.** Content, Links, Link checks.

1. "Check now" → `POST /admin/links/checks` → 202 `{data: {id, status: "PENDING"}}`.
2. The screen goes to the run and asks again every few seconds (J2).
3. The worker takes the run. It reads the 500 most recently updated entries of the organisation, drafts
   included, trash excluded, and at most 200 `http(s)` addresses from the text of each. Not read: blocks,
   menus, redirects, terms, products.
4. It asks every different address once, half a second apart: at most 10 seconds, five steps, 256 KB of
   answer [src/services/seo/link-check.service.ts].

**Result.** One row per place an address was found, each with an outcome.

| Outcome     | What it means                                                                              |
| ----------- | ------------------------------------------------------------------------------------------ |
| `REACHABLE` | Answered below 400                                                                         |
| `BROKEN`    | Answered 400 or more, or did not answer; with the status or the reason                     |
| `REFUSED`   | Not asked: a private address, another scheme, too many steps, a step without a place to go |
| `INTERNAL`  | An address of the own storefront: counted, not asked                                       |

**If, and else.**

| What is different             | The answer                                | What the person sees                                | What they can do                                 |
| ----------------------------- | ----------------------------------------- | --------------------------------------------------- | ------------------------------------------------ |
| No worker runs                | 202                                       | Waiting                                             | Ask the operator of the instance                 |
| Another run is under way      | 202                                       | Waits its turn: one at a time on the whole instance | Wait                                             |
| Second click                  | 202, another run                          | Two runs; the same sites are asked twice            | Disable the button while one is pending          |
| No content                    | 202, COMPLETED with nothing               | "Nothing to check"                                  |                                                  |
| An unexpected error           | FAILED, with a reason                     | The reason; rows already written remain             | Start again                                      |
| The worker is stopped         | RUNNING, then FAILED `link_check.stalled` | A run that stops two hours after it started         | Start another; it cannot be cancelled or removed |
| The site refuses robots (403) | BROKEN, 403                               | A working link in red                               | Judge by hand; no way to say "this one is fine"  |

**What else changes.** Audit of the start. Outside sites see requests of our server. Nobody is told at the
end: no notification, no mail.

**Order and time.** 2 000 addresses take at least 17 minutes. The job is not repeated. Totals are written
only at the end, so a running run shows none. A run still `RUNNING` two hours after it started is closed
as `FAILED` with the reason `link_check.stalled` by `sweepStaleLinkChecks`, which runs when a check is
started and when the worker takes a job [src/services/seo/link-check.service.ts].

**Can it be taken back.** No; a run cannot be stopped or deleted.

### J2. Read what it found, and repair

1. The runs → `GET /admin/links/checks` → newest first, by page.
2. One run → `GET /admin/links/checks/{id}` → status, times, totals, the reason of a failure, and one
   sentence on what was covered, from the message catalogue (`link_check.coverage`) in the reader's
   language.
3. Its rows → `GET /admin/links/checks/{id}/results?outcome=BROKEN` → 50 a page, by outcome and address;
   also by status or time.
4. Open the entry named in the row, correct the text, publish
   ([writing](../06-editorial/finding-and-writing-entries.md)).

**If, and else.**

| What is different                                      | The answer                 | What the person sees                      | What they can do       |
| ------------------------------------------------------ | -------------------------- | ----------------------------------------- | ---------------------- |
| Another organisation's run, or none                    | 404 `link_check.not_found` | Back to the list                          |                        |
| Still running                                          | 200                        | Rows arrive; totals are empty             | Ask again              |
| The entry was deleted since                            | 200                        | A row whose entry does not open           |                        |
| A run outside the reach of `links.view` / `links.list` | 404 or an empty list       | Another organisation's runs are not shown | Ask for the permission |
| The text was repaired                                  | 200, still BROKEN          | A run is a photograph                     | A new run              |

**Result.** The editor has a list to work from. **What else changes.** Nothing. **Order and time.** Results
are kept without an end date [src/modules/content/models.ts:501]. **Can it be taken back.**
Reading only.

## Seen as a product

1. **Fixed (F-196):** the job is queued under the id `link-check-<run>`, with a dash (`src/lib/queue/queues.ts`), which the queue library accepts.
2. **Fixed (F-404):** each route passes the reach of its own permission (`links.list`, `links.view`,
   `links.create`) to the service, not that of `content.view`
   (`src/controllers/admin/admin-link-check.controller.ts`).
3. **Fixed (F-405):** `sweepStaleLinkChecks` closes a run still `RUNNING` two hours after it started as
   `FAILED` with `link_check.stalled`; it runs when a check starts and when the worker takes a job
   (`src/services/seo/link-check.service.ts`, `src/lib/queue/workers/link-check.worker.ts`).
4. **Fixed (F-619):** the coverage sentence is the catalogue key `link_check.coverage`, resolved in the
   request's language (`src/controllers/admin/admin-link-check.controller.ts`).
5. Missing: cancel, delete, "this one is fine", a schedule, a message at the end.
6. Missing: blocks. On a site built from blocks most links are there.
7. Missing: our own addresses. A link to our own deleted page is `INTERNAL` and never reported.

## Operations told here

| Operation                              | Journey | Scenario document                                                                      |
| -------------------------------------- | ------- | -------------------------------------------------------------------------------------- |
| `POST /admin/links/checks`             | J1      | [scenario](../../endpoints/scenarios/admin-links/POST_admin_links_checks.md)           |
| `GET /admin/links/checks`              | J2      | [scenario](../../endpoints/scenarios/admin-links/GET_admin_links_checks.md)            |
| `GET /admin/links/checks/{id}`         | J2      | [scenario](../../endpoints/scenarios/admin-links/GET_admin_links_checks_id.md)         |
| `GET /admin/links/checks/{id}/results` | J2      | [scenario](../../endpoints/scenarios/admin-links/GET_admin_links_checks_id_results.md) |
