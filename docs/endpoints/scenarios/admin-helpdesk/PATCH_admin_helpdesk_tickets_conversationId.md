---
id: PATCH /admin/helpdesk/tickets/{conversationId}
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/ticket-patch.test.ts
dependsOn:
  - GET /admin/helpdesk/conversations/{id}
settings: []
i18n: n/a
notes: "Status through C4's machine, priority and subject; If-Match on the ticket's updatedAt."
---

# PATCH /admin/helpdesk/tickets/{conversationId} — scenarios

- **Auth:** admin; `helpdesk_conversations.edit` (`helpdesk:work`), within the caller's scope
- **Test:** `test/endpoint/admin/helpdesk/ticket-patch.test.ts`

`{ status?, priority?, subject? }` with `If-Match: "<updatedAt>"` → `{ ticket }` (#182 C5b). A status goes through `applyTicketEvent('set', …)`; a change is an internal `ticket_status` event. Whether the conversation is open is C4's: SOLVED leaves it open, and only CLOSED (reached by `auto_close`, never set here) closes it.

The audit records which fields changed and the status and priority moves, never the subject's text.

| #   | Given / When                                                          | Then                                                         | Class      |
| --- | --------------------------------------------------------------------- | ------------------------------------------------------------ | ---------- |
| S1  | priority and subject                                                  | 200; stored; audited without the subject                     | round-trip |
| S2  | OPEN→PENDING, PENDING→ON_HOLD, ON_HOLD→OPEN, OPEN→SOLVED, SOLVED→OPEN | 200; the move recorded                                       | happy      |
| S3  | SOLVED, then reopened                                                 | the conversation stays open; the SOLVED → OPEN move recorded | round-trip |
| S4  | CLOSED → OPEN                                                         | 409 `helpdesk.invalid_transition`                            | conflict   |
| S5  | a stale If-Match                                                      | 409 `helpdesk.conflict`; nothing written                     | conflict   |
| S6  | a conversation with no ticket; another team's; another organisation's | 404 `ticket_not_found`; 404 `conversation_not_found`         | notfound   |
| S7  | oversee alone; `oversee@all_orgs` with work on another organisation's | 403; 403 `cross_organization_write`                          | forbidden  |
| S8  | an empty body; `status: NEW`; no If-Match                             | 400 `REQUEST_VALIDATION`                                     | validation |
| S9  | no session                                                            | 401 `UNAUTHORIZED`                                           | unauth     |

**Not applicable.** `pii`, `locale`, `list`, `ratelimit`: none. `categoryId` and custom fields are phase 4.
