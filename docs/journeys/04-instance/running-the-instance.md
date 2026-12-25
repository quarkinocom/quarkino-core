# Running the instance

The developer's page: what build this is, whether the database fits it, how the last upgrade ended,
what is stuck in the background, and what the installed modules plugged in where. It answers without a
shell on the server, and only to the developer tier: names of migrations and errors tell an intruder
too much.

## Who, and what must be true first

- **Everything here is only for an operator who speaks for the instance (#222):** acting in its own organisation, or holding the permission for every one. Anyone else is 403 `organization.instance_only` and has no menu item. A failed job's error may name another organisation's customer.
- **Developer**, with `instance:manage`. A super-admin without it is refused like anybody (checked by
  the [scenario documents](../../endpoints/scenarios/admin-system/GET_admin_system_info.md)).
- No feature switch. The menu item is System, Instance.
- For the queues: Redis. For jobs to move: the worker process running.

## The map

```mermaid
flowchart TD
  I["GET /admin/system/info"] -->|"pending or failed migrations"| CLI["The upgrade command, on the server"]
  I -->|"deprecated points in use"| X["GET /admin/system/extension-points"]
  I --> Q["GET /admin/system/queues"]
  Q -->|"waiting grows, active 0"| W["The worker is not running: restart it"]
  Q -->|"failed above 0"| F["GET .../queues/{queue}/failed"]
  F -->|"cause repaired"| R["POST .../failed/{jobId}/retry"]
  R -->|"works"| DONE["Gone from the list"]
  R -->|"fails again"| F
  F -->|"after 7 days"| LOST["Removed, for good"]
```

## Journeys

### J1. After a deployment, a developer checks what is running

**Where they are.** System, Instance, after a release.

1. → `GET /admin/system/info` → version, the core's release and the project's own build, commit, build
   date, Node; migrations: the newest applied, how many pending, unknown, failed; the last upgrade:
   from, to, `RUNNING`, `COMPLETED`, `FAILED` or `INTERRUPTED`, where it stopped, whether the owner was
   told; the modules with the features each brings; the deprecated extension points still used.
2. All zeros and the expected version: done.

**Result.** They know, and can quote it in a report.

**If, and else.**

| What is different                                                 | What it means                                   | What next                                               |
| ----------------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------- |
| `pending` above 0                                                 | The database is older than the code             | Run the upgrade on the server: no operation does it     |
| `unknown` above 0                                                 | The database is newer: a rollback               | Restore, or go forward                                  |
| `failed` above 0, upgrade `FAILED`                                | It stopped at `failedPhase` / `failedMigration` | The error's text is on the server only                  |
| `INTERRUPTED`                                                     | The run died                                    | Run it again                                            |
| `lastUpgrade: null`                                               | Never upgraded by the command                   | —                                                       |
| `0.0.0-development`                                               | Not a released image                            | —                                                       |
| A module missing                                                  | Not selected in this deployment                 | Its features are unknown here ([features](features.md)) |
| 403                                                               | Not the developer tier                          | No page                                                 |
| 401                                                               | Signed out                                      | —                                                       |
| The process that answered is one of two versions during a rollout | Another version at the next refresh             | Wait for the rollout's end                              |

**What else changes.** Nothing. **Order and time.** Read now. **Can it be taken back.** Not applicable.

### J2. Mails do not arrive: a developer looks at the queues

**Where they are.** The same page, Queues.

1. → `GET /admin/system/queues` → every queue a worker of this app consumes: name, owner (kernel or
   module), paused, waiting, active, delayed, failed, since when the oldest waits.
2. Waiting 300, active 0, the oldest from 09:00 → the worker is not running. They restart it on the
   server and see the number fall.
3. Another: failed 4 → `GET /admin/system/queues/{queue}/failed?page=1` → newest first: job id, name,
   attempts, the first line of the error with addresses masked, when. Never the job's data.
4. "connect ETIMEDOUT" → the mail server was away and is back. → `POST
/admin/system/queues/{queue}/failed/{jobId}/retry` on each → 202 with the job as it stood.
5. They refresh: gone (it worked) or back with one attempt more.

**Result.** The four mails left, or the reason is known.

**If, and else.**

| What is different                                | Answer                                    | What they see               | What next                                                                                     |
| ------------------------------------------------ | ----------------------------------------- | --------------------------- | --------------------------------------------------------------------------------------------- |
| Redis away                                       | 503 `system.queues_unavailable` after 3 s | "The queues cannot be read" | The list, the failed jobs and the retry alike (Fixed, F-329)                                  |
| A queue no worker of this app consumes           | 404 `system.queue_not_found`              | —                           | A module was removed: its jobs stay where nobody looks                                        |
| A job that is not there                          | 404 `system.job_not_found`                | —                           | It was removed, or worked                                                                     |
| Not failed any more, a second click, a colleague | 409 `system.job_not_failed`               | —                           | Refresh                                                                                       |
| Four hundred failed                              | One call each                             | —                           | No "retry all" (product 2)                                                                    |
| `pageSize` over 100, an unknown parameter        | 400                                       | —                           | —                                                                                             |
| Paused                                           | `paused: true`, waiting grows             | —                           | No operation pauses or resumes                                                                |
| The network is lost after the retry              | 202 unseen                                | —                           | A second press answers 409 or finds it gone                                                   |
| The work is not safe to repeat                   | 202                                       | —                           | The job's own guards decide: a translation job that is no longer QUEUED does nothing (item 2) |
| Step-up                                          | 403 `STEP_UP_REQUIRED`                    | Confirm                     | —                                                                                             |

**What else changes.** Audit `queue.job_retried`: queue, job, attempts, never its data. Whatever the
job does: a mail, a webhook, an export. **Order and time.** One more attempt each. Failed jobs are kept
seven days, finished ones a day. **Can it be taken back.** No: a mail that leaves has left. A failed job
cannot be thrown away either; it waits for its seven days.

### J3. A developer plans an upgrade that removes something

**Where they are.** The same page: "2 deprecated extension points in use".

1. → `GET /admin/system/extension-points` → `slots`: every place a module may plug into, open or
   planned, and what **this** app put there, by whom; `points`: the catalogue of slots, events, filters,
   strategies and replaceable calls, with how stable each is, since when, deprecated when, replaced by
   what.
2. They find who uses the deprecated one, change that module, deploy, and see the list empty.

**Result.** Ready for the release that removes it.

**If, and else.**

| What is different      | Answer                     | What they see                 | What next               |
| ---------------------- | -------------------------- | ----------------------------- | ----------------------- |
| A module switched off  | Its entries are absent     | —                             | They return with it     |
| A planned slot         | `entries: null`            | "Planned"                     | Not an empty one        |
| Not the developer tier | 403                        | No page                       | A super-admin too       |
| Persian panel          | The code's own names       | English                       | Keep them left to right |
| A rollout is under way | That process's composition | Differs between two refreshes | Wait                    |

**What else changes.** Nothing. **Order and time.** As composed when the process started. **Can it be
taken back.** Not applicable.

## Seen as a product

1. **Fixed (F-329):** the list of queues, the failed jobs and the retry all run inside the same 3 s bound and answer 503 `system.queues_unavailable` when Redis does not answer (`withinBound`, `src/services/system/queues.service.ts`).
2. **Fixed (F-188) for translation:** a translation job that threw now ends FAILED (`job_error`) with a notice, and a
   stalled one (RUNNING over an hour, QUEUED over a day) is failed by the content sweep (`job_stalled`) (`src/services/content/translate-job.service.ts`). Other jobs: "Failed: 0" is still not "all is well".
3. Nothing to retry many, discard one, pause or resume, or see a job that is delayed or running.
4. "Not running" is a conclusion the developer draws from two numbers: the worker's own heartbeat is not
   shown (checked [src/worker/health.ts]).
5. A failed job is announced to nobody: the figure must be watched, or alerted on from the
   [metrics](probes-and-metrics.md).
6. The queues of a module that was removed cannot be seen; its jobs stay in Redis.
7. After seven days a failed job vanishes without a trace but the log.

## Operations told here

| Operation                                                | Journey | Scenario document                                                                           |
| -------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------- |
| `GET /admin/system/info`                                 | J1      | [scenario](../../endpoints/scenarios/admin-system/GET_admin_system_info.md)                 |
| `GET /admin/system/queues`                               | J2      | [scenario](../../endpoints/scenarios/admin-system/GET_admin_system_queues.md)               |
| `GET /admin/system/queues/{queue}/failed`                | J2      | [scenario](../../endpoints/scenarios/admin-system/GET_admin_system_queues_failed.md)        |
| `POST /admin/system/queues/{queue}/failed/{jobId}/retry` | J2      | [scenario](../../endpoints/scenarios/admin-system/POST_admin_system_queues_failed_retry.md) |
| `GET /admin/system/extension-points`                     | J3      | [scenario](../../endpoints/scenarios/admin-system/GET_admin_system_extension_points.md)     |
