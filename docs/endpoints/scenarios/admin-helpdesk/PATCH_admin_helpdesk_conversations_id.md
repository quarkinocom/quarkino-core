---
id: PATCH /admin/helpdesk/conversations/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/conversation-patch.test.ts
dependsOn:
  - GET /admin/helpdesk/conversations/{id}
settings: []
i18n: n/a
notes: "Replace its tags; If-Match on the conversation's version."
---

# PATCH /admin/helpdesk/conversations/{id} — scenarios

- **Auth:** admin; `helpdesk_conversations.edit` (`helpdesk:work`), within the caller's scope
- **Test:** `test/endpoint/admin/helpdesk/conversation-patch.test.ts`

`{ tags }` with `If-Match: "<version>"` → the conversation as read (#182 C5b). Tags are trimmed, lower-cased and de-duplicated; at most 20, of 50 characters each.

## Why `version` and not `updatedAt`

A conversation's `updatedAt` moves with every message, so an operator would be refused a tag edit each time the requester wrote. `version` (migration `20270112100900_helpdesk__desk_writes`) rises only with what an operator edits: the owner, the team, the tags and the spam mark.

| #   | Given / When                                                          | Then                                                       | Class      |
| --- | --------------------------------------------------------------------- | ---------------------------------------------------------- | ---------- |
| S1  | tags with case, spaces and a repeat                                   | 200; normalised; version 1; read back; audited from and to | round-trip |
| S2  | a stale version                                                       | 409 `helpdesk.conflict`; nothing written                   | conflict   |
| S3  | a message arrived after the read                                      | 200: the version did not move                              | happy      |
| S4  | no If-Match; a malformed one; 21 tags; an empty tag                   | 400 `REQUEST_VALIDATION`                                   | validation |
| S5  | another team's, another organisation's                                | 404                                                        | notfound   |
| S6  | oversee alone; `oversee@all_orgs` with work on another organisation's | 403; 403 `cross_organization_write`                        | forbidden  |
| S7  | no session                                                            | 401 `UNAUTHORIZED`                                         | unauth     |

**Not applicable.** `pii`, `locale`, `list`, `ratelimit`: none. Custom fields and a category are phase 4: no columns yet.
