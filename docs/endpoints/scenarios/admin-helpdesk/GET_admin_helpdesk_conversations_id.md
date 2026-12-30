---
id: GET /admin/helpdesk/conversations/{id}
auth: admin
feature: "—"
permission: helpdesk_conversations.view
test: test/endpoint/admin/helpdesk/conversation-get.test.ts
dependsOn:
  - GET /admin/helpdesk/conversations
settings:
  - helpdesk_unrouted_visible_to
i18n: n/a
notes: "The conversation, its ticket, its chat session that has not ended, and the requester panel; out of scope is the same 404 as missing."
---

# GET /admin/helpdesk/conversations/{id} — scenarios

- **Auth:** admin, `helpdesk_conversations.view`, and the conversation within the caller's scope
- **Test:** `test/endpoint/admin/helpdesk/conversation-get.test.ts`

One conversation (#182 C5a, §9.1): `{ conversation, ticket, related, session, requester }`. It is loaded only through `findVisibleConversation`, and a conversation outside the caller's scope answers byte for byte as one that does not exist (S3): 404 `helpdesk.conversation_not_found`. `test/endpoint/_meta/helpdesk-visible-loads.test.ts` fails on a handler that reaches one any other way.

## What can go wrong that a status code does not describe

The requester panel's `previousCount` is a number about other conversations. Counted over the table it would tell an agent how many conversations a person has with another team. It is counted through the same predicate (S5), and a conversation of somebody else that the caller can see is not counted either.

The requester's name, email, phone and locale are the snapshot the conversation was opened with: what the person gave the organisation they wrote to (#182 T1). Only an operator who speaks for the instance (acting at the root, or holding `helpdesk:oversee@all_orgs` there; the kernel's `speaksForTheInstance`) sees the account fill an empty field. A seller's operator in a marketplace never does: a customer's account is the instance's, not the seller's, so a portal ticket opened in organisation A shows A's operators the name copied onto it and no email or phone (S9), while what the conversation itself holds, a form's contact details for one, they see (S10). Orders add nothing: the kernel's order port says whose order it is, never its contact details. Every desk write that answers with this detail (claim, release, assign, PATCH, spam) answers the same panel.

`requester.identity` says who vouches for the name and email shown (`shownRequester`, `services/helpdesk/core/requester-identity.ts`): a value is labelled by the writer that put it there, never by what else the conversation names, so a stranger who typed "Sara, sara@…" at a pre-chat form and whose chat a later sign-in linked to an account still reads `typed` (S15). `account` (S11, S16), `site` for a `jwt` site user named by its token (S13), `typed` otherwise (S12, S14, S10). It is the weaker of the two shown values; `test/unit/requester-identity.test.ts` holds the writers no route reaches in one test (a signed-in form's typed name, an operator's ticket).

`related` (#340) names the closed ticket this one was opened from and those opened from it, by conversation id and number, each through the same predicate: one that went to another team is left out (S17), so it tells nothing a list would not.

Operators appear by `{ id, firstName, lastName }` only: the assignee and the session's agent. Participants come with the participants' routes (C5b); `conversation.following` (#368) says only whether the caller is one who follows it: not a colleague's following, and not a mention, which is a participant row too (`conversation-participants.test.ts`).

| #   | Given / When                                                                                                                                        | Then                                                                                                                                                     | Class      |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | the instance's operator: a signed-in requester's ticket with an empty snapshot, and one other                                                       | 200; ticket fields, `unread`, the account's name and email, `previousCount: 1`                                                                           | happy      |
| S2  | a chat with an ended and an active session, as an overseer                                                                                          | the active session with its agent by name only; `ticket: null`                                                                                           | happy      |
| S3  | a missing id, another team's, another organisation's                                                                                                | 404 `NOT_FOUND`, the three bodies identical                                                                                                              | notfound   |
| S4  | `leads`: the unrouted for an agent; `@own`: a queued and an assigned one                                                                            | 404, 200; 404, 200                                                                                                                                       | ownership  |
| S5  | the requester's conversation with another team and another organisation                                                                             | `previousCount: 0`, and no secret in the body                                                                                                            | pii        |
| S6  | an id of 65 characters                                                                                                                              | 400 `REQUEST_VALIDATION` on `id`                                                                                                                         | validation |
| S7  | no session                                                                                                                                          | 401 `UNAUTHORIZED`                                                                                                                                       | unauth     |
| S8  | `helpdesk:reports` only, on a conversation assigned to them                                                                                         | 403 `FORBIDDEN`: the assignment gives visibility, not the right to read                                                                                  | forbidden  |
| S9  | a customer with another seller opens a portal ticket in A; A's operator, then the instance's                                                        | A's: the name on the ticket, email, phone and locale null, also in a PATCH's answer; the instance's: the account's                                       | pii        |
| S10 | a conversation in A holding a name, an address, a phone and a language; A's operator                                                                | those, never the account's                                                                                                                               | pii        |
| S11 | a signed-in requester's own ticket, as the seller's operator                                                                                        | `identity: account`, the name written from the account                                                                                                   | pii        |
| S12 | a guest's ticket                                                                                                                                    | `identity: typed`, the typed name and address                                                                                                            | pii        |
| S13 | a `jwt` site user's chat, nothing typed, the token giving a name and an address                                                                     | `identity: site`, the token's name; `email: null`                                                                                                        | pii        |
| S14 | the same, with a name and an address typed at the pre-chat form                                                                                     | `identity: typed`, the typed words; the visitor keeps no typed name                                                                                      | pii        |
| S15 | an anonymous chat typed at a pre-chat form, then linked by a sign-in                                                                                | `identity: typed` beside the account's `userId`                                                                                                          | pii        |
| S16 | an anonymous chat with nothing typed, then linked by a sign-in                                                                                      | `identity: account`                                                                                                                                      | pii        |
| S17 | a ticket opened from a closed one; then the closed one moves to another team                                                                        | each names the other; then neither `followUpOf` nor a hint of it                                                                                         | ownership  |
| S18 | a site's user who typed nothing; one who typed a name; a signed-in requester with neither, read by the instance's operator and by an organisation's | the list, `conversation.requesterName` and `requester.name` agree: the site's name; the typed one; the account's; and null, with no trace of the account | 🔒 pii     |

**Not applicable.** `round-trip`, `conflict`: a read. `locale`: nothing translated. `list`: one record. `feature-gate`: the module's, held by the list's S11. `ratelimit`: the admin surface's general limit.

## The audit of a cross-organisation read

D-011 §8.1: a read through `helpdesk:oversee@all_orgs` of another organisation's conversation writes one audit entry per request, through the kernel's `auditCrossOrganizationRead`: action `authz.cross_organization_read`, the caller as actor, target `helpdesk_conversation` and the conversation's id, and in `metadata` the conversation's `organizationId`, the `actingOrganizationId`, `permission: helpdesk_conversations.view`, `scope: all_orgs`, `model: HelpdeskConversation` and `read: conversation`. A read in the acting organisation writes nothing, and neither does a 404. Proved in `test/endpoint/admin/helpdesk/cross-organization-audit.test.ts` (S1, S3, S6).
