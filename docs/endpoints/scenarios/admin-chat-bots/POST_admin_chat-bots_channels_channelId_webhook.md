---
id: POST /admin/chat-bots/channels/{channelId}/webhook
auth: admin
feature: chat_bots
test: test/endpoint/admin/chat-bots.test.ts
dependsOn:
  - POST /admin/notifications/channels/
settings: []
i18n: n/a
notes: "The request chooses neither the address nor the secret. The channel is written first and the messenger told second; a refusal puts the channel back, and a lost answer leaves both secrets accepted (#341)."
perf:
  notBenchable: "every request calls the messenger and rotates the bot's secret"
---

# POST /admin/chat-bots/channels/{channelId}/webhook — scenarios

- **Tier:** 4 · **Auth:** admin (`notifications.edit`) · **Feature:** `chat_bots`
- **Test:** `test/endpoint/admin/chat-bots.test.ts`

The command's function behind a permission. Whoever could choose the secret could post updates as
anybody, so it is made here and never answered.

| #   | Given / When                                      | Then                                                                                              | Class              |
| --- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------ |
| S5  | a bot's channel, twice                            | 200 with the address; the messenger told two different secrets; neither is in a body or the audit | happy + round-trip |
| S6  | a channel that is no bot's; a channel nobody has  | 404                                                                                               | notfound           |
| S7  | 🔴 the messenger refuses (F-547)                  | 502 `chat_bots.webhook.refused`; the secret is stored first, and the old one is restored          | conflict           |
| S8  | an admin without `notifications.edit`; no session | 403, 401; the messenger is not called                                                             | unauth             |
| S9  | 🔴 the messenger's answer is lost, twice (#341)   | 502 `chat_bots.webhook.unanswered`; both secrets prove a delivery until a run is answered         | conflict           |

**Not applicable:** `validation` (a path parameter), `list`, `locale`, `ratelimit`, `pii`.
