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

`{ reason }` → `{ message }` (#182 C5b, D-011 §4.5). The body becomes null; the row, its `seq` and `publicSeq` stay; `redactedAt` and `redactedById` are set; the preview goes with it when it was this message's. The message's files go too, in the same transaction, so the answer's `attachments` is `[]`.

## What can go wrong that a status code does not describe

Redaction is irreversible: the update is conditional on `redactedAt IS NULL`, so a second one is refused and keeps the first moderator's name, and the note edit refuses a redacted note. The audit entry carries the reason, the message id, its seq and who wrote it, never the removed text. `oversee@all_orgs` with `moderate` may redact in another organisation (§8.3); the entry is in that organisation's log and names the acting one.

| #   | Given / When                                                              | Then                                                                                                                                    | Class      |
| --- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | the last message of a thread                                              | 200; body null, seq kept, who and when stored; the preview gone                                                                         | round-trip |
| S2  | a reason                                                                  | one `helpdesk.message.redacted` entry with the reason, not the text                                                                     | happy      |
| S3  | a second redaction by another moderator; an edit of the redacted note     | 409 `helpdesk.message_not_redactable`; 409 `note_not_editable`; the first moderator kept                                                | conflict   |
| S4  | an assignment event                                                       | 409 `helpdesk.message_not_redactable`                                                                                                   | conflict   |
| S5  | `helpdesk:work` alone                                                     | 403; the body kept                                                                                                                      | forbidden  |
| S6  | another team's, another organisation's; a message of another conversation | 404                                                                                                                                     | notfound   |
| S7  | the instance's `oversee@all_orgs` with moderate, another organisation's   | 200; audited in that organisation                                                                                                       | ownership  |
| S8  | no reason; an empty one                                                   | 400 `REQUEST_VALIDATION` on `reason`                                                                                                    | validation |
| S9  | no session                                                                | 401 `UNAUTHORIZED`                                                                                                                      | unauth     |
| S10 | a signed-in customer's message                                            | 200; `author: null`, no account name in the answer (#182 T1)                                                                            | pii        |
| S11 | a message with a file, its desk link minted and opened                    | 200, `attachments: []`; the desk lists none; the old link 404 `media.private_link_invalid`, a new one 404; the asset and its bytes gone | round-trip |
| S12 | the same for a signed-in requester (`/me`)                                | their thread lists none; their old link 404 `media.private_link_invalid`, a new one 404                                                 | ownership  |
| S13 | the same for a guest's link                                               | the guest's thread lists none; the old link 404, a new one 404                                                                          | ownership  |
| S14 | the same for a widget visitor                                             | the chat lists none; the old link 404, a new one 404                                                                                    | ownership  |
| S15 | a file still waiting for its scan; the verdict arrives afterwards         | the file and its asset gone; the late verdict brings nothing back                                                                       | round-trip |
| S16 | an asset another conversation's message holds too                         | the asset and its bytes kept; refused on the redacted message's conversation, still listed and opened on the other                      | ownership  |
| S17 | two files, one infected (never listed)                                    | the audit entry says `files: 2` and names neither                                                                                       | happy      |
| S18 | a message with files and no text                                          | 200; redacted, `attachments: []`, `files: 1`                                                                                            | happy      |

**Not applicable.** `pii`: the answer carries no text by construction. `locale`, `list`, `ratelimit`: none.

## The files go with the text

A redaction is how a photo of a card or of an identity document is taken back, so the message's files go in the redaction's own transaction: every `Attachment` row of the message, one never listed (infected, or a failed scan) included. This closes the gap this document used to record, where the files stayed listed and openable after a redaction. With the rows gone, no message carries the file, so the helpdesk's door refuses it to each of its four readers (the account, the guest link, the widget visitor, the operator): a new link is the 404 `media.media_not_found`, and a link minted before is the 404 `media.private_link_invalid`, because the kernel asks the door again when a link is opened (S11–S14). After the commit each asset is removed the way a conversation's purge removes its files (`removeHelpdeskFiles`, through the media layer's guarded delete): the row, then its stored bytes. An asset another message still holds is refused by that guard and kept, and that message still lists and opens it (S16). A file the scan has not cleared goes too, and a verdict arriving afterwards finds no asset to mark (S15). The audit entry counts the files taken off the message (`files`), never naming one (S17); it is not the count of assets deleted, since one another message still holds is taken off this one and kept. The media layer's own `media.deleted` entry for each asset that is deleted does not name it either: it says `cause: "redaction"`, the file's type (`mimeType`) and size (`sizeBytes`), as a purge's (`purge`) and an erasure's (`erasure`) do (S17). Only an operator's delete from the media library keeps the name. The live `message_updated` on both topics carries `attachments: []` (`test/integration/helpdesk-realtime.test.ts`). Redactions made before this change are cleared by the migration `20270208090300_helpdesk__redact_files` (`test/integration/helpdesk-lifecycle.test.ts`).
