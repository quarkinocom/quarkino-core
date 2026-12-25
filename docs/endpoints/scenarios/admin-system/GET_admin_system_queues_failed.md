---
id: GET /admin/system/queues/{queue}/failed
auth: admin
feature: "—"
test: test/endpoint/admin/system-queues.test.ts
dependsOn:
  - GET /admin/system/queues
settings: []
i18n: n/a
notes: "Developer tier only. The error's first line, never a job's data."
perf:
  notBenchable: "one Redis range and one count; a bench would measure Redis"
---

# GET /admin/system/queues/{queue}/failed — scenarios

The jobs of one queue that used their last attempt, newest failure first (D9 of #1470). They are kept
seven days.

- **Tier:** developer (`instance:manage`). `super_admin` never holds it.
- **Test:** `test/endpoint/admin/system-queues.test.ts`
- **Whose:** the instance's. An operator acting for one organisation is 403 `organization.instance_only` (#222), covered by `test/endpoint/_meta/instance-writes.test.ts`.

A job is described by its name, its attempts and the error's first line. Its data is never served: it is
whatever the enqueuer needed, a person's address among it. Nor is its stack.

| #   | Given / When                                              | Then                                                                       | Class      |
| --- | --------------------------------------------------------- | -------------------------------------------------------------------------- | ---------- |
| S1  | two failed jobs, `pageSize=1`                             | 200: the newer one, `total: 2`; page 2 the older                           | happy 200  |
| S2  | a failed job with a private sentence in its data          | the error's first line; neither the sentence nor the stack in the response | 🔒 leak    |
| S3  | a queue no unit has a worker for                          | 404 `system.queue_not_found`                                               | notfound   |
| S4  | `pageSize=101`; an unknown parameter                      | 400; 400                                                                   | validation |
| S5  | a guest; an admin with `settings:manage`; a `super_admin` | 401; 403; 403                                                              | 🔒 authz   |

## Redis does not answer (F-329)

`test/endpoint/admin/system-queues-unavailable.test.ts`. Like the list of queues, this call is bounded
(3 s): a queue's connection waits for a Redis that is away without end, so a Redis that never answers
is a **503 `system.queues_unavailable`**, not a request that hangs. The test replaces the queue by one
whose every call stays pending.
