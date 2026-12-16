---
id: GET /admin/chat-bots/updates
auth: admin
feature: chat_bots
test: test/endpoint/admin/chat-bots.test.ts
dependsOn:
  - POST /webhooks/chat/{channelId}
settings: []
i18n: n/a
notes: "The payload and the chat are not selected, not only not answered. Where no unit of the instance is chat_bots there is no such route."
---

# GET /admin/chat-bots/updates — scenarios

- **Tier:** 4 · **Auth:** admin (`notifications.list`) · **Feature:** `chat_bots`
- **Test:** `test/endpoint/admin/chat-bots.test.ts`

What an operator comes for is `status=KEPT`: a payment notice that named no open transaction, with its
amount and its references, which until now was a line of the worker's log.

| #   | Given / When                                                    | Then                                                           | Class               |
| --- | --------------------------------------------------------------- | -------------------------------------------------------------- | ------------------- |
| S1  | updates of two channels, two statuses and one account           | newest first; each filter keeps its rows and leaves the others | happy + list        |
| S2  | 🔴 an update whose payload and chat hold a person's words       | neither is in the body; a kept payment's detail is             | pii                 |
| S3  | an admin without `notifications.list`; no session; a bad status | 403, 401, 400                                                  | unauth + validation |
| S4  | the feature off                                                 | 404                                                            | feature-gate        |

**Not applicable:** `round-trip`, `conflict` (read only), `ownership` (an instance's bots are the
instance's), `locale`, `ratelimit`.
