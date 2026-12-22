---
id: POST /admin/chat-bots/updates/{id}/settle
auth: admin
feature: chat_bots
test: test/endpoint/admin/chat-bots.test.ts
dependsOn:
  - GET /admin/chat-bots/updates
settings: []
i18n: n/a
notes: "Close a failed or kept update as looked at (F-545). The claim is the status, in one statement, so two operators acting at once act once."
---

# POST /admin/chat-bots/updates/{id}/settle — scenarios

- **Tier:** 4 · **Auth:** admin (`notifications.edit`) · **Feature:** `chat_bots`
- **Test:** `test/endpoint/admin/chat-bots.test.ts`

Close a failed or kept update as looked at. Only a `FAILED` or `KEPT` update is one: anything else is a 409, so a
handled update is never run twice and a settled one is not settled again.

| #   | Given / When                                           | Then                                                                                                        | Class      |
| --- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | a `KEPT` update                                        | 200; `SETTLED`, `handledAt` set; `chat_bot.update_settled` audited once; the `KEPT` list no longer shows it | round-trip |
| S2  | the same request again, or an update that is `HANDLED` | 409 `chat_bots.update.not_settleable`; nothing is audited twice                                             | conflict   |
| S3  | an id nobody has                                       | 404 `chat_bots.update.not_found`                                                                            | notfound   |
| S4  | an admin without `notifications.edit`; no session      | 403, 401; the row is unchanged                                                                              | unauth     |

**Not applicable:** `validation` (a path parameter), `list`, `ownership` (an instance's bots are the
instance's), `locale`, `ratelimit`, `pii`.
