---
id: GET /helpdesk/guest/attachments/{id}/link
auth: public
feature: helpdesk_tickets
test: test/endpoint/helpdesk/requester-attachments.test.ts
dependsOn:
  - GET /helpdesk/guest/tickets/current/messages
settings: []
i18n: n/a
notes: "A signed link to a file of the guest's thread; revoking the guest link closes it."
---

# GET /helpdesk/guest/attachments/{id}/link — scenarios

- **Auth:** public
- **Feature:** `helpdesk_tickets`
- **Test:** `test/endpoint/helpdesk/requester-attachments.test.ts`

The helpdesk's door says yes to `guest:<linkId>` only while that link is live and the
file is on a PUBLIC message of its conversation. Revoking the guest link closes the file links it
minted, already handed out ones included.

| #   | Given / When                           | Then                       | Class      |
| --- | -------------------------------------- | -------------------------- | ---------- |
| S1  | a file on the guest's thread           | 200; the url opens         | happy      |
| S2  | after the guest link is revoked        | the url 404; the route 401 | round-trip |
| S3  | another guest's file, and a missing id | 404, equal bodies          | ownership  |
| S4  | no token                               | 401                        | unauth     |

**Not applicable:** `validation`, `forbidden`, `conflict`, `list`, `locale`, `ratelimit` (app default).
