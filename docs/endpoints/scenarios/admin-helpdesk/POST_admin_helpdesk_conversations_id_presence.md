---
id: POST /admin/helpdesk/conversations/{id}/presence
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/conversation-presence.test.ts
dependsOn:
  - GET /admin/helpdesk/conversations/{id}
settings: []
i18n: n/a
notes: "viewing | typing | left, held in Redis for 30 s and never in the database; one per 2 s per operator and conversation; left never refused."
---

# POST /admin/helpdesk/conversations/{id}/presence — scenarios

- **Auth:** admin; the handler asks `helpdesk_conversations.view` (`x-authorization: target`), and the conversation must be within the caller's scope
- **Test:** `test/endpoint/admin/helpdesk/conversation-presence.test.ts`

Who is looking at a conversation (#182 C5a, D-011 §5.5): `{ state: viewing | typing | left }` → 204. Held in the Redis hash `hd:attending:<conversationId>` (operator → state), never in the database, for collision and for push suppression. After it, the whole set of who has the conversation open is said live and kept nowhere (#183 D7, `publishViewers` in `realtime/live.ts`): to the desk as `helpdesk.deskLive` `viewers { viewing: [userId], typing: [userId] }`, and to the requester as `helpdesk.threadLive` `viewers { agents: [{ name }] }`, display names only, with no id and no state (a presence `typing` does not say reply or note). Best effort: with the realtime layer off it is a counted no-op and the answer is still 204. Nothing is said when a field lapses; the next post by anyone says the set without it (`test/integration/helpdesk-live.test.ts`).

## Thirty seconds per field, on Redis 7

The design gives each operator's field a 30-second life. Redis gives a hash field its own expiry only from 7.4 (`HEXPIRE`), and the instance promises Redis 7. So the time is written into the value (`<state>:<ms>`), a read leaves out a field older than 30 s, and the key expires 30 s after the last write. `attendingOf(conversationId, now)` takes the clock, which is how S2 proves the expiry without waiting.

## The limit, and what it never refuses

One `viewing` or `typing` per 2 s per operator and conversation (429 `helpdesk.rate_limited`, `Retry-After`). Keyed per conversation rather than per operator, because leaving one conversation and opening the next is one gesture. `left` is never counted nor refused: a refused departure would show the operator as looking for another 30 s.

With Redis away, nothing is held and the request still answers 204: who is looking is a hint, and nothing correct depends on it.

| #   | Given / When                                          | Then                                                                                   | Class      |
| --- | ----------------------------------------------------- | -------------------------------------------------------------------------------------- | ---------- |
| S1  | viewing; a colleague typing; then left                | 204 each; both held; then only the colleague                                           | round-trip |
| S2  | viewing, read at 29 s and at 31 s                     | held, then gone; no database row                                                       | round-trip |
| S3  | viewing, then typing at once; then left               | 429 `RATE_LIMITED` with `Retry-After`; left 204                                        | ratelimit  |
| S4  | `state: away`                                         | 400 `REQUEST_VALIDATION` on `state`                                                    | validation |
| S5  | another team's, another organisation's, a missing one | 404 `NOT_FOUND`; nothing held                                                          | notfound   |
| S6  | `@own`: a queued and an assigned conversation         | 404; 204                                                                               | ownership  |
| S7  | no session                                            | 401 `UNAUTHORIZED`                                                                     | unauth     |
| S8  | `helpdesk:reports` only                               | 403 `FORBIDDEN`                                                                        | forbidden  |
| S9  | viewing; a colleague typing                           | the desk told `{ viewing, typing }` by id; the requester `{ agents: [{ name }] }` only | round-trip |

**Not applicable.** `conflict`: a state replaces the last. `pii`, `locale`: no body answered. `list`: none. `feature-gate`: held by the list's S11.
