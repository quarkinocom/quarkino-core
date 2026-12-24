---
id: GET /admin/helpdesk/conversations
auth: admin
feature: "—"
permission: helpdesk_conversations.list
test: test/endpoint/admin/helpdesk/conversations-list.test.ts
dependsOn: []
settings:
  - helpdesk_unrouted_visible_to
i18n: n/a
notes: "The desk's queues (`view=mine|unassigned|department|all`) over what the caller may see; filters narrow and never widen."
---

# GET /admin/helpdesk/conversations — scenarios

- **Auth:** admin, `helpdesk_conversations.list` (`helpdesk:work` or `helpdesk:oversee`), acting in the organisation `X-Organization` names
- **Test:** `test/endpoint/admin/helpdesk/conversations-list.test.ts`
- **Module:** the opt-in `helpdesk`. Where it is not composed the path does not exist (S11).

The operator's desk (#182 C5a, D-011 §9.1). What a row may be shown is not this route's decision: the module's predicate (`conversationWhere`, `visibility.ts`) is ANDed into the list's own query, and the count uses the same `where`, so `total` never counts a row the page could not show. The view and every filter are one more predicate inside it.

## What can go wrong that a status code does not describe

A list answers 200 whether or not it leaks. The leakage cases are therefore rows that EXIST beside the ones returned: another organisation's, another team's, an unrouted one when the organisation keeps those to its leads, and one an `@own` grant does not reach. Each test plants them and compares the whole set of ids.

Outside the root organisation the scope is the membership's role, and the account's own grants are not read. At the root they are (S12), which is the only case that tells a scope built from the account's grants from one built from the request's permission set: a sabotage passing the permission set left every non-root case green.

`unread` is the caller's own: `lastSeq − readSeq`, notes included, read in the list's query from the caller's read state.

## The lenses

- **Operator.** Four views (`mine`, `unassigned`, `department`, `all`) and the filters a desk narrows by (`isOpen`, `departmentId`, `assigneeId`, `tag`, `channel`, `kind`, ticket `status` and `priority`, chat `sessionState`, `q` over the requester's name and the preview). `following`, `mentioned`, SLA and category filters come with the steps that build them.
- **Super-admin.** 🔒 Another organisation's conversation is never a row (S1, S5). `helpdesk:oversee@all_orgs`, held by an operator of the instance (acting at the root), reads every organisation's; its rows carry `organizationId`. Held through an organisation's role it is that organisation's `oversee` and reaches no other (#182 T1; `cross-organization-audit.test.ts` S7).
- **UI.** Each row carries its ticket summary, its chat session that has not ended, the assignee by name, and `unread`, so a row renders without a second call. A conversation with no public message yet sorts last under `-lastMessageAt`.
- **Customer.** A requester never reaches this route; the operator's shapes carry notes and `seq`, which the requester's never do (§8.4).
- **UX.** Dismissed: one call per queue; the counts route gives the badges.

| #   | Given / When                                                                              | Then                                                                      | Class        |
| --- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ------------ |
| S1  | an agent; their team's, an unrouted, one assigned, another team's, another organisation's | 200; exactly the first three, with ticket, session, assignee and `unread` | happy        |
| S2  | `view=mine`, `unassigned`, `department`, `all`                                            | each its own set                                                          | happy        |
| S3  | `isOpen=false`, `tag`, `kind=ticket&priority`, and another team's `departmentId`          | each narrows; the other team's id is an empty page, not a 403             | list         |
| S4  | `sort=createdAt&pageSize=2`, page 2, and an organisation with none                        | pages in order with `total`; then `conversations: []`, `total: 0`         | list         |
| S5  | an overseer, two organisations                                                            | the whole acting organisation and nothing of the other                    | ownership    |
| S6  | `helpdesk_unrouted_visible_to = leads`; an agent who leads nothing, and a lead            | the agent does not see the unrouted; the lead does                        | ownership    |
| S7  | `helpdesk:work@own` on a team                                                             | only what is assigned to them                                             | ownership    |
| S12 | at the root, an agent by the account's own role                                           | their team's only                                                         | ownership    |
| S8  | `view=everything`; an unknown parameter                                                   | 400 `REQUEST_VALIDATION` on `view`; 400                                   | validation   |
| S9  | no session; a garbage cookie                                                              | 401 `UNAUTHORIZED`                                                        | unauth       |
| S10 | an operator with `helpdesk:reports` only                                                  | 403 `FORBIDDEN`                                                           | forbidden    |
| S11 | an instance without the module                                                            | 404: no such path                                                         | feature-gate |

**Not applicable.** `notfound`: no id. `round-trip`, `conflict`: a read. `locale`: nothing translated. `pii`: a row names the requester by the name they gave and the assignee by name, no email or phone (the detail carries those). `ratelimit`: the admin surface's general limit.

## The audit of a cross-organisation read

With `helpdesk:oversee@all_orgs` the list spans every organisation, and each request writes one audit entry (`authz.cross_organization_read`, target the acting organisation, `metadata.read: list`, `scope: all_orgs`), never one per conversation. Without it, nothing is written. Proved in `test/endpoint/admin/helpdesk/cross-organization-audit.test.ts` (S3, S4).
