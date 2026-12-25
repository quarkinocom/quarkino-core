---
id: POST /helpdesk/widgets/{key}/visitors
auth: public
feature: helpdesk_chat
test: test/endpoint/helpdesk/widget-security.test.ts
dependsOn:
  - GET /helpdesk/widgets/{key}
settings: []
i18n: n/a
notes: "Starts a visitor (its token answered once) or resumes the header's."
---

# POST /helpdesk/widgets/{key}/visitors — scenarios

- **Auth:** public (the `X-Helpdesk-Visitor` token; a session counts only from the instance's own origins)
- **Feature:** `helpdesk_chat`
- **Test:** `test/endpoint/helpdesk/widget-security.test.ts`

No account is linked here, whatever session the request carries: linking is the visitor's act (rule 4). A token in the body is a 400 (rule 3).

| #   | Given / When                                                                  | Then                                           | Class      |
| --- | ----------------------------------------------------------------------------- | ---------------------------------------------- | ---------- |
| S1  | no token                                                                      | 201 `{visitorId, token}`                       | happy      |
| S2  | the header's live token                                                       | 200 `{visitorId}`, no token                    | happy      |
| S3  | a token that opens nothing (unknown, revoked, another widget's, idle 90 days) | 401 `helpdesk.visitor_token_invalid`, one body | unauth     |
| S4  | `token` in the body                                                           | 400                                            | validation |
| S5  | an eleventh start in a minute from one address (an IPv6 /64)                  | 429 `helpdesk.visitor_start_limited`           | ratelimit  |
| S6  | signed in on an instance page                                                 | 200; the visitor stays unlinked                | ownership  |

**Not applicable:** `forbidden` beyond the origin check, `round-trip`, `conflict`, `list`, `locale`.
