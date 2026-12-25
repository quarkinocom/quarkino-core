---
id: GET /admin/system/queues
auth: admin
feature: "—"
test: test/endpoint/admin/system-queues.test.ts
dependsOn:
  - POST /admin/auth/login
settings: []
i18n: n/a
notes: "Developer tier only. Counts and dates, and no job."
perf:
  notBenchable: "three Redis reads per queue; a bench would measure the number of queues"
---

# GET /admin/system/queues — scenarios

What each background queue is holding, without a shell on the server (D9 of #1470).

- **Tier:** developer (`instance:manage`). `super_admin` never holds it.
- **Test:** `test/endpoint/admin/system-queues.test.ts`
- **Whose:** the instance's. An operator acting for one organisation is 403 `organization.instance_only` (#222), covered by `test/endpoint/_meta/instance-writes.test.ts`.

The queues are those this app's units start a worker for, a project's modules included. `waiting`
counts the prioritised jobs too. A `waiting` that grows while `active` stays 0 is a worker that is not
running; `oldestWaitingAt` says since when.

| #   | Given / When                                              | Then                                                                                                       | Class     |
| --- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | --------- |
| S1  | a developer; one job waiting and one failed on a queue    | 200: every queue a unit has a worker for, each with its owner; that one `waiting: 1, failed: 1` and a date | happy 200 |
| S2  | a guest; an admin with `settings:manage`; a `super_admin` | 401; 403; 403                                                                                              | 🔒 authz  |
