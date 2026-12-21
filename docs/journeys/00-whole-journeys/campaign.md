# A campaign: a price, a code, a message, and what came of it

"Twenty per cent for three days, and write to the people who want to hear it." Two different things are
called a campaign here: the **price rule** of that name, and the undertaking of people. This walk is the
second; it uses the first.

## Who, and what must be true first

- **Marketer**: `campaigns`, `coupons`, `broadcasts` and, for the list, newsletter permissions. **Owner** or a
  second operator with the fresh step-up to send. **Recipients** who said yes, some of whom will say no.
- A channel that works, at a rate that suits the size ([channels](../14-messaging/channels.md)).
- A page to land on ([entry](entry-from-model-to-found.md)) and a [short link](../07-site/short-links.md).

## The walk in one picture

```mermaid
sequenceDiagram
  participant M as Marketer
  participant A as API
  participant W as Worker
  participant G as Mail gateway
  participant R as Recipient
  participant S as Shop
  M->>A: "POST /admin/campaigns/ (from, to)"
  M->>A: "POST /admin/coupons/"
  M->>A: "POST /admin/links/short-links"
  M->>A: "POST /admin/broadcasts/ (marketing)"
  M->>A: "POST /admin/broadcasts/{id}/preview"
  A->>G: one real message to the marketer
  M->>A: "step-up, POST /admin/broadcasts/{id}/send"
  A->>W: fan-out, pages of 100
  W->>G: behind every ordinary message
  G->>R: the mail
  R->>A: "opens, clicks, or opts out"
  R->>S: "GET /s/{key}, basket, code, pays"
  W-->>M: the broadcast has finished
  M->>A: "GET /admin/broadcasts/{id}"
```

## The walk

1. **Who is there to write to.** A marketing broadcast reaches accounts with consent and a **confirmed**
   newsletter subscription. The list: `GET /admin/newsletter/subscribers`
   ([newsletter](../08-engagement/newsletter.md) J4). People who typed an address and did not confirm are
   not in it; people who left are in an **unfiltered** export.
2. **The price.** `POST /admin/campaigns/` with a kind, a value, what it counts for and the two moments
   ([campaigns](../10-promotions-tax-shipping/campaigns.md) J1). Nothing runs at midnight: every price read
   asks the clock. The end is **not** included; that of a code's window is.
3. **Or a code**: `POST /admin/coupons/` ([coupons](../10-promotions-tax-shipping/coupons.md) J1), many at once
   from [a promotion](../10-promotions-tax-shipping/coupon-rulebooks.md). A code works from the moment it is
   saved, for whoever may. A "free delivery" rule makes the chosen delivery free.
4. **The page and its link.** Publish, pin, banner; the short link counts clicks, and is the only number that
   joins the mail to the shop (`GET /admin/links/short-links/{id}/clicks`).
5. **The message.** `POST /admin/broadcasts/` with `class: marketing`, the audience, words per language
   ([broadcasts](../14-messaging/broadcasts.md) J1, J2). **Preview** sends a real one to the marketer and
   estimates recipients and cost. The wrong radio button (`service`) writes to everybody, consent or not.
6. **Send**: step-up, `Idempotency-Key`, 202. Scheduled: the audience is read anew at that time.
7. **While it runs** (J3): a sign-in code overtakes every page. Cancel needs no step-up; what the gateway took
   is gone.
8. **What came back.** Opens and clicks, if a tracking address is set, for recipients with an account who have
   not opted out ([delivery log](../14-messaging/delivery-log-and-tracking.md) J3). Failures:
   `GET /admin/broadcasts/{id}/deliveries` (J4). Orders: the code's uses, the campaign's key on the order,
   [reports](../15-data-support/reading-reports.md), an [annotation](../15-data-support/report-annotations.md)
   on the day so that next year's reader knows why the line jumped.
9. **Who said no.** `GET /notifications/opt-out/{token}` ends marketing on every channel;
   `GET /newsletter/unsubscribe/{token}` ends the newsletter and the consent
   ([preferences](../14-messaging/preferences-and-opt-out.md) J3, [newsletter](../08-engagement/newsletter.md) J3).
   They are different doors and the first does not close the second.
10. **The end.** The price returns by the clock. The code by its window, or `isActive: false`. The pin by the
    sweep. The banner and the menu line by hand.

## Decision points

| Question                                        | Choose                                                                                                                                           |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Everybody sees the price, or holders of a code? | Campaign, or coupon. Both may count on one piece: `stackable`, priority                                                                          |
| One code or one each?                           | One: measures the message. One each: cannot leak                                                                                                 |
| Delete a leaked code or switch it off?          | Off. Deletion takes **its uses** out of the counts too                                                                                           |
| Reminders besides?                              | [Reminders](../14-messaging/reminders.md): abandoned baskets, dormant buyers; off until switched on, marketing rules apply to the marketing ones |

## Where it breaks off, and how it is picked up

| Where                                     | What is left                                        | How to go on                                                                       |
| ----------------------------------------- | --------------------------------------------------- | ---------------------------------------------------------------------------------- |
| The queue did not answer at send          | `QUEUED`, and nothing moves                         | Cancel, write it anew (**Found** 1 of [broadcasts](../14-messaging/broadcasts.md)) |
| Fan-out gave up                           | `FAILED`; part of the audience has it               | Nobody is told. Read the deliveries; there is no "send to the rest"                |
| A wrong price in the mail                 | It is out                                           | Cancel the rest, change the campaign to what was promised                          |
| Buyers on the checkout page at the end    | 409 `checkout.price_changed` if their page compares | They agree again                                                                   |
| The last use of a code                    | The second buyer gets 409 with the reason           | —                                                                                  |
| An unpaid order holds a use               | 48 hours                                            | Released when it is cancelled                                                      |
| A reader pressed "unsubscribe" by a robot | The link acts on GET                                | They subscribe again; a second confirmation mail may not go for 90 days            |

## What others see at the same moment

- **Every shopper**, from the first minute, the reduced price and the badge; pages kept by a cache a minute late.
- **Open baskets**: new prices at their next read, with a word about the move.
- **Watchers of a price**: `catalog.favourite_price_drop`, at the daily sweep and not at the start.
- **Support**: the codes on orders. **Other senders**: their messages go first.
- **Auditor**: `campaign.write` with before and after; coupons by id without the word; each act of a broadcast.

## Hand-overs

Marketer → owner (step-up); API → gateway; recipient → shop (a short link, a code); shop → marketer (reports);
recipient → list keeper (a no, which must reach whoever keeps copies outside).

## Seen as a product

1. **There is no campaign as an undertaking**: price, code, page, link and broadcast have no common record. What
   the three days brought must be put together by hand from four screens.
2. **Two ways out that do not know each other.** A person who opts out of marketing is still "subscribed" in
   the list a marketer exports and uses elsewhere.
3. A stopped or failed broadcast cannot be finished for those it missed.
4. `service` needs no consent and nobody looks at the words ([broadcasts](../14-messaging/broadcasts.md),
   **Found** 3).
