# A visitor becomes a guest buyer, and then an account

Somebody looks for a lamp, buys it without telling us who they are, and a month later makes an account and
asks where their lamp is. The walk shows what follows a person across those three lives, and what does not.

## Who, and what must be true first

- **The visitor**: a browser that keeps cookies. The `cart_token` cookie is the whole of who they are.
- Switches `catalog`, `cart`, `shipping`, `checkout`; the setting `checkout_guest_enabled` (off at first).
- A payment method a guest may use.

## The walk in one picture

```mermaid
sequenceDiagram
  participant V as Visitor
  participant A as API
  participant W as Worker
  participant G as Gateway
  participant I as Inbox
  V->>A: "GET /catalog/products, GET /search/"
  V->>A: "POST /cart/lines (sets cart_token)"
  V->>A: "POST /checkout/ (email, address, consent)"
  A-->>V: order, waiting for payment
  V->>A: "POST /checkout/{orderId}/pay"
  V->>G: pays
  G->>A: notice
  A->>W: order.confirmation
  W->>I: "Your order is confirmed"
  Note over V,I: a month passes
  V->>A: "POST /auth/otp/request, /auth/otp/verify"
  A-->>V: an account, and the guest order in its list
  V->>A: "POST /orders/lookup (number and email)"
  A-->>V: the order
```

## The walk

### First life: a visitor

1. They arrive from a search engine, a menu or a short link
   ([what the site is made of](../06-editorial/reading-the-site.md), [short links](../07-site/short-links.md) J5).
2. They browse and narrow ([browsing the shop](../09-catalogue/browsing-the-shop.md)), search
   ([searching](../08-engagement/searching-and-saving.md)), compare. Nothing is kept about them but
   counted views.
3. `POST /cart/lines`: the basket is born and its cookie lives 30 days ([cart](../12-buying/cart.md) J1).
   One of a thing: the quantity is always one.
4. `POST /cart/reserve`: the pieces are theirs for 48 hours. Everybody else now sees them as taken. Six
   hours before the end a signed-in holder is warned; **a guest without an order has no address and hears
   nothing** (the same file).

### Second life: a guest buyer

5. Checkout asks for an address and an email, quotes delivery and tax, shows the terms
   ([checkout](../12-buying/checkout.md) J3). `POST /checkout/` with `consentAccepted` and the total they
   saw. A changed price is refused with the new total instead of being charged.
6. They tick "newsletter": [a confirmation mail](../08-engagement/newsletter.md) J1, separate from the order.
7. 201, "waiting for payment". **No mail yet**: the first mail is the confirmation, after payment. The
   cookie is the only key to pay; keep the tab.
8. They pay: [online](paid-online.md) or [by transfer](paid-by-transfer.md).
9. `order.confirmation`, then each stage of the parcel, to the address on the order: those events are
   guest-capable ([events](../14-messaging/events-and-routing.md)).
10. `POST /orders/lookup` with number and email shows the order whenever they like;
    `POST /orders/lookup/phone` with number and the delivery phone shows its status, without the
    address or the money ([own orders](../12-buying/own-orders.md) J3).

### Third life: an account

11. [A code](../01-access/signing-in.md) J3, or Google. If the address is the one on the order, they are
    the same person to anybody but the system.
12. At the first signed-in cart call the guest's basket is joined to the account's
    ([cart](../12-buying/cart.md) J5). Joined by product, not by size: an M and an L of one shirt become one.
13. Proving the address (the confirm link, a sign-in code sent to it, or Google with a verified email) links
    what we **sent** to it and what they **bought** with it: earlier deliveries get the account's id, a
    marketing agreement given as a guest becomes the account's, and every order placed with that exact address
    that nobody owns becomes the account's; an order that already has an owner is never moved (F-262, F-263). One placed with a phone is added by its number, `POST /me/orders/attach` (#68)
    [src/services/notifications/history-linking.ts, src/services/order/guest-orders.decorator.ts].
14. Their order list, `GET /me/orders/`, now shows the guest orders; `POST /orders/lookup` still works.
    Until the address is proved, an **unpaid** guest order can be paid only by an account whose **proved**
    address or phone equals the order's (F-089) [src/services/checkout/order-access.ts].
15. From here: [my home](../02-people/my-home.md), [address book](../02-people/address-book.md), favourites,
    [waitlist](../09-catalogue/back-in-stock-waitlist.md), [own cases](../15-data-support/own-cases.md).

## Decision points

| The question                          | One way                                                                                       | The other                                            |
| ------------------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Guest or account?                     | Guest: faster, no cancel, return, download, invoice                                           | Account: all of them, and prices of a customer group |
| A file or a membership in the basket? | Guest is refused (400 `checkout.digital_requires_account`, 403 `membership.account_required`) | Sign in; the basket follows                          |
| Hold the pieces first?                | Yes: 48 hours from the hold, not from the order                                               | No: the checkout takes them, if they are still there |

## Where it breaks off, and how it is picked up

| Where                              | What is left                              | How to go on                                                                                          |
| ---------------------------------- | ----------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Cookie cleared before checkout     | A basket nobody can open                  | Start again; holds lapse by themselves                                                                |
| Cookie cleared after checkout      | An order they cannot pay                  | Lookup shows it; sign in with the same email (proved) and the order is theirs to pay, or a staff link |
| Answer of the checkout lost        | Perhaps an order                          | Pressing again may make a second; there is no Idempotency-Key                                         |
| 48 hours without money             | Cancelled, pieces back, `order.cancelled` | Buy again; a code's use is given back                                                                 |
| A guest wants to cancel or return  | No route for them                         | Write to the shop; [the return desk](../12-buying/return-desk.md) J1 raises it                        |
| Bought a file as a guest (allowed) | Paid, and the file never reaches them     | [Downloads](../12-buying/downloads.md), **Found** 1                                                   |

## What others see at the same moment

- **Other visitors**: "taken" from the hold, "sold" from the payment.
- **The desk**: the order from the checkout on, without a customer; its email is text on the order.
- **Operations**: `order.paid.ops` after payment, nothing before.
- **Reports**: views, carts and orders are counted; the guest and the later account are two people.

## Hand-overs

Visitor → gateway → worker (the notice, not the return page, pays the order); guest → desk by telephone,
because no route is theirs; desk → guest by [a payment link](../11-order-desk/taking-the-money.md) that a
person sends.

## Seen as a product

1. **Fixed (F-262):** proving the address now also gives the account every guest order placed with that exact
   address and owned by nobody, beside the deliveries and the consent (`claimGuestOrdersByAddress`, a decorator
   of the kernel's address-proved step, `src/services/order/guest-orders.decorator.ts`).
2. **Fixed (F-263):** every door that proves an address calls the same linking: the confirm link
   (`src/services/auth/email-verification.service.ts:84`), a sign-in code sent to the address
   (`src/services/auth/auth.service.ts:303`) and Google with a verified email
   (`src/services/auth/google-auth.service.ts:245`).
3. Guests can be charged and cannot be refused a refund: they have no cancel, no return, no invoice.
   Consumer law rarely makes that distinction.
4. The first message comes after the money. A guest who loses the tab has nothing in hand, not even the
   order's number.
