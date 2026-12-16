---
id: POST /me/notifications/read
auth: user
feature: "—"
test: test/endpoint/dashboard/me-dashboard.test.ts
dependsOn:
  - GET /me/notifications
settings: []
i18n: n/a
notes: "🔴 Idempotence is that the second call moves no TIMESTAMP — not that it does not error."
---

# POST /me/notifications/read — scenarios

- **Auth:** user
- **Depends on:** `GET /me/notifications`
- **Test:** `test/endpoint/dashboard/me-dashboard.test.ts`

## 🔴 There is no serialisation net on this whole surface

Every one of the seven responses in `me-dashboard.routes.ts` declares
`{ type: "object", additionalProperties: true }`. Fastify strips **nothing** on any of them, so the
explicit maps in `me-dashboard.service.ts` are the only thing shaping these payloads. That is why
every scoping assertion in this bundle is written over the **whole serialised body** against values
only the other account has, rather than key by key: a leak here arrives intact and under whatever
name it was given.

## 🔴 AC 1, first half: idempotent means the timestamp does not move

"Re-posting the same ids changes nothing further" is easy to satisfy accidentally and easy to test
badly. The mark is `updateMany({ where: { userId, readAt: null, id: { in: ids } } })` — a row that
is already read is **not matched**, so `readAt` records when somebody first read the notice rather
than when they last refreshed the page.

A test asserting only that the second call returns 200 would pass for an unconditional update. S2
captures the timestamp after the first call and compares it after the second.

## 🔴 AC 1, second half: a foreign id is ignored, not refused

`userId` is in the same `where`, so another account's id simply matches nothing. That is the right
answer rather than a 404: a refusal naming the id would confirm the id exists, and this endpoint
takes a list, so it would confirm one id out of many.

S3 sends a stranger's id **beside the caller's own** and asserts the caller's was marked, the
stranger's was not, and the whole call was a 200.

## No ids means all, and an empty list means all too

The repository narrows only when the array is non-empty, so `{ ids: [] }` falls through to
"everything". The opposite reading — an empty list marks nothing — is equally plausible, which is
why it has a scenario: a client that sends the user's current filter would otherwise discover the
answer in production.

| #   | Given / When                                      | Then                                                             | Class      |
| --- | ------------------------------------------------- | ---------------------------------------------------------------- | ---------- |
| S1  | one of two ids                                    | 200 `{ unreadCount: 1 }`; the other row is untouched             | round-trip |
| S2  | 🔴 the same id again (AC 1)                       | 200, and `readAt` is **the same instant** as before              | round-trip |
| S3  | 🔴 a stranger's id beside the caller's own (AC 1) | 200; the caller's is marked, the stranger's is still unread      | ownership  |
| S4  | a **different** input: no ids at all              | the whole feed is marked                                         | round-trip |
| S5  | `ids: []`                                         | the same as no ids — asserted, because the opposite is plausible | round-trip |
| S6  | an unknown property in the body                   | 400 — the body is closed                                         | validation |
| S7  | no credentials, whatever the body                 | 401 and **no** `details.fields`                                  | unauth     |

**Not applicable:** `forbidden`, `notfound` (a foreign or unknown id is ignored — see above),
`conflict`, `feature-gate`, `locale`, `list`, `pii` (the answer is one integer), `ratelimit`
(app default).
