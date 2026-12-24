---
id: GET /me/helpdesk/attachments/{id}/link
auth: user
feature: helpdesk_tickets
test: test/endpoint/helpdesk/requester-attachments.test.ts
dependsOn:
  - POST /me/helpdesk/tickets/{id}/attachments
settings: []
i18n: n/a
notes: "A short-lived signed link, minted through the helpdesk's door; a note's file is a 404."
---

# GET /me/helpdesk/attachments/{id}/link — scenarios

- **Auth:** user
- **Feature:** `helpdesk_tickets`
- **Test:** `test/endpoint/helpdesk/requester-attachments.test.ts`

## Through the helpdesk's door

The link is the media layer's signed private link, minted by `mintDoorLink` only when the
helpdesk's door (`kernel.media.privateFileDoors`, keyed `helpdesk_attachment`) says the reader may
read the file: it is on a PUBLIC message of a conversation whose requester is the caller. The door
is asked again when the link is opened. A file on an operator's note, another requester's, one
uploaded but never sent, and one that does not exist are one 404.

| #   | Given / When                                          | Then                                                                               | Class     |
| --- | ----------------------------------------------------- | ---------------------------------------------------------------------------------- | --------- |
| S1  | my file on my public reply                            | 200 `{url, expiresAt, expiresInSeconds, variant}`; the url opens without a session | happy     |
| S2  | my file, uploaded but not yet sent                    | 404                                                                                | notfound  |
| S3  | another requester's file, a note's file, a missing id | 404, three equal bodies                                                            | ownership |
| S4  | no session                                            | 401                                                                                | unauth    |

**Not applicable:** `validation` (a path id), `forbidden`, `round-trip`/`conflict` (no write), `list`, `locale`, `ratelimit` (app default).
