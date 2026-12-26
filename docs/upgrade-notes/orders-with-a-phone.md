---
kind: migration
action: none
---

An order may have no email. `orders` and `claims` get a `phone` column and lose the NOT NULL of
`email`; a CHECK holds that at least one of the two is there. `legal_documents` gets `buyer_phone`,
and `download_grants.email` may be null. Nothing is rewritten and no row changes: an order placed
before keeps its email and has no `phone`, since the number on its delivery address may be the
recipient's and not the buyer's.

Nothing changes for guests until the setting `checkout_guest_contact` is moved from `email` to
`phone` or `either`. An account with a confirmed phone and no email can now buy without giving one.
Such a buyer is told of their order by text only where the order events are routed to one: the text
routes are off until an operator turns them on.

New invoices and credit notes are sealed with version 2 of the document hash, which covers the
buyer's phone; the documents already issued are still checked with the version they were sealed
with. For a client the change is one of type: an order's `email`, and an invoice's
`customer.email`, are `string | null` (`docs/api-versioning.md`).

**Going back to the release before** works while every order and every return has an email. Once somebody
has bought with a phone alone it is not promised: the older release was built for an email on each of them,
and reading such an order there has not been tried. Before turning phone-only buying on, be sure of this
release; after it, restore the backup taken before the upgrade rather than running the older image.
