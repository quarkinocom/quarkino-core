---
id: DELETE /admin/shipping/zones/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/shipping-zones-and-rates.test.ts
dependsOn:
  - POST /admin/shipping/zones
  - POST /admin/shipping/rates
settings: []
i18n: error messages only
notes: "🔴 Its rates CASCADE away with it (issue AC 3), and the public offers endpoint stays 200. A concurrent double delete answers 500 (#842)."
perf:
  notBenchable: "the zone is gone after the first request, so every other one takes the 404 path — the harness's 99%-2xx floor refuses the record"
---

# DELETE /admin/shipping/zones/{id} — withdrawing from a place

- **Tier:** 4 · **Auth:** admin (`shipping.destroy` ← `shipping:manage`)
- **Test:** `test/endpoint/admin/shipping-zones-and-rates.test.ts`

## 🔴 It takes the price table with it (issue AC 3)

`ShippingRate.zone` is declared `onDelete: Cascade`, so deleting a zone deletes **every rate on it**,
for every method, with no confirmation step and no undo. The bundle's third acceptance criterion asks
whether this is refused or cascaded "per contract"; the answer this codebase gives is cascaded, and S2
asserts it rather than leaving the reader to infer it from the schema.

The half that matters more is what the customer sees. A zone deleted mid-session must not leave the
public resolver failing, and S2 asserts `GET /shipping/offers` answers **200 with an empty offer
list** afterwards — not a 500, and not a stale price. `matchZone` returning `null` is "no offers",
which is a documented outcome and not an error.

Compare the neighbouring deletes, which sit at three different points on the same scale:

| Delete                                             | Reaches                                       |
| -------------------------------------------------- | --------------------------------------------- |
| `DELETE /admin/shipping/rates/{id}`                | one row                                       |
| `DELETE /admin/shipping/methods/{methodId}/window` | the calendar only; slots and bookings survive |
| **`DELETE /admin/shipping/zones/{id}`**            | **every rate on the zone**                    |
| `DELETE /admin/shipping/slots/{slotId}`            | every booking ever made on the slot           |

## 🔴 The loser of a race gets a 500 (#842)

`deleteShippingZone` reads the zone with `findZoneById` and then calls `deleteZone`. When the row goes
in between, `prisma.shippingZone.delete` throws **P2025** and nothing maps it to the documented 404.

Unlike the campaign twin this does **not** need whole-file contention — two plain concurrent requests
produced `[204, 500]`. So the scenario is written twice: **S5** through the API, skipped against #842,
and **S4** on the repository call itself, which is deterministic, green, and asserts the raw Prisma
error a concurrent loser actually lands on.

| #   | Given / When                                           | Then                                                                                | Class              |
| --- | ------------------------------------------------------ | ----------------------------------------------------------------------------------- | ------------------ |
| S1  | a zone with no rates                                   | 204 with an empty body; the row is gone and the list total drops                    | happy + round-trip |
| S2  | 🔴 a zone with a method and a rate on it               | 204; the rate is **gone**, and `GET /shipping/offers` answers 200 with `offers: []` | round-trip         |
| S3  | DELETE the same id again; and an id that never existed | 404 both, and the two envelopes are equal byte for byte                             | notfound           |
| S4  | 🔴 the repository's own delete on a vanished row       | it rejects with a raw Prisma `P2025` that nothing maps                              | conflict           |
| S5  | 🔴 two DELETEs of one id, concurrently                 | one 204 and one **404** — **skipped, #842** (today `[204, 500]`)                    | conflict           |
| S6  | no cookie; then an admin without `shipping:manage`     | 401, 403, and the zone is still there after both                                    | unauth + forbidden |

**Not applicable:** `validation` (no body; any path string is well-formed), `list`, `ownership`
(instance-wide by ruling), `feature-gate`, `locale`, `pii`, `ratelimit` (admin default tier).
