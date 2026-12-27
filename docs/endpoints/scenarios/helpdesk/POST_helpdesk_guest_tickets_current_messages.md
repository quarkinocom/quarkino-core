---
id: POST /helpdesk/guest/tickets/current/messages
auth: public
feature: helpdesk_tickets
test: test/endpoint/helpdesk/requester-guest.test.ts
dependsOn:
  - GET /helpdesk/guest/tickets/current
settings: []
i18n: n/a
notes: "The guest replies; words only; a revoked link writes nothing."
---

# POST /helpdesk/guest/tickets/current/messages — scenarios

- **Auth:** public
- **Feature:** `helpdesk_tickets`
- **Test:** `test/endpoint/helpdesk/requester-guest.test.ts`

The signed-in reply's transaction, for the guest's conversation. A guest has no upload door
yet, so the body takes no `attachmentIds` (400). On a chat (#340) the message is written as the widget
writes one (`writeInChat`), and goes on with an ended chat within its reopen window. S6 to S8 are proved in
`test/integration/helpdesk-unheard.test.ts`.

| #   | Given / When                   | Then                                       | Class      |
| --- | ------------------------------ | ------------------------------------------ | ---------- |
| S1  | a reply                        | 201; seq 2, author `requester`             | happy      |
| S2  | the same key again             | 200; two rows                              | conflict   |
| S3  | `attachmentIds`                | 400                                        | validation |
| S4  | a closed ticket                | 409                                        | conflict   |
| S5  | a revoked link                 | 401; nothing stored                        | unauth     |
| S6  | a chat, twice with one key     | 201 then 200; its agent is told; no ticket | happy      |
| S7  | a chat that ended a minute ago | 201 in a new session                       | round-trip |
| S8  | a chat past its reopen window  | 409 `helpdesk.chat_ended`                  | conflict   |

**Not applicable:** `forbidden`, `list`, `locale`; `ownership` (the token names one conversation; another is unreachable by construction, tested on the read); `ratelimit` (30 a minute, not walked).
