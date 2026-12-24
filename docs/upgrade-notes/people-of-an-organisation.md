---
kind: migration
action: none
---

An operator who acts in one organisation sees that organisation's people, and no account (#222, D-013). **An
instance with one organisation is not affected:** its operators act in the instance's own, and see everybody as before.

Three migrations:

- `20270127090000_people_of_an_organisation` adds the table `person_introductions` and a nullable
  `remarks.organization_id`. Notes written before have none and stay the instance's: an organisation does not see
  them.
- `20270127090001_commerce__order_customer_acted_at` adds `orders.customer_acted_at` and fills it for the orders an
  account placed at the checkout. It writes those rows once; on a long orders table it takes a while.
- `20270127090002_commerce__orders_organization_user_index` builds an index on `orders`, `CONCURRENTLY` and alone in
  its migration. If it is cut off it leaves an invalid index behind: drop
  `orders_organization_id_user_id_idx` and run the upgrade again.

**In an instance with several organisations, before upgrading:**

- An operator who must work with accounts (correct one, merge two, erase, impersonate, give groups, credit a
  wallet, send a broadcast) needs to act in the instance's own organisation, or hold the permission for every
  organisation (`users:manage@all_orgs`). A role inside one organisation answers 403 there from now on.
- An order an operator wrote before the upgrade and its customer paid online does not tie that person: they appear at
  the next thing they do themselves.
