---
id: PATCH /admin/helpdesk/canned-replies/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/canned-reply-patch.test.ts
dependsOn:
  - GET /admin/helpdesk/canned-replies
settings: []
i18n: n/a
notes: "Change a canned reply the caller may edit: their own, or a shared one with helpdesk:configure."
---

# PATCH /admin/helpdesk/canned-replies/{id} — scenarios

- **Auth:** admin; the reply must be one the caller sees (else 404) and may edit (else 403): their own, or a shared one with `helpdesk_settings.edit` (`helpdesk:configure`)
- **Test:** `test/endpoint/admin/helpdesk/canned-reply-patch.test.ts`

Any of `{ shortcut, title, body, departmentId }` → 200 `{ cannedReply }` (#182 C11). `body` replaces the reply's languages whole. `departmentId: null` makes a team's reply the organisation's. A reply stays personal or shared: which it is was decided when it was made.

| #   | Given / When                                                 | Then                                                   | Class      |
| --- | ------------------------------------------------------------ | ------------------------------------------------------ | ---------- |
| S1  | an agent renames their own                                   | 200; stored; not audited                               | round-trip |
| S2  | a configurer moves a shared reply onto a team and back       | 200; audited each time with what changed               | happy      |
| S3  | a shortcut the caller already uses                           | 409 `helpdesk.canned_shortcut_taken`                   | conflict   |
| S4  | another operator's own; another organisation's; a missing id | 404 `helpdesk.canned_reply_not_found`; nothing changed | notfound   |
| S5  | an agent and the organisation's reply (seen, not theirs)     | 403 `FORBIDDEN`                                        | forbidden  |
| S6  | a personal reply put on a team                               | 422 `helpdesk.canned_team_needs_shared`                | validation |
| S7  | an empty patch; a field it does not take                     | 400 `REQUEST_VALIDATION`                               | validation |
| S8  | no session                                                   | 401 `UNAUTHORIZED`                                     | unauth     |

**Not applicable.** `pii`: nothing of a person. `locale`: stored as written. `list`: none. `ownership`: held by S4 (another operator's own is 404, as missing). `feature-gate`: the module's. `ratelimit`: the admin default.
