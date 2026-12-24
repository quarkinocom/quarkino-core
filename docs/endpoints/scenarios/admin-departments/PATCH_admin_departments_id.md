---
id: PATCH /admin/departments/{id}
auth: admin
feature: "—"
permission: departments.edit
test: test/endpoint/admin/departments.test.ts
dependsOn:
  - GET /admin/departments/{id}
settings: []
i18n: n/a
notes: "Audited with only the fields that changed; a change that changes nothing is not audited. Deactivating a team with open work is 409 unless reassignTo names where it moves."
---

# PATCH /admin/departments/{id} — scenarios

- **Auth:** admin, `departments.edit` (the capability `departments:manage`), acting in the organisation `X-Organization` names
- **Test:** `test/endpoint/admin/departments.test.ts`

An organisation's departments (#181, D-011 §2): the teams a desk routes work to, and who is on each. They live in the kernel because more than one module will route by them; the helpdesk is the first. Every route acts in the organisation `X-Organization` names, and a department of another organisation answers exactly as one that does not exist: same status, same body.

## What a change records

The audit entry `department.update` names the fields that changed (`changed`), with before and after. Setting a field to the value it already had writes no entry, so the log is a history of changes rather than of saves. Deactivating a team takes it out of every reach decision on the next read (`departmentsOf`), with no cache to bust.

## Deactivating a team that still holds work

Since #182 C8 the kernel asks every enabled module what it still has open in the team (`kernel.departments.work`). Where the helpdesk runs, that is its open conversations. Deactivating a team that holds any is 409 `department.has_open_work`, naming how many, and nothing changes; with `reassignTo` naming another active team of the organisation, the open work moves there in the same transaction (each conversation through the helpdesk's assignment service: its owner keeps it where they are on the new team, otherwise it goes to the new team's queue and is routed there) and the team is deactivated. The audit entry then carries `reassignedTo` and `moved`. The team's row is locked for the length of it: a conversation routed to it before is counted; a helpdesk move onto it during (an assignment, a transfer, another team's reassignment) waits, then reads the team inactive and is refused with 422 `helpdesk.department_inactive`. Only a ticket an operator is opening on the team at that instant can still land in it, where a lead moves it. Without the helpdesk nothing holds work and a deactivation is never refused.

`reassignTo` without a deactivation, naming the team itself, or naming one that is not an active team of this organisation is 422 `department.reassign_target_invalid` on `reassignTo`.

## The lenses

- **Operator.** Re-keying onto a taken key is the same 409 as creation. A team with open conversations cannot be switched off under them: the 409 says how many, and `reassignTo` is the way through (S7, S8).
- **Super-admin.** 🔒 Another organisation's team is a 404 and is left as it was (S5).
- **UI, UX, customer.** Dismissed.

| #   | Given / When                                                                 | Then                                                                             | Class      |
| --- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ---------- |
| S1  | a new name and `isActive: false`                                             | 200; both stored, the key kept; one audit entry with `changed: [name, isActive]` | round-trip |
| S2  | `sortOrder` set to the value it already has                                  | 200, and no audit entry                                                          | happy      |
| S3  | a key another team of this organisation holds                                | 409 `CONFLICT`; the key unchanged                                                | conflict   |
| S4  | an empty body                                                                | 400 `REQUEST_VALIDATION`                                                         | validation |
| S5  | 🔒 another organisation's team                                               | 404 `NOT_FOUND`; that team still active                                          | notfound   |
| S6  | no session; an operator without the grant                                    | 401; 403                                                                         | unauth     |
| S7  | deactivating a team with two open conversations                              | 409 `department.has_open_work`, naming 2; nothing changed, not audited           | conflict   |
| S8  | the same, with `reassignTo` another team                                     | 200; the conversation in that team; audited with `reassignedTo`, `moved: 1`      | round-trip |
| S9  | `reassignTo` without deactivating; to another organisation's team; to itself | 422 `department.reassign_target_invalid` on `reassignTo`                         | validation |

**Not applicable.** `list`: a write. `ownership`: S5. `pii`: no person. `feature-gate`: none. `locale`: maps stored as given. `ratelimit`: general. `forbidden` is S6's second half.
