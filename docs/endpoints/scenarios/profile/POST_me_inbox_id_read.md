---
id: POST /me/inbox/{id}/read
auth: user
feature: "—"
test: test/endpoint/account/inbox.test.ts
dependsOn:
  - GET /me/inbox
settings: []
i18n: n/a
notes: "🔴 Somebody else's row is 404, not 403 — a 403 would confirm the id exists."
---

# POST /me/inbox/{id}/read — scenarios

- **Tier:** 2 · **Auth:** user
- **Depends on:** `GET /me/inbox` — where a client gets the id
- **Test:** `test/endpoint/account/inbox.test.ts`

## 🔴 404, not 403, and it is not a mistake (issue AC 4)

`markOneRead` looks the row up **scoped to the caller** and throws `NotFoundError` when it finds
nothing. So a notification that belongs to somebody else answers **404**, identically to an id that
never existed.

A 403 would be the natural choice and it is the wrong one: it says _this id is real, and it is not
yours_, which turns the endpoint into an oracle. Walk the id space with a 403/404 split and you have
enumerated the size and shape of other people's inboxes without ever reading one.

The scenario is a pair — a foreign id and an invented one — asserting they are the **same** answer.
Testing either alone proves nothing about the distinction.

## Idempotent, and the second call is not a no-op by accident

`markOneNotificationRead` is scoped and unconditional, so calling it twice leaves the same `readAt`
state and answers 204 both times. A client double-tapping a notification is not an error, and the
endpoint returning 204 for both is what makes the bell icon safe to make optimistic.

| #   | Given / When                                            | Then                                                              | Class              |
| --- | ------------------------------------------------------- | ----------------------------------------------------------------- | ------------------ |
| S1  | an unread notification of the caller's                  | 204; the row's `readAt` is set, asserted from the database        | happy + round-trip |
| S2  | the same call again                                     | 204 again, and the unread count is unchanged — idempotent         | conflict           |
| S3  | 🔴 a notification belonging to user B, called by user A | 404 — and B's row is **still unread** afterwards                  | ownership          |
| S4  | 🔴 an id that never existed                             | the same 404, byte for byte, as S3 — the refusal is not an oracle | notfound           |
| S5  | no cookie, then a garbage token                         | 401 both times, and the row stays unread                          | unauth             |

**Not applicable:** `validation` (no body; the id is a bounded path param), `forbidden` (no
capability — see the 404 rule above, which is the deliberate substitution), `list`, `locale`,
`feature-gate`, `pii`, `ratelimit` (app default).
