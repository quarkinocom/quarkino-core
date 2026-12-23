# A membership, from the plan to its end

An operator draws a plan, a member pays, a machine charges their card every month for years, and one day it
stops. Nobody stands in the middle: the hourly job is the third person of this walk.

## Who, and what must be true first

- **Plan author**: `membership_plans`, and the catalogue (the thing sold is a product).
- **Member**: an account. Guests are refused at the checkout (403 `membership.account_required`).
- **The job** `subscription-lifecycle`, hourly, always installed. **Support**: the member's page.
- A payment provider that can keep a card, if anything is to renew.

## The walk in one picture

```mermaid
sequenceDiagram
  participant P as Plan author
  participant M as Member
  participant A as API
  participant J as Hourly job
  participant G as Gateway
  participant I as Inbox
  participant S as Support
  P->>A: "POST /admin/membership-plans/"
  M->>A: "GET /membership/plans, checkout, pay {storeCard: true}"
  A->>A: "activate_subscription, in the paid move"
  Note over M,A: renewal is OFF
  M->>A: "POST /me/memberships/{id}/auto-renew"
  J->>I: "membership.charge_upcoming, days before"
  J->>G: charge when the term is over
  alt it goes through
    J->>I: membership.renewed
  else it does not
    J->>I: "membership.charge_failed, grace_started"
    J->>S: membership.renewal_failed.ops
    J->>G: again, some days apart
    J->>I: membership.expired
  end
  S->>A: "grant or revoke by hand"
```

## The walk

1. **The plan** ([membership plans](../13-money/membership-plans.md) J1): a category (one active membership
   in each), what it unlocks, a term or an allowance, grace days, and a **service product** with the price.
   `GET /membership/plans` shows it a minute later, without the price; the page reads the product.
2. **What it unlocks is written elsewhere**: an entry's own gate ([reading the site](../06-editorial/reading-the-site.md)),
   a [customer group](../09-catalogue/customer-groups.md) with its [price list](../09-catalogue/price-lists.md),
   free delivery, early access. A plan whose key no entry names unlocks nothing, and nothing says so.
3. **Bought** as any product: [cart, checkout](visitor-guest-account.md), [paid](paid-online.md). In the paid
   move `effect.activate_subscription` begins it. It sends the member **no** "welcome": the order's confirmation is all
   (a granted one does mail, below); operators get `membership.new_member.ops`. Buying the same plan again
   extends the term; another plan of the category is refused at the cart and the checkout, before money (F-153).
4. **Looked at**: `GET /me/memberships` with the end, the state, the entitlements
   ([memberships and renewal](../13-money/memberships-and-renewal.md) J1).
5. **Renewal switched on** by the member: `POST /me/memberships/{id}/auto-renew`, which needs a kept card on
   the membership (`POST /me/memberships/{id}/card` hangs one on it) and an `ACTIVE` membership;
   `GET /me/memberships/{id}/next-charge` says how much and when (J2), priced as the checkout prices.
6. **The end of a term.** `membership_charge_notice_days` (3) before it, `membership.charge_upcoming` names
   the amount. The hourly job takes the memberships that are due: charges the card at the member's price (group,
   price list, the first order's currency, tax), moves the end by one term from the **old** end (from now if more
   than 30 days late), refills an allowance, records a renewal cycle with an invoice and no order, mails
   `membership.renewed` (J5). No payment row and no order. Access does not stop between the end and the job: the
   grace is derived from the end until the job writes it (F-524).
7. **A charge fails** (J5): `membership.charge_failed` with the amount as money, the grace of 14 days with
   access, tries after 2, 4 and 7 days (the last on day 13, inside the grace), `membership.renewal_failed.ops`
   to staff; then `expired`. The member mends the card: `POST /me/payment-cards/setup` and
   `POST /me/payment-cards` (with `replaces`, the old card is revoked and renewal stops on the memberships still on
   it), then `POST /me/memberships/{id}/card` and auto-renew on again (F-154).
8. **The member stops**: auto-renew off → `membership.auto_renew_off`; access to the end of what is paid (J3).
9. **The end.** `membership.expired`; the rights go at once, the customer group with them.
10. **By hand**: support grants or ends one on the customer's page
    ([granted memberships](../09-catalogue/granted-memberships.md)), `membership.granted` / `.revoked`, audited.

## Decision points

| Question               | Who decides        | What follows                                                                                                                           |
| ---------------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| Term or allowance      | Plan author        | Time ends by the job; an allowance by use (`membership.allowance_low`)                                                                 |
| Keep the card          | Member, at payment | Without it, no renewal until a card is added and hung on the membership (`/card`, F-154)                                               |
| Buy again while active | Member             | The same plan extends the term; another plan of the category is refused before the money (F-153)                                       |
| Change the price       | Plan author        | The next renewal takes the new one; `membership.charge_upcoming` names it days before                                                  |
| Switch the plan off    | Plan author        | Holders keep it and go on renewing; its product is refused at the cart and the checkout with 409 `membership.plan_not_on_sale` (F-161) |
| Refund the order       | Desk               | `effect.cancel_subscription`: the membership ends with the order's own refund or cancellation                                          |
| Return it as a claim   | Returns desk       | The money goes back and the memberships only the returned lines bought end (F-195, [return and refund](return-and-refund.md))          |

## Where it breaks off, and how it is picked up

| Where                                                  | What is left                                                                                    | How to go on                                                                     |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Paid, but no membership (a race past the cart's check) | A paid order with an order event; operators get `membership.not_activated.ops`                  | Support grants it or refunds                                                     |
| No card was kept                                       | Membership without a card                                                                       | It runs to its end; buy again **after** the end                                  |
| Job dead                                               | Access through the derived grace, then none                                                     | [Queues](../04-instance/running-the-instance.md); it catches up from the old end |
| Crash between charge and extension                     | The job finishes it without charging again, or asks the gateway again with the same key (F-155) | —                                                                                |
| A configured schedule longer than the grace            | The grace is moved out to a day after the last try (F-157)                                      | —                                                                                |
| Member merged into another account                     | Two active in one category block the merge                                                      | End one first ([merge](../02-people/merge-two-accounts.md))                      |

## What others see at the same moment

- **The site**: gated pages open with the next request after the paid move; pages for guests are the same.
- **Support**: `GET /admin/memberships/`; **operations**: failed charges only.
- **Accountant**: the first order and its invoice, then an invoice with no order for every paid renewal (F-159).
- **Reports**: new memberships from orders, renewals from charge attempts ([reports](../15-data-support/reading-reports.md), _unverified_ which).

## Hand-overs

Author → catalogue (the product carries the price); member → gateway (card) → job (charges without anybody);
job → support (one mail to operations, no case); support → member (by hand).

## Seen as a product

1. The plan, its product, its gate and its group are four records in three folders, and no screen shows all
   four. A plan can be sold that gives nothing, and a thing given that nobody sells.
2. Granting lives on the customer in [09](../09-catalogue/granted-memberships.md); 13's README sends the
   reader to 10 and 02 for it.
3. **Fixed (F-159):** every paid renewal is a cycle with an invoice, and no order or payment row.
4. **Fixed (F-234):** `membership.charge_upcoming`, `.mandate_changed` and `.new_member.ops` are sent; a
   renewing member is told the amount days before the charge.
