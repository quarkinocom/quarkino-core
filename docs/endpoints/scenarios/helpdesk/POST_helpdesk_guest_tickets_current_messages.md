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
yet, so the body takes no `attachmentIds` (400).

| #   | Given / When       | Then                           | Class      |
| --- | ------------------ | ------------------------------ | ---------- |
| S1  | a reply            | 201; seq 2, author `requester` | happy      |
| S2  | the same key again | 200; two rows                  | conflict   |
| S3  | `attachmentIds`    | 400                            | validation |
| S4  | a closed ticket    | 409                            | conflict   |
| S5  | a revoked link     | 401; nothing stored            | unauth     |

**Not applicable:** `forbidden`, `list`, `locale`; `ownership` (the token names one conversation; another is unreachable by construction, tested on the read); `ratelimit` (30 a minute, not walked).
