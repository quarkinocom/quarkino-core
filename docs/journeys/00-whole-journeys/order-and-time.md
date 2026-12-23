# Order and time

What ends by itself, what runs by the clock, and what may overtake what. "Setting" says an owner may change it.
Numbers come from `src/config/constants.ts`, the queue installers in `src/lib/queue/queues.ts`, the retention policy
in `src/services/retention/policy.ts`, or the folder file named.

## What expires

| Thing                                                       | Lives                                        | Then                               | Source                                                                                                                                                                              |
| ----------------------------------------------------------- | -------------------------------------------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Realtime ticket                                             | 60 s                                         | Ask another                        | [realtime](../04-instance/realtime.md)                                                                                                                                              |
| Case paper's link                                           | 2 min                                        | Ask another                        | [case documents](../15-data-support/case-documents.md)                                                                                                                              |
| Hand-off code                                               | 2 min                                        | Start again                        | [hand-off](../01-access/identities-and-hand-off.md)                                                                                                                                 |
| Second-step challenge                                       | 5 min                                        | Sign in again                      | [signing in](../01-access/signing-in.md)                                                                                                                                            |
| Sign-in code                                                | 10 min                                       | Ask another                        | [signing in](../01-access/signing-in.md)                                                                                                                                            |
| Support visit                                               | 10 min                                       | Back to the operator               | `IMPERSONATION_TOKEN_TTL`                                                                                                                                                           |
| Access token; preview link; upload grant; new phone's code  | 15 min                                       | Renew; ask another                 | [sessions](../01-access/sessions.md), [publishing](../06-editorial/publishing-and-scheduling.md), [uploading](../07-site/uploading-files.md), [profile](../02-people/my-profile.md) |
| Operator's password reset                                   | 30 min                                       | Ask another                        | [administrator access](../01-access/administrator-access.md)                                                                                                                        |
| Address change not confirmed                                | 24 h; a first address 48 h                   | Ask again                          | [signing in](../01-access/signing-in.md) J6                                                                                                                                         |
| Old webhook secret                                          | 24 h after the new one                       | Refused                            | [webhooks](../14-messaging/webhooks.md)                                                                                                                                             |
| Hold of a piece                                             | 48 h (setting), warned 6 h before            | Free                               | [cart](../12-buying/cart.md), [holds](../11-order-desk/holds.md)                                                                                                                    |
| Unpaid order                                                | 48 h from its last change (the move's timer) | Cancelled                          | [order workflow](../11-order-desk/order-workflow.md)                                                                                                                                |
| Draft order                                                 | 72 h (setting)                               | Cancelled                          | [starting a draft](../11-order-desk/starting-a-draft.md)                                                                                                                            |
| Gateway attempt left pending                                | 30 min (setting); Asan Pardakht 24 h         | Failed, with its reason            | [paying](../13-money/paying-for-a-record.md) (#174)                                                                                                                                 |
| Payment link                                                | 72 h                                         | Refused                            | [taking the money](../11-order-desk/taking-the-money.md)                                                                                                                            |
| Data copy                                                   | 72 h, or the first fetch                     | File removed                       | [privacy](../02-people/privacy-and-retention.md)                                                                                                                                    |
| Invitation                                                  | 7 days                                       | 410                                | [invitations](../03-governance/organization-members-and-invitations.md)                                                                                                             |
| Newsletter link                                             | 7 days                                       | Subscribe again                    | [newsletter](../08-engagement/newsletter.md)                                                                                                                                        |
| Membership's grace                                          | 14 days (the plan)                           | Expired                            | [memberships](../13-money/memberships-and-renewal.md)                                                                                                                               |
| Session; remembered browser; basket                         | 30 days                                      | Sign in; second step; a new basket | [sessions](../01-access/sessions.md), [second step](../01-access/second-step.md), [cart](../12-buying/cart.md)                                                                      |
| Download rights                                             | 30 days, 5 fetches (sale rule)               | Refused; see **Found** 2 there     | [downloads](../12-buying/downloads.md)                                                                                                                                              |
| Invoice's file                                              | 90 days                                      | Made again                         | [invoices](../12-buying/invoices.md)                                                                                                                                                |
| Legal document's personal data                              | To 1 January after the set years             | Erased, if an erasure waits        | [erasure](data-copy-and-erasure.md)                                                                                                                                                 |
| Role with an end; remark; saved view; receipt waiting; case | Own end; never; never; never; never          | `GrantExpired`; —; —; —; —         | [roles](../02-people/roles-of-a-person.md)                                                                                                                                          |

## What is scheduled, and how often

| Every  | What                                                                                                                                                 | Runs when the feature is on |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| 5 s    | Domain events out of the outbox                                                                                                                      | Always                      |
| 15 s   | The worker's heartbeat [src/worker/heartbeat.ts]                                                                                                     | Always                      |
| 30 s   | Clicks of redirects and short links written                                                                                                          | Always                      |
| 60 s   | Scheduled publishing (100 a sweep)                                                                                                                   | Content                     |
| 60 s   | Order moves with a timer (the 48 h)                                                                                                                  | `checkout`                  |
| 3 min  | Gateway payments still pending asked again: confirmed, or failed at the window's end (#174)                                                          | Always                      |
| 60 s   | Waitlist; webhook retries                                                                                                                            | `catalog`; `webhooks`       |
| 5 min  | Holds freed and warned; expired drafts (with `checkout`)                                                                                             | Always                      |
| 5 min  | Reminders, digests closing, report and export schedules, gateway receipts                                                                            | Always                      |
| 5 min  | Returns that stand too long; wallet holds                                                                                                            | Their modules               |
| 15 min | Views and trending folded                                                                                                                            | Content                     |
| 1 h    | Memberships: charge, grace, expiry                                                                                                                   | Always                      |
| 1 h    | Role grants that end; data copies; export files; upload grants                                                                                       | Always                      |
| 6 h    | Exchange rates (nothing for a manual source)                                                                                                         | Always                      |
| 6 h    | Stock, tax, rate and delivery alerts; price samples                                                                                                  | `catalog`                   |
| 6 h    | Postponed erasures                                                                                                                                   | Always                      |
| 24 h   | All purges (below); order closing; unfinished invoice pages; related entries; price and stock watchers; wallet reconciliation; store refund re-check | Their modules               |

A sweep's time is counted from the worker's start of the schedule and not from midnight (_unverified_ for each). A
worker that was off catches up at its next round: a membership from its old end, a schedule in batches, a hold late.

## What is thrown away, nightly

| After    | What                                                                                                                                              |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2 days   | Abuse counters                                                                                                                                    |
| 7 days   | Sign-in codes, hand-offs, idempotency keys, rejected import rows                                                                                  |
| 14 days  | Delivered domain events                                                                                                                           |
| 30 days  | Webhook deliveries, digests, tracking, remembered browsers, case links                                                                            |
| 90 days  | Message deliveries with attempts and receipts, ended sessions, upload grants (setting), visit reads (setting), visits of entries, gateway notices |
| 180 days | Sign-in attempts (setting), address blocks, inbox (setting), report runs                                                                          |
| Jobs     | Finished: a day or 1 000. Failed: seven days                                                                                                      |
| Never    | Orders, documents, ledger, audit, change history, reminders' occurrences, remarks                                                                 |

## How long a try goes on

- A job: 3 tries, 2 s and doubling. Media scan: 5, from 30 s. Link check: 1.
- A webhook: 3 days, then the subscription is off; the breaker rests 5 minutes after failures.
- A membership charge: after 3, 5 and 7 days, inside a grace of 14. The last does not fit.
- A report run: 6 hours kept for reading. A refund without an answer: until a person decides.

## What may overtake what

| These two                                          | Who wins, and what becomes of the other                                          | Source                                                                                                  |
| -------------------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Gateway's notice and the buyer's return            | Either; the second finds it done                                                 | [paid online](paid-online.md)                                                                           |
| A decline after a success                          | Nothing: only an open attempt is declined                                        | [notices](../13-money/notices-from-outside.md)                                                          |
| Payment and the 48 hours                           | The claim on the state. Late money is kept and flagged                           | [paid online](paid-online.md)                                                                           |
| Receipt and the 48 hours                           | **The clock**                                                                    | [by transfer](paid-by-transfer.md)                                                                      |
| The hold's end and the order's end                 | Independent: an order may be paid **without its piece**                          | [paying](../12-buying/paying-an-order.md), Found 1                                                      |
| Two buyers, last piece                             | One hold; the other is told                                                      | [cart](../12-buying/cart.md)                                                                            |
| Two buyers, last use of a code                     | A lock on the promotion; 409 for one                                             | [coupons](../10-promotions-tax-shipping/coupons.md)                                                     |
| Two moves of one order                             | One; 409 `order.state_moved`                                                     | [working an order](../11-order-desk/working-an-order.md)                                                |
| Two finalisings of one return                      | One state, **two refunds**                                                       | [return desk](../12-buying/return-desk.md), Found 1                                                     |
| Two refunds of one order                           | A lock; the second finds nothing left                                            | [refunds](../11-order-desk/refunds.md)                                                                  |
| Confirm and reject of one receipt                  | Either; the body holds the truth                                                 | [payment review](../13-money/payment-review.md)                                                         |
| Two editors of one entry; two officers of one case | The last write, in silence                                                       | [writing](../06-editorial/finding-and-writing-entries.md), [case desk](../15-data-support/case-desk.md) |
| Terms set, then data saved                         | The save undoes the terms                                                        | [writing](../06-editorial/finding-and-writing-entries.md)                                               |
| A guest's basket and an account's                  | Joined at the first signed-in basket call                                        | [cart](../12-buying/cart.md)                                                                            |
| A campaign's end and an order                      | The moment the order is made; the end is not included                            | [campaigns](../10-promotions-tax-shipping/campaigns.md)                                                 |
| A broadcast and a sign-in code                     | The code goes first                                                              | [broadcasts](../14-messaging/broadcasts.md)                                                             |
| Cancel of a broadcast and its next page            | The row's lock                                                                   | [broadcasts](../14-messaging/broadcasts.md)                                                             |
| Opt-out and what is queued                         | The queued goes; a digest's content goes too (_unverified_ against a re-check)   | [preferences](../14-messaging/preferences-and-opt-out.md)                                               |
| Payment and its reminder                           | Asked again at the sending: paid cancels it                                      | [reminders](../14-messaging/reminders.md)                                                               |
| A frozen wallet and a transfer in flight           | The transfer, if it passed its check                                             | [wallet desk](../13-money/wallet-desk.md)                                                               |
| A membership's end and the hourly job              | Up to an hour without access                                                     | [memberships](../13-money/memberships-and-renewal.md)                                                   |
| Roles taken and a page that is open                | The server refuses at once; the screen is old until reloaded                     | [roles of a person](../02-people/roles-of-a-person.md)                                                  |
| Erasure and the person's own write                 | Before it, and gone; or after, and refused                                       | [erasure](../02-people/close-reopen-and-erase-an-account.md)                                            |
| Erasure and a restored backup                      | **The backup**                                                                   | [erasure](data-copy-and-erasure.md)                                                                     |
| A later notice and a parked receipt of a message   | The one that is applied last, even if older                                      | [notices](../13-money/notices-from-outside.md), Found 6                                                 |
| A short sale: price written, page kept             | The kept page, up to an hour old (its Found 1 there), and what a storefront adds | [entry prices](../06-editorial/entry-prices.md)                                                         |

## Contradictions with other pages

- [09](../09-catalogue/README.md) says exchange rates come daily; every six hours is in the code
  (`EXCHANGE_RATE_INTERVAL_MS`) and in [its own file](../09-catalogue/currencies-and-rates.md).
- `docs/retention.md` says that several tables have no purge, and lists twelve; the registry has twenty-one jobs
  [src/services/retention/registry.ts].
