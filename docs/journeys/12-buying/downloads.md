# Downloads

A bought file is a right: so many fetches, for so long, until the sale is undone. The buyer's library lists the rights and makes a link when they want one.

## Who, and what must be true first

- **Customer**, for orders of their account, one who signs in by phone and has no email included (#68): the library is the account's, and asks for no address. Guests have no library: they are mailed a link to each
  file instead (`order.download_ready`).
- The `checkout` switch. An order with a digital line reached `paid`; the product has an album with items.
- Sale rules: `download_limit` (5), `download_window_hours` (720). Media settings of gated downloads: how long a link lives, and whether it is bound to the address that asked (yes, unless set off) [src/services/settings/media-settings.ts].

## The map

```mermaid
stateDiagram-v2
  [*] --> Alive: "order paid"
  Alive --> Alive: "link made, the older link dies"
  Alive --> Expired: "its time passes"
  Alive --> Closed: "the purchase's window ends"
  Expired --> Closed
  Closed --> [*]: "no link is made"
  Expired --> Alive: "link made again"
  Alive --> Spent: "last use"
  Alive --> Revoked: "cancelled or wholly refunded"
  Expired --> Revoked
  Spent --> [*]: "no way back"
  Revoked --> [*]: "gone from the list"
```

## Journeys

### J1. A customer fetches what they bought

**Where they are.** "My downloads".

1. `GET /me/downloads` (paged, newest purchase first) → a row for each file of each purchase: title, order number, uses left, time, and `availableUntil`, when the purchase ends (null for one from before the window was enforced). Expired and spent ones are there; revoked ones are not.
2. "Download" → `POST /me/downloads/{id}/link` → `{url, expiresAt}`. The page sends the browser there at once and does not keep it.
3. The address is the public album's ([album downloads](../06-editorial/album-downloads.md)); opening it takes one use.

**Result.** One use fewer. The link dies at its own time, never after `availableUntil`, or when another is made.

**If, and else.**

| What is different                                    | Answer                                             | What the person sees                             | What next                                                     |
| ---------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------ | ------------------------------------------------------------- |
| Nothing bought                                       | 200, empty                                         | Empty                                            | —                                                             |
| Bought as a guest                                    | Empty                                              | Nothing here                                     | The mailed link, `order.download_ready`, one per file (F-133) |
| Past the purchase's window (`download_window_hours`) | 409 `downloads.window_closed`                      | "No longer available"                            | **Dead end** for a buyer (F-134)                              |
| Another's, revoked or no such id                     | 404 `downloads.not_found`                          | —                                                | Reload                                                        |
| Uses gone                                            | 409 `downloads.allowance_spent` with `maxUses`     | "All 5 used"                                     | **Dead end** for a buyer; no route gives more                 |
| Two presses                                          | Two links; only the second works                   | The first tab fails                              | Use the second                                                |
| The download breaks in the middle                    | The use is gone                                    | —                                                | Again while uses remain                                       |
| Link opened on another network (phone)               | Refused at the album's address when bound          | "Not valid"                                      | Make it there                                                 |
| Link past its time                                   | Refused at the album's address                     | —                                                | Make another                                                  |
| Over 30 links an hour                                | 429                                                | Wait                                             | —                                                             |
| The operator removed the file from the album         | The link is made; its address fails (_unverified_) | —                                                | Support                                                       |
| The same file bought twice                           | Two rows                                           | —                                                | Two allowances                                                |
| The product is unpublished or renamed                | The address is built from its slug of now          | May fail (_unverified_ for an unpublished entry) | Support                                                       |
| Session ended                                        | 401                                                | Sign-in                                          | —                                                             |
| Order refunded in part                               | Still there                                        | —                                                | By design                                                     |
| Product with no album when paid                      | No row, a log line for operators                   | Paid and nothing to fetch                        | **Dead end**: adding the album later grants nothing           |

**What else changes.** A counter of links made and when. No mail, no audit. The token is kept only as a hash. For a guest's order, the payment mails `order.download_ready` to the order's address for each file, with the link, the number of downloads and the last day; it is sent also for an order marked silent [src/services/order/order-downloads.service.ts].

**Order and time.** Rights are written after the order's commit and are idempotent, so a repeated notice makes none. If that step fails, the order is paid and the failure is logged; nothing tries again (_unverified_). Two fetches for the last use: one wins, in one statement [src/repositories/content/download-grant.repository.ts].

**Can it be taken back.** A use, no. A right is taken back by cancelling the order or a full refund.

## Seen as a product

1. **Fixed (F-133):** a guest is mailed a link to each file they bought (`order.download_ready`), good for all the downloads they bought and until the window closes.
2. **Fixed (F-134):** the window ends the purchase: past `availableUntil` no link is issued (409 `downloads.window_closed`), and a link never outlives it. A purchase from before this has no end.
3. Nothing tells a buyer with an account that the file is ready: it is in their library, and the confirmation carries no link.
4. A spent allowance has no appeal; the desk has no "give three more".
5. A file added later to a bought album does not reach buyers.
6. Counting a use at the start of a broken transfer is the commonest complaint of any such shop.

## Operations told here

| Operation                      | Journey | Scenario document                                                                              |
| ------------------------------ | ------- | ---------------------------------------------------------------------------------------------- |
| `GET /me/downloads`            | J1      | [GET_me_downloads.md](../../endpoints/scenarios/profile/GET_me_downloads.md)                   |
| `POST /me/downloads/{id}/link` | J1      | [POST_me_downloads_id_link.md](../../endpoints/scenarios/profile/POST_me_downloads_id_link.md) |
