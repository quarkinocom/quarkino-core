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

| Operations                                                                                       | Becomes stable with                                 | Look at before promising                                                                                                                  |
| ------------------------------------------------------------------------------------------------ | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `/admin/wallet/deposits` (3)                                                                     | The `wallets` screen                                | Filters an accountant asks for                                                                                                            |
| `/admin/people` (2)                                                                              | The `people` screen                                 | What an operator of one organisation needs beside a person's records there                                                                |
| `/admin/departments` (9)                                                                         | The `organizations` screen, and the helpdesk (#182) | What a lead may do, which may add to a member row                                                                                         |
| `/admin/service-clients` (6)                                                                     | The `service-clients` screen                        | Deactivating a client (D7)                                                                                                                |
| `/admin/webhooks` (10)                                                                           | The `webhooks` screen, and one real receiver        | The event names: a receiver matches on them                                                                                               |
| `/admin/system/extension-points` (1)                                                             | The module API (M77)                                | It lists what M77 decides                                                                                                                 |
| `/admin/broadcasts` (10)                                                                         | The `broadcasts` screen                             | The audience's shape, the part most likely to grow                                                                                        |
| `/admin/i18n/review` (4), `/admin/i18n/bulk-translate` (3), `/admin/i18n/translation-memory` (2) | The `translation` screen, and a real AI vendor      | Estimate against what was spent                                                                                                           |
| `/admin/i18n/translatable` (1)                                                                   | The `translation` screen                            | Settled: no change expected                                                                                                               |
| `/admin/terms` (1)                                                                               | The term picker of a list or a rule                 | Settled: no change expected                                                                                                               |
| `/admin/assist` (4)                                                                              | The `form-kit`, and a real AI vendor                | Choosing among several providers and models (parked in #19) may add fields                                                                |
| `/admin/inventory/locations` (1)                                                                 | The `inventory` screen                              | Settled: no change of shape is expected. What each location holds is read per unit                                                        |
| `/admin/inventory/stocktakes` (7)                                                                | The `inventory` screen                              | Settled: no change of shape is expected. Who may see a stocktake is being decided (#97), which is a permission                            |
| `/admin/orders/drafts/{id}/shipping-options` (1)                                                 | The `orders` screen                                 | Settled: no change expected                                                                                                               |
| `/admin/inventory/units` (3)                                                                     | The `inventory` screen                              | Filters a storekeeper asks for                                                                                                            |
| `/admin/claims/reasons` (4), `/admin/claims` (1)                                                 | The `claims` screen                                 | Settled: no change expected                                                                                                               |
| `/admin/campaigns` (1)                                                                           | The `campaigns` screen                              | Settled: no change expected                                                                                                               |
| `/admin/commerce/groups` (1)                                                                     | The `customer-groups` screen                        | Settled: no change expected                                                                                                               |
| `/admin/commerce/price-lists` (1)                                                                | The `price-lists` screen                            | Settled: no change expected                                                                                                               |
| `/admin/labels` (2)                                                                              | The `labels` screen                                 | Settled: no change expected                                                                                                               |
| `/admin/cases/documents` (1)                                                                     | The `cases` screen                                  | Filters a reviewer asks for                                                                                                               |
| `/admin/timeline` (1)                                                                            | The record kit                                      | Settled: no change expected                                                                                                               |
| `/admin/fiscal-documents` (4)                                                                    | The `orders` screen                                 | Settled: no change expected                                                                                                               |
| `/admin/tax` (2): deleting a rate, deleting a class                                              | The `tax` screen                                    | Settled: no change expected. The four the screen already uses are stable                                                                  |
| `/admin/newsletter/subscribers/{id}` (1)                                                         | The `newsletter` screen                             | Settled: no change expected                                                                                                               |
| `/admin/shipping` (4)                                                                            | The `shipping` screen                               | Settled: no change expected                                                                                                               |
| `/admin/system/queues` (3)                                                                       | The `instance` screen                               | The error text and the job's data are the queue's own, shown as they are                                                                  |
| `/admin/chat-bots` (4)                                                                           | The `notifications` screen, and one live bot (E2)   | What a messenger answers when it refuses a webhook                                                                                        |
| `/admin/notifications/deliveries` (2)                                                            | The `notifications` screen                          | Filters support asks for                                                                                                                  |
| `/admin/media` (2)                                                                               | The `media` screen                                  | Settled: no change expected                                                                                                               |
| `/admin/audit-logs/{id}` (1), `/admin/audit-logs/actions` (1)                                    | The `audit` screen                                  | Settled: no change expected                                                                                                               |
| `/admin/memberships` (1)                                                                         | The `membership-plans` screen                       | Fields may be added when the history of renewals lands (#11)                                                                              |
| `/admin/commerce/customers` (1)                                                                  | The `membership-plans` screen                       | Settled: no change expected                                                                                                               |
| `/admin/privacy/requests` (1)                                                                    | The `users` screen                                  | Settled: no change expected                                                                                                               |
| `/admin/users/{id}/identities` (1)                                                               | The `users` screen                                  | Settled: no change expected                                                                                                               |
| `/admin/helpdesk/conversations` (17), `/admin/helpdesk/tickets` (3)                              | The `helpdesk-desk` screen                                     | The counts gain `mentioned` and `slaAtRisk`, presence a live kind (C9); attachments, mentions and custom fields may add to a write's body |
| `/admin/helpdesk/me` (3), `/admin/helpdesk/departments` (2)                                      | The `helpdesk-agent` and `helpdesk-settings` screens (#182 C8) | The agent profile (`PUT /admin/helpdesk/me`) and a team's calendar, SLA and greeting may join the settings                                |
| `/admin/helpdesk/canned-replies` (4)                                                             | The `helpdesk-canned-replies` screen (#182 C11)                | Attachments on a reply, and a placeholder the teams ask for (an order's number, a custom field)                                           |
| `/realtime/*` (5), `/admin/realtime` (1)                                                         | The inbox of the panel, behind the real proxy (E7)  | Reconnection and catch-up, which only a real network shows                                                                                |
| `/auth/handoff` (1), `/me/identities` (2), `/me/security` (3), `/me/wallets` (2)                 | The app of the first project that calls each        | `/me/security` is also the panel's `my-account`                                                                                           |
| `/me/payments` (6), `/payments/*` (2)                                                            | The first payment through a real gateway (E1)       | The states the payer comes back to                                                                                                        |
| `/catalog/products/{slug}/variant` (1)                                                           | The first storefront                                | Nothing known                                                                                                                             |
| `/webhooks/carrier` (1), `/webhooks/chat` (2)                                                    | A live carrier, a live bot (E2)                     | Nobody's client calls them; the marker is about the sender's side                                                                         |

"Settled" means the panel can build on it now: it waits for its first consumer under the rule above and for
nothing else.

[endpoints.md](endpoints.md) marks each one; it is generated. `test/unit/experimental-operations.test.ts` holds this
table to it: an experimental operation under `/admin` with no row fails, and so does a wrong count.
