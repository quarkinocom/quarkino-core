# Inbox

The bell on the site: messages of the instance to a signed-in person, kept in their account. It is a channel like any other, so what appears here was an event with a route, a text and a delivery.

## Who, and what must be true first

- **Signed-in person**, customer or operator. No permission, no feature. Nobody reads another's.
- An active inbox channel (a new install has one; an upgraded instance has it switched off, #210), and the event's inbox route on. Guests have no inbox.
- For the live bell: a [real-time](../04-instance/realtime.md) connection to `kernel.inbox:<their id>`.

**What arrives from a purchase.** The order notices (`order.confirmation`, `order.shipped`,
`order.handed_to_courier`, `order.out_for_delivery`, `order.delivered`, `order.cancelled`,
`order.state_changed`, `order.edited`, `order.withdrawal`), the hold about to lapse
(`reservation.expiring`) and the restock (`inventory.back_in_stock`) each have an inbox route, seeded
on, and a text route, seeded **off**: a text is metered, and an instance that upgrades does not start
paying for one per order until an operator switches the route on. `order.placed` and `order.refunded`
(#69) are seeded with **every** route off, and a return's notices (`claim.raised`, `claim.received`,
`claim.finalised`, `claim.rejected`) and `timeline.node_confirmed` have a text route, seeded off, and
no inbox route. For an order by an account, the email goes to the address the order holds, the text to
the order's phone, or to the account's own where the order was placed with an email alone (#68), and
the inbox row to the account, one each; a guest order is its email, its phone or both, with no
skipped row for what it does not have. The
row's `data` holds `orderNumber` (and `trackingCode`, `stateKey`, `reference`, `shopUrl` where the
notice has one). `inventory.back_in_stock` holds `shopUrl`, the shop's address, and the product's `productId` and
`path` (from the site's root), as `GET /me/waitlist` gives them; the two are absent for a product that not
every visitor may open, which is named in the title and body alone. The text kill switch (`sms_notifications`) stops the text and nothing else. On a
gateway that sends approved patterns, these texts are a pattern or nothing (`smsForm: pattern`,
seeded): with none bound the delivery fails, saying why ([approved patterns](approved-patterns.md)).
The text and inbox copy ship in English and Persian.

Two lists read the same rows. `/me/inbox` is the general one (filters, plain read). `/me/notifications` is the older feed of the customer's home: unread count in the same answer, `read` as a yes or no, at most 100 a page.

## The map

```mermaid
sequenceDiagram
  participant W as "Delivery worker"
  participant DB as "Inbox rows"
  participant L as "Live topic"
  participant P as "Phone"
  participant T as "Laptop"
  W->>DB: "row written"
  W->>L: "notification"
  L-->>P: "badge 1"
  L-->>T: "badge 1"
  P->>DB: "mark read"
  DB->>L: "read"
  L-->>T: "badge 0"
```

## Journeys

### J1. A customer sees the bell, opens it, reads one

1. Each page: `GET /me/inbox/unread-count` → `{unread}`, one integer from an index; or once, and then the live topic.
2. They open it: `GET /me/inbox?unread=true` → newest first, pages, `kind` (the event), title, body, `data` (ids and flags), `readAt`.
3. They press one: `POST /me/inbox/{id}/read` → 204, and the screen follows the ids in `data` to the order.
4. The badge of the other device falls by the live `read`.

**Result.** Read here is read everywhere.

**If, and else.**

| What is different                           | Answer                                                                        | What the person sees   | What next                                                          |
| ------------------------------------------- | ----------------------------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------ |
| Nothing yet                                 | 200, empty, `total` 0                                                         | "You have no messages" | —                                                                  |
| Not signed in, or the session ended         | 401                                                                           | The bell disappears    | Sign in                                                            |
| Another's id, or purged                     | 404 `notification.inbox_item_not_found`: the same, so ids cannot be tried out | —                      | Reload                                                             |
| Read already                                | 204                                                                           | —                      | —                                                                  |
| `group=Order.` or other shapes              | 400                                                                           | —                      | `group` is the **first part of the event's key** (`order`, `case`) |
| A new one arrives between page 1 and page 2 | The last of page 1 appears again on page 2                                    | A double               | Screens drop by id                                                 |
| No live connection                          | The list is the truth                                                         | A late badge           | Poll the count                                                     |
| Away longer than a day                      | The topic keeps a day or 200 events                                           | —                      | Read the list on return                                            |
| Language changed since                      | The row keeps the words of its sending                                        | Mixed languages        | —                                                                  |
| The order it speaks of is gone              | `data` still holds its id                                                     | 404 on the next page   | Say so, do not break                                               |
| A digest was asked for                      | One row for several                                                           | "3 updates"            | —                                                                  |
| They opened a mail about the same thing     | The inbox stays unread: channels do not know each other                       | —                      | —                                                                  |

**What else changes.** The row's `readAt`; a live event. **Order and time.** The row first, the live copy after, best effort. Rows go after 180 days (setting `notifications_inbox_retention_days`, at least 14), read or not. **Can it be taken back.** No "mark unread", no delete.

### J2. They clear everything

1. `POST /me/inbox/read-all` → 200 `{updated}`.

**Result.** Badge 0. **If, and else.** Nothing unread: `updated` 0. One that arrives in the same second may be read unseen: the call has no "up to this one". Second click: 0. **What else changes.** The live `read` with `all`. **Order and time.** — **Can it be taken back.** No.

### J3. The customer's home shows the latest

1. `GET /me/notifications?page=1&pageSize=5` → `{unreadCount, total, page, pageSize, notifications}`; [my home](../02-people/my-home.md) carries the same five inside its one call.
2. Scrolled past, they are read: `POST /me/notifications/read` `{ids}` → `{unreadCount}`.

**Result.** The same rows as J1.

**If, and else.** `ids` left out marks **all** read; `ids: []` marks nothing and answers the same `unreadCount` (F-553). Foreign or unknown ids are ignored, 200. `pageSize` over 100: 400; 51 to 100: cut to 50, and the answer says 50. Network lost: repeat, it is idempotent.

**What else changes.** The live `read`. **Order and time.** — **Can it be taken back.** No.

## Seen as a product

1. Choose one list. Two with other names for the same fields (`readAt`, `read`) make each client pick by chance; the old live route beside them is deprecated already.
2. **Fixed (F-553):** `POST /me/notifications/read` with `ids: []` marks nothing; only an omitted `ids` means all (`markNotificationsRead`, `src/repositories/notifications/user-notification.repository.ts`).
3. Rows need a target. `data` is whatever ids the event had, and each client guesses the page; a `link` per event would end it.
4. "Read all" should take a time, so that what nobody saw stays unread.
5. `group` here is a key prefix and `group` in [preferences](preferences-and-opt-out.md) is a group key: `order` against `order_lifecycle`. A person who muted one sees the other word.
6. Wanted: delete one; keep one longer.

## Operations told here

| Operation                     | Journey | Scenario                                                                   |
| ----------------------------- | ------- | -------------------------------------------------------------------------- |
| `GET /me/inbox`               | J1      | [scenario](../../endpoints/scenarios/profile/GET_me_inbox.md)              |
| `GET /me/inbox/unread-count`  | J1      | [scenario](../../endpoints/scenarios/profile/GET_me_inbox_unread_count.md) |
| `POST /me/inbox/{id}/read`    | J1      | [scenario](../../endpoints/scenarios/profile/POST_me_inbox_id_read.md)     |
| `POST /me/inbox/read-all`     | J2      | [scenario](../../endpoints/scenarios/profile/POST_me_inbox_read_all.md)    |
| `GET /me/notifications`       | J3      | [scenario](../../endpoints/scenarios/cases/GET_me_notifications.md)        |
| `POST /me/notifications/read` | J3      | [scenario](../../endpoints/scenarios/cases/POST_me_notifications_read.md)  |
