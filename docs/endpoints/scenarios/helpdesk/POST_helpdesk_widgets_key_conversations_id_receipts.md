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

Each only rises and stops at the thread's end; reading implies receiving. Any receipt also says the chat is
open, for 75 s (`hd:req-online`, #340), so a page on screen sends its last one again every 30 s; an answer is
then neither pushed nor emailed. S4 is proved in `test/integration/helpdesk-unheard.test.ts`.

| #   | Given / When           | Then                                  | Class      |
| --- | ---------------------- | ------------------------------------- | ---------- |
| S1  | `readSeq` past the end | 200 clamped to the end                | happy      |
| S2  | a lower `readSeq`      | 200 unchanged                         | round-trip |
| S3  | another visitor's      | 404                                   | ownership  |
| S4  | the same receipt again | 200 unchanged; the key alive for 75 s | round-trip |

**Not applicable:** `conflict`, `list`, `locale`.
