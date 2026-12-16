---
id: POST /cart/reserve
auth: public
feature: cart
test: test/endpoint/cart/reserve.test.ts
dependsOn:
  - POST /cart/lines
settings:
  - reserve_enabled
  - reserve_ttl_hours
i18n: n/a
notes: "🔴 The loser of a race must leave NO Reservation row — asserted with two baskets, not by reserving twice from one, which since #1137 keeps the hold. A per-type reservation rule reaches this door since #854; the legacy global setting is still the fallback, and the type rule beats it."
---

# POST /cart/reserve — scenarios

- **Auth:** public (`authenticateOptional`) · **Feature:** `cart`
- **Settings:** `reserve_enabled`, `reserve_ttl_hours` — a per-type sale rule, falling back to the legacy global row (see below)
- **Test:** `test/endpoint/cart/reserve.test.ts`

## 🔴 The loser must leave nothing behind

This is the endpoint where two customers genuinely collide. The refusal has two halves and only one
is a status code: the loser gets a 409, **and** the loser leaves no `Reservation` row. A rolled-back
transaction that still wrote a row would surface months later as a piece nobody can buy and nobody
is holding, with no way to tell it from a legitimate hold.

S3 asserts that with **two baskets**, not by reserving twice from one. Those are different
mechanisms: the same basket meets "this piece is already reserved — by me", which proves nothing
about contention. The bundle's acceptance criterion names the two-basket form for exactly this
reason.

## 🔴 S3 had to be strengthened, because 409 is ambiguous here

An empty basket is **also** a 409 (`cart.empty`). So a version of S3 that asserted only the status
would pass even if the contested piece had been quietly pruned out of the loser's basket before the
reserve ran — a green test describing a shop that silently drops what a customer is trying to buy.
S3 therefore asserts the _message_: `"One or more pieces are no longer available to reserve."`

(As it happens `resolveActiveLines` prunes only `sold`, not `reserved`, so the piece does stay. The
point is that the scenario must not depend on that being true.)

## 🔴 What actually guarantees one hold per piece — measured

The service refuses an unavailable piece via a guarded conditional update. Deleting that refusal
does **not** produce a double booking: it produces a **500**, because
`reservations_one_active_per_unit` — a partial unique index — refuses the second row.

That is worth writing down, because it inverts the obvious reading of the code. The service check is
the polite half; the index is the guarantee. Anyone tempted to relax the service-level guard for
performance should know they are removing the thing that turns a database error into a 409, not the
thing that prevents the double booking.

**Measured:** replacing `if (!(await moveUnitAvailability(...))) throw new UnavailablePiece(id)`
with an unchecked call turns S3 and S4 red, S3 with a 500. (S7 no longer reaches the move since #1137: a piece the basket holds is kept first.)

## 🔴 All-or-nothing, and the trap in testing it

`reserveManyAtomic` takes the pieces in sorted order in one transaction and throws on the first
unavailable one. S4 puts a free piece and a contested piece in one basket and asserts the free piece
is **still on the shelf** afterwards — a partial hold would withdraw it from everyone else while
holding nothing worth having.

The trap: once a rival holds a piece, **adding** that piece to a second basket is itself a 409. So a
basket for this scenario can only be assembled _before_ the rival's hold. Written the other way
first, the reserve returned 200 — because the contested piece had never made it into the basket —
and read exactly like a missing all-or-nothing guard.

## A per-type reservation rule reaches the cart — #854 fixed

`reserveCart` called `getReservationConfig()` with **no type key**, and
`resolveSaleRules(undefined)` never reads a content type's `config` at all — so the whole `type rule`
step of the chain was skipped and a rule written on the `product` type had no effect here. The call
sat **three lines above** a `buildPriceContext({ typeKey: PRODUCT_TYPE_KEY, … })` that already had
the key.

🔴 **That is worse than a setting that does not exist.** §3.1 of the wave's breakdown establishes that
an operator CAN write the rule: the panel stores it and reads it back exactly as typed. A control
that stores, reads back and does nothing is one an operator has every reason to trust. This bundle's
own fixtures were written the type-rule way first and the reserve went on succeeding with
reservations "off", which reads exactly like a missing guard — the note that used to stand here said
so, and flagged it rather than filing it.

**Both cart doors now pass `PRODUCT_TYPE_KEY`**, and so does a third the issue did not name:
`checkout.service.ts` resolved the TTL for the holds it places without a type key too, so one shop
could have held a piece for 48 hours at checkout and 2 hours at the reserve button, with one rule
written.

**Why that key and not the entry's own type.** `placeReservation` has a `productEntryId` and could
resolve the entry's own content type, which is more precise for one piece. It is still wrong: every
other commerce reader on this path resolves against `PRODUCT_TYPE_KEY` — the price context, shipping,
the wallet, coupons — and `reserveCart` holds a basket **all-or-nothing**, so it must choose one rule
however many types its lines span. Per-entry resolution would have built the two-doors-disagree
defect back in.

**The chain is asserted in order, not just at its ends.** A type rule of 5 hours beside a legacy row
of 2 answers **5** — with only one lever set, "the type rule works" and "the legacy row works" are
the same observation. And the legacy row still governs a shop that has never written a rule, which is
what keeps the repair additive for every existing instance.

## 🔴 Reserving again is not a refusal (#1137)

A basket that already holds its pieces used to be refused when it reserved them again: a **409**
reading "One or more pieces are no longer available to reserve". The unit was `reserved`, so the move
from `in_stock` failed, and the buyer was told they had lost a one-of-one piece they were holding. A
double click, a retried request and a return to the basket all got that answer. Found by the #1134
benchmark: 3 869 repeats, all 409, against a cart holding all five of its pieces.

A piece this basket already holds is now **kept**: the reservation is not refused, not duplicated, and
not **extended**. Extending is the operator's action (`POST /admin/reservations/{id}/extend`). A Reserve
button that extended the hold would let a one-of-one piece be held for ever, one press every two days.
`holdCartForCheckout` has kept an own hold since it was written; this is the same rule at the other
door.

A reserve that loses the conditional move to the SAME basket's concurrent request reads again and
finds the hold that request committed. Another basket's hold is still a 409 (S3, S4).

🔴 **S12 does not prove the re-check; S13 does.** Two injected requests from one basket mostly run
one after the other, and the second's first read already sees the hold, so S12 stayed green with the
re-check removed, three runs out of three. S13 builds the interleaving: a rival transaction moves the
unit and writes this basket's hold without committing, the reserve reads before that commit, and its
conditional move waits on the row lock until the test sees it blocked (`pg_blocking_pids`) and
commits.

## 403 and 404 are different refusals

`reserve_enabled: false` is a **403**: the endpoint exists and the shop has turned the behaviour off.
The `cart` feature being off is a **404**: the feature is not installed and hides its existence
(M23 D3). S8 and S10 assert them separately because collapsing them would lose the distinction that
tells an operator which switch they are looking for.

| #   | Given / When                                                              | Then                                                                                                            | Class              |
| --- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | a basket of one free piece                                                | 200; an ACTIVE hold on the row; the body still reads as a cart                                                  | happy + round-trip |
| S2  | 🔴 the same, inspected across all three surfaces                          | the hold is `exclusive`/qty 1 and owned by this cart; the **unit** is `reserved`; the entry's projection agrees | round-trip         |
| S3  | 🔴 two baskets holding one piece; the second reserves after               | 409 naming _unavailable to reserve_ (not _empty_); exactly ONE row, the winner's                                | conflict           |
| S4  | 🔴 a basket of one free + one already-held piece                          | 409; the free piece has **no** hold and is still `in_stock`                                                     | conflict           |
| S5  | a second input — a basket of two free pieces                              | 200; two ACTIVE holds                                                                                           | happy + round-trip |
| S6  | an empty basket                                                           | 409 `cart.empty`; nothing held                                                                                  | conflict           |
| S7  | 🔴 the same basket reserved twice                                         | 200 both times; exactly one hold, the same row, its `expiresAt` unmoved (#1137)                                 | idempotency        |
| S8  | 🔴 `reserve_enabled: false` (global setting)                              | **403**; nothing held                                                                                           | feature-gate       |
| S9  | `reserve_ttl_hours: 2`                                                    | the hold expires ~2h out, not on the 48h default — the number came from configuration                           | round-trip         |
| S10 | 🔴 the `cart` feature switched off                                        | **404**; nothing held                                                                                           | feature-gate       |
| S11 | 🔴 a held basket gains a free piece and reserves again                    | 200; the held piece keeps its row and its expiry; the new piece is held (#1137)                                 | idempotency        |
| S12 | 🔴 two reserves from one basket at once                                   | 200 both; one ACTIVE hold per piece (#1137)                                                                     | idempotency        |
| S13 | 🔴 the same basket's race, forced: a rival transaction holds the row lock | 200; the loser keeps the hold the winner committed, one ACTIVE row (#1137)                                      | concurrency        |

**Not applicable:** `validation` (no body, no params), `unauth`/`forbidden` in the capability sense
(public — S8 is a settings refusal, not an authorisation one), `notfound` (no id in the path),
`ownership` (S3 and S4 carry it: the contention _is_ the ownership question here), `list`, `locale`,
`pii` (the response is a cart — `GET_cart.md` S11/S12), `ratelimit` — every endpoint here is rate-limited by the `public-unauthenticated` tier (100/minute, keyed by IP, `src/config/rate-limit-tiers.ts`); none declares a bespoke limit and none is in `METERED_ENDPOINTS`. Not asserted by exhausting it: the limiter's state is not reset between tests the way the database is, so 101 requests would leave every later scenario in the file sharing a spent allowance.

Worth revisiting separately: a hold takes stock off the shelf, and 100 holds a minute from one address is a denial-of-inventory budget rather than a browsing one.
