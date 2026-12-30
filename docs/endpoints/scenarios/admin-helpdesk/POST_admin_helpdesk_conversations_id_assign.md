---
id: POST /admin/helpdesk/conversations/{id}/assign
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/conversation-assign.test.ts
dependsOn:
  - GET /admin/helpdesk/conversations/{id}
settings: []
i18n: n/a
notes: "To a person, a team or both, through the assignment service; a transfer needs a note."
---

# POST /admin/helpdesk/conversations/{id}/assign — scenarios

- **Auth:** admin; the handler asks `helpdesk_assignments.edit` (`helpdesk:assign`), or `helpdesk:work` to hand over one's own live chat (`x-authorization: target`)
- **Test:** `test/endpoint/admin/helpdesk/conversation-assign.test.ts`

`{ assigneeId?, departmentId?, note? }` → the conversation as read (#182 C5b). The assignment service locks the row, checks the team (active, the organisation's) and the person (`helpdesk:work` in the organisation, a member of the team it ends up with), and writes the move conditionally. A team change with nobody named keeps the owner if they are on the new team, and leaves it unowned otherwise.

## Why the guard is in the handler

`helpdesk:work` may transfer the chat it serves (§9.1) and nothing else; `helpdesk:assign` may move anything it can see. The route declares neither, is listed `target` in `route-authorization.ts`, and the handler decides.

An agent's hand-over meets the transfer's own test (`canTakeChat`, `teamCanTakeChat`): the operator named, or somebody on the other team, must be able to take a chat now, else 422 `helpdesk.transfer_target_unavailable` on the field. Without it the assignment was a way round the transfer's refusal. Going past an operator's chat limit is what `helpdesk:assign` allows. Naming nobody is not tested: the chat goes back to its queue, as a release sends it, or stays with the agent on another of their teams.

The answer is the conversation as the caller now sees it, with `moved: null`. A move to a team they are not on takes it out of their sight and is done all the same (#333): then `conversation`, `ticket`, `session` and `requester` are null, and `moved: { conversationId, assigneeId, departmentId, department: { id, name } }` says where it went, under the names the transfer's `{ transfer }` uses. A 404 `helpdesk.conversation_not_found` always means nothing was written: the caller did not see it before the call.

The transfer note is the next team's context: it is in the event message, never in the audit metadata (which says `noted: true`).

A team named is read under a share lock in the move's own transaction (#182 C8): a team being deactivated at that moment makes the move wait for the deactivation and then refuse it with `department_inactive`, so nothing lands on an inactive team (proved in `test/integration/department-deactivation.test.ts`).

| #   | Given / When                                                                                                       | Then                                                                         | Class      |
| --- | ------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- | ---------- |
| S1  | to a member of its team                                                                                            | 200; owned; an event; `helpdesk.conversation.assigned`                       | round-trip |
| S2  | to another team, with a note                                                                                       | 200; the owner off that team taken off; the note in the event, not the audit | happy      |
| S3  | to another team where the owner is a member                                                                        | the owner kept                                                               | round-trip |
| S4  | a person off the team; off the destination team                                                                    | 422 `helpdesk.assignee_not_eligible`; nothing written                        | validation |
| S5  | a person without work; a person of another organisation                                                            | 422 on `assigneeId`                                                          | validation |
| S6  | an inactive team; another organisation's team; a transfer with no note                                             | 422 `department_inactive`; 422 `transfer_note_required`                      | validation |
| S7  | work alone: not one's own; one's own without a live chat; one's own live chat, to a colleague who can take it      | 403 `transfer_not_allowed`; 403; 200                                         | ownership  |
| S8  | oversee alone; `oversee@all_orgs` with assign on another organisation's                                            | 403; 403 `cross_organization_write`                                          | forbidden  |
| S9  | another team's, another organisation's, a missing one                                                              | 404                                                                          | notfound   |
| S10 | neither assigneeId nor departmentId                                                                                | 400 `REQUEST_VALIDATION`                                                     | validation |
| S11 | no session                                                                                                         | 401 `UNAUTHORIZED`                                                           | unauth     |
| S12 | an agent's own live chat, to a colleague at their limit; to one who is absent                                      | 422 `transfer_target_unavailable` on `assigneeId`; nothing written           | validation |
| S13 | the same colleague under their limit; at it, by a lead                                                             | 200; 200                                                                     | round-trip |
| S14 | an agent's own live chat, to another team with nobody who can take it, then with somebody; a lead's to such a team | 422 on `departmentId`; moved and unowned; 200                                | validation |
| S15 | an agent takes their live chat off themselves; moves it to another of their teams                                  | 200, unowned; 200, still theirs                                              | ownership  |
| S16 | an agent's own live chat, to a team they are not on                                                                | 200; every part null, `moved` set; one audit entry; again: 404               | ownership  |
| S17 | `helpdesk:assign` without oversee, to a person on a team they are not on; then one they still see                  | 200, `moved` set; 200, `moved` null                                          | ownership  |

**Not applicable.** `conflict`: a lost race is the claim's S9, through the same conditional write. `pii`, `locale`, `list`, `ratelimit`: none.
