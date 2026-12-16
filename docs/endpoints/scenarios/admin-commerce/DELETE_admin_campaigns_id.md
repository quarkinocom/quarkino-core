---
id: DELETE /admin/campaigns/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/campaigns.test.ts
dependsOn:
  - POST /admin/campaigns/
settings: []
i18n: error messages only
notes: "🔴 A concurrent double delete answers 500, not 404 (#842) — the repository throws a raw P2025 and nothing maps it. Deleting a campaign leaves nothing behind, unlike deleting a coupon."
perf:
  notBenchable: "the row is gone after the first request, so every other one takes the 404 path — the harness's 99%-2xx floor refuses the record"
---

# DELETE /admin/campaigns/{id} — calling a sale off

- **Tier:** 4 · **Auth:** admin (`coupons.destroy` ← `coupons:manage`)
- **Test:** `test/endpoint/admin/campaigns.test.ts`

## It really does leave nothing behind

A campaign has no history. Prices carry a `CampaignEffect` while it is in force and stop carrying it
when the row goes; nothing records that a sale ran, and no order points at a campaign the way an order
points at a coupon code. So deleting one is a clean removal, and re-using its `key` afterwards starts
from nothing — S4 asserts that, and it is the deliberate contrast with `DELETE /admin/coupons/{id}`,
where a re-created code inherits the redemption history of the orders that still carry it.

This means the operational risk here is the opposite of the coupon delete's. A coupon delete cannot
change what anyone was charged. A campaign delete changes **every current price** the moment it lands,
with no confirmation step and no undo.

## 🔴 The loser of a race gets a 500 (#842)

`deleteCampaignForAdmin` reads the row with `findCampaignById` and then calls `deleteCampaign`. When
the row goes in between, `prisma.campaign.delete` throws **P2025** and nothing between there and the
error handler turns it into the documented 404:

```
campaign deleteCampaign throws code = P2025 name = PrismaClientKnownRequestError
```

Observed through the API as `[204, 500]`. The race form is intermittent — it appeared in the
whole-file run and never in five runs of the test alone, which is the #119 signature, where contention
is what makes the interleaving likely and "green on its own" is expected. So the scenario is written
twice: **S3** through the API, skipped against #842, and **S3b** on the repository call itself, which
is deterministic and green because it asserts the raw error rather than the status code.

The same shape is in `deleteCouponForAdmin`, which has not been observed failing and is skipped for
the same reason: it is the same code, and a test that passes on timing is not a guard.

## Not idempotent, and the two refusals are one refusal

A second DELETE is a 404 rather than another 204, because the service reads before it writes. S2
asserts that the 404 for a deleted campaign and the 404 for an id that never existed are equal byte
for byte — a difference between them would let a caller enumerate which sales a shop once ran.

| #   | Given / When                                           | Then                                                                            | Class              |
| --- | ------------------------------------------------------ | ------------------------------------------------------------------------------- | ------------------ |
| S1  | a campaign that exists                                 | 204 with an empty body; the row is **gone**, and the list total drops           | happy + round-trip |
| S2  | DELETE the same id again; and an id that never existed | 404 both, and the two envelopes are equal byte for byte                         | notfound           |
| S3  | 🔴 two DELETEs of one id, concurrently                 | one 204 and one **404** — **skipped, #842** (today the loser is a 500)          | conflict           |
| S3b | 🔴 the repository's own delete on a vanished row       | it rejects with a raw Prisma `P2025` that nothing maps — the deterministic half | conflict           |
| S4  | a campaign deleted, then its key re-used               | 201 with a new id — a campaign leaves no history for the key to inherit         | round-trip         |
| S5  | no cookie; then an admin without `coupons:manage`      | 401, 403, and the campaign is still there after both                            | unauth + forbidden |
| S6  | any successful delete                                  | one `campaign.write` audit row carrying the id and `deleted: true`              | round-trip         |

**Not applicable:** `validation` (no body; any path string is well-formed), `list`, `ownership`
(instance-wide by ruling), `feature-gate`, `locale`, `pii`, `ratelimit` (admin default tier).
