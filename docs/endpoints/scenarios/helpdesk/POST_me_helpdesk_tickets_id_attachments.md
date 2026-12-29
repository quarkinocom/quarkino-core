---
id: POST /me/helpdesk/tickets/{id}/attachments
auth: user
feature: helpdesk_tickets
test: test/endpoint/helpdesk/requester-attachments.test.ts
dependsOn:
  - POST /me/helpdesk/tickets
settings: []
i18n: n/a
notes: "A private file bound to one ticket, sent by naming it on a reply."
---

# POST /me/helpdesk/tickets/{id}/attachments — scenarios

- **Auth:** user
- **Feature:** `helpdesk_tickets`
- **Test:** `test/endpoint/helpdesk/requester-attachments.test.ts`

## Bound to one conversation

The file is accepted under the `helpdesk_attachment` policy (private; JPEG, PNG, WebP, PDF; 10 MB),
in the conversation's organisation, with the upload intent `helpdesk_message:<conversationId>:<this upload>`,
so the same file uploaded again is a file of its own and can be sent again (#329). It is attached only by a reply on that conversation, from the person who uploaded it, once: a second
reply, another ticket of theirs, or another person cannot send it (422, one answer for every
reason). An infected file is never listed; one not yet scanned is `pending`.

| #   | Given / When                           | Then                                                                           | Class      |
| --- | -------------------------------------- | ------------------------------------------------------------------------------ | ---------- |
| S1  | a PDF on my ticket                     | 201 `{id, name, size, mime, state}`; private, mine, intent bound to the ticket | happy      |
| S2  | sent on a reply, then on a second      | listed on the first message; 422 on the second                                 | round-trip |
| S3  | sent on another of my tickets          | 422                                                                            | validation |
| S4  | a shell script                         | 422 `upload.type_not_allowed`                                                  | validation |
| S5  | another requester's ticket             | 404                                                                            | ownership  |
| S6  | no session                             | 401                                                                            | unauth     |
| S7  | the same file again, after it was sent | a new file, sent too; one stored object                                        | round-trip |

**Not applicable:** `forbidden`, `list`, `locale`; `ratelimit` (20 in ten minutes, not walked: the limiter is the app's).
