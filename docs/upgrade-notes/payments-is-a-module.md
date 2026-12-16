---
kind: module
action: required
---

Payments are a module of their own, `payments`, and no longer a part of `commerce`. One thing is
asked, and only of an instance that has a locales directory (`QUARKINO_LOCALES_DIR`) translating
payment messages; nothing is asked of any other.

- **Before upgrading, an instance with a locales directory moves the payment messages to their new
  unit.** The message keys `payment.*` and `payment_gateway.*` are the `payments` unit's now. In
  each language folder whose `commerce.json` holds any of them, move those keys, unchanged, to a
  `payments.json` beside it. A directory that still has them in `commerce.json` is refused at boot,
  and the refusal names the namespace, both units and the first such key. An instance without a
  locales directory, or whose directory translates none of these keys, does nothing.
- **`QUARKINO_MODULES` needs no edit.** `commerce` now depends on `payments` and brings it: an
  instance that names `commerce` and not `payments` takes payments as before. The boot log says
  `enabled by dependency, not named: payments`, and `quarkino doctor` lists it as
  `payments (enabled by dependency)`. Adding `payments` to the variable makes the list say what
  runs, and changes nothing else. An instance that leaves the variable unset runs every module, as
  before.
- **Nothing is renamed.** The tables (`payment_transactions`, `payment_methods`), the routes under
  `/admin/payments`, `/checkout` and `/webhooks`, the `payment_methods.*` permissions, the
  `payments_default_provider` setting and the provider keys (`stripe`, `offline`, `zarinpal`) keep
  their names and their values. There is no migration. A payment method stays configured and its
  credentials open as before, a setting an operator changed stays as they left it, and a payment
  started before the upgrade settles after it.
- **A wallet without a shop has a top-up.** `POST /me/wallets/{id}/deposits` with a free amount is
  started through the default payment provider wherever `payments` runs
  (`QUARKINO_MODULES=wallet,payments`), not only where `commerce` does, and is credited when the
  gateway confirms it at `/webhooks/payment/{providerKey}`, or at Stripe's own webhook,
  `/webhooks/stripe` (note `payable-kinds`).
- **Payments without a shop** serve the payment methods under `/admin/payments` and the gateway
  webhook `/webhooks/payment/{providerKey}`, and no `/checkout` route. The transactions desk
  (`/admin/payments/transactions`) is served there too, by its own capability; the note
  `payable-kinds` says how.
- **Nothing that existed is behind a feature.** The module's routes were never behind one, and
  they are not now; the feature `payments` (note `payable-kinds`) switches on only routes that are
  new.

For a module author: the `paymentProviders` slot is declared by `payments`, so its id in the
catalogue of extension points is `payments.paymentProviders` (it was `commerce.paymentProviders`).
Its key in a manifest's `contributes` is unchanged, and a gateway contributed under it is accepted
as before; a module that contributes one depends on `payments`, which a module that depends on
`commerce` already does through it. The currency-use check `commerce.payment-transactions` is
`payments.payment-transactions`. Another module reaches payments through
`src/modules/payments/public/` and nowhere else, and `deps:check` holds that. A settled payment
reaches its order through the shop's payable kind, `order` (note `payable-kinds`).
