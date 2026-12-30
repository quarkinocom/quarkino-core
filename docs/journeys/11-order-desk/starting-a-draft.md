# Starting a draft

Somebody calls or stands at the counter and wants to buy. The operator finds them or makes them an account, finds the piece, and opens a draft: an order in the state `draft` that only staff can see, that **holds its pieces** from the first second, and that dies by itself if nobody finishes it.

## Who, and what must be true first

- **Look up, read a draft**: `order_desk.view`. **Create a draft, create a customer**: `order_desk.create`. **Give up**: `order_desk.edit`. Pieces that are not published: `order_unpublished:manage` as well.
- Switch `checkout`. For a buyer with no account, the guest checkout setting must be on.
- Setting `order_draft_ttl_hours`: 72 by default, 1 to 720.
- Look-ups are limited: pieces 60, customers 30, addresses 60 a minute.
- **An operator of one organisation** works with its own people: `userId` of anybody else is 404 `order_desk.customer_not_found`.
  A draft for one of them takes the email, else the phone, that organisation's records hold, or the one typed, never the account's own. A tax
  profile is refused with 403 `user.instance_only`. A draft makes nobody theirs.

## The map

```mermaid
flowchart TD
  A["Who is it?"] --> B["Search customers"]
  B -->|"found"| D["Addresses of that customer"]
  B -->|"not found"| C["Create the customer"]
  C -->|"409 customer_exists"| B
  A -->|"no account wanted"| G["Type an email"]
  D --> E["Search pieces"]
  C --> E
  G --> E
  E --> F["POST /admin/orders/drafts"]
  F -->|"409 piece_unavailable"| E
  F -->|"201"| H["Draft: pieces held, clock running"]
  H --> I["Come back: GET the draft, re-priced"]
  H --> J["Give up: cancelled, pieces free"]
  H -->|"clock runs out"| J
  H --> K["Lines, delivery, finalising"]
```

## Journeys

### J1. An operator writes an order for a known customer

**Where they are.** "New order" on the desk. Two empty search boxes.

1. They type the beginning of an email, or a phone the way the caller says it (`0912…`, `912…`, Persian digits, or a part: it finds `+98912…`) → `GET /admin/orders/drafts/lookup/customers?q=…` → at most 20 people, with their order count, counted in the operator's own organisation. The text of the search is written to the audit log. An operator who speaks for the instance finds every account; one of an organisation finds [its own people](../02-people/people-of-an-organisation.md), by the contact details its own records hold.
2. They pick one → `GET /admin/orders/drafts/lookup/customers/{userId}/addresses` → that person's address book; to an operator of one organisation, the addresses on its own orders for them. Each has its place (`divisionId`, null where it names none), to send with the draft's address so that a zone made of places matches, and `cityName` and `provinceName` in the operator's language. The page keeps one for later; the draft is not given an address yet.
3. They type a reference → `GET /admin/orders/drafts/lookup/pieces?q=…` → up to 20 products of the organisation, with price, availability and, where it is held, one hold with what kind of holder has it.
4. "Open" → `POST /admin/orders/drafts` `{userId, lines: [{productEntryId, productUnitId?, quantity}]}`, with an optional `Idempotency-Key` → 201 with the draft, its version and its `expiresAt`. The prices are the customer's own (a price group's, if they are in one), as at every later read.

**Result.** In one transaction: an order in `draft` with the number `DRAFT-<uuid>`, the operator who opened it as its author (`createdByAdminId`), its lines at today's prices, one hold per line (a counted unit held by the line's quantity) that ends with the draft. The buyer knows nothing.

**If, and else.**

| What is different                                                                                                 | Answer                                                                                                                              | What the person sees                                 | What next                                                           |
| ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------- |
| One letter typed                                                                                                  | 422 `order_desk.query_too_short`                                                                                                    | Wait for the second letter; the page should not call | —                                                                   |
| Nothing found                                                                                                     | 200, empty                                                                                                                          | "Nobody, make an account" / "No such piece"          | [J2](#j2-the-caller-has-no-account), another spelling               |
| More than 20                                                                                                      | 200, the first 20, no next page                                                                                                     | The right one may be missing                         | Type more                                                           |
| Too many look-ups in a minute                                                                                     | 429                                                                                                                                 | "Slow down"                                          | Wait a minute                                                       |
| The customer has no address, or the id is made up                                                                 | 200, empty                                                                                                                          | The same empty list in both cases                    | Type the address later                                              |
| The customer has no email and no confirmed phone, and neither is typed                                            | 400 `order_desk.email_required`                                                                                                     | "A draft needs an email or a phone"                  | Type the one they give: `email` or `phone`, kept on this order only |
| Neither a customer nor a contact                                                                                  | 400 `order_desk.email_required`                                                                                                     | —                                                    | —                                                                   |
| A typed phone that is not a number                                                                                | 422 `contact.phone_malformed`, naming `phone`                                                                                       | Error at the field                                   | Type it with its country code                                       |
| Guest, while guest checkout is off                                                                                | 403 `checkout.signin_required`                                                                                                      | The words are for a shopper                          | Make an account                                                     |
| No lines / more than 100                                                                                          | 400                                                                                                                                 | A draft is never empty                               | —                                                                   |
| Product deleted, of another organisation, variant retired, or unpublished without `order_desk.unpublished.create` | 422 `order_desk.piece_not_sellable` with a reference                                                                                | —                                                    | Another piece                                                       |
| Sold in sizes and none chosen                                                                                     | 422 `cart.variant_required`                                                                                                         | The size must be picked                              | Pick                                                                |
| Its kind's module is off                                                                                          | 503                                                                                                                                 | —                                                    | The owner                                                           |
| Somebody holds it                                                                                                 | 409 `order_desk.piece_unavailable`                                                                                                  | Names the raw product id at this door                | See [holds](holds.md): convert or release                           |
| The same piece on two lines                                                                                       | 409 `order_desk.piece_unavailable` (a counted unit: only when fewer are free than both lines ask)                                   | The second one finds it held by the first            | One line with a quantity                                            |
| The shop requires customer fields                                                                                 | 201: they are asked at finalising, 422 per field                                                                                    | —                                                    | Fill them in with the address                                       |
| Digital piece for a guest, shop demands an account                                                                | 400 `checkout.digital_requires_account`                                                                                             | —                                                    | Account                                                             |
| Second click                                                                                                      | 409 on the held piece (free or service lines: two drafts); with the same `Idempotency-Key`, the first 201 again and nothing written | —                                                    | Find the first draft in the list: `?status=draft&createdBy=<me>`    |
| Network lost after 201                                                                                            | Nothing heard                                                                                                                       | The piece is now held                                | Look in the order list for `DRAFT-`, newest first                   |

**What else changes.** Audit `OrderDraftCreate`, event `commerce.order.placed` (at this moment, not at finalising), an order event "Order placed (DRAFT-…)", availability of each piece, the customer-search audit row.

**Order and time.** Two desks, one piece, the same second: one 201, one 409, and the 409 leaves nothing. A shopper at the checkout competes the same way.

**Can it be taken back.** [J4](#j4-the-customer-changes-their-mind).

### J2. The caller has no account

**Where they are.** The customer search came back empty.

1. "New customer" → `POST /admin/orders/drafts/customers` `{email, firstName, lastName, phone, locale, tax profile}` → 201 with the id, the email and the phone. Which of the two must be there is the instance's `auth_required_identifiers`, as at sign-up and in the customers import: a shop that signs in by phone needs a name and a number. The number is stored as sign-in reads it (`0912…` becomes `+98912…` where `auth_default_calling_code` is 98).
2. A person with an email gets a welcome mail and a mail to verify the address; one with a phone alone is sent nothing. There is no password; they sign in by the code or set one. A phone is unconfirmed until its owner enters a code sent to it: that first sign-in finds this account, and confirms the number.
3. The draft is opened with the returned id, and with `phone` where there is no email: an unconfirmed number is not taken from the account by itself.

**Result.** A real customer account, made by staff.

**If, and else.**

| What is different                                                      | Answer                                                                                 | What the person sees                                                | What next                                                                                                      |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Email already used                                                     | 409 `order_desk.customer_exists`, naming the email; no id                              | "Already a customer"                                                | Search for them (J1)                                                                                           |
| Email already used, and the operator acts for one organisation         | 409 `order_desk.address_has_account`. Audited; the 31st new customer in an hour is 429 | "This address has an account", and no more                          | Make the draft out to the email: `{email}` and no `userId`. The first sale joins the account by the usual ways |
| Phone already used, however it was written                             | 409 `order_desk.phone_customer_exists`, naming the number; no id                       | "Already a customer"                                                | Search for the number as the answer writes it                                                                  |
| The same, and the operator acts for one organisation                   | 409 `order_desk.phone_has_account`. Audited, and limited as an email is                | "This number has an account", and no more                           | Make the draft out to the number: `{phone}` and no `userId`. The customer adds the order to their account      |
| The identifier the instance requires is missing                        | 422 `account.email_required` or `account.phone_required`                               | The field marked                                                    | Ask for it                                                                                                     |
| Not a phone number, or a national one with no default calling code set | 422 `account.phone_invalid`                                                            | The field marked                                                    | Type it with `+` and the country                                                                               |
| The number was typed wrong                                             | 201                                                                                    | Whoever holds that number finds this account at their first sign-in | Correct the account at once                                                                                    |
| VAT id wrong                                                           | The tax profile's own refusal, **after** the account was made                          | An error, yet the customer exists                                   | Search for them, then correct the profile                                                                      |
| Second click                                                           | 409 `order_desk.customer_exists`                                                       | —                                                                   | Treat as success                                                                                               |
| Email typed wrong                                                      | 201                                                                                    | The stranger at that address gets the mail                          | Correct the account; the mail is sent                                                                          |

**What else changes.** Audit `UserCreate`, source `order_desk`; two mails. **Order and time.** Two desks with one email: the unique column decides, one 201. **Can it be taken back.** Not here; a customer is erased in 02-people.

### J3. The operator comes back after lunch

**Where they are.** The order list, with the draft in it.

1. `GET /admin/orders/drafts/{id}` → the draft and `problems` (empty when nothing stops it), **re-priced at this moment**: catalogue prices follow a campaign that began at noon (unless the price lock is on), a code that no longer applies is gone and named in `couponsDropped`, a piece that was sold is flagged.
2. The page compares with what it showed and says what moved. The version did not move, so an edit prepared before lunch still goes through.

**Result.** The stored draft has the new figures. It is a read that writes.

**If, and else.**

| What is different                            | Answer                                                                       | What the person sees                   | What next                                                            |
| -------------------------------------------- | ---------------------------------------------------------------------------- | -------------------------------------- | -------------------------------------------------------------------- |
| It expired in the meantime                   | 409 `order_desk.not_a_draft`                                                 | "Cancelled at 14:05, expired"          | Begin again; the pieces may be gone                                  |
| A colleague finalised it                     | 409 `order_desk.not_a_draft`                                                 | —                                      | Open it as an order                                                  |
| Wrong id, another organisation               | 404 `order_desk.draft_not_found`                                             | —                                      | —                                                                    |
| The chosen courier no longer fits the cart   | 200, the draft as stored, and `problems` names the refusal (`key`, `fields`) | The draft, with what stands in the way | `PUT …/shipping` with another method or null, with the version shown |
| A module of one line's kind was switched off | 503                                                                          | The draft cannot be opened             | `DELETE` that line works, if the page knows the version              |

**What else changes.** Possibly every amount on the draft, the attached codes, the flags. No audit. **Order and time.** Two readers at once both re-price; same figures. **Can it be taken back.** No; the old price is not kept unless the lock was on.

### J4. The customer changes their mind

**Where they are.** The open draft.

1. "Give up" → `POST /admin/orders/drafts/{id}/abandon` with `If-Match: <version>` and an optional reason → 200, the order in `cancelled`.
2. Nobody is mailed.

**Result.** Cancelled, holds released, reason on the event.

**If, and else.**

| What is different                       | Answer                                                                               | What the person sees                         | What next                             |
| --------------------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------- | ------------------------------------- |
| No `If-Match`                           | 400 `validation.failed`                                                              | —                                            | The page must send it                 |
| A version that is not a number          | 422 `order_desk.version_required`                                                    | —                                            | —                                     |
| A colleague changed the draft           | 409 `order_desk.version_stale` `{expected, actual}`                                  | "Changed, look first"                        | Re-read, press again                  |
| Second click                            | 409 `order_desk.not_a_draft`                                                         | It is done                                   | —                                     |
| The owner removed the move              | 409 `order.transition_refused`                                                       | —                                            | **Dead end**, only the workflow helps |
| Desk author without `order_desk:manage` | 403 `order.transition_capability_required`: the seeded move asks `order_desk:manage` | They may write it and not give it up         | A colleague, or wait for the expiry   |
| Nobody does anything                    | After `expiresAt`, at the next 5-minute run                                          | Cancelled by the system, "The draft expired" | —                                     |

**What else changes.** Audit `OrderDraftAbandon`, `commerce.order.stateChanged`, stock free again, the waiting list may be told.

**Order and time.** Expiry and finalising in the same second: the state claim lets one through. Expiry runs only while `checkout` is on. A draft's holds end with the draft, not on their own clock: the sweep of expired holds skips holds under an order, so while `checkout` is off a lapsed draft keeps its pieces held until it is back and the draft is expired (Seen as a product 12).

**Can it be taken back.** No. Write a new draft.

## Seen as a product

1. **Fixed (F-125):** the fields a shop requires are asked when the draft is finalised, not when it is opened.
2. **Fixed (F-513):** `GET …/drafts/{id}` answers a draft that cannot be re-priced with 200, as stored, and lists why in `problems` (`key`, `fields`, `message`), so `PUT …/shipping` stays reachable with the version shown; every other draft answer carries `problems: []` (`recomputeDraft`, src/services/order/order-desk.service.ts:870-911). A module switched off under a line is still 503 on the read.
3. **Fixed (F-514):** the first prices are resolved for the draft's customer (`resolveDraftLines` takes the `userId`, src/services/order/order-desk.service.ts:264-284), so a customer of a price group is quoted the group's price at creation, as at every later read.
4. **Fixed (F-090):** `effect.release_reservations` calls `releaseOrderReservations` for this order's own holds (src/services/order/workflow/effects.ts:348), so giving up a draft frees only what the draft holds.
5. **Fixed (F-092):** a counted unit is held and sold by the line's quantity: a hold keeps the quantity, a sale writes it, and a cancellation or line removal gives it back; the unit is sold out only when its count reaches nothing (src/repositories/cart/reservation.repository.ts, `settleCountedAvailability` and the counted-unit section). A unit the old code left `sold` or `reserved` while stock remained is set right by its next movement.
6. **Fixed (F-202):** one draft that cannot be abandoned is logged and left for the next run; the loop goes on, so the other drafts, the release of expired holds and the warnings are not held back (src/services/order/order-desk.service.ts `expireStaleDrafts`).
7. **Fixed (F-084):** `resolveDraftLines` refuses an unpublished product unless the operator holds the unpublished right (`mayAddUnpublished`, src/services/order/order-desk.service.ts:296-301): 422 `order_desk.piece_not_sellable` without `order_desk.unpublished.create`, at creation, on an added line and on a converted hold.
8. **Fixed (#68):** a customer with a confirmed phone and no email is served as any other: the draft keeps the phone. An unconfirmed one is not taken from the account; the operator types it (`phone`).
9. **Fixed (F-515):** a draft records the operator who opened it (`createdByAdminId`, `createDraftOrder`, src/services/order/order-desk.service.ts:472), so `?status=draft&createdBy=<me>` lists "my open drafts"; finalising keeps that author and takes the finaliser only for a draft opened before authors were recorded. Each order of the list carries its `expiresAt`.
10. The customer look-up is instance-wide while its figures are per organisation. Decide whether a shop should find another shop's customers. The audit of every search is good.
11. `commerce.order.placed` fires for a draft. A webhook receiver that sends "new order!" to the warehouse will do so for every phone call. Decide: at finalising.
12. **Found (read, not run):** the comment of the hold sweep says a draft's hold is released "on the hold's own clock either way" while `checkout` is off (src/lib/queue/workers/reservation-release.worker.ts:38-40), but since F-091 `releaseExpiredReservations` skips every hold under an order (src/repositories/cart/reservation.repository.ts:626). While `checkout` is off a lapsed draft keeps its pieces held until checkout is back; the comment, or the rule, is wrong.

## Operations told here

| Operation                                                      | Journey | Scenario document                                                                                               |
| -------------------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------- |
| `GET /admin/orders/drafts/lookup/customers`                    | J1      | [scenario](../../endpoints/scenarios/admin-orders/GET_admin_orders_drafts_lookup_customers.md)                  |
| `GET /admin/orders/drafts/lookup/customers/{userId}/addresses` | J1      | [scenario](../../endpoints/scenarios/admin-orders/GET_admin_orders_drafts_lookup_customers_userId_addresses.md) |
| `GET /admin/orders/drafts/lookup/pieces`                       | J1      | [scenario](../../endpoints/scenarios/admin-orders/GET_admin_orders_drafts_lookup_pieces.md)                     |
| `POST /admin/orders/drafts`                                    | J1      | [scenario](../../endpoints/scenarios/admin-orders/POST_admin_orders_drafts.md)                                  |
| `POST /admin/orders/drafts/customers`                          | J2      | [scenario](../../endpoints/scenarios/admin-orders/POST_admin_orders_drafts_customers.md)                        |
| `GET /admin/orders/drafts/{id}`                                | J3      | [scenario](../../endpoints/scenarios/admin-orders/GET_admin_orders_drafts_id.md)                                |
| `POST /admin/orders/drafts/{id}/abandon`                       | J4      | [scenario](../../endpoints/scenarios/admin-orders/POST_admin_orders_drafts_id_abandon.md)                       |
