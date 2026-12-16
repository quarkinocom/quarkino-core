# `assignOrderNumber`'s exemption rests on a disproved premise

The one row #1063's audit flagged as unsettled, now settled. A one-entry text correction: no
code changes, no behaviour change, no exemption removed.

## The claim, and why it mattered

> "…and reached only through the desk's own **organisation-narrowed read** — narrowing again
> would mean a legitimate finalisation silently leaving the order on its `DRAFT-` number."

The second half is sound and is kept: narrowing the write again would break a legitimate
finalisation. The first half is a load-bearing safety claim, and it is false.

## The chain, measured

`assignOrderNumber` has exactly **one** caller, so "reached only through the desk's" is
accurate. Every other link is not:

| link                                                               | narrowed?                                                                                      |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| `POST /admin/orders/{id}/finalise` → `postAdminFinaliseDraftOrder` | passes `request.params.id` and an actor of `{adminUserId, capabilities}` — **no organisation** |
| `finaliseDraftOrder(orderId, …)` → `loadDraft(orderId)`            | —                                                                                              |
| `loadDraft` → `findOrderById(orderId)`                             | **no** — the function #1052 measured                                                           |

🔴 **Two exemptions each resting on the other being safe.** `assignOrderNumber` is exempt
because the desk narrows first; the desk's narrowing is `findOrderById`, which is exempt two
entries below because _"eleven callers … all of which act as the system or as the buyer, never
as an organisation"_ — and `order-desk.service.ts` is one of those callers. Neither entry is
checked by the other, and following either one outwards lands on the other.

## The contrast is inside one controller

`admin-order.controller.ts` narrows by organisation in four places and not in the fifth:

| handler                                                 | organisation    |
| ------------------------------------------------------- | --------------- |
| `getAdminOrders` (list)                                 | ✅ narrowed     |
| `postAdminDraftOrder` (create a draft)                  | ✅ narrowed     |
| `getAdminDeskPieces`, `getAdminDeskCustomers` (lookups) | ✅ narrowed     |
| `postAdminFinaliseDraftOrder` (**finalise — a write**)  | ❌ not narrowed |

So a draft can only be **created** in the acting organisation, and **finalised** in anyone's —
four scoped call sites away in the same file. That is #1053's thesis with the enumerating and
acting surfaces in one screen.

## What this MR does and does not claim

It corrects the map's text and nothing else. The exemption stays: the write is deliberately
unnarrowed for the reason the entry gives, and that reason is untouched. What is withdrawn is
the claim that something upstream had already narrowed it.

**I did not drive this one.** #1052 already drove cross-organisation order writes at runtime
(`shipTo` replaced, lines added, `totalCents` moved, a line deleted); the question put to me was
whether this justification holds, and that is settled statically and decisively by the three
links above. A `finaliseDraftOrder` reproduction needs a complete valid draft — lines, consent,
a bookable slot — and would demonstrate what #1052 has already demonstrated. Someone should
drive it before the fix is designed; I am not claiming to have.

## Verified

As printed:

```
typecheck                              exit:0
lint                                   exit:0
test/endpoint/_meta/   Test Files  21 passed (21)
                       Tests  155 passed (155)   exit:0
```

Text only — no assertion added or changed, so the count is unmoved from !267's 155.
