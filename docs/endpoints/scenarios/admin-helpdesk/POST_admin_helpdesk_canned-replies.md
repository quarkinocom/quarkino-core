---
id: POST /admin/helpdesk/canned-replies
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/canned-reply-create.test.ts
dependsOn:
  - GET /admin/helpdesk/canned-replies
settings: []
i18n: n/a
notes: "A personal reply (helpdesk:work) or a shared one, optionally a team's (helpdesk:configure); a taken shortcut is 409."
---

# POST /admin/helpdesk/canned-replies — scenarios

- **Auth:** admin; a personal reply needs `helpdesk_conversations.process` (`helpdesk:work`), a shared one `helpdesk_settings.create` (`helpdesk:configure`), decided in the handler
- **Test:** `test/endpoint/admin/helpdesk/canned-reply-create.test.ts`

`{ shortcut, title, body, shared?, departmentId? }` → 201 `{ cannedReply }` (#182 C11). `shortcut` is `[a-z0-9_-]{1,32}`, what the composer types after `/`; `body` is the reply per language, 1–10 000 characters each, with `{{requester.name}}`, `{{agent.name}}` and `{{conversation.number}}` as its placeholders (an unknown one stays as written). In the acting organisation, always.

## What can go wrong that a status code does not describe

- **One shortcut, one meaning.** A shortcut is unique among the operator's own replies, and among the organisation's shared ones: two operators may each have `/thanks`, the organisation one more. A taken one is 409 `helpdesk.canned_shortcut_taken` (a unique index, so two at once cannot both win).
- **A team's reply is shared.** `departmentId` on a personal reply is 422 `helpdesk.canned_team_needs_shared`; a team of another organisation, or one archived, is 422 `helpdesk.department_inactive`.
- **Audit.** A shared reply is the organisation's, so its creation is audited (`helpdesk.canned_reply.created`); a personal one is the operator's own draft and is not.

| #   | Given / When                                                        | Then                                                         | Class      |
| --- | ------------------------------------------------------------------- | ------------------------------------------------------------ | ---------- |
| S1  | an agent's own reply                                                | 201; read back in their list; not audited                    | round-trip |
| S2  | a configurer's shared reply for a team                              | 201; audited                                                 | happy      |
| S3  | the caller's shortcut twice; a shared one twice; another operator   | 409 `helpdesk.canned_shortcut_taken`; the other may reuse it | conflict   |
| S4  | another organisation's team; a personal reply on a team             | 422; nothing written                                         | validation |
| S5  | a shortcut out of pattern; an empty body; a locale key out of shape | 400 `REQUEST_VALIDATION`                                     | validation |
| S6  | no session                                                          | 401 `UNAUTHORIZED`                                           | unauth     |
| S7  | a shared reply without configure; a personal one without work       | 403 `FORBIDDEN`                                              | forbidden  |
| S8  | a shortcut another organisation uses                                | 201: free here                                               | ownership  |

**Not applicable.** `notfound`: no id. `pii`: nothing of a person. `locale`: stored per language as written. `list`: none. `feature-gate`: the module's. `ratelimit`: the admin default.
