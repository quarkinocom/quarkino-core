---
id: GET /admin/organizations/{id}/assignable-roles
auth: admin
feature: "—"
test: test/endpoint/admin/membership-endpoints.test.ts
dependsOn:
  - GET /admin/organizations/{id}
settings: []
i18n: error messages only
notes: "The roles an invitation or a member accepts from this caller, by the writes' own rule (#349)."
perf:
  notBenchable: "a dialog's feed over the roles of the instance, a handful of rows read once and judged in memory"
---

# GET /admin/organizations/{id}/assignable-roles — scenarios

- **Auth:** admin · **Permission:** `memberships.list`, on an organisation the caller administers
- **Test:** `test/endpoint/admin/membership-endpoints.test.ts`

`GET /admin/roles` needs `users:manage`, which a manager of one organisation's members does not hold, and
it lists roles the write refuses. Each role here passes `mayGiveRole` (`src/services/authz/guards.ts`):
the caller outranks it in this organisation, and it carries nothing they do not hold where they act.

| #   | Given / When                                                                       | Then                                                                 | Class      |
| --- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ---------- |
| S1  | 🔴 a manager of members; roles below, below with a capability they lack, and above | 200; an invitation with each listed role is 201, with each other 403 | round-trip |
| S2  | an organisation the caller does not administer                                     | 403                                                                  | ownership  |

**Not applicable.** `conflict`: a read. `pii`: roles only. `validation`: the shared page parameters. `ratelimit`: the general admin limit.
