---
id: POST /admin/helpdesk/conversations/{id}/convert-to-ticket
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/conversation-convert.test.ts
dependsOn:
  - GET /admin/helpdesk/conversations/{id}
settings: []
i18n: n/a
notes: "A ticket on the same conversation; no message copied; the live session ends `converted`."
---

# POST /admin/helpdesk/conversations/{id}/convert-to-ticket — scenarios

- **Auth:** admin, `helpdesk_conversations.create` (`helpdesk:work`); a live chat somebody else serves also needs `helpdesk_assignments.edit` (`helpdesk:assign`), decided under the conversation's lock, as its end is
- **Test:** `test/endpoint/admin/helpdesk/conversation-convert.test.ts`

`{ subject, priority? }` → 201, the conversation as read (#183 D6, D-011 §1). Under the conversation's lock: a ticket already is 409 `helpdesk.ticket_exists`, a closed conversation 409 `helpdesk.closed_read_only`, somebody else's live chat without assign 409 `helpdesk.not_assigned_to_you`; the live session (if any) ends `converted`; C4's `openTicket` numbers the ticket (source `chat`, the latest session) and its status moves NEW → OPEN only through C4's machine (`agent_acted`), written as an internal `ticket_status` event. The visitor sees a PUBLIC `chat_converted` event with the number. No message is copied. From then on the conversation takes no new chat session: a visitor's message is a reply on the ticket. Audited `helpdesk.conversation.converted_to_ticket`.

| #   | Given / When                                                | Then                                                                       | Class      |
| --- | ----------------------------------------------------------- | -------------------------------------------------------------------------- | ---------- |
| S1  | a live chat                                                 | 201; ticket OPEN, source chat; ENDED `converted`; no copy; events; audited | round-trip |
| S2  | a chat that already ended                                   | 201; the session keeps its own end                                         | happy      |
| S3  | a ticket already; a closed conversation                     | 409 `ticket_exists`; 409 `closed_read_only`                                | conflict   |
| S4  | convert and end at once (rendezvous on the row lock)        | conversion 201; end 200 or 409 `chat_not_live`; one ticket, one end        | conflict   |
| S5  | oversee alone; `oversee@all_orgs` on another organisation's | 403; 403 `cross_organization_write`, no ticket                             | forbidden  |
| S6  | another team's, another organisation's, a missing one       | 404                                                                        | notfound   |
| S7  | no subject, empty, over 250, an unknown priority            | 400 `REQUEST_VALIDATION`                                                   | validation |
| S8  | no session                                                  | 401 `UNAUTHORIZED`                                                         | unauth     |
| S9  | somebody else's live chat without assign; a lead            | 409 `not_assigned_to_you`, nothing written; a lead 201                     | ownership  |

**Not applicable.** `pii`, `locale`, `list`, `ratelimit`: none.
