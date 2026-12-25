---
id: POST /helpdesk/widgets/{key}/conversations/{id}/attachments
auth: public
feature: helpdesk_chat
test: test/endpoint/helpdesk/widget-chat.test.ts
dependsOn:
  - GET /helpdesk/widgets/{key}/conversations/{id}
settings: []
i18n: n/a
notes: "Uploads a file to send in the conversation."
---

# POST /helpdesk/widgets/{key}/conversations/{id}/attachments — scenarios

- **Auth:** public (the `X-Helpdesk-Visitor` token; a session counts only from the instance's own origins)
- **Feature:** `helpdesk_chat`
- **Test:** `test/endpoint/helpdesk/widget-chat.test.ts`

The `helpdesk_attachment` policy: private; JPEG, PNG, WebP, PDF; at most 10 MB. Bound to this conversation; sent by naming it in `attachmentIds`.

| #   | Given / When               | Then                            | Class      |
| --- | -------------------------- | ------------------------------- | ---------- |
| S1  | a PDF                      | 201                             | happy      |
| S2  | a shell script             | 422 `upload.type_not_allowed`   | validation |
| S3  | over 10 MB                 | 422 `upload.too_large`          | validation |
| S4  | the widget offers no files | 403                             | forbidden  |
| S5  | a closed conversation      | 409 `helpdesk.closed_read_only` | conflict   |
| S6  | a 21st an hour             | 429                             | ratelimit  |

**Not applicable:** `list`, `locale`.
