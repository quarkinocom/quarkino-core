---
id: GET /admin/helpdesk/conversations/counts
auth: admin
feature: "—"
permission: helpdesk_conversations.list
test: test/endpoint/admin/helpdesk/conversations-counts.test.ts
dependsOn:
  - GET /admin/helpdesk/conversations
settings:
  - helpdesk_unrouted_visible_to
i18n: n/a
notes: "The desk's badges: each count is the open total of the list's view of the same name, plus by department and chats waiting."
---

# GET /admin/helpdesk/conversations/counts — scenarios

- **Auth:** admin, `helpdesk_conversations.list` (`helpdesk:work` or `helpdesk:oversee`)
- **Test:** `test/endpoint/admin/helpdesk/conversations-counts.test.ts`

The badges beside the desk's queues (#182 C5a, §9.1). One pass over the open conversations the caller may see (`conversationSql`), and one grouped by department. The shape is `{ mine, unassigned, department, all, byDepartment, chatsWaiting }`: the design's `mentioned` and `slaAtRisk` come with mentions and SLA, which do not exist yet.

## What can go wrong that a status code does not describe

A count built from a different predicate than the list is the leak no list test sees: the badge says how many rows exist that the caller may not open. S1 therefore asks the list for each view with `isOpen=true` and holds each `total` equal to its count, so the two cannot drift apart.

`department` is the operator's own teams, with `helpdesk:work`, exactly as `view=department` reads them.

The design's 5-second cache per (organisation, department set) is not built: `mine` is per operator, so the key would have to be per operator too, and one indexed pass is the cost it would save.

| #   | Given / When                                                                    | Then                                                                | Class      |
| --- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ---------- |
| S1  | an agent; assigned, queued, closed, waiting chat, another team's, another org's | the exact counts, and each equals the list's open total of its view | happy      |
| S2  | an overseer, two organisations                                                  | the acting organisation's only, by department                       | ownership  |
| S3  | `leads`; an agent who leads nothing                                             | the unrouted not counted                                            | ownership  |
| S4  | `@own`; then an organisation with none                                          | only the assigned one; then every count 0 and `byDepartment: {}`    | list       |
| S7  | a query parameter                                                               | 400                                                                 | validation |
| S5  | no session                                                                      | 401 `UNAUTHORIZED`                                                  | unauth     |
| S6  | `helpdesk:reports` only                                                         | 403 `FORBIDDEN`                                                     | forbidden  |

**Not applicable.** `notfound`: no id. `round-trip`, `conflict`: a read. `pii`: numbers only. `locale`: none. `feature-gate`: the module's, held by the list's S11. `ratelimit`: the admin surface's general limit.

## The audit of a cross-organisation read

With `helpdesk:oversee@all_orgs` the counts span every organisation, and each request writes one audit entry (`metadata.read: counts`), as the list does. Without it, nothing is written. Proved in `test/endpoint/admin/helpdesk/cross-organization-audit.test.ts` (S3, S5).
