---
id: POST /helpdesk/widgets/{key}/conversations/{id}/receipts
auth: public
feature: helpdesk_chat
test: test/endpoint/helpdesk/widget-chat.test.ts
dependsOn:
  - GET /helpdesk/widgets/{key}/conversations/{id}/messages
settings: []
i18n: n/a
notes: "Raises the visitor's delivered and read places."
---

# POST /helpdesk/widgets/{key}/conversations/{id}/receipts — scenarios

- **Auth:** public (the `X-Helpdesk-Visitor` token; a session counts only from the instance's own origins)
- **Feature:** `helpdesk_chat`
- **Test:** `test/endpoint/helpdesk/widget-chat.test.ts`

Each only rises and stops at the thread's end; reading implies receiving.

| #   | Given / When           | Then                   | Class      |
| --- | ---------------------- | ---------------------- | ---------- |
| S1  | `readSeq` past the end | 200 clamped to the end | happy      |
| S2  | a lower `readSeq`      | 200 unchanged          | round-trip |
| S3  | another visitor's      | 404                    | ownership  |

**Not applicable:** `conflict`, `list`, `locale`.
