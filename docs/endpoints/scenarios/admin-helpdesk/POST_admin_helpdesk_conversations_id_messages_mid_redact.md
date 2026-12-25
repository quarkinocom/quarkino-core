---
id: POST /admin/helpdesk/conversations/{id}/messages/{mid}/redact
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/conversation-message-redact.test.ts
dependsOn:
  - GET /admin/helpdesk/conversations/{id}/messages
settings: []
i18n: n/a
notes: "helpdesk:moderate takes a message's text away for good, audited with the reason."
---

# POST /admin/helpdesk/conversations/{id}/messages/{mid}/redact — scenarios

- **Auth:** admin; `helpdesk_moderation.edit` (`helpdesk:moderate`), within the caller's scope
- **Test:** `test/endpoint/admin/helpdesk/conversation-message-redact.test.ts`

`{ reason }` → `{ message }` (#182 C5b, D-011 §4.5). The body becomes null; the row, its `seq` and `publicSeq` stay; `redactedAt` and `redactedById` are set; the preview goes with it when it was this message's.

## What can go wrong that a status code does not describe

Redaction is irreversible: the update is conditional on `redactedAt IS NULL`, so a second one is refused and keeps the first moderator's name, and the note edit refuses a redacted note. The audit entry carries the reason, the message id, its seq and who wrote it, never the removed text. `oversee@all_orgs` with `moderate` may redact in another organisation (§8.3); the entry is in that organisation's log and names the acting one.

| #   | Given / When                                                              | Then                                                                                     | Class      |
| --- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ---------- |
| S1  | the last message of a thread                                              | 200; body null, seq kept, who and when stored; the preview gone                          | round-trip |
| S2  | a reason                                                                  | one `helpdesk.message.redacted` entry with the reason, not the text                      | happy      |
| S3  | a second redaction by another moderator; an edit of the redacted note     | 409 `helpdesk.message_not_redactable`; 409 `note_not_editable`; the first moderator kept | conflict   |
| S4  | an assignment event                                                       | 409 `helpdesk.message_not_redactable`                                                    | conflict   |
| S5  | `helpdesk:work` alone                                                     | 403; the body kept                                                                       | forbidden  |
| S6  | another team's, another organisation's; a message of another conversation | 404                                                                                      | notfound   |
| S7  | the instance's `oversee@all_orgs` with moderate, another organisation's   | 200; audited in that organisation                                                        | ownership  |
| S8  | no reason; an empty one                                                   | 400 `REQUEST_VALIDATION` on `reason`                                                     | validation |
| S9  | no session                                                                | 401 `UNAUTHORIZED`                                                                       | unauth     |
| S10 | a signed-in customer's message                                            | 200; `author: null`, no account name in the answer (#182 T1)                             | pii        |

**Not applicable.** `pii`: the answer carries no text by construction. `locale`, `list`, `ratelimit`: none.

**The files stay, which is a known gap.** The answer carries `attachments`, the desk's shape. A redaction takes the body and leaves the files, listed and openable for the desk and for the requester alike. D-011's architecture says a redaction unlinks them (§4.5), and `redactMessageBody` does not. That is open, and no test here pins either behaviour.
