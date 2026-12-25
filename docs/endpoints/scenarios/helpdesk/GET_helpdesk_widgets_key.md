---
id: GET /helpdesk/widgets/{key}
auth: public
feature: helpdesk_chat
test: test/endpoint/helpdesk/widget-chat.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "The widget as its page renders it, and who is online; no token or session read."
---

# GET /helpdesk/widgets/{key} — scenarios

- **Auth:** public (the `X-Helpdesk-Visitor` token)
- **Feature:** `helpdesk_chat`
- **Test:** `test/endpoint/helpdesk/widget-chat.test.ts`

The page's first call. Cacheable (`public, max-age=15`): the answer is the same for every visitor of the page. The CORS answer is the widget's site's exact origin, never with credentials.

| #   | Given / When                                           | Then                                                                 | Class     |
| --- | ------------------------------------------------------ | -------------------------------------------------------------------- | --------- |
| S1  | a live widget, its site's Origin                       | 200 widget, organisation, config, teams, availability; ACAO the site | happy     |
| S2  | unknown, switched off, revoked, suspended organisation | 404 `helpdesk.widget_not_found`, one body                            | notfound  |
| S3  | an Origin not on the list                              | 403 `helpdesk.origin_not_allowed`                                    | forbidden |
| S4  | no Origin (a native app)                               | 200                                                                  | happy     |
| S5  | `helpdesk_chat` off                                    | 404, as an unknown route                                             | feature   |

**Not applicable:** `unauth` (public, nothing read), `validation` (no body or query), `round-trip`, `conflict`, `list`, `locale` (the config carries every locale's texts), `pii` (no visitor data).
