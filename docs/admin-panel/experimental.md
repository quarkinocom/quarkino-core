# Experimental operations, and when each becomes stable

Decided on 2026-12-01 (done; what is left of the panel's foundation is in #20). An operation marked `x-stability: experimental` works and is
tested; its shape may change in a minor release, with an upgrade note
([support-policy.md](../support-policy.md)).

## The rule

**An operation becomes stable with its first real consumer**, in the merge request that follows it:

1. The screen or the app that calls it is built and used against a running instance.
2. What that showed to be wrong is fixed first, while it is still free to change.
3. `x-stability` is removed from the route, the document is regenerated, and
   [api-versioning.md](../api-versioning.md) gets a row. Removing the marker breaks no client.

So nothing waits for the panel, and the panel waits for nothing: call an experimental operation
today, through one module of the panel, and say what was awkward about it. A promise made before
anybody called an operation is the one that is expensive to keep.

Everything that depends on somebody else's system (a messenger, a carrier, an AI vendor) has one
more condition: one exchange with the real service.

## By group

| Operations                                                                       | Becomes stable with                                | Look at before promising                                                   |
| -------------------------------------------------------------------------------- | -------------------------------------------------- | -------------------------------------------------------------------------- |
| `/admin/wallet/deposits` (2)                                                     | The `wallets` screen                               | Filters an accountant asks for                                             |
| `/admin/users/{id}/absorb` (1)                                                   | The `users` screen                                 | What the operator is shown before an act that cannot be undone             |
| `/admin/service-clients` (6)                                                     | The `service-clients` screen                       | Deactivating a client (D7)                                                 |
| `/admin/webhooks` (10)                                                           | The `webhooks` screen, and one real receiver       | The event names: a receiver matches on them                                |
| `/admin/system/extension-points` (1)                                             | The module API (M77)                               | It lists what M77 decides                                                  |
| `/admin/broadcasts` (8)                                                          | The `broadcasts` screen                            | The audience's shape, the part most likely to grow                         |
| `/admin/i18n/review` (4), `bulk-translate` (3), `translation-memory` (2)         | The `translation` screen, and a real AI vendor     | Estimate against what was spent                                            |
| `/admin/assist` (4)                                                              | The `form-kit`, and a real AI vendor               | Choosing among several providers and models (parked in #19) may add fields |
| `/realtime/*` (5), `/admin/realtime` (1)                                         | The inbox of the panel, behind the real proxy (E7) | Reconnection and catch-up, which only a real network shows                 |
| `/auth/handoff` (1), `/me/identities` (2), `/me/security` (3), `/me/wallets` (2) | The app of the first project that calls each       | `/me/security` is also the panel's `my-account`                            |
| `/me/payments` (6), `/payments/*` (2)                                            | The first payment through a real gateway (E1)      | The states the payer comes back to                                         |
| `/catalog/products/{slug}/variant` (1)                                           | The first storefront                               | Nothing known                                                              |
| `/webhooks/carrier` (1), `/webhooks/chat` (2)                                    | A live carrier, a live bot (E2)                    | Nobody's client calls them; the marker is about the sender's side          |

[endpoints.md](endpoints.md) marks each one; it is generated, and is right where this table is old.
