---
id: GET /admin/audit-logs/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/audit-log-entry.test.ts
dependsOn:
  - GET /admin/audit-logs/
settings: []
i18n: n/a
notes: "One audit entry, in the list's reach: the organisation recorded and the acting operator of a support visit as well. The file version is the export system.audit_logs. Experimental."
---

# GET /admin/audit-logs/{id} — scenarios

- **Auth:** admin · **Permission:** `audit.view`
- **Test:** `test/endpoint/admin/audit-log-entry.test.ts`

## One door no wider than the list

The list's reach is the rule (#1113): the root organisation, and a grant held across organisations, read
every entry, and any other operator reads the entries recorded in the organisation they act in. An entry
of another organisation is the 404 an unknown id is, **byte for byte** (S4 compares the two bodies), so
the answer cannot be used to learn that an id exists or what it records. The by-id read adds what the
row says and the list leaves out: `organizationId`, and `impersonatorId` for an act done in a support
visit.

## The file version is an exporter, not an endpoint

The audit log is taken as a file through the export registry: the exporter `system.audit_logs`, run by
`POST /admin/exports/` and permitted by `audit.export`. Its reach is the list's (S7 counts the rows of two
organisations), it filters by `action`, `targetType`, `actorId` and a date range (a date it cannot read
fails the run rather than being dropped, S8), and its personal columns (`actorId`, `impersonatorId` and
`metadata`, which `personal-data.ts` names) are the ones `users.personal.export` unlocks (S9). Asking for
one by name without it is a 403 and writes no job.

## Not applicable

- **validation**, **conflict**, **round-trip**, **list**, **ratelimit**, **locale**, **feature-gate** — a read of
  one record by id; the log is append-only and has no write route.

## Scenarios

| #   | Given / When                                                   | Then                                                                                                                      | Class                  |
| --- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| S1  | An entry with an actor and an acting operator                  | 200: the entry, the actor resolved, `organizationId`, `impersonatorId`; the list shows the same row                       | `happy`                |
| S2  | An entry with no actor and no metadata                         | `actorId`, `actor`, `metadata` and `impersonatorId` are null                                                              | `happy`                |
| S3  | An id that names nothing                                       | 404 `audit.log_not_found` in the envelope                                                                                 | `notfound`             |
| S4  | 🔴 A tenant operator, its own entry and another organisation's | 200; 404 identical to the unknown id's, with nothing of the entry in it; the root reads both                              | `ownership`            |
| S5  | No cookie; a garbage token; an admin without the audit log     | 401, 401, 403                                                                                                             | `unauth` · `forbidden` |
| L1  | One entry read with `Accept-Language: fa`                      | Its `actionLabel` is the action's Persian name, with `actionLabelKey` (`test/endpoint/admin/audit-action-labels.test.ts`) | locale                 |
