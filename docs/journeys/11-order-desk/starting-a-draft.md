# Starting a draft

Somebody calls or stands at the counter and wants to buy. The operator finds them or makes them an account, finds the piece, and opens a draft: an order in the state `draft` that only staff can see, that **holds its pieces** from the first second, and that dies by itself if nobody finishes it.

## Who, and what must be true first

- **Look up, read a draft**: `order_desk.view`. **Create a draft, create a customer**: `order_desk.create`. **Give up**: `order_desk.edit`. Pieces that are not published: `order_unpublished:manage` as well.
- Switch `checkout`. For a buyer with no account, the guest checkout setting must be on.
- Setting `order_draft_ttl_hours`: 72 by default, 1 to 720.
- Look-ups are limited: pieces 60, customers 30, addresses 60 a minute.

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

1. They type the beginning of an email → `GET /admin/orders/drafts/lookup/customers?q=…` → at most 20 people, found across the **whole instance**, with their order count and total counted in the operator's own organisation. The text of the search is written to the audit log.
2. They pick one → `GET /admin/orders/drafts/lookup/customers/{userId}/addresses` → that person's address book. The page keeps one for later; the draft is not given an address yet.
3. They type a reference → `GET /admin/orders/drafts/lookup/pieces?q=…` → up to 20 products of the organisation, with price, availability and, where it is held, one hold with what kind of holder has it.
4. "Open" → `POST /admin/orders/drafts` `{userId, lines: [{productEntryId, productUnitId?, quantity}]}` → 201 with the draft, its version and its `expiresAt`.

**Result.** In one transaction: an order in `draft` with the number `DRAFT-<uuid>`, its lines at today's prices, one hold per piece until `expiresAt`. The buyer knows nothing.

**If, and else.**

| What is different                                         | Answer                                                    | What the person sees                                 | What next                                                                            |
| --------------------------------------------------------- | --------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------ |
| One letter typed                                          | 422 `order_desk.query_too_short`                          | Wait for the second letter; the page should not call | —                                                                                    |
| Nothing found                                             | 200, empty                                                | "Nobody, make an account" / "No such piece"          | [J2](#j2-the-caller-has-no-account), another spelling                                |
| More than 20                                              | 200, the first 20, no next page                           | The right one may be missing                         | Type more                                                                            |
| Too many look-ups in a minute                             | 429                                                       | "Slow down"                                          | Wait a minute                                                                        |
| The customer has no address, or the id is made up         | 200, empty                                                | The same empty list in both cases                    | Type the address later                                                               |
| The customer has no email                                 | 404 `order_desk.customer_not_found`                       | "Not found", though it is on the screen              | **Dead end**: give the account an email in [02-people](../02-people/README.md) first |
| Neither a customer nor an email                           | 400 `order_desk.email_required`                           | —                                                    | —                                                                                    |
| Guest, while guest checkout is off                        | 403 `checkout.signin_required`                            | The words are for a shopper                          | Make an account                                                                      |
| No lines / more than 100                                  | 400                                                       | A draft is never empty                               | —                                                                                    |
| Product deleted, of another organisation, variant retired | 422 `order_desk.piece_not_sellable` with a reference      | —                                                    | Another piece                                                                        |
| Sold in sizes and none chosen                             | 422 `cart.variant_required`                               | The size must be picked                              | Pick                                                                                 |
| Its kind's module is off                                  | 503                                                       | —                                                    | The owner                                                                            |
| Somebody holds it                                         | 409 `order_desk.piece_unavailable`                        | Names the raw product id at this door                | See [holds](holds.md): convert or release                                            |
| The same piece on two lines                               | 409 `order_desk.piece_unavailable`                        | The second one finds it held by the first            | One line with a quantity (but see Seen as a product 5)                               |
| The shop requires customer fields                         | 422 `validation.failed` per field                         | "Field required", and there is no field in this form | **Dead end**, see Seen as a product 1                                                |
| Digital piece for a guest, shop demands an account        | 400 `checkout.digital_requires_account`                   | —                                                    | Account                                                                              |
| Second click                                              | 409 on the held piece (free or service lines: two drafts) | —                                                    | Find the first draft in the list                                                     |
| Network lost after 201                                    | Nothing heard                                             | The piece is now held                                | Look in the order list for `DRAFT-`, newest first                                    |

**What else changes.** Audit `OrderDraftCreate`, event `commerce.order.placed` (at this moment, not at finalising), an order event "Order placed (DRAFT-…)", availability of each piece, the customer-search audit row.

**Order and time.** Two desks, one piece, the same second: one 201, one 409, and the 409 leaves nothing. A shopper at the checkout competes the same way.

**Can it be taken back.** [J4](#j4-the-customer-changes-their-mind).

### J2. The caller has no account

**Where they are.** The customer search came back empty.

1. "New customer" → `POST /admin/orders/drafts/customers` `{email, firstName, lastName, phone, locale, tax profile}` → 201 with the id and email.
2. The person gets a welcome mail and a mail to verify the address. There is no password; they sign in by the code or set one.
3. The draft is opened with the returned id.

**Result.** A real customer account, made by staff.

**If, and else.**

| What is different  | Answer                                                           | What the person sees                           | What next                             |
| ------------------ | ---------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------- |
| Email already used | 409 `order_desk.customer_exists` with that person's id and email | "Already a customer" with a button to use them | One click                             |
| Phone already used | 409 `account.phone_in_use`                                       | —                                              | Leave it out                          |
| VAT id wrong       | The tax profile's own refusal, **after** the account was made    | An error, yet the customer exists              | Use the same email: 409 gives the id  |
| Second click       | 409 `order_desk.customer_exists`                                 | —                                              | Treat as success                      |
| Email typed wrong  | 201                                                              | The stranger at that address gets the mail     | Correct the account; the mail is sent |

**What else changes.** Audit `UserCreate`, source `order_desk`; two mails. **Order and time.** Two desks with one email: the unique column decides, one 201. **Can it be taken back.** Not here; a customer is erased in 02-people.

### J3. The operator comes back after lunch

**Where they are.** The order list, with the draft in it.

1. `GET /admin/orders/drafts/{id}` → the draft, **re-priced at this moment**: catalogue prices follow a campaign that began at noon (unless the price lock is on), a code that no longer applies is gone, a piece that was sold is flagged.
2. The page compares with what it showed and says what moved. The version did not move, so an edit prepared before lunch still goes through.

**Result.** The stored draft has the new figures. It is a read that writes.

**If, and else.**

| What is different                            | Answer                                           | What the person sees          | What next                                                                                  |
| -------------------------------------------- | ------------------------------------------------ | ----------------------------- | ------------------------------------------------------------------------------------------ |
| It expired in the meantime                   | 409 `order_desk.not_a_draft`                     | "Cancelled at 14:05, expired" | Begin again; the pieces may be gone                                                        |
| A colleague finalised it                     | 409 `order_desk.not_a_draft`                     | —                             | Open it as an order                                                                        |
| Wrong id, another organisation               | 404 `order_desk.draft_not_found`                 | —                             | —                                                                                          |
| The chosen courier no longer fits the cart   | The shipping refusals, 400 or 422, on a **read** | The draft cannot be opened    | `PUT …/shipping` with null, which needs the version from the list: see Seen as a product 2 |
| A module of one line's kind was switched off | 503                                              | The draft cannot be opened    | `DELETE` that line works, if the page knows the version                                    |

**What else changes.** Possibly every amount on the draft, the attached codes, the flags. No audit. **Order and time.** Two readers at once both re-price; same figures. **Can it be taken back.** No; the old price is not kept unless the lock was on.

### J4. The customer changes their mind

**Where they are.** The open draft.

1. "Give up" → `POST /admin/orders/drafts/{id}/abandon` with `If-Match: <version>` and an optional reason → 200, the order in `cancelled`.
2. Nobody is mailed.

**Result.** Cancelled, holds released, reason on the event.

**If, and else.**

| What is different                       | Answer                                                                               | What the person sees                         | What next                             |
| --------------------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------- | ------------------------------------- |
| No `If-Match`                           | 400                                                                                  | —                                            | The page must send it                 |
| A version that is not a number          | 422 `order_desk.version_required`                                                    | —                                            | —                                     |
| A colleague changed the draft           | 409 `order_desk.version_stale` `{expected, actual}`                                  | "Changed, look first"                        | Re-read, press again                  |
| Second click                            | 409 `order_desk.not_a_draft`                                                         | It is done                                   | —                                     |
| The owner removed the move              | 409 `order.transition_refused`                                                       | —                                            | **Dead end**, only the workflow helps |
| Desk author without `order_desk:manage` | 403 `order.transition_capability_required`: the seeded move asks `order_desk:manage` | They may write it and not give it up         | A colleague, or wait for the expiry   |
| Nobody does anything                    | After `expiresAt`, at the next 5-minute run                                          | Cancelled by the system, "The draft expired" | —                                     |

**What else changes.** Audit `OrderDraftAbandon`, `commerce.order.stateChanged`, stock free again, the waiting list may be told.

**Order and time.** Expiry and finalising in the same second: the state claim lets one through. Expiry runs only while `checkout` is on; the holds end on their own clock either way, so a draft can outlive its pieces.

**Can it be taken back.** No. Write a new draft.

## Seen as a product

1. **Found (checked):** with the sale rule `customer_required_fields` set, no draft can be opened: the draft is composed before any address can be given and the required fields are checked against an empty address (src/services/order/order-composition.ts:323). The desk is closed for that shop.
2. **Found (checked):** `GET …/drafts/{id}` re-composes and may answer 400 or 422, so a bad shipping choice locks the operator out of the page where it would be changed; `PUT …/shipping` with a null method recovers it, if the page still knows the version.
3. **Found (checked):** the first prices are resolved for nobody (`userId: null`, src/services/order/order-desk.service.ts:291), so a customer of a price group is quoted the public price at creation and another one at the next read. A phone quote given in between is wrong.
4. **Found (checked):** giving up releases by **piece**, not by the draft's own hold: `effect.release_reservations` calls `releaseProduct` (src/services/order/workflow/effects.ts:260), which releases every active hold on that piece (src/repositories/cart/reservation.repository.ts:214). If this draft's hold had lapsed and a shopper took the piece, abandoning the draft frees the shopper's piece. `releaseOrderReservations`, which is bound to the order, exists and has no caller (src/repositories/cart/reservation.repository.ts:538).
5. **Found (checked):** a hold is one unit whatever the line's quantity; `markProductSold` writes −1 (src/repositories/cart/reservation.repository.ts:271). A line of three takes one off the shelf.
6. **Found (checked):** one draft that cannot be abandoned stops the loop, and with it the release of expired holds and the warnings, at every run (src/services/order/order-desk.service.ts:522, src/lib/queue/workers/reservation-release.worker.ts:42); the comment above the loop says the opposite.
7. **Found (checked):** whether a product is published is checked only in the look-up; a draft line takes any product of the organisation by id (src/services/order/order-desk.service.ts:251). `order_unpublished:manage` guards the list and not the act.
8. A customer with a phone and no email cannot be served at all, though such accounts exist.
9. **Found (checked):** a draft carries no author until it is finalised (src/services/order/order-desk.service.ts:1315 is the only write), so "my open drafts" cannot be asked with `createdBy`, and the list has no expiry column.
10. The customer look-up is instance-wide while its figures are per organisation. Decide whether a shop should find another shop's customers. The audit of every search is good.
11. `commerce.order.placed` fires for a draft. A webhook receiver that sends "new order!" to the warehouse will do so for every phone call. Decide: at finalising.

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
