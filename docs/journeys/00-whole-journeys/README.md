# Whole journeys

The other folders are cut by feature: each tells its operations once. A person's job is not cut that way. Here are
the jobs that cross folders, each from its first step to its last, with the people who take part, the moments they
hand something over, and the places where it stops. Every step links to the file that tells it in full: refusals,
keys and limits are there, and are named here only where they decide the way. Nothing here is told that is not there
or in the code; what was not checked says _unverified_.

## The journeys

| File                                                           | Whose job                      | From … to                                                  |
| -------------------------------------------------------------- | ------------------------------ | ---------------------------------------------------------- |
| [empty-server-to-first-sale.md](empty-server-to-first-sale.md) | Developer, owner               | A rented machine … a stranger's paid order                 |
| [first-day-of-an-operator.md](first-day-of-an-operator.md)     | New operator, manager          | An invitation … a saved view of their own                  |
| [visitor-guest-account.md](visitor-guest-account.md)           | Visitor                        | A search … an account, and what did not follow them        |
| [paid-online.md](paid-online.md)                               | Buyer                          | "Pay" … paid, with every way it fails                      |
| [paid-by-transfer.md](paid-by-transfer.md)                     | Buyer, reviewer                | A tracking code … confirmed or refused                     |
| [paid-to-delivered.md](paid-to-delivered.md)                   | Desk, packer                   | A paid order … a closed one                                |
| [return-and-refund.md](return-and-refund.md)                   | Buyer, returns operator        | "I do not want it" … money, piece and paper, by four doors |
| [membership-life.md](membership-life.md)                       | Plan author, member, the clock | A plan … the last charge                                   |
| [wallet-top-up-and-spending.md](wallet-top-up-and-spending.md) | Customer, support              | 20 from a bank … a lamp, and "where are my 12"             |
| [entry-from-model-to-found.md](entry-from-model-to-found.md)   | Model owner, writer, reviewer  | A content type … found in search, menu and shop            |
| [campaign.md](campaign.md)                                     | Marketer                       | A price and a message … who came and who left              |
| [complaint.md](complaint.md)                                   | First line, officer, desk      | A telephone call … an answer                               |
| [data-copy-and-erasure.md](data-copy-and-erasure.md)           | Person, privacy operator       | "What do you have" … forgotten, table by table             |
| [operator-leaves.md](operator-leaves.md)                       | Manager                        | The last day … no access, work handed on                   |
| [monthly-care.md](monthly-care.md)                             | Keeper, operator, owner        | Backup … reports                                           |
| [side-effects.md](side-effects.md)                             | Everybody                      | What each main act sets off                                |
| [order-and-time.md](order-and-time.md)                         | Everybody                      | What ends, what runs by the clock, what overtakes what     |

## How they hang together

```mermaid
flowchart LR
  S["empty server"] --> D["operator's first day"]
  D --> C["entry: model to found"]
  C --> K["campaign"]
  C --> V["visitor, guest, account"]
  K --> V
  V --> PO["paid online"]
  V --> PT["paid by transfer"]
  W["wallet"] --> PO
  PO --> M["membership"]
  PO --> DL["paid to delivered"]
  PT --> DL
  DL --> R["return and refund"]
  R --> W
  V --> Q["complaint"]
  Q --> R
  Q --> X["data copy and erasure"]
  D --> L["operator leaves"]
  S --> Z["monthly care"]
  Z --> L
```

## Who appears in them

- **Visitor, customer, member, person**: outside; the site and the mailbox are all they see.
- **Operator**: by what they do that day (desk, reviewer, editor, support, marketer, manager). One account may be all.
- **Owner**: settings, money, law. **Developer / keeper**: server, keys, models.
- **The worker and its clock**: the colleague who acts when nobody looks.
- **Gateway, carrier, store, bank, storefront**: outside systems. The first and third talk to us; the carrier's word
  is accepted and ignored.

## How a journey is written

Who, the swim lanes, the walk, the decision points, where it breaks off and how it is picked up, what others see at the
same moment, the hand-overs, and what is wrong seen as a product. In a diagram a solid arrow is a call or a job, a
dashed one is an answer, a message, or something outside the system. Findings that belong to one folder are **there**,
with their place in the code; here are those that show only when folders are read together.

## Which panel screen, which folder

The screens are those of [screens.md](../../admin-panel/screens.md), in its order.

| Phase | Screen                   | Told in                                                                                                                                                                                                                                                                                                                         | In the journeys            |
| ----- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| 1     | `sign-in`                | [01](../01-access/README.md)                                                                                                                                                                                                                                                                                                    | first day                  |
| 1     | `my-account`             | [01](../01-access/README.md), [14](../14-messaging/README.md) (preferences, inbox, push)                                                                                                                                                                                                                                        | first day                  |
| 2     | `shell`, `global-search` | [04 panel shell](../04-instance/panel-shell.md), [14 inbox](../14-messaging/inbox.md)                                                                                                                                                                                                                                           | first day, complaint       |
| 2     | `saved-views`            | [03 saved views](../03-governance/saved-views.md)                                                                                                                                                                                                                                                                               | first day, operator leaves |
| 2     | `bulk`                   | [03 bulk actions](../03-governance/bulk-actions.md)                                                                                                                                                                                                                                                                             | paid to delivered          |
| 2     | `record-kit`             | 03: [remarks](../03-governance/remarks.md), [labels](../03-governance/labels.md), [history](../03-governance/change-history.md), [timeline](../03-governance/timeline.md)                                                                                                                                                       | complaint                  |
| 2     | `form-kit`               | [05 field metadata](../05-content-model/field-metadata.md)                                                                                                                                                                                                                                                                      | entry                      |
| 3     | `dashboard`              | [04 dashboard](../04-instance/dashboard.md)                                                                                                                                                                                                                                                                                     | first day                  |
| 4     | `settings`               | [04 settings](../04-instance/settings.md)                                                                                                                                                                                                                                                                                       | empty server               |
| 4     | `features`               | [04 features](../04-instance/features.md)                                                                                                                                                                                                                                                                                       | empty server               |
| 4     | `roles`                  | [03 roles](../03-governance/roles.md), [permissions](../03-governance/permissions-and-denials.md)                                                                                                                                                                                                                               | first day                  |
| 4     | `organizations`          | 03: [organizations](../03-governance/organizations.md), [members](../03-governance/organization-members-and-invitations.md), [storefront keys](../03-governance/storefront-keys.md)                                                                                                                                             | first day, leaves          |
| 4     | `notifications`          | 14: [channels](../14-messaging/channels.md), [events](../14-messaging/events-and-routing.md), [templates](../14-messaging/templates.md), [patterns](../14-messaging/approved-patterns.md), [reminders](../14-messaging/reminders.md), [log](../14-messaging/delivery-log-and-tracking.md), [bots](../14-messaging/chat-bots.md) | empty server, care         |
| 4     | `security`               | [01 abuse control](../01-access/abuse-control.md)                                                                                                                                                                                                                                                                               | care                       |
| 4     | `documents`              | [12 terms documents](../12-buying/terms-documents.md)                                                                                                                                                                                                                                                                           | empty server               |
| 4     | `profile-fields`         | [02 profile fields](../02-people/profile-fields.md)                                                                                                                                                                                                                                                                             | —                          |
| 4     | `upload-policies`        | [07 upload policies](../07-site/upload-policies.md)                                                                                                                                                                                                                                                                             | —                          |
| 4     | `currencies`             | [09 currencies and rates](../09-catalogue/currencies-and-rates.md)                                                                                                                                                                                                                                                              | empty server, care         |
| 4     | `divisions`              | [04 places](../04-instance/places.md)                                                                                                                                                                                                                                                                                           | empty server               |
| 4     | `payment-methods`        | [13 payment methods](../13-money/payment-methods.md)                                                                                                                                                                                                                                                                            | empty server, transfer     |
| 4     | `shipping`, `tax`        | [10](../10-promotions-tax-shipping/README.md)                                                                                                                                                                                                                                                                                   | empty server               |
| 4     | `order-workflow`         | [11 order workflow](../11-order-desk/order-workflow.md)                                                                                                                                                                                                                                                                         | transfer, delivered        |
| 4     | `service-clients`        | [03 service clients](../03-governance/service-clients.md)                                                                                                                                                                                                                                                                       | operator leaves            |
| 4     | `webhooks`               | [14 webhooks](../14-messaging/webhooks.md)                                                                                                                                                                                                                                                                                      | care                       |
| 4     | `links`                  | 07: [redirects](../07-site/redirects.md), [short links](../07-site/short-links.md), [broken addresses](../07-site/broken-addresses.md), [link checks](../07-site/link-checks.md)                                                                                                                                                | campaign, care             |
| 4     | `instance`               | 04: [running the instance](../04-instance/running-the-instance.md), [realtime](../04-instance/realtime.md), [probes](../04-instance/probes-and-metrics.md); retention in [02](../02-people/privacy-and-retention.md)                                                                                                            | care                       |
| 5     | `content-types`          | 05: [types](../05-content-model/content-types.md), [fields](../05-content-model/content-fields.md), [sets](../05-content-model/field-sets.md), [sale rules](../05-content-model/sale-rules.md)                                                                                                                                  | entry                      |
| 5     | `taxonomies`             | 05: [taxonomies](../05-content-model/taxonomies.md), [terms](../05-content-model/terms.md)                                                                                                                                                                                                                                      | entry                      |
| 5     | `spec-forms`             | 05: [forms](../05-content-model/spec-forms.md), [groups and keys](../05-content-model/spec-groups-and-keys.md)                                                                                                                                                                                                                  | entry                      |
| 5     | `layout-templates`       | [05 layout templates](../05-content-model/layout-templates.md)                                                                                                                                                                                                                                                                  | —                          |
| 6     | `users`                  | [02](../02-people/README.md); memberships and groups on the same page: [09](../09-catalogue/granted-memberships.md); tax profile: [10](../10-promotions-tax-shipping/customer-tax-and-vat-ids.md)                                                                                                                               | complaint, erasure, leaves |
| 6     | `customer-groups`        | [09 customer groups](../09-catalogue/customer-groups.md), [price lists](../09-catalogue/price-lists.md)                                                                                                                                                                                                                         | membership                 |
| 7     | `entries`                | [06](../06-editorial/README.md)                                                                                                                                                                                                                                                                                                 | entry                      |
| 7     | `media`                  | 07: [library](../07-site/media-library.md), [uploading](../07-site/uploading-files.md), [pictures](../07-site/pictures-and-video.md)                                                                                                                                                                                            | entry                      |
| 7     | `menus`                  | 07: [menus](../07-site/menus.md), [items](../07-site/menu-items.md)                                                                                                                                                                                                                                                             | entry                      |
| 7     | `collections`            | [08 collections](../08-engagement/collections.md)                                                                                                                                                                                                                                                                               | entry                      |
| 7     | `translation`            | 04: [review](../04-instance/translation-review.md), [records](../04-instance/translating-records.md), [glossary](../04-instance/glossary-and-memory.md), [assist](../04-instance/assist.md); [06 translations](../06-editorial/translations.md)                                                                                 | entry                      |
| 8     | `orders`                 | [11](../11-order-desk/README.md); papers in [12 invoices](../12-buying/invoices.md)                                                                                                                                                                                                                                             | delivered, refund          |
| 8     | `transactions`           | [13 payment review](../13-money/payment-review.md); refund attempts in [11](../11-order-desk/refunds.md)                                                                                                                                                                                                                        | online, transfer           |
| 8     | `reservations`           | [11 holds](../11-order-desk/holds.md)                                                                                                                                                                                                                                                                                           | guest                      |
| 8     | `claims`                 | 12: [return desk](../12-buying/return-desk.md), [reasons](../12-buying/return-reasons.md)                                                                                                                                                                                                                                       | return                     |
| 8     | `inventory`              | 09: [units](../09-catalogue/variants-and-units.md), [movements](../09-catalogue/stock-movements.md), [stocktakes](../09-catalogue/stocktakes.md), [serials](../09-catalogue/serials-and-warranty.md)                                                                                                                            | empty server, return       |
| 8     | `coupons`                | 10: [coupons](../10-promotions-tax-shipping/coupons.md), [rulebooks](../10-promotions-tax-shipping/coupon-rulebooks.md)                                                                                                                                                                                                         | campaign                   |
| 8     | `campaigns`              | [10 campaigns](../10-promotions-tax-shipping/campaigns.md)                                                                                                                                                                                                                                                                      | campaign                   |
| 8     | `membership-plans`       | 13: [plans](../13-money/membership-plans.md), [memberships](../13-money/memberships-and-renewal.md)                                                                                                                                                                                                                             | membership                 |
| 8     | `wallets`                | 13: [desk](../13-money/wallet-desk.md), [top-up products](../13-money/top-up-products.md)                                                                                                                                                                                                                                       | wallet                     |
| 9     | `submissions`, `forms`   | 08: [inbox](../08-engagement/submissions-inbox.md), [building](../08-engagement/building-forms.md)                                                                                                                                                                                                                              | complaint                  |
| 9     | `newsletter`             | [08 newsletter](../08-engagement/newsletter.md)                                                                                                                                                                                                                                                                                 | campaign                   |
| 9     | `cases`                  | 15: [desk](../15-data-support/case-desk.md), [documents](../15-data-support/case-documents.md)                                                                                                                                                                                                                                  | complaint                  |
| 9     | `ugc`                    | [08 moderation desk](../08-engagement/moderation-desk.md)                                                                                                                                                                                                                                                                       | —                          |
| 9     | `broadcasts`             | [14 broadcasts](../14-messaging/broadcasts.md)                                                                                                                                                                                                                                                                                  | campaign                   |
| 10    | `reports`                | 15: [reading](../15-data-support/reading-reports.md), [schedules](../15-data-support/report-schedules.md), [annotations](../15-data-support/report-annotations.md)                                                                                                                                                              | care, campaign             |
| 10    | `exports`                | 15: [exporting](../15-data-support/exporting-a-list.md), [presets](../15-data-support/export-presets.md), [schedules](../15-data-support/export-schedules.md), [destinations](../15-data-support/export-destinations.md)                                                                                                        | care, leaves               |
| 10    | `imports`                | [15 imports](../15-data-support/imports.md)                                                                                                                                                                                                                                                                                     | —                          |
| 10    | `audit`                  | [03 audit log](../03-governance/audit-log.md); visits in [02](../02-people/support-visits.md)                                                                                                                                                                                                                                   | care, leaves               |

## What the folders say against each other

1. [01](../01-access/signing-in.md) J6: a guest's orders are joined to the account. They are not
   ([visitor](visitor-guest-account.md)).
2. [01](../01-access/signing-in.md) J3 sends the reader to 15 for deleting an account; it is in
   [02](../02-people/close-reopen-and-erase-an-account.md).
3. [02](../02-people/README.md) sends to 15 for bulk actions; they are in [03](../03-governance/bulk-actions.md).
4. [13](../13-money/README.md) sends to 10 for groups, currencies and rates, and to 02 and 10 for granting a
   membership; all of them are in [09](../09-catalogue/README.md).
5. [09](../09-catalogue/README.md): rates daily; [its own file](../09-catalogue/currencies-and-rates.md): six-hourly.
6. [13](../13-money/payment-review.md) J2, "the payer starts a new payment" after a refusal; for an order's own
   transfer door they cannot ([12](../12-buying/paying-an-order.md)).

## Seen as a product

1. **The hand-overs are the weak places, not the operations.** In nearly every walk the step that fails is the one
   between two people: the password told aloud, the note not in the mail, the receipt the clock does not know, the
   refund nobody announces, the menu nobody told.
2. **The same event by another door has other effects**: four ways money goes back, two ways out of marketing, two
   ways to add a person, two reversals of a top-up.
3. **No read answers "what hangs on this?"** Before an erasure, a demotion, a merge, a deletion of a plan: the operator
   walks five screens. One operation per record kind would carry half of these walks.
4. **The clocks are independent** ([order and time](order-and-time.md)): hold, order, link, receipt. Each is right alone.
5. What an auditor cannot follow: invitations, returns, refund decisions, publications ([side effects](side-effects.md)).
