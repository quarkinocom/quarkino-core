---
id: GET /helpdesk/widgets/{key}
auth: public
feature: helpdesk_chat
test: test/endpoint/helpdesk/widget-chat.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "The widget as its page renders it, and whether a chat is taken now (D5's availability); no token or session read."
---

# GET /helpdesk/widgets/{key} — scenarios

- **Auth:** public (the `X-Helpdesk-Visitor` token)
- **Feature:** `helpdesk_chat`
- **Test:** `test/endpoint/helpdesk/widget-chat.test.ts`; the availability in `test/endpoint/helpdesk/widget-availability.test.ts`

The page's first call. Cacheable (`public, max-age=15`): the answer is the same for every visitor of the page. The CORS answer is the widget's site's exact origin, never with credentials.

`availability` is D5's `teamChatAvailability` for each team the widget offers (or, offering none, the organisation's unrouted queue): offline outside the team's office hours, with nobody available, with everybody at their limit and the queue at `maxQueueLength`, or with the team switched off. D5's `busy` (everybody at their limit, room in the queue) reads `online`: a chat started then is live and queues. Offline carries a visitor's `reason`: `outside_hours` with `opensAt` (the next opening; null when it never opens), else `unavailable`, which covers D5's other reasons alike. Overall it is what a chat started without choosing a team gets, which is where the start sends it: the widget's only team, else the organisation's unrouted queue (which has no office hours of its own). So the page and the start never disagree: a picked team reads its own row, no pick reads the overall state. No operator id, name or count is answered. Kept 5 s per widget in the process, so with the HTTP cache a page may read a stale "online" up to about 20 s past an office-hours boundary; the start (`POST …/conversations`) reads D5's plan afresh. Before #183's reconcile availability was who was present, office hours and the queue limit unread.

| #   | Given / When                                                           | Then                                                                 | Class     |
| --- | ---------------------------------------------------------------------- | -------------------------------------------------------------------- | --------- |
| S1  | a live widget, its site's Origin                                       | 200 widget, organisation, config, teams, availability; ACAO the site | happy     |
| S1a | an operator available with room; at their limit with room in the queue | `online` both                                                        | happy     |
| S1b | the only team outside its office hours, an operator online             | `offline`, `outside_hours`, `opensAt`                                | happy     |
| S1c | the team at its queue limit, an operator online                        | `offline`, `unavailable`                                             | happy     |
| S1e | two teams, both closed, an operator online                             | overall `online` (the unrouted queue), each team `outside_hours`     | happy     |
| S1d | any availability                                                       | no operator id or count in the body                                  | pii       |
| S2  | unknown, switched off, revoked, suspended organisation                 | 404 `helpdesk.widget_not_found`, one body                            | notfound  |
| S3  | an Origin not on the list                                              | 403 `helpdesk.origin_not_allowed`                                    | forbidden |
| S4  | no Origin (a native app)                                               | 200                                                                  | happy     |
| S5  | `helpdesk_chat` off                                                    | 404, as an unknown route                                             | feature   |

**Not applicable:** `unauth` (public, nothing read), `validation` (no body or query), `round-trip`, `conflict`, `list`, `locale` (the config carries every locale's texts).
