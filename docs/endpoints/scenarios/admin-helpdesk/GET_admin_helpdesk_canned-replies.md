---
id: GET /admin/helpdesk/canned-replies
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/canned-replies-list.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "The canned replies the operator may use in their acting organisation: their own, the organisation's, their teams'."
---

# GET /admin/helpdesk/canned-replies — scenarios

- **Auth:** admin; any helpdesk grant (`helpdesk:work`, `helpdesk:oversee` or `helpdesk:configure`), decided in the handler; only the acting organisation's rows
- **Test:** `test/endpoint/admin/helpdesk/canned-replies-list.test.ts`

The organisation's canned replies (#182 C11, roadmap P2.13) → `{ cannedReplies, total, page, pageSize }`, each `{ id, shared, departmentId, shortcut, title, body, editable, createdAt, updatedAt }`. `body` is the reply per language (`{ "en": "…", "fa": "…" }`), with its `{{placeholders}}` as written: they are filled only when a reply is sent from one (`POST …/messages` with `cannedReplyId`). Sort `shortcut` (default), `title`, `updatedAt`; `q` over the shortcut and title; `kind=personal|shared`; `departmentId`.

## What can go wrong that a status code does not describe

- **Who sees which.** A personal reply is its owner's alone, a configurer's included: nobody reads another operator's drafts. A shared reply with no team is everybody's in the organisation; one on a team is that team's members' (with `helpdesk:work`), and every one of them for a configurer or overseer, who keep them.
- **`editable`** says whether this caller may change it: their own, or a shared one with `helpdesk:configure`. The panel needs no rule of its own.
- **Filters narrow and never widen.** `departmentId` of a team the caller is not in finds nothing; another organisation's id is the same empty answer.

| #   | Given / When                                                          | Then                                                       | Class      |
| --- | --------------------------------------------------------------------- | ---------------------------------------------------------- | ---------- |
| S1  | an agent; their own, the organisation's, their team's, another team's | the first three; `editable` only their own                 | happy      |
| S2  | a configurer                                                          | every shared one and their own; `editable` the shared ones | happy      |
| S3  | `q`, `kind`, `departmentId`                                           | each narrows; never widens past what the caller sees       | list       |
| S4  | another organisation's replies, whatever the filter                   | never listed                                               | ownership  |
| S5  | an unknown `kind`, a sort that is not an alias, an unknown field      | 400 `REQUEST_VALIDATION`                                   | validation |
| S6  | no session                                                            | 401 `UNAUTHORIZED`                                         | unauth     |
| S7  | an operator with no helpdesk grant                                    | 403 `FORBIDDEN`                                            | forbidden  |

**Not applicable.** `notfound`: no id. `round-trip`, `conflict`: a read. `pii`: a reply holds no person (its owner is not answered). `locale`: every language of the body is answered; the panel picks. `feature-gate`: the module's. `ratelimit`: the admin default.
