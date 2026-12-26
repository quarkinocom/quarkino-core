---
kind: migration
action: none
---

The database now holds an instance to one default currency. An instance that has two marked, which two
saves at the same moment could leave, keeps the one it already prices in (active first, then the list's
order), and the others stop being the default. No price or amount changes.

`wallets` gets four columns that say why a wallet is frozen, since when and by whom. A wallet frozen
before the upgrade has none of them until somebody freezes it again. `slot_bookings` gets an index on
the delivery day. `npm run wallet:reconcile` lists the wallets whose balance is not what their ledger
adds up to, and with `-- --correct` sets it.
