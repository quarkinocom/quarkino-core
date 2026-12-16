# Downloads

A bought file is a right: so many fetches, for so long, until the sale is undone. The buyer's library lists the rights and makes a link when they want one.

## Who, and what must be true first

- **Customer**, for orders of their account. Guests have no library.
- The `checkout` switch. An order with a digital line reached `paid`; the product has an album with items.
- Sale rules: `download_limit` (5), `download_window_hours` (720). Media settings of gated downloads: how long a link lives, and whether it is bound to the address that asked (yes, unless set off) [src/services/settings/media-settings.ts].

## The map

```mermaid
stateDiagram-v2
  [*] --> Alive: "order paid"
  Alive --> Alive: "link made, the older link dies"
  Alive --> Expired: "its time passes"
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

1. `GET /me/downloads` (paged, newest purchase first) → a row for each file of each purchase: title, order number, uses left, time. Expired and spent ones are there; revoked ones are not.
2. "Download" → `POST /me/downloads/{id}/link` → `{url, expiresAt}`. The page sends the browser there at once and does not keep it.
3. The address is the public album's ([album downloads](../06-editorial/album-downloads.md)); opening it takes one use.

**Result.** One use fewer. The link dies at its own time, or when another is made.

**If, and else.**

| What is different                            | Answer                                             | What the person sees                             | What next                                                       |
| -------------------------------------------- | -------------------------------------------------- | ------------------------------------------------ | --------------------------------------------------------------- |
| Nothing bought                               | 200, empty                                         | Empty                                            | —                                                               |
| Bought as a guest                            | Empty                                              | Nothing                                          | **Dead end**: the first link is made and thrown away (below, 1) |
| Another's, revoked or no such id             | 404 `downloads.not_found`                          | —                                                | Reload                                                          |
| Uses gone                                    | 409 `downloads.allowance_spent` with `maxUses`     | "All 5 used"                                     | **Dead end** for a buyer; no route gives more                   |
| Two presses                                  | Two links; only the second works                   | The first tab fails                              | Use the second                                                  |
| The download breaks in the middle            | The use is gone                                    | —                                                | Again while uses remain                                         |
| Link opened on another network (phone)       | Refused at the album's address when bound          | "Not valid"                                      | Make it there                                                   |
| Link past its time                           | Refused at the album's address                     | —                                                | Make another                                                    |
| Over 30 links an hour                        | 429                                                | Wait                                             | —                                                               |
| The operator removed the file from the album | The link is made; its address fails (_unverified_) | —                                                | Support                                                         |
| The same file bought twice                   | Two rows                                           | —                                                | Two allowances                                                  |
| The product is unpublished or renamed        | The address is built from its slug of now          | May fail (_unverified_ for an unpublished entry) | Support                                                         |
| Session ended                                | 401                                                | Sign-in                                          | —                                                               |
| Order refunded in part                       | Still there                                        | —                                                | By design                                                       |
| Product with no album when paid              | No row, a log line for operators                   | Paid and nothing to fetch                        | **Dead end**: adding the album later grants nothing             |

**What else changes.** A counter of links made and when. No mail, no audit. The token is kept only as a hash.

**Order and time.** Rights are written after the order's commit and are idempotent, so a repeated notice makes none. If that step fails, the order is paid and the failure is logged; nothing tries again (_unverified_). Two fetches for the last use: one wins, in one statement [src/repositories/content/download-grant.repository.ts].

**Can it be taken back.** A use, no. A right is taken back by cancelling the order or a full refund.

## Seen as a product

1. **A guest who bought a file never gets it.** checked. **Found:** `src/services/order/workflow/effects.ts:234` throws away the raw tokens that `grantDownloadsForOrder` returns "once, to be emailed" (`src/services/order/order-downloads.service.ts`), and no other code reads them. With `require_account` off this sells what cannot be delivered; the comment beside it says minting emails a token.
2. **The window does not close.** checked. **Found:** `src/services/order/download-library.service.ts:111` never compares the right's time, and `reissueGrant` (`src/repositories/content/download-grant.repository.ts:232`) overwrites it. `download_window_hours` ends nothing for an account holder, and the first link shortens it from 30 days to the link's life, so the list shows "expired" for something still good.
3. Nothing tells the buyer the file is ready: the order's confirmation carries no link.
4. A spent allowance has no appeal; the desk has no "give three more".
5. A file added later to a bought album does not reach buyers.
6. Counting a use at the start of a broken transfer is the commonest complaint of any such shop.

## Operations told here

| Operation                      | Journey | Scenario document                                                                              |
| ------------------------------ | ------- | ---------------------------------------------------------------------------------------------- |
| `GET /me/downloads`            | J1      | [GET_me_downloads.md](../../endpoints/scenarios/profile/GET_me_downloads.md)                   |
| `POST /me/downloads/{id}/link` | J1      | [POST_me_downloads_id_link.md](../../endpoints/scenarios/profile/POST_me_downloads_id_link.md) |
