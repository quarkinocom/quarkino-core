---
id: GET /me/notifications
auth: user
feature: "—"
test: test/endpoint/dashboard/me-dashboard.test.ts
dependsOn:
  - POST /auth/otp/verify
settings: []
i18n: n/a
notes: "`readAt` is a timestamp on the row and a boolean on the wire — the timestamp stays behind."
---

# GET /me/notifications — scenarios

- **Auth:** user
- **Depends on:** `POST /auth/otp/verify`
- **Test:** `test/endpoint/dashboard/me-dashboard.test.ts`

## 🔴 There is no serialisation net on this whole surface

Every one of the seven responses in `me-dashboard.routes.ts` declares
`{ type: "object", additionalProperties: true }`. Fastify strips **nothing** on any of them, so the
explicit maps in `me-dashboard.service.ts` are the only thing shaping these payloads. That is why
every scoping assertion in this bundle is written over the **whole serialised body** against values
only the other account has, rather than key by key: a leak here arrives intact and under whatever
name it was given.

## The count is not the length of the list

`unreadCount` is a separate query over the whole feed, and the rows are one page of it. A client
renders a badge from the first and a list from the second, so a "simplification" that counted the
returned rows would show a member with two hundred unread notices a badge saying twenty.

## `read` is derived

The row holds `readAt`; the wire carries `read: boolean`. The timestamp is when somebody first
opened their inbox, which is not a thing a notification list needs to publish, and the boolean is
what a client actually renders. S4 asserts both halves — the flag is true and the timestamp is
absent.

| #   | Given / When                                | Then                                                            | Class     |
| --- | ------------------------------------------- | --------------------------------------------------------------- | --------- |
| S1  | two notifications, one older                | 200; `unreadCount: 2`; newest first; the exact row key set      | happy     |
| S2  | a **different** input: an empty feed        | 200 `{ unreadCount: 0, notifications: [] }`                     | list      |
| S3  | 🔴 another account has notifications        | none of them, and their title and id appear nowhere in the body | ownership |
| S4  | one already read                            | `read: true`, no `readAt` on the wire, `unreadCount: 0`         | happy     |
| S5  | no credentials, then a garbage bearer token | 401 both                                                        | unauth    |
| S6  | any read                                    | `cache-control: private, no-store`                              | happy     |

**Not applicable:** `validation` (the page and size are clamped in the service rather than refused —
a bad page is a first page, which is the right answer for a feed), `forbidden`, `notfound`,
`round-trip` (read-only), `conflict`, `feature-gate`, `locale` (the rows are written in the
recipient's language by `notify()`), `ratelimit` (app default).
