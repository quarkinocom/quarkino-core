---
id: POST /admin/helpdesk/conversations/{id}/typing
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/conversation-typing.test.ts
dependsOn:
  - GET /admin/helpdesk/conversations/{id}
settings: []
i18n: n/a
notes: "{ active, target: reply | note } said live on deskLive (and threadLive for a reply), kept nowhere; one active per 2 s per operator and conversation; active: false never refused."
perf:
  notBenchable: "rate-limited to one per 2 s per caller and conversation — a load test measures the limiter"
---

# POST /admin/helpdesk/conversations/{id}/typing — scenarios

- **Auth:** admin; the handler asks `helpdesk_conversations.view` (`x-authorization: target`), and the conversation must be within the caller's scope (`findVisibleConversation`)
- **Test:** `test/endpoint/admin/helpdesk/conversation-typing.test.ts`; the socket side in `test/integration/helpdesk-live.test.ts`

An operator's typing (#183 D7, D-011 K4, architecture §5.4): `{ active, target }` → 204. Said on the realtime layer's live kinds and **kept nowhere**: no row, no topic log, no Redis key, so a reconnect with a cursor replays none of it. The handler resolves the conversation through the desk's one door, then calls `publishTyping` (`src/services/helpdesk/realtime/live.ts`), which reads no conversation row itself.

## Who is told what

- **The desk** (`helpdesk.deskLive:<id>`, the audience of `helpdesk.desk`): `typing { side: "agent", userId, active, target }`. The collision warning needs the id and whether it is the reply or a note.
- **The requester** (`helpdesk.threadLive:<id>`, the audience of `helpdesk.thread`): only for `target: "reply"`, `typing { side: "agent", active, name }`, by the display name the thread's messages carry (the agent profile's in this organisation, else the first name). 🔒 A note's typing is never said there; the kind's schema has no field that could carry a target or an id, and a structural test fails on one.

`target` is required: a client that forgot it and was defaulted to `reply` would tell the requester someone is writing while a colleague writes a note.

## Best effort, and the one refusal

Published without `strict`, as agreed with the realtime layer: with `realtime` (or, for the requester's side, `helpdesk_tickets`) off it is the kernel's counted no-op (`realtimeLosses().featureOff`), the answer is still 204, and nothing is said; a store that cannot be reached is counted the same way. An event the layer refuses as invalid is logged as a bug and the request still succeeds.

The only refusal of its own is the limit: one `active: true` per 2 s per operator and conversation (429 `helpdesk.typing_too_frequent`, `Retry-After`), architecture §5.6. `active: false` is never counted nor refused: a refused stop would leave the other side shown a typist until their client lapses it. The key is its own, not presence's, so an operator posts presence and typing in the same tick.

| #   | Given / When                                                  | Then                                                                               | Class        |
| --- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------ |
| S1  | `active: true, target: reply`; then `active: false`           | 204 each; the desk told by id, the requester by name, the stop too; no row written | happy        |
| S2  | `active: true, target: note`                                  | 204; the desk told with `target: note`; the requester's channel holds nothing      | round-trip   |
| S3  | `active: true`, again at once; then `active: false`           | 429 `RATE_LIMITED` with `Retry-After`; `active: false` 204                         | ratelimit    |
| S4  | no `target`; `target: draft`; no `active`; an extra `preview` | 400 `REQUEST_VALIDATION` on `target`, `target`, `active`; 400                      | validation   |
| S5  | another team's, another organisation's, a missing one         | 404 `helpdesk.conversation_not_found`; nothing said on their channels              | notfound     |
| S6  | `@own`: a queued and an assigned conversation                 | 404; 204                                                                           | ownership    |
| S7  | no session                                                    | 401 `UNAUTHORIZED`                                                                 | unauth       |
| S8  | `helpdesk:reports` only                                       | 403 `FORBIDDEN`                                                                    | forbidden    |
| S9  | the realtime layer off                                        | 204; nothing said on either channel; the two no-ops counted                        | feature-gate |

**Not applicable.** `conflict`: a typing replaces the last. `pii`, `locale`: no body answered. `list`: none.
