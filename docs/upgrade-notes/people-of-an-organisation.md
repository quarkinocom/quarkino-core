---
kind: migration
action: none
---

An operator who acts in one organisation sees that organisation's people, and no account (#222, D-013). **An
instance with one organisation is not affected:** its operators act in the instance's own, and see everybody as before.

Eight migrations:

- `20270203090000_people_of_an_organisation` adds the table `person_introductions` and a nullable
  `remarks.organization_id`. Notes written before have none and stay the instance's: an organisation does not see
  them.
- `20270203090001_commerce__order_customer_acted_at` adds `orders.customer_acted_at` and fills it for the orders an
  account placed at the checkout. It writes those rows once; on a long orders table it takes a while.
- `20270203090002_commerce__orders_organization_user_index` builds an index on `orders`, `CONCURRENTLY` and alone in
  its migration. If it is cut off it leaves an invalid index behind: drop
  `orders_organization_id_user_id_idx` and run the upgrade again.
- `20270203090003_payments__transaction_organization` adds a nullable `payment_transactions.organization_id`.
- `20270203090004_commerce__order_payments_organization` gives every order's payment its order's organisation, and
  fails if one is left that disagrees. It writes each of those rows once.
- `20270203090005_payments__transaction_organization_index` builds an index on `payment_transactions`,
  `CONCURRENTLY` and alone. If it is cut off, drop `payment_transactions_organization_id_created_at_idx` and run the
  upgrade again.
- `20270203090006_remarks_organization_validated` and `20270203090007_payments__transaction_organization_validated`
  check the two new references against the rows there are, without blocking a write.

**In an instance with several organisations, before upgrading:**

- An operator who must work with accounts (correct one, merge two, erase, impersonate, give groups, credit a
  wallet, send a broadcast) needs to act in the instance's own organisation, or hold the permission for every
  organisation (`users:manage@all_orgs`). A role inside one organisation answers 403 there from now on.
- Wallet top-ups by bank transfer, the payment methods, and who may use a label are worked from the instance's own
  organisation too.
- A module of yours that declares a payable kind must say `organizationOf`, or the instance does not start.
- A guest's order that was joined to an account before the upgrade does not tie its buyer. One joined after it does,
  where the buyer signs in with the basket they bought from.
- An order an operator wrote before the upgrade and its customer paid online does not tie that person: they appear at
  the next thing they do themselves.

**What every organisation shares.**

What every organisation shares is changed by the instance's own operators only (#222). **An instance with one
organisation is not affected.**

In an instance with several, an operator whose role is inside one organisation can no longer change these, and gets
403 `organization.instance_only`; they still read them:

- **roles and what they hold.** Giving a member of their own organisation a role that exists is unchanged;
- tax classes and rates, shipping, currencies, places, customer groups, price lists, campaigns, wallet top-up amounts;
- redirects, menus, terms documents, profile fields, upload policies, labels;
- features, notification channels, events, texts and reminders, the order workflow, stock reasons, service clients.

Before upgrading, find who keeps these today. They need to act in the instance's own organisation, or to hold the
capability for every organisation (`settings:manage@all_orgs`).
