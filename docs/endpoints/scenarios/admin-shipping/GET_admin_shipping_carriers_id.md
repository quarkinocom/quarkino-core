---
id: GET /admin/shipping/carriers/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/shipping-carriers-and-methods.test.ts
dependsOn: [POST /admin/shipping/carriers]
settings: []
i18n: error messages only
notes: "Credentials masked to their field NAMES. `settings` is returned verbatim by design; a credential-shaped key can no longer be written into it (#906, wave 8). Guarded by `shipping.view`, which expands from the same `shipping:manage` as every other verb here."
---

# GET /admin/shipping/carriers/{id} — one carrier, credentials withheld

- **Tier:** 4 · **Auth:** admin (`shipping.view` ← `shipping:manage`)
- **Test:** `test/endpoint/admin/shipping-carriers-and-methods.test.ts`
- **Whose:** the instance's. An operator acting for one organisation is 403 `organization.instance_only` (#222), covered by `test/endpoint/_meta/instance-writes.test.ts`.

## The read is the same mapper as the list

`getCarrierForAdmin` is `findCarrierById` plus the same `toCarrierDTO`, so the masking is guaranteed
by construction rather than by two implementations agreeing. S5 asserts that directly — the same
carrier read through the list and through the id must be byte-identical — because the alternative,
testing the masking twice, is two tests of one rule that will disagree the day the DTO changes.

## Absent is 404, not an empty carrier

`findCarrierById` returning null throws `NotFoundError` with `shipping.carrier_not_found`. There is no
soft delete on this model, so a deleted carrier and a fabricated id are the same case; S3 asserts both
paths reach the same status rather than assuming a delete leaves a tombstone.

| #   | Given / When                                                | Then                                                                        | Class              |
| --- | ----------------------------------------------------------- | --------------------------------------------------------------------------- | ------------------ |
| S1  | a carrier with two credential fields and settings           | 200; the full DTO, `credentialFields` naming both, `providerKey`, `enabled` | happy              |
| S2  | 🔴 the same read, inspected whole                           | neither plaintext value nor any `v1:` blob appears anywhere in the body     | pii                |
| S3  | a fabricated id; then a real id after it is deleted         | 404 `NOT_FOUND` both times                                                  | notfound           |
| S4  | ✅ `settings: { region, endpoint }`                         | returned verbatim — by design; the write is where #906 is answered          | pii                |
| S5  | the same carrier through the list and through this endpoint | identical objects — one mapper, so masking cannot drift between the two     | round-trip         |
| S6  | no cookie; an admin without `shipping:manage`; a customer   | 401, 403, 403                                                               | unauth + forbidden |

**Not applicable:** `validation` (the only input is an id, and any string is a legal id), `conflict`,
`list`, `ownership`, `feature-gate`, `locale`, `ratelimit`.
