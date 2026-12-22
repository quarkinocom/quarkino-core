# Catalogue, prices and stock

What a shop sells, what it costs each person who looks, and how many there are. The product's own page (its
title, pictures, text, publication and the prices typed on it) is written as any other content is; this folder
begins where a product becomes something that can be found, priced, counted and waited for, and ends where
somebody puts it in a cart.

## Who takes part

| Who                  | What they do here                                                                         | What lets them                                                                       |
| -------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Visitor              | browses, filters, chooses a size, checks a serial, registers a warranty, asks to be told  | nothing; the shop's `catalog` feature must be on for `/catalog/*` and `/inventory/*` |
| Signed-in customer   | the same, at their own group's price and with the members-only products they may see      | their session, never anything in the request                                         |
| Stock keeper         | makes variants, records deliveries and write-offs, sets thresholds                        | `inventory.view` to look, `inventory.config` to change                               |
| Counter and reviewer | counts the shelves; closes the count                                                      | `stocktake.list`, `.create`, `.view`, `.edit`; closing is `stocktake.process`        |
| Merchandiser         | customer groups and price lists                                                           | `customer_groups.list`, `customer_groups.edit`                                       |
| Customer service     | which group a person is in; gives and takes memberships                                   | `users.view`, `users.edit`; `subscriptions.list`, `subscriptions.process`            |
| Treasurer            | currencies and exchange rates                                                             | `currencies.list`, `.view`, `.create`, `.edit`                                       |
| The system           | sells, holds and restocks; sweeps the waitlist every minute; fetches rates; raises alerts |                                                                                      |

Two of the coarse grants surprise people. `inventory_config:manage` gives `inventory.config` and nothing else, so
its holder may record a delivery but not open the list of units to find the one to record it on
[src/services/authz/legacy-aliases.ts:423]. `stocktake_review:manage` gives the close and the reading of one count (`stocktake.view`), not the list.

## The map

```mermaid
flowchart TD
  P["A product is written and published (06-editorial)"] --> U["variants-and-units: what can be bought"]
  U --> S["stock-movements: how many there are"]
  S --> T["stocktakes: is that true?"]
  T --> S
  S --> B["browsing-the-shop: found, filtered, chosen"]
  C["currencies-and-rates"] --> L["price-lists"]
  G["customer-groups"] --> L
  M["granted-memberships"] --> G
  L --> B
  B -->|"in stock"| K["cart, hold, order (12-buying, 11-order-desk)"]
  B -->|"sold out"| W["back-in-stock-waitlist"]
  S -->|"stock comes back"| W
  W -->|"e-mail"| B
  K -->|"sale: one out; cancelled sale: one in"| S
  U --> I["serials-and-warranty: one physical piece"]
  K --> I
```

## The states records move through

A **unit** is what is bought: the product itself where it has no sizes, or one variant of it. Its availability is
one of three words, and only those.

```mermaid
stateDiagram-v2
  [*] --> in_stock: the product's own unit, minted from the product's own field
  [*] --> sold: a second or later variant, with no stock yet
  in_stock --> reserved: somebody holds it
  reserved --> in_stock: the hold is released or runs out
  in_stock --> sold: sold, or the balance reaches nought
  reserved --> sold: sold
  sold --> in_stock: a movement leaves a balance above nought, or the sale is cancelled
  in_stock --> retired: the variant is retired
  reserved --> retired: the variant is retired
  sold --> retired: the variant is retired
  retired --> [*]
```

`retired` is a date on the row and not a fourth availability; nothing sets it back. The product's own
`availability` is the best of its live units: in stock before reserved before sold
[src/repositories/catalog/product-unit.repository.ts].

| Record                | States                                                           | What moves it                                       |
| --------------------- | ---------------------------------------------------------------- | --------------------------------------------------- |
| Stocktake             | `OPEN` → `COMPLETED` or `ABANDONED`                              | an operator; neither end is left again              |
| Stock reason          | active, inactive; a system reason stays active                   | an operator                                         |
| Waitlist place        | waiting → told → bought, or unsubscribed from either             | the sweep, a sale, the link in the e-mail           |
| Serial-numbered piece | `AVAILABLE`, `SOLD` and the rest of its enum                     | a sale and a cancelled sale; arrives by import only |
| Warranty registration | exists or does not                                               | the buyer, once                                     |
| Price list            | active, inactive; inside its dates or not                        | an operator and the clock                           |
| Membership            | `ACTIVE` and the rest; `CANCELLED` by a revoke                   | 13-money, and the grant and revoke here             |
| Currency              | active, inactive; one is the default                             | an operator                                         |
| Exchange rate         | none: every one ever recorded stays, the newest in force is used | an operator, or the fetch every six hours           |

## The files

- [Browsing the shop](browsing-the-shop.md): lists, filters, the product page, choosing a size, brands and collections.
- [Variants and units](variants-and-units.md): the sizes and colours of a product, their pictures, sale windows, retiring.
- [Stock movements](stock-movements.md): deliveries, write-offs, corrections, thresholds, and the reasons they are filed under.
- [Stocktakes](stocktakes.md): counting the shelves and putting the figures right.
- [Serials and warranty](serials-and-warranty.md): looking up one piece, proving it is genuine, registering its cover.
- [The back-in-stock waitlist](back-in-stock-waitlist.md): asking to be told, being told, stopping.
- [Customer groups](customer-groups.md): tiers of customer, and who is in which.
- [Granted memberships](granted-memberships.md): giving a membership nobody paid for, and taking one back.
- [Price lists](price-lists.md): a group's own prices, for a while or for good.
- [Currencies and rates](currencies-and-rates.md): what money the shop knows, and what one is worth in another.

## The neighbours

The folders are named in the [manifest](../manifest.json), and the rules for all of them in the
[journeys' README](../README.md).

| Folder                                              | What it holds that this one leans on                                                                                                  |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| [`05-content-model`](../05-content-model/README.md) | the product type and its fields: which are options (`variantOption`), filters (`facet`)                                               |
| [`06-editorial`](../06-editorial/README.md)         | the product's page, its publication, and the prices typed on it ([`PUT /admin/entries/{id}/prices`](../06-editorial/entry-prices.md)) |
| `07-site`                                           | the media a size's pictures come from; links and search-engine data                                                                   |
| `10-promotions-tax-shipping`                        | campaigns, which change the price this folder arrived at; tax, which the group's exemption changes                                    |
| `11-order-desk`                                     | order lines sold by hand, cancelled sales, claims: each writes a stock movement                                                       |
| `12-buying`                                         | carts, holds and orders, which refuse what this folder calls unavailable                                                              |
| [`13-money`](../13-money/README.md)                 | membership plans and the memberships people buy                                                                                       |
| `14-messaging`                                      | the templates of the e-mails sent from here                                                                                           |
| `15-data-support`                                   | the stock import and export, and the stock reports                                                                                    |

## What is true of every admin screen here

Told once, and not repeated in each table.

- No session is `401`, no permission `403`. None of these routes asks for a step-up.
- A record of another organisation is answered as one that does not exist: `404`. Customer groups, price lists,
  currencies and stock reasons belong to the whole instance, so whoever may edit them edits them for every
  organisation on it.
- A body of the wrong shape, or with a key nobody declared, is `400` `REQUEST_VALIDATION`; a value that is
  well formed and wrong is `422` with the field named in `details.fields`.
- The `catalog` feature switches off the public routes (`404`), and not the admin ones
  [src/modules/commerce/module.ts:95-97].
- None of these writes takes an idempotency key. After a lost answer the screen reloads before it offers the
  button again ([foundation](../../admin-panel/foundation.md)); the journeys say which second press does harm.
- A unique key lost to a race, where the code asks first and writes second, reaches the caller as `500`: the error
  handler has no words for a database refusal. Journeys name the places.
