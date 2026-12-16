---
id: PATCH /admin/shipping/zones/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/shipping-zones-and-rates.test.ts
dependsOn:
  - POST /admin/shipping/zones
settings: []
i18n: error messages only
notes: "🔴 Arrays are REPLACED, not merged — the destructive reading, and the right one. Since #852 a patch that would take away the LAST match dimension is a 422; a zone already stored matching nothing still edits, and says so."
---

# PATCH /admin/shipping/zones/{id} — moving a boundary

- **Tier:** 4 · **Auth:** admin (`shipping.edit` ← `shipping:manage`)
- **Test:** `test/endpoint/admin/shipping-zones-and-rates.test.ts`

## 🔴 An array is replaced, not merged

Sending `{ "countryCodes": ["US"] }` to a zone holding `["US", "CA", "MX"]` leaves it holding `["US"]`.
An operator removing one country sends the list they want to **keep**, not the one to drop.

S2 pins that explicitly because the alternative is the failure that looks most like success: a merge
would make every narrowing a no-op, the endpoint would answer 200, the response would echo the merged
list, and the zone would go on charging the countries the operator thought they had removed. Nothing
about the request or the response would say so.

## Which check runs first, and why it is not what the coupon endpoints suggest

Fastify validates the body **schema** before the handler runs, and the id lookup is in the handler. So:

| Request                         | Answer                    |
| ------------------------------- | ------------------------- |
| missing id, schema-valid body   | **404**                   |
| missing id, schema-invalid body | **400**, naming the field |

The second row means a caller is told about their body for a zone they may not be able to see. It is
worth stating rather than assuming, because the coupon and campaign endpoints in the neighbouring
bundle appear to resolve the id first — they only look that way because their equivalent refusal is a
_service_ check, which does run after the lookup. Nobody decided the difference; it falls out of where
each validation lives.

## An empty patch is refused (#1058)

`{}` is a 400 and changes nothing (S5): every PATCH body declares `minProperties: 1`, which
`_conformance` enforces API-wide. It used to be accepted. `updateZone` spreads only the keys present,
so a PATCH naming one dimension still leaves the others alone — a handler that treated absent as null
would blank every dimension the operator did not restate, which is #852's state arrived at by
accident.

## 🔴 The guard is about the transition, not the state (#852, §6.6)

What is refused here is **taking away the last dimension**, not being without one. A zone stored
matching nothing — written before the guard existed — must still be editable, or the only way out of it
is deleting the zone and every rate attached to it, and an operator is punished for a row they may not
have written. The first draft of this guard judged the merged zone outright and refused a plain
**rename** of such a zone; S9 is what caught it.

The reading that makes this hard is that the PATCH is partial: `{ countryCodes: [] }` on a country-only
zone is the request that empties it and the one an operator is most likely to send, and a guard reading
only the body sees four absent dimensions and a fifth being cleared — indistinguishable from a harmless
rename. So the stored zone is read first, and the judgement is on what the request would **leave**.

S8 is the control that keeps it honest: narrowing "the US, and these postcodes" to "these postcodes" is
ordinary work and stays a 200.

| #   | Given / When                                                    | Then                                                                                                                | Class                 |
| --- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | --------------------- |
| S1  | `{ sortOrder: 5 }` on a named country zone                      | 200; only `sortOrder` moves, name and countries unchanged                                                           | happy + round-trip    |
| S2  | 🔴 `{ countryCodes: ["US"] }` on a zone holding three countries | 200; the zone holds **exactly** `["US"]` — replaced, not merged                                                     | round-trip            |
| S3  | `{ countryCodes: ["USA"] }`; then `{ name: "" }`                | 400 naming `countryCodes.0`, then 400 naming `name`; the zone is untouched                                          | validation            |
| S4  | 🔴 a missing id with a valid body; then with an invalid one     | 404, then **400** — the schema is checked before the handler                                                        | notfound + validation |
| S5  | `{}`                                                            | 400 `REQUEST_VALIDATION`, and nothing changes (#1058)                                                               | validation            |
| S6  | no cookie; then an admin without `shipping:manage`              | 401, 403, and the zone is unchanged after both                                                                      | unauth + forbidden    |
| S7  | 🔴 `{ countryCodes: [] }` on a zone whose only dimension it was | **422** naming the field; the zone still holds `["US"]`                                                             | validation            |
| S8  | `{ countryCodes: [] }` on a zone that also has a postcode glob  | 200, `matchable: true` — narrowing a zone is ordinary work                                                          | round-trip            |
| S9  | a zone written straight into the database with nothing to match | the list says `matchable: false`; a **rename** still succeeds, still reports `false`, and adding a country flips it | round-trip            |

**Not applicable:** `list`, `conflict` (nothing on a zone is unique), `ownership` (instance-wide by
ruling), `feature-gate`, `locale`, `pii`, `ratelimit` (admin default tier).
