---
id: DELETE /admin/shipping/rates/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/shipping-zones-and-rates.test.ts
dependsOn:
  - POST /admin/shipping/rates
settings: []
i18n: error messages only
notes: "🔴 No rate is NOT a free rate — the method drops out of the offers entirely, which is the opposite of a zero rate. A concurrent double delete answers 500 (#842)."
perf:
  notBenchable: "the rate is gone after the first request, so every other one takes the 404 path — the harness's 99%-2xx floor refuses the record"
---

# DELETE /admin/shipping/rates/{id} — un-pricing a pair

- **Tier:** 4 · **Auth:** admin (`shipping.destroy` ← `shipping:manage`)
- **Test:** `test/endpoint/admin/shipping-zones-and-rates.test.ts`

## 🔴 Absent and zero are one row apart and mean opposite things

Deleting a rate does not make the method free for that zone. It removes the method from the offers
**entirely**: `resolveShippingOffers` finds no rate for the (method, zone) pair and the method is not
offered.

S1 asserts the offers list goes from one entry to none. Its counterpart is S2 in the create document,
where a rate of `0` is offered at zero — the EU-free promise. An operator who deletes a rate intending
"this is now free" has silently stopped shipping there, and no error is raised at any point. The two
scenarios are deliberately written in the two documents so that whoever reads either finds the other.

## The cascade runs the other way

A zone takes its rates with it; a rate takes nothing. S2 asserts both the method and the zone survive,
which is the property that would break if somebody made the relations symmetric.

## 🔴 The loser of a race gets a 500 (#842)

`deleteShippingRate` reads the rate and then calls `deleteRate`, whose `prisma.shippingRate.delete`
throws **P2025** when the row went in between. Observed as `[204, 500]` without whole-file contention.

So the scenario is written twice: **S5** through the API, skipped against #842, and **S4** on the
repository call, deterministic and green. Note the contrast one file over: the rate **create** survives
the same race, because `createShippingRate` catches its unique violation. Two functions in one file,
one guarded and one not.

| #   | Given / When                                           | Then                                                                              | Class              |
| --- | ------------------------------------------------------ | --------------------------------------------------------------------------------- | ------------------ |
| S1  | 🔴 a priced (method, zone) with one live offer         | 204; the row is gone and the offers list drops to **empty** — not to a free offer | happy + round-trip |
| S2  | the same delete                                        | the method and the zone both survive it                                           | round-trip         |
| S3  | DELETE the same id again; and an id that never existed | 404 both, and the two envelopes are equal byte for byte                           | notfound           |
| S4  | 🔴 the repository's own delete on a vanished row       | it rejects with a raw Prisma `P2025` that nothing maps                            | conflict           |
| S5  | 🔴 two DELETEs of one id, concurrently                 | one 204 and one **404** — **skipped, #842** (today `[204, 500]`)                  | conflict           |
| S6  | no cookie; then an admin without `shipping:manage`     | 401, 403, and the rate is still there after both                                  | unauth + forbidden |

**Not applicable:** `validation` (no body; any path string is well-formed), `list`, `ownership`
(instance-wide by ruling), `feature-gate`, `locale`, `pii`, `ratelimit` (admin default tier).
