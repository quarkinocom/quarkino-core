# From an empty server to a shop that can sell

One owner and one developer, a rented machine, and at the end a stranger who can buy a thing and be sent
it. The walk crosses nearly every folder. Its trap is that almost nothing in it fails loudly: a shop
without a tax class, without a tested mail channel or without stock looks finished.

## Who, and what must be true first

- **Developer**: a shell on the machine, the container tools, a domain, an SMTP account, a payment
  provider's contract. Signs in as the super-admin that the installation makes.
- **Owner**: decides currency, countries, tax, prices, delivery, terms. Needs an operator account with
  roles that reach settings, content and commerce; the legal identity of the seller in hand.
- Nothing else. The installation writes the roles, settings, workflow and templates by itself.

## The walk in one picture

```mermaid
sequenceDiagram
  participant D as Developer
  participant S as Server (compose)
  participant A as API
  participant W as Worker
  participant O as Owner in the panel
  participant V as First visitor
  D->>S: secrets, install with recipes
  S-->>D: the owner password, once
  D->>S: up
  D->>A: "GET /health/ready"
  D->>A: "POST /admin/auth/login, PATCH /admin/auth/me"
  D->>A: "PATCH /admin/users/{id}/role (the owner)"
  O->>A: features, settings, channels
  A->>W: test mail
  W-->>O: "the inbox has it"
  O->>A: currency, tax, shipping, payment method, terms
  O->>A: content type, products, stock, menu
  V->>A: "GET /catalog/products, POST /checkout/"
  A-->>V: order waiting for payment
```

## The walk

### 1. The machine answers (developer)

1. Unpack the bundle, copy the example environment, set the image by version or digest, the addresses
   (API, site, allowed origin, cookie domain), the SMTP account and the first administrator's address.
   The steps and names are in [install](../../install.md).
2. Make the secrets with the bundle's `secrets` command, and copy the environment file **off the host
   now**. The encryption key cannot be made again: a database restored without it has unreadable secrets.
3. Run `install`, with `--recipe corporate-site --recipe shop` when a starting shape is wanted. The
   preflight runs first. A failure there is exit code 2 and nothing has been written; mend and run again.
4. The owner password is printed **once**. Take it down, remove the administrator's address from the
   environment, start everything.
5. `GET /health/ready` answers `{"status":"ok","db":true,"redis":true}`
   ([probes](../04-instance/probes-and-metrics.md)). The reverse proxy gets its certificate and leaves
   `/realtime/` unbuffered.

**Decision.** Recipes or an empty model? `shop` brings brands, collections, six sample products, a
delivery method and a tax rate. They are convenient and they are **real published records**: the sample
products can be bought until somebody takes them away. Demo recipes are refused in production.

### 2. The first two people (developer, then owner)

1. `POST /admin/auth/login` answers with `passwordChangeRequired`; only `PATCH /admin/auth/me` is open
   until the password is changed ([signing in as an administrator](../01-access/administrator-access.md)).
2. The developer sets up [a second step](../01-access/second-step.md) now, while one account can do
   everything.
3. The owner signs up on the site with their own address or is made by an operator
   ([create an account](../02-people/create-and-correct-an-account.md)), is raised by
   `PATCH /admin/users/{id}/role`, and is given roles by `PUT /admin/users/{id}/roles`
   ([roles of a person](../02-people/roles-of-a-person.md)). Raising somebody needs a password that is
   **handed over outside the system**.
4. The owner walks [the first day](first-day-of-an-operator.md).

### 3. What the instance does at all (owner, with the developer beside)

1. `PUT /admin/features/` switches modules: `catalog`, `cart`, `shipping`, `checkout`, and, when wanted,
   `coupons`, `payments`, `wallet`, `forms`, `cases`. Cart needs catalog; checkout needs cart and
   shipping; coupons need cart. `payments` and `wallet` start off. The answer is 200 **even when single
   switches were refused**: read the result of each ([features](../04-instance/features.md)).
2. [Settings](../04-instance/settings.md), one `PATCH /admin/settings/{key}` each: the shop's name, the
   site's address (the sitemap and every link need it), `ops_notification_emails` (nobody hears of a
   failure without it), languages, time zone, calendar, `checkout_guest_enabled` (off at first), the
   seller's legal data (the invoice is made from it at the moment of payment).
3. Places: countries and provinces are seeded; check that the ones sold to are active
   ([places](../04-instance/places.md)).

### 4. Messages leave the building (owner or developer)

1. `POST /admin/notifications/channels/` makes the channel, then verify, test, set default
   ([channels](../14-messaging/channels.md) J1 to J4). A password written to a channel cannot be read back.
2. A test that **arrives in an inbox**, not a test that answers 200: the send is a queue job, and a
   worker that is not running leaves it waiting ([running the instance](../04-instance/running-the-instance.md) J2).
3. Look at the order templates in every language sold in ([templates](../14-messaging/templates.md)).

### 5. Money, tax, delivery, terms (owner)

1. [Currencies and rates](../09-catalogue/currencies-and-rates.md). The shop's own currency first;
   changing it later does not convert prices already typed.
2. [A tax class](../10-promotions-tax-shipping/tax-classes-and-zones.md), **marked default**, its zones and
   its [rates](../10-promotions-tax-shipping/tax-rates.md); in the sale rules, `tax_origin_country` and
   `tax_behavior`. Without a default class everything is sold untaxed and nothing says so.
3. [A shipping method](../10-promotions-tax-shipping/shipping-methods-and-offers.md). It is created
   **enabled**: send `enabled: false` first, then [zones and rates](../10-promotions-tax-shipping/shipping-zones-and-rates.md),
   then switch it on. A method that needs a window or a form cannot be bought at the checkout, which has
   no field for either.
4. [A payment method](../13-money/payment-methods.md): a gateway for cards, or an offline one whose
   description is the text the buyer reads (the account to transfer to). `POST /admin/payments/methods`.
5. [Terms](../12-buying/terms-documents.md): publish them; a guest's order keeps only a ticked box, a
   signed-in buyer's keeps the version.

### 6. Things to sell (owner, or the first editor)

1. [The content type](../05-content-model/content-types.md) with its sale rules
   ([sale rules](../05-content-model/sale-rules.md)), fields, [terms](../05-content-model/terms.md).
2. [Products](entry-from-model-to-found.md): the whole life of one is its own walk.
3. [Units](../09-catalogue/variants-and-units.md) and [stock](../09-catalogue/stock-movements.md). A
   product without a unit gets one, and a stock of one, the first time somebody **looks** at its stock tab.
4. [Menus](../07-site/menus.md), home page, [pictures](../07-site/media-library.md).

### 7. The proof: one order by a stranger

In a private window, as a visitor, with a real method: [buy](visitor-guest-account.md),
[pay](paid-online.md) or [transfer](paid-by-transfer.md), [send it out](paid-to-delivered.md), and
[refund it](return-and-refund.md). Then look at five places: the order, its invoice, the stock, the mail,
and the audit log. A shop that has not been refunded once is not ready.

## Where it breaks off, and how it is picked up

| Where                                    | What is left                                     | How to go on                                                                              |
| ---------------------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| Preflight fails (exit 2)                 | Nothing                                          | Mend, run again                                                                           |
| Password not taken down                  | An instance nobody can enter                     | The install guide's way for a lost owner password; the mail reset needs working SMTP      |
| Environment file lost                    | Secrets in the database are unreadable           | From the copy off the host, otherwise type every secret again                             |
| Worker not running                       | Orders are taken; no mail, no expiry, no webhook | Start it: jobs wait in the queue and run. The queues screen shows them waiting            |
| `features` answered 200, checkout is off | `POST /checkout/` is refused                     | Read the per-item result, switch the dependency on                                        |
| Payment method without a working secret  | The buyer sees a refusal at the pay step         | The order stays waiting 48 hours; repair the method and the buyer presses again           |
| No seller data                           | The order is paid, its invoice is not made       | Fill it in; the first read of the invoice makes it ([invoices](../12-buying/invoices.md)) |

## What other people see meanwhile

- **Visitors**: the site as soon as the storefront points at it. The `maintenance` notice of [the site's configuration](../04-instance/site-bootstrap.md) is a banner: the server goes on taking orders. Closing is the storefront's or the proxy's job.
- **Search engines**: the sitemap holds whatever is published, samples included, until `robots` says no
  ([SEO](../07-site/seo-and-sitemap.md)).
- **Operators**: every feature switched appears in their menu at the next load, and
  `admin.feature_toggled` goes to the operations addresses.

## Hand-overs

1. Developer to owner: the address, the role, and a first password by another way than the panel.
2. Owner to bank or provider: the notice address, the keys. The developer types keys, once.
3. Owner to editors and desk: [an invitation is not a role](first-day-of-an-operator.md).
4. Developer to whoever keeps the machine: [the monthly care](monthly-care.md), and the place of the backups.

## Seen as a product

1. **There is no "is my shop ready" screen.** Onboarding progress exists as a table and the dashboard has
   widgets, but no operation answers "untaxed, unmailed, unstocked". Each of those is found by a customer.
2. Sample products of a recipe have no mark that says "sample", and are for sale.
3. A method is born enabled, a feature's refusal is a 200, a default tax class is optional: three places
   where the safe thing needs knowledge.
4. Open: who is the owner when the developer leaves? The super-admin made by the install stays; see
   [an operator leaves](operator-leaves.md).
