---
id: POST /admin/system/queues/{queue}/failed/{jobId}/retry
auth: admin
feature: "—"
test: test/endpoint/admin/system-queues.test.ts
dependsOn:
  - GET /admin/system/queues/{queue}/failed
settings: []
i18n: n/a
notes: "Developer tier only. One more attempt, audited by the queue, the job and its attempts."
perf:
  notBenchable: "one Redis script; a bench would measure Redis"
---

# POST /admin/system/queues/{queue}/failed/{jobId}/retry — scenarios

Puts one failed job back on its queue for one more attempt, with the data it was queued with (D9 of
#1470). If it fails again it is back in the list. Every handler here already runs more than once on a
retry, so one more run is what it is written for.

- **Tier:** developer (`instance:manage`). `super_admin` never holds it.
- **Test:** `test/endpoint/admin/system-queues.test.ts`

| #   | Given / When                                              | Then                                                                          | Class      |
| --- | --------------------------------------------------------- | ----------------------------------------------------------------------------- | ---------- |
| S1  | a failed job                                              | 202 with the job as it stood; the job waits again and is in the list no more  | happy 202  |
| S2  | S1                                                        | one `queue.job_retried` entry: the queue, the job, its attempts, not its data | round-trip |
| S3  | S1, asked again                                           | 409 `system.job_not_failed`; no second audit entry                            | conflict   |
| S4  | a job the queue does not have; a queue that is none       | 404 `system.job_not_found`; 404 `system.queue_not_found`                      | notfound   |
| S5  | a job id longer than 256 characters                       | 400                                                                           | validation |
| S6  | a guest; an admin with `settings:manage`; a `super_admin` | 401; 403; 403, and the job still failed                                       | 🔒 authz   |

## Redis does not answer (F-329)

`test/endpoint/admin/system-queues-unavailable.test.ts`. Like the list of queues, this call is bounded
(3 s): a queue's connection waits for a Redis that is away without end, so a Redis that never answers
is a **503 `system.queues_unavailable`**, not a request that hangs. The test replaces the queue by one
whose every call stays pending.
