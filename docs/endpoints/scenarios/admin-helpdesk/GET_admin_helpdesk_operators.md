---
id: GET /admin/helpdesk/operators
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/operators-list.test.ts
dependsOn:
  - GET /admin/helpdesk/conversations/{id}
settings: []
i18n: n/a
notes: "Who may take a conversation or a team's work: the transfer's and the assignment's picker, on their own tests."
---

# GET /admin/helpdesk/operators — scenarios

- **Auth:** admin; `helpdesk_conversations.list`, and `helpdesk:work` (refused in the service, so an overseer is 403), in the organisation `X-Organization` names
- **Test:** `test/endpoint/admin/helpdesk/operators-list.test.ts`

→ `{ operators: [{ id, firstName, lastName, displayName, status, present, takesChatNow, chat: { load, limit, limitSource } }], departmentId, team: { id, takesChatNow } | null, total, page, pageSize }` (#183). The list behind the desk's transfer and assignment dialogs: `?conversationId=` names the conversation to hand over, `?departmentId=` the team it would end up in (a transfer's `toDepartmentId`, an assignment's `departmentId`); with neither, a conversation with no team.

## The picker decides nothing of its own

The thing that can go wrong here is not a status code: it is a dialog that offers somebody the action then refuses, or hides somebody it would take. So every answer is the very function the action decides with, not a second reading of it (`src/services/helpdesk/routing/operators.service.ts`):

- **Who is listed** is `canWorkIn` for the team it would end up in: `helpdesk:work` in the organisation through an active membership, and on that team when it has one. It is the test `POST …/assign` refuses with 422 `helpdesk.assignee_not_eligible`. S4 sends the assignment to every operator offered (each 200) and to two left out (each 422). That holds for a holder of `helpdesk:assign`; an agent handing over the chat they serve meets the transfer's test on that route too, so only rows with `takesChatNow` are taken from them.
- **`takesChatNow`** is `canTakeChat`, the transfer's test for an agent: ONLINE, present, able to work it there, under their limit. S5 sends the transfer to every operator offered and compares each answer with the flag, at and under their own limit and the team's, and to one left out (422).
- **`team.takesChatNow`** is `teamCanTakeChat`, the transfer's test for a team, with the caller left out as the transfer leaves them. S6 sends the transfer to the team before and after somebody on it becomes available.

The load and the limit shown are D5's (`chatRoomsOf`): the operator's own limit, else the team's, else 3 (`limitSource`), the limit routing, a claim and the transfer count against (`chat/lifecycle/availability.ts` reads the same function). An operator with none of their own, at the team's limit, is shown `load = limit` and `takesChatNow: false`, and the transfer refuses them (S5's `teamFull`): a row shown full is never offered. A lead who means to go past the limit assigns (`POST …/assign`), which does not count it.

C10's `reachableOperators` is deliberately not the filter: it drops the actor and whoever is attending the conversation, a rule for who is told, not for who may take it.

## Bounded, and paged

The candidates are the team's members, or for a conversation with no team the organisation's operators: at the instance's own organisation whoever holds a live role assignment, elsewhere whoever's membership there carries a role. A customer, with no role, is never read. Each candidate is narrowed by `canWorkIn`, so `total` is exact; profiles, presence and chats are read for the page alone. Ordered by name, then id. No sort or date filter: a dialog picks among people, and a date would answer no question (`list-filter-contract.test.ts`, `NO_FILTERS`).

## The lenses

- **Operator.** The dialog shows who is online, present and how full, and whether the transfer will be taken, before the click: the 422 becomes a greyed row (S5, S6). `helpdesk:assign` without `helpdesk:work` cannot open it; every system role that assigns also works.
- **Super-admin.** 🔒 Only the acting organisation's operators: somebody of another organisation, even with a row on this organisation's team, is never listed (S12); another organisation's team is 404, and another organisation's conversation is the desk's 404.
- **Customer.** 🔒 Names only: no address, no phone (S13).
- **UI.** One call draws the dialog: the row, the dot, the load bar, and whether to grey it.
- **UX.** Dismissed: the action itself still decides under its lock; the picker is a reading that may be a moment old, and a refusal then still names the field.

| #   | Given / When                                                                    | Then                                                                                                    | Class      |
| --- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | a conversation of team 1; one member ONLINE and present at 1 of 2               | 200; the team's workers only; status, presence, `takesChatNow`, `chat {load, limit, limitSource}`       | happy      |
| S2  | `departmentId` names team 2; a conversation with no team; a customer            | 200; team 2's; the organisation's operators, never its customers nor a role without `helpdesk:work`     | happy      |
| S3  | at the instance's own organisation                                              | 200; the instance's operators holding `helpdesk:work`, not an overseer alone                            | happy      |
| S4  | 🔴 assign to every operator offered; to a teammate without work, another team's | each offered 200, owned; each left out 422 `helpdesk.assignee_not_eligible`                             | round-trip |
| S5  | 🔴 transfer to every operator offered: under, at own limit, at team's, offline  | each answer equals `takesChatNow` (200 or 422 `helpdesk.transfer_target_unavailable`); one left out 422 | round-trip |
| S6  | 🔴 transfer to a team nobody else can take, then somebody can                   | `team.takesChatNow` false and 422 on `toDepartmentId`; then true and 200                                | round-trip |
| S7  | `pageSize=2` pages 1 and 2; a page past the end; a team nobody is on            | the two pages are the whole list in order; empty; empty with `total: 0`                                 | list       |
| S8  | a malformed id; `pageSize=1000`; an unknown parameter                           | 400 `REQUEST_VALIDATION` naming the field                                                               | validation |
| S9  | no session; a garbage one                                                       | 401 `UNAUTHORIZED`, no field errors                                                                     | unauth     |
| S10 | `helpdesk:configure`, `helpdesk:oversee`, `departments:manage` alone            | 403 `FORBIDDEN`                                                                                         | forbidden  |
| S11 | a conversation of another team; a missing one; another organisation's team      | 404 `helpdesk.conversation_not_found`; 404 `department.not_found`                                       | notfound   |
| S12 | 🔒 B's operator with a row on A's team; A's conversation asked from B           | never in A's answer; 404; B's own list is B's                                                           | ownership  |
| S13 | an operator with a name and a phone                                             | names only: no address, no phone, no secret                                                             | pii        |
| S14 | 🔴 the caller is the only one available on the team                             | `team.takesChatNow` false, as the transfer leaves the caller out: 422 on `toDepartmentId`               | round-trip |

**Not applicable.** `conflict`: a read. `feature-gate`: the module, no feature (the desk's). `locale`: names as stored. `ratelimit`: the general admin limit.
