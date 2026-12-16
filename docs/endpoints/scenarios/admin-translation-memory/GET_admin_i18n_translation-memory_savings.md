---
id: GET /admin/i18n/translation-memory/savings
auth: admin
feature: "—"
test: test/endpoint/admin/translation-memory.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "🔴 A record, not an estimate: each serve froze what it avoided at that day's price. And the figure is instance-wide, not the caller's organisation (#988)."
---

# GET /admin/i18n/translation-memory/savings — scenarios

- **Auth:** admin (`content.*.view` ← `content:manage`)
- **Test:** `test/endpoint/admin/translation-memory.test.ts`

## A record, not an estimate

This is the number an operator quotes when asked whether the translation memory was worth building, so
where it comes from is the whole design. Each memory serve wrote a `MEMORY_HIT` row into the usage
ledger carrying `avoidedCostMinor` **frozen at that day's price** (D61.2), and this endpoint sums those
rows over a window. It does not multiply today's price list by a unit count.

The difference is testable without touching a provider: seed two rows with the **same** `units` and
**different** `avoidedCostMinor`, as a price change between two serves would leave them. A summing
endpoint reports their total; a recomputing one reports twice one number. That is S1, and it is the
cheapest possible proof of AC 2 at this level — the _freezing_ itself belongs to
`recordMemoryServe` and is asserted in `test/integration/translation-memory.test.ts` under
"freezes each serve's avoided cost at its own day's price".

## Honesty of the economics: only a serve that reached a sister counts

A saving is a translation the instance did not buy **and** a sister that exists. The ledger is what
keeps that honest: `recordMemoryServe` is not called when the sister write failed, so a serve that
reached nobody leaves no row — and this endpoint counts `outcome: "MEMORY_HIT"` only. An ordinary
purchase (`outcome: "OK"`), even one that happens to carry an `avoidedCostMinor`, is not a saving and
must not appear. S4 asserts that, because the two row kinds live in the same table and the filter is
one string.

## Per currency, because an instance can have two providers

`avoidedByCurrency` is grouped, not totalled. A domestic and a foreign provider bill in different
currencies, and adding those numbers would produce a figure in no currency at all. Two providers is the
programme's intended shape (the metered-provider policy), so the grouping is not hypothetical.

## 🔴 The figure is the instance's, not the caller's (#988)

The list endpoint next door is narrowed to the acting organisation and its description says so. This one
takes no organisation: `memorySavings(days)` groups `ModelUsage` by currency with
`where: { outcome: "MEMORY_HIT", createdAt: { gte: since } }` and nothing else. So a tenant operator
reads every organisation's serves, units and avoided cost.

It is a **declared** instance scope rather than an oversight — `ModelUsage` is `scope: "instance"` in
`scoped-tables.ts`, whose note says the organisation column is "never used to narrow a read", which is
why the scope registry does not flag it. But the reason recorded there is about the spend **alerts**,
which are an instance control; this is the only endpoint where that decision reaches a tenant-facing
read. #988 carries the two ways to settle it. S9 asserts what the code does today, under a name that
says it is the reproduction.

## Nothing here can spend anything

AC 4, and it is two claims. Neither endpoint is in `METERED_ENDPOINTS`, so neither sits in the
`metered` tier — asserted against the config rather than assumed. And the read works with every
provider disabled and every breaker open, because it reads a ledger and never asks a vendor anything:
the figures are a record of what already happened, and an outage cannot change them.

## Scenarios

| #   | Given / When                                                                     | Then                                                                                                         | Class      |
| --- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ---------- |
| S1  | Two `MEMORY_HIT` rows, same `units`, different frozen `avoidedCostMinor`         | 200 whose `avoidedCostMinor` is their **sum** — a recomputation at today's price could not produce it (AC 2) | happy      |
| S2  | Rows in two currencies                                                           | 200 with one entry per currency, each summed apart — never one meaningless total                             | happy      |
| S3  | A `MEMORY_HIT` row older than the window                                         | 200 excluding it: the window is real, and `windowDays` echoes what was asked                                 | edge       |
| S4  | An `outcome: "OK"` row carrying an `avoidedCostMinor`, beside a `MEMORY_HIT` row | 200 counting only the `MEMORY_HIT` — a purchase is not a saving                                              | edge       |
| S5  | An empty ledger                                                                  | 200 `{ serves: 0, unitsServed: 0, avoidedByCurrency: [] }` — zero, not an absent field                       | happy      |
| S6  | No `days`                                                                        | 200 with `windowDays: 30` — the documented default                                                           | happy      |
| S7  | `days=1` and `days=365`                                                          | 200 both — the bounds are inclusive                                                                          | edge       |
| S8  | `days=0`; `days=366`; `days=1.5`; `?foo=1`                                       | 400 `REQUEST_VALIDATION` each — refused, never clamped (AC 3)                                                | validation |
| S9  | A `MEMORY_HIT` row in another organisation                                       | 🔴 200 whose total **includes** it — instance-wide, not the caller's own (#988)                              | ownership  |
| S10 | Every translation provider disabled and every breaker open                       | 200 with the same figures, and no `ModelUsage` row written by the read (AC 4)                                | round-trip |
| S11 | The endpoint ids, against `METERED_ENDPOINTS`                                    | Neither read is metered — asserted against the config, not assumed (AC 4)                                    | ratelimit  |
| S12 | POST, PATCH, PUT and DELETE on this path                                         | 404 from the router — the memory has no write surface                                                        | edge       |
| S13 | No cookie; a garbage token; a signed-in customer                                 | 401, 401, 403                                                                                                | unauth     |
| S14 | An admin whose role does not hold `content:manage`                               | 403                                                                                                          | forbidden  |

**Not applicable.** `notfound` — nothing is addressed by id. `conflict`, `round-trip` for a write — no
write surface. `list` — the response is one object; `avoidedByCurrency` is bounded by the number of
currencies the instance's providers bill in, which is why it carries no pagination envelope. `pii` — the
response is four aggregates and carries no text and no actor. `locale`, `feature-gate` — none declared.
