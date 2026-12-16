# IDEA-81.1 — Wallet amounts as 64-bit integers

> Carried over from the previous tracker: issue 1406, opened 2026-10-12. Labels: area::api-contract, area::auth-2fa, area::dx, area::notifications, area::ops, area::payments, area::wallet, type::idea.

> **Raised during:** M81 — Real-time Delivery and Services for a Second Product · **Breakdown:** [`docs/milestones/M81-real-time-and-services-for-a-second-product.md`](../blob/main/docs/milestones/M81-real-time-and-services-for-a-second-product.md)

## The idea

Wallet amounts as 64-bit integers** — **deferred.** A rewrite of the ledger's tables and a change of every amount in the API from a number to a string. A balance tops out at 2,147,483,647 minor units; T81.10 refuses a movement before it overflows, with a key. Back when a project's real balances approach the limit.

## Decision

- [ ] Approved into a milestone — target:
- [x] Deferred — revisit after: a project's real balances approach 2,147,483,647 minor units
- [ ] Declined — reason:
