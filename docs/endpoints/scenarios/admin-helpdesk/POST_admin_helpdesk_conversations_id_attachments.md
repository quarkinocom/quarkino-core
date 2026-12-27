---
id: POST /admin/helpdesk/conversations/{id}/attachments
auth: admin
feature: "—"
permission: helpdesk_conversations.create
test: test/endpoint/admin/helpdesk/conversation-attachment-post.test.ts
dependsOn:
  - GET /admin/helpdesk/conversations/{id}
settings: []
i18n: n/a
notes: "A private file bound to one conversation and its uploader, sent by naming it on the operator's own reply or note."
---

# POST /admin/helpdesk/conversations/{id}/attachments — scenarios

- **Auth:** admin; `helpdesk_conversations.create` (`helpdesk:work`), the verb of the message that will carry the file, and the conversation within the caller's scope
- **Test:** `test/endpoint/admin/helpdesk/conversation-attachment-post.test.ts`

Multipart, one part `file` → 201 `{ id, name, size, mime, state }` (#329, D-011 §9.4). The operator then names the id in `attachmentIds` (at most 5) of `POST …/messages`, on a reply or a note.

## Bound to one conversation, and to one side of it

The file is accepted under the requester's own policy (`helpdesk_attachment`: private; JPEG, PNG, WebP, PDF; 10 MB), in the CONVERSATION's organisation, with the upload intent `helpdesk_message:<conversationId>:<this upload>` and the operator as its uploader. A message links it only for the account that uploaded it. So an operator cannot send, and so publish, what a requester uploaded and thought better of; and a requester cannot send, and so open, a file an operator meant for a note. Every reason is one 422 `helpdesk.attachment_not_usable` on `attachmentIds`, and the message is not written.

Until a message carries it nobody opens the file, its uploader included: the link route is a 404. On a reply the requester opens it as they open their own; on a note only the desk does.

## Each upload is a file of its own

The kernel answers an upload of bytes it already holds for the same intent with the row it has, whoever uploaded it. With the conversation alone as the intent, a second operator sending the same guide, or one operator sending it twice, was given a row that is somebody else's or already sent, and could never send it; and a requester holding the same bytes as a note's file was answered with that file's name. So the intent ends with the upload's own id, on all three upload routes (this one, `/me`, the widget's). The stored object is still one: it is named by its bytes. A file accepted before the upgrade names the conversation alone and is still sent by its uploader.

## A retry

The files are linked in the transaction that creates the message, and only when it creates it. A retry with the same `clientMessageId` links nothing, whatever files it names, and answers the stored message with its files.

## Whose write it is

Whoever may write in the conversation may upload to it. An overseer of every organisation who uploads into another organisation's conversation leaves `helpdesk.conversation.intervened` in that organisation's log (`what: "attachment"`), as their reply and their note there do.

## Never sent

It is cleaned as a requester's is: it carries the conversation's intent, so the conversation's purge and the organisation's deletion take it, its stored object included.

| #   | Given / When                                                                                           | Then                                                                                                                                                        | Class      |
| --- | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | a PDF, then a reply naming it                                                                          | 201; private, the organisation's, the operator's; a link is 404 before the reply; after it the requester opens it; the audit counts it and does not name it | round-trip |
| S2  | the same on a note                                                                                     | the desk opens it; the requester neither lists nor opens it                                                                                                 | pii        |
| S3  | the message retried, with other files, behind a newer answer, twice at one moment                      | 200 with the stored files; the other files unspent; one 201 and one 200, one link                                                                           | conflict   |
| S4  | a colleague's file, another conversation's, one sent already, an infected one, a missing one           | 422, one key; no message                                                                                                                                    | validation |
| S5  | the operator names the requester's or a visitor's upload; the requester names the operator's           | 422, both ways                                                                                                                                              | ownership  |
| S6  | another organisation's, another team's, a missing conversation; one organisation's file on the other's | 404, nothing stored; 422; its link 404                                                                                                                      | ownership  |
| S7  | an overseer of every organisation, on another's                                                        | 201; that organisation's file; one intervention entry                                                                                                       | ownership  |
| S8  | in one's own organisation                                                                              | no intervention entry                                                                                                                                       | happy      |
| S9  | `helpdesk:oversee` alone                                                                               | 403 `FORBIDDEN`                                                                                                                                             | forbidden  |
| S10 | a shell script; a PDF over 10 MB; no file; six ids on a message                                        | 422 `upload.type_not_allowed`; 422 `MEDIA_TOO_LARGE`; 400; 400                                                                                              | validation |
| S11 | no session                                                                                             | 401 `UNAUTHORIZED`                                                                                                                                          | unauth     |
| S12 | one never sent, the conversation past its retention                                                    | gone with it                                                                                                                                                | round-trip |
| S13 | the same PDF from two operators, twice from one, on a note, and from the requester                     | each its own file, under the name it was sent with; each is sent                                                                                            | ownership  |
| S14 | a file accepted before the upgrade; one of a conversation whose id begins alike                        | 201; 422                                                                                                                                                    | round-trip |

**Not applicable.** `list`, `locale`: none. `ratelimit`: 60 in ten minutes, not walked: the limiter is the app's.
