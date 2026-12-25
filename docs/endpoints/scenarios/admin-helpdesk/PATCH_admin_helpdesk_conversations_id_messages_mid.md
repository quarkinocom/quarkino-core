---
id: PATCH /admin/helpdesk/conversations/{id}/messages/{mid}
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/conversation-note-edit.test.ts
dependsOn:
  - GET /admin/helpdesk/conversations/{id}/messages
settings: []
i18n: n/a
notes: "The author changes their own note within 10 minutes. A public reply is never edited."
---

# PATCH /admin/helpdesk/conversations/{id}/messages/{mid} — scenarios

- **Auth:** admin; `helpdesk_conversations.edit` (`helpdesk:work`), within the caller's scope; only the note's author
- **Test:** `test/endpoint/admin/helpdesk/conversation-note-edit.test.ts`

`{ body }` → `{ message }` (#182 C5b, D-011 §4.5). One conditional update: the id, the conversation, the author, `INTERNAL`, TEXT, not redacted, written in the last ten minutes. It sets `editedAt` and raises `rev`.

## What can go wrong that a status code does not describe

A public reply has been read by the requester; changing it would change what they were told, so it is never editable, its author included (S4). The window is measured on the database's `createdAt`, so a client clock cannot widen it. A redacted note cannot be given its text back by an edit (the redaction's S3).

| #   | Given / When                                             | Then                                                                          | Class      |
| --- | -------------------------------------------------------- | ----------------------------------------------------------------------------- | ---------- |
| S1  | the author, at once                                      | 200; body, `editedAt`, `rev: 1`; read back; `helpdesk.message.edited` audited | round-trip |
| S2  | the author, at nine minutes                              | 200                                                                           | happy      |
| S3  | the author, at eleven minutes                            | 409 `helpdesk.note_not_editable`; the body kept                               | conflict   |
| S4  | the author of a public reply                             | 409 `helpdesk.note_not_editable`                                              | conflict   |
| S5  | a colleague on the same team                             | 403 `helpdesk.not_message_author`                                             | ownership  |
| S6  | the message through another conversation the caller sees | 404 `helpdesk.message_not_found`                                              | notfound   |
| S7  | the note's conversation moved out of the caller's team   | 404 `helpdesk.conversation_not_found`                                         | notfound   |
| S8  | an empty body; an unknown field                          | 400 `REQUEST_VALIDATION`                                                      | validation |
| S9  | no session                                               | 401 `UNAUTHORIZED`                                                            | unauth     |

**Not applicable.** `forbidden`: `helpdesk:work` is who writes a note, and S5 is the author rule. `pii`: the author by name only, as the post. `locale`, `list`, `ratelimit`: none. The realtime `message_updated` event is C9's.

**The note's files.** The edited note is answered with its files (`attachments`, the desk's shape), which the edit leaves as they were. That is proved in `test/endpoint/admin/helpdesk/conversation-attachment-link.test.ts` (the messages' S2): a note with a file, corrected, answers the file.
