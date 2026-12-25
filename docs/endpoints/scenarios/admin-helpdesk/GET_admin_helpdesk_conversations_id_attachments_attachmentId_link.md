---
id: GET /admin/helpdesk/conversations/{id}/attachments/{attachmentId}/link
auth: admin
feature: "—"
permission: helpdesk_conversations.view
test: test/endpoint/admin/helpdesk/conversation-attachment-link.test.ts
dependsOn:
  - GET /admin/helpdesk/conversations/{id}/messages
settings:
  - media_private_link_ttl_seconds
i18n: n/a
notes: "A short-lived signed link to one file of a visible conversation, a note's included; unscanned, infected, another conversation's and missing files are one 404 media.media_not_found."
---

# GET /admin/helpdesk/conversations/{id}/attachments/{attachmentId}/link — scenarios

- **Auth:** admin, `helpdesk_conversations.view`, and the conversation within the caller's scope
- **Test:** `test/endpoint/admin/helpdesk/conversation-attachment-link.test.ts`

A requester can attach a file to a ticket or a chat. Before this route the desk listed neither its name nor a way to it: the operator saw "see the attached receipt" and no receipt. Now every message the desk reads carries its files (`attachments`: `id`, `name`, `size`, `mime`, `state`, the requester's own shape), and this route opens one. It answers the kernel's short-lived signed link, `{ url, expiresAt, expiresInSeconds, variant }`, as the requester's and the widget's link routes do. The `url` opens without a session until it expires (`media_private_link_ttl_seconds`, 120 s by default, held between 30 and 600).

## The door, and why it is asked twice

A helpdesk file is under the `helpdesk_attachment` policy, whose files the kernel opens only through the helpdesk's door (`helpdeskAttachmentDoor`). The operator's media permissions open nothing here. The door is asked when the link is minted and again when it is redeemed, with only the reader string the link carries: `operator:<userId>:<actingOrganizationId>:<conversationId>`. The door rebuilds the operator's scope, as a request of theirs acting in that organisation would (`operatorScopeIn`). It then asks the desk's one door to a conversation (`findVisibleConversation`). So a team left, an assignment taken away or a membership suspended between the mint and the click closes the link (S7). The organisation is the one they acted in, not the conversation's: an overseer of every organisation acting at the root is a member of the root, not of the organisation whose conversation they read.

## What can go wrong that a status code does not describe

- **A note's file.** The requester's door keeps only files on PUBLIC messages. The operator's branch of the same door is decided before that filter, so a note's file opens for the desk (S2) and still never for the requester (`requester-attachments.test.ts`). If the operator branch sat after the filter, a note's file would be a 404 for the desk too. If the requester branches were moved ahead of it, the note would open for the requester.
- **A file of another conversation.** The link names the conversation it was minted on, and the door checks that the file is on a message of that very conversation. Being able to see some conversation that carries the file is not enough. A visible conversation's id with another conversation's file is the 404 a missing file is (S4).
- **The scan.** A file not yet scanned (`PENDING`), found infected, or whose scan failed is the kernel's 404 `media.media_not_found` (S3). That is the requester's refusal, from the same rule (`isServableToAuthorised`). The list still shows a pending file, marked `pending`, so the operator knows one is coming. An infected file is never listed, for the desk as for the requester.

## The two 404s

The conversation is asked first. Outside the caller's scope (another organisation's, another team's, a missing one) it is `helpdesk.conversation_not_found`, as on every desk route (S5, S6). Inside it, every reason a file does not open is one `media.media_not_found`: not on this conversation, not scanned, infected, or not there at all. The field is not an oracle over file ids.

| #   | Given / When                                                              | Then                                                                         | Class      |
| --- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ---------- |
| S1  | a clean file on the requester's public reply                              | 200; `url` under `/media/private/`, `variant: original`; the url opens, 200  | happy      |
| S2  | a clean file on an operator's note                                        | 200; the url opens                                                           | happy      |
| S3  | a `PENDING`, an `INFECTED` and a `FAILED` file on a public reply          | 404 `NOT_FOUND`, key `media.media_not_found`, each                           | notfound   |
| S4  | a file of a sibling conversation; an id that does not exist               | 404, one body, key `media.media_not_found`; the file opens on its own thread | notfound   |
| S5  | another organisation's conversation; its file on one of ours              | 404 `helpdesk.conversation_not_found`; 404 `media.media_not_found`           | ownership  |
| S6  | another team's conversation in the same organisation                      | 404 `helpdesk.conversation_not_found`                                        | ownership  |
| S7  | a link minted, then the operator leaves the team                          | the url opened before; 404 `media.private_link_invalid` after                | ownership  |
| S8  | an operator of the organisation with `helpdesk:configure` only            | 403 `FORBIDDEN`                                                              | forbidden  |
| S9  | no session; a garbage cookie                                              | 401 each                                                                     | unauth     |
| S10 | an `attachmentId` of 65 characters                                        | 400 `REQUEST_VALIDATION` naming `attachmentId`                               | validation |
| S11 | `helpdesk:oversee@all_orgs` at the root reads another organisation's file | 200; one `authz.cross_organization_read` entry, `read: attachment`           | happy      |
| S12 | an operator reads a file of their own organisation's conversation         | 200; no cross-organisation entry                                             | happy      |

The same test file holds the files on the messages the desk reads: `GET …/messages` lists each message's files in order, with a pending one marked and an infected one left out. A note the desk edits (`PATCH …/messages/{mid}`) answers its files, and a new reply answers `attachments: []`. The desk's realtime `message` event carries the files as REST lists them.

**Not applicable.** `round-trip`, `conflict`: a read; the link is not stored. `list`: one file. `locale`: a file name is what the requester called it. `pii`: the answer is a link, and the bytes behind it are the content an operator is there to read. `feature-gate`: the desk's routes follow the module and nothing else (the list's S11). `ratelimit`: the admin surface's general limit. The link's own lifetime bounds reuse.

## The audit

Reading a file of another organisation's conversation (`helpdesk:oversee@all_orgs`, acting at the root) writes one audit entry per minted link, as the thread's read does: `read: attachment`, naming the conversation and its organisation (S11). A read in the acting organisation writes nothing (S12). The redemption itself is not audited. A door's link never is (`mintDoorLink`), and a desk link is minted by the request that was audited.

## A redacted message's files

A redaction takes the message's files with it (D-011 §4.5), so this route answers a redacted message's file with the 404 of a file that does not exist, and a link minted before the redaction is the 404 of a dead link (`media.private_link_invalid`). This closes the gap this document used to record. It is proved with the redaction, in `test/endpoint/admin/helpdesk/conversation-message-redact.test.ts` (S11, and S16 for a file another conversation still holds, which still opens there).
