---
kind: module
action: none
---

The wallet is a module of its own, `wallet`, and no longer a part of `commerce`. Nothing is asked of
an instance that upgrades.

- **`QUARKINO_MODULES` needs no edit.** `commerce` now depends on `wallet` and brings it: an instance
  that names `commerce` and not `wallet` runs the wallet as before. The boot log says
  `enabled by dependency, not named: wallet`, and `quarkino doctor` lists it as
  `wallet (enabled by dependency)`. Adding `wallet` to the variable makes the list say what runs,
  and changes nothing else. An instance that leaves the variable unset runs every module, as before.
- **Nothing is renamed.** The tables (`wallets`, `wallet_ledger_entries`, `wallet_holds`,
  `wallet_deposits`), the routes under `/me/wallets` and `/admin/wallets`, the `wallet` feature, the
  `wallet_adjust:manage` capability and the two settings (`wallet_auto_provision`,
  `wallet_auto_currencies`) keep their names and their values. There is no migration. A feature that
  was on stays on, a setting an operator changed stays as they left it, and no balance moves.
- **The `wallet` feature no longer depends on `cart`.** It can be on in an instance that has no
  basket. In a shop this changes nothing that was reachable: paying an order from a wallet still
  needs a checkout.
- **A wallet without a shop has no top-up yet.** `POST /me/wallets/{id}/deposits` needs a payment
  provider, and those are still commerce's, so the route exists where `commerce` runs and answers
  404 where it does not. Balances there are credited by an administrator's adjustment or by a
  project's own module.
- **The conversion fee** between a customer's wallets of different currencies is still commerce's
  sale rule (`wallet_conversion_fee_percent`). Where commerce does not run, converting is free.

For a module author: another module reaches the wallet through `src/modules/wallet/public/` and
nowhere else, and `deps:check` holds that. The functions there are the ones the shop already
called; a contract for charging, crediting and holding from any module is the next task of the
same milestone (M80 T80.3) and will have a note of its own.
