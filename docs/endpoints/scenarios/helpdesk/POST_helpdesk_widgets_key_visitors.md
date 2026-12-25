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

| #   | Given / When                                                                                                                                                                        | Then                                                                                                     | Class      |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | no token                                                                                                                                                                            | 201 `{visitorId, token}`                                                                                 | happy      |
| S2  | the header's live token                                                                                                                                                             | 200 `{visitorId}`, no token                                                                              | happy      |
| S3  | a token that opens nothing (unknown, revoked, another widget's, idle 90 days)                                                                                                       | 401 `helpdesk.visitor_token_invalid`, one body                                                           | unauth     |
| S4  | `token` in the body                                                                                                                                                                 | 400                                                                                                      | validation |
| S5  | an eleventh start in a minute from one address (an IPv6 /64)                                                                                                                        | 429 `helpdesk.visitor_start_limited`                                                                     | ratelimit  |
| S6  | signed in on an instance page                                                                                                                                                       | 200; the visitor stays unlinked                                                                          | ownership  |
| S7  | 🔒 a `jwt` widget, the site's honest signed token in the header                                                                                                                     | 200 `{visitorId}`, no token; the site user's one visitor, its `name` and `email` kept, no account linked | happy      |
| S8  | 🔒 the same site user from a second browser                                                                                                                                         | 200, the same `visitorId`; one history                                                                   | round-trip |
| S9  | 🔒 a signed token refused: `alg` none, HS512, RS256; no or expired `exp`; `exp` over 10 min ahead; wrong or listed `aud`; no `sub`; tampered; the previous secret; another widget's | 401 `helpdesk.visitor_token_invalid`, the unknown token's body word for word                             | unauth     |
| S10 | 🔒 a banned visitor resumes; a banned site user arrives                                                                                                                             | 401, the unknown token's body word for word                                                              | forbidden  |
| S11 | 🔒 no token, from a banned address or /64                                                                                                                                           | 429 `helpdesk.visitor_start_limited`, the busy address's body word for word                              | forbidden  |
| S12 | the 601st new visitor of the widget in a minute, from any address; a resume                                                                                                         | 429 for the new one; 200 for the resume                                                                  | ratelimit  |

S7 to S9 are proved in `test/endpoint/helpdesk/widget-jwt.test.ts`, S10 to S12 in `test/endpoint/helpdesk/widget-bans.test.ts` (#183 D9). A ban is never told: S10 and S11 are refusals an unbanned visitor also gets.

**Not applicable:** `forbidden` beyond the origin check, `round-trip`, `conflict`, `list`, `locale`.
