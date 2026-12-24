---
id: POST /admin/helpdesk/tickets
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/ticket-create.test.ts
dependsOn:
  - GET /admin/helpdesk/conversations/{id}
settings: []
i18n: n/a
notes: "Open a ticket on a requester's behalf: an account or a guest address. 201 new, 200 replay."
---

# POST /admin/helpdesk/tickets — scenarios

- **Auth:** admin; `helpdesk_conversations.create` (`helpdesk:work`) in the acting organisation
- **Test:** `test/endpoint/admin/helpdesk/ticket-create.test.ts`

`{ requester: { userId } | { email, name? }, subject, body, visibility?, priority?, departmentId?, clientMessageId }` → `{ conversationId, ticket }` (#182 C5b, D-011 §9.1). One transaction: the conversation (channel `agent`, `createdById` the operator), C4's `openTicket`, the first message as the requester's (or a note), and `agent_acted` (NEW → OPEN). The team is read under a share lock inside that transaction (#182 C8): a team being deactivated at that moment makes the ticket wait for the deactivation, then refuse with 422 `helpdesk.department_inactive`, writing nothing (proved in `test/integration/department-deactivation.test.ts`).

## What can go wrong that a status code does not describe

A guest address is stored as given and never matched to the account of that address: matching would hand a stranger's conversation to whoever owns the address.

An account (`userId`) is the instance's, and a seller in a marketplace may not reach any account it likes (#182 T1). An organisation's operator may name only a person the organisation already knows, in a way its operators cannot make alone: an active membership the person accepted (a spent invitation; a membership row an operator made is not one), or a conversation of the organisation in which the person wrote as the requester. Any other account and an id that does not exist answer the same 422 `helpdesk.requester_not_found`, with the same body, so the route is no oracle over the instance's accounts and cannot be used to notify a stranger (S10). An operator who speaks for the instance (acting at the root, or `helpdesk:oversee@all_orgs`) may name any account (S11). The ticket's `requesterName` is what the operator typed, never copied from the account (S12); for `{ userId }` there is nothing to type, so it is null, and a seller's panel shows no account name either.

The audit says `requester: account | guest`, never the address. `clientMessageId` is the replay key (the conversation's `externalThreadId` on channel `agent`): a retry answers the first ticket with 200; another operator's key is 409.

| #   | Given / When                                                                                          | Then                                                                           | Class      |
| --- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ---------- |
| S1  | for an account, to a team                                                                             | 201; OPEN, number 1; the conversation and its first message; readable; audited | round-trip |
| S2  | for a guest address that is an account's                                                              | 201; the address and name stored, no account                                   | pii        |
| S3  | the same key twice, in parallel                                                                       | one 201, one 200; one ticket; one audit entry                                  | conflict   |
| S4  | another operator's key                                                                                | 409 `helpdesk.message_id_taken`                                                | conflict   |
| S5  | two in one organisation, one in another                                                               | numbers 1, 2 and 1                                                             | happy      |
| S6  | an unknown account; an inactive team; another organisation's team                                     | 422 naming `requester.userId` or `departmentId`; nothing written               | validation |
| S7  | no subject; a requester with both forms; a bad address                                                | 400 `REQUEST_VALIDATION`                                                       | validation |
| S8  | oversee alone                                                                                         | 403                                                                            | forbidden  |
| S9  | no session                                                                                            | 401 `UNAUTHORIZED`                                                             | unauth     |
| S10 | a customer of another seller only; one with a membership in A they never accepted; one who wrote to A | 422, the body identical to an unknown id's; twice; then 201                    | ownership  |
| S11 | the instance's operator, an account nobody in any organisation knows; an unknown id                   | 201; 422 `requester.userId`                                                    | ownership  |
| S12 | for an account named "Global Name", no name typed                                                     | 201; `requesterName` null, stored and on the panel; no account name or address | pii        |

**Not applicable.** `notfound`: no id in the path. `locale`, `list`, `ratelimit`: none. The creator is not made the assignee: a claim does that.
