# D-013 — Whose people an operator sees

- **Status:** accepted on 2026-12-24, by the maintainer's decision that an operator of one
  organisation sees their own customers only.
- **Author:** Quarkino Core maintainers
- **Date:** 2026-12-24
- **Issue:** quarkinocom/quarkino-core#222

## The question

One instance can hold several organisations: a marketplace's sellers, a group's branches. A person
has one account in it and buys from any of them, so `User` carries no organisation
(`src/services/authz/scoped-tables.ts`). Every other record an operator reads belongs to an
organisation, and is narrowed by it. The account was not: an operator with `users.list` in one
organisation read every account of the instance, with its address, its phone and when it last signed
in.

What may an operator of one organisation see of a person, and what decides it?

## The decision

1. **An organisation sees the people who have done something there, signed in as themselves.** An
   order placed or paid, a piece in their own basket, a request to be told when one is back, a form, a case, a review or a comment, a
   message to the helpdesk, an accepted invitation. And whoever its operators entered as a new
   account that nobody held before (`person_introductions`).
2. **An operator cannot make that relation.** It opens a person's page, so whoever could make one
   could open every account. A draft or a desk order, a ticket opened for somebody, a payment
   recorded by hand, a payment link opened by whoever holds it, a granted membership and an
   invitation nobody accepted tie nobody. `Order.customerActedAt` holds the difference for an
   order, and `test/integration/person-reach.test.ts` tries each way.
3. **They see the name, and the contact details their own organisation's records hold.** The
   account's own address, phone, language, status, sign-up and last sign-in are never read for
   them, and a search by an address the organisation does not hold answers as for one nobody has.
   A person without a name is listed as "Unnamed account" and a short reference, not by the first part
   of their address; so is an operator of the instance or of another organisation.
4. **The people have a page of their own.** `GET /admin/people` answers the acting organisation's,
   the same whoever asks. `/admin/users` and everything under it is for whoever speaks for the
   instance: acting in its own organisation, or holding the permission `@all_orgs`.
5. **What acts on the person everywhere is the instance's too:** the account's own fields, its
   sessions, roles, identities, address book, merge, erasure and impersonation, its groups, tax
   profile and labels, wallets, broadcasts, newsletter subscribers, the export and import of
   customers.
6. **An instance with one organisation does not change.** Its operators act in the instance's own
   organisation, and speak for it.

7. **A payment is its organisation's too.** The payments queue named the payers of every
   organisation to any operator who might list the orders of one. `PaymentTransaction` was
   the instance's ledger, by the record of #703: it points at an order or at a wallet's
   top-up by two strings, and no one scope fits both. Two things have changed since. A
   wallet is decided to be the instance's (5, above), so a top-up's answer is known; and a
   list cannot be narrowed by what a row does not say. So the row carries
   `organization_id`, written where the payment is made, from what the record's kind
   answers (`PayableKind.organizationOf`, which no kind may leave out), and null is the
   instance's. The ways to pay stay the instance's, with the gateway's account behind them.

## Why not the other ways

- **An organisation on the account.** One person buys from two sellers. Either the second cannot
  see their own customer, or the person has two accounts, two passwords and two order histories.
- **One operation that answers less to some.** The users list was first narrowed in place: twenty
  reads, each with its own rule, and a schema holding every field of the account. The day somebody
  adds a field to it, a seller sees it. A page whose schema never held the account's fields cannot
  show one, and one refusal is proved by walking the routes.
- **Asking each payment's record at every read.** A payment would never disagree with its order,
  and a list would join a table per kind, the kinds of modules included, or read a page and throw
  rows away. An order never changes organisation, so the copy cannot go stale
  (`test/integration/payment-organization.test.ts` holds that).
- **A table of people per organisation, kept as they act.** It would make the list a plain read. It
  would also be a second answer to "who is a customer", written by every module on every act, and
  wrong wherever one forgot. What a module declares instead (`personRelations`) is one SELECT over
  the records themselves, and it answers who, since when, by which address, and what a search finds.

## What it costs

- The list reads the organisation's own orders, forms, cases, posts and conversations each time.
  Measured with 100,000 people, 200,000 orders and 200,000 payments between two organisations
  (median, on a desktop, from inside the process):

  |                                                            | An organisation of 60 people | One of 100,000 |
  | ---------------------------------------------------------- | ---------------------------- | -------------- |
  | May this person be seen, asked before every page about one | 4 ms                         | 4 ms           |
  | One person                                                 | 9 ms                         | 9 ms           |
  | The addresses of a page of twenty                          | 5 ms                         | 5 ms           |
  | The list, a page                                           | 13 ms                        | 669 ms         |
  | A search                                                   | 6 ms                         | 1.1 s          |
  | Its payments, a page                                       | 2 ms                         | 35 ms          |

  So a small organisation does not pay for the size of the instance. One with a hundred thousand
  customers of its own waits for its list, and a stored list is the thing to weigh again then.

- A customer who bought as a guest is seen once they sign in with the basket they bought from: its
  token shows that they placed the order. One who signs in from another device is not, until they do
  something signed in; their order is seen, as before. That the address on an order is theirs is
  never enough: a seller can type anybody's.
- An operator's first sale to somebody who has an account and has never dealt with the organisation
  is made out to the address. The desk says that an account exists and no more, thirty times an
  hour for one operator, and each answer is on the audit log.
- Entering somebody in the instance's own organisation is not recorded as an introduction: its
  operators see every account.
- In the instance's own organisation a membership ties nobody, for a trigger enrols every account
  there.

## Adding to it

A module whose records name a person adds a relation to its `personRelations`, and marks a row `ties`
only where the person made it. A list that shows a person's address asks `emailsShownTo`. A new read
is walked by `test/endpoint/_meta/person-walk.test.ts` the day it exists: it plants two people and
reads every `GET` under `/admin` as an operator holding every permission in one organisation.

`test/endpoint/_meta/other-organisation-walk.test.ts` is the wider one: a row of every model that
holds personal data or money, by the privacy registry, stands outside the operator's organisation,
and every read and every write that takes an id is tried with it. A new model is planted from the
schema; a new id in a path is named in `other-organisation-slots.ts`, or the test fails.
