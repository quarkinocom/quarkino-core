# IDEA-81.6 — An optional dependency between modules

> Carried over from the previous tracker: issue 1411, opened 2026-10-12. Labels: area::api-contract, area::auth-2fa, area::dx, area::notifications, area::ops, area::payments, area::wallet, type::idea.

> **Raised during:** M81 — Real-time Delivery and Services for a Second Product · **Breakdown:** [`docs/milestones/M81-real-time-and-services-for-a-second-product.md`](../blob/main/docs/milestones/M81-real-time-and-services-for-a-second-product.md)

## The idea

An optional dependency between modules** — **deferred.** D81.4: `payments` depends on `wallet`. Back when a module is asked for without the one it adds to.

## Decision

- [ ] Approved into a milestone — target:
- [x] Deferred — revisit after: a module asked for without the module it adds to
- [ ] Declined — reason:
