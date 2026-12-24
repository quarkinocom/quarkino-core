---
id: POST /admin/shipping/zones
auth: admin
feature: "—"
test: test/endpoint/admin/shipping-zones-and-rates.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "#852 closed: a zone with no match dimension at all is a 422 naming all five dimensions, built from the list beside `matchLevel` so a sixth cannot be added without this refusal learning about it. Zone names are not unique."
---

# POST /admin/shipping/zones — naming a place the shop serves

- **Tier:** 4 · **Auth:** admin (`shipping.create` ← `shipping:manage`)
- **Test:** `test/endpoint/admin/shipping-zones-and-rates.test.ts`

## A zone that matches nothing is refused (#852)

`createShippingZone` used to be a one-line pass-through to the repository, and everything guarding this
endpoint was the JSON schema — which can only check shapes. That was worth stating plainly because the
endpoint read as validated: its neighbours in the same file (`createShippingMethod`,
`createShippingRate`) both do real work before writing.

`matchLevel` in `zone-match.ts` tests exactly five dimensions and returns `null` when none of them
match. So a zone with all five empty — which is what `POST {"name": "empty"}` produced, since every
array defaults to `[]` and `matchesUnion` to `false` — could never match any destination. Every rate
attached to it was unreachable, and nothing said so: the zone listed normally, the rate listed
normally, and the offers endpoint simply never mentioned either. The sibling `POST /admin/campaigns`
has refused the analogous configuration since T29.11, with the reasoning recorded in its service —
_a targeted campaign with no targets would silently apply to nothing_ — and the two endpoints
disagreed about one sentence.

It is a **422 naming all five dimensions** now, so the panel can mark the group rather than making an
operator guess which field is missing.

## 🔴 The refusal is built from the matcher's own list, not a copy of it

`ZONE_MATCH_DIMENSIONS` lives in `zone-match.ts`, beside `matchLevel`, and the refusal's
`details.fields` is built from it. A hand-written list would go stale exactly when the matcher gains a
dimension — and the failure mode is a zone refused for having no places while naming the only kind of
place it has. `test/endpoint/_meta/zone-match-dimensions.test.ts` reads `matchLevel`'s body and asserts
the two agree in both directions.

🔴 That sweep had to resolve one level of delegation to be true: `matchLevel` reads `divisionIds`
through `divisionDepthOf(zone, dest)`, so a sweep over the one function reported — correctly, and
uselessly — that the matcher never touches it. A registry inspecting nodes cannot see a delegation in
an edge.

**A sort order is not a place.** It ranks a match that has already happened, so a zone carrying only
one is still refused; the exclusion is by name in the sweep, with that reason, rather than by a pattern
that would quietly swallow a sixth real dimension.

## Defaults are contract, because the matcher calls `.some()` on all of them

An unset array must persist as `[]` and not `null`. `matchLevel` runs `.some()` on four of them on
every quote, so a null would be a crash on the storefront rather than a zone that fails to match. S1
asserts all six defaults on a zone that set only `countryCodes`.

## Names are labels, not keys

There is no unique constraint on `name`, so two concurrent creates of the same name both succeed and
the list shows two identical rows. S6 pins that as behaviour rather than asserting it is right: a zone
is identified by its match dimensions and not by its label, so uniqueness would be the wrong
constraint — but it does mean a double-submitted create is indistinguishable from a deliberate one.
Noted on #852.

| #   | Given / When                                                                                          | Then                                                                                                                      | Class                 |
| --- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| S1  | `{ name, countryCodes: ["US"] }`                                                                      | 201; the five unset dimensions persist as `[]` / `false` / `0`, never null                                                | happy + round-trip    |
| S2  | a differently-shaped zone: the customs union plus two postcode globs                                  | 201; `matchesUnion`, both patterns and a negative `sortOrder` persist                                                     | happy + round-trip    |
| S3  | no `name`; an empty `name`; `countryCodes: ["USA"]`; a stray property                                 | 400 each — and the array case names **`countryCodes.0`**, not just `countryCodes`                                         | validation            |
| S4  | 200 division ids, then 201; a 120-character name, then 121                                            | 201 and persisted; then 400 naming `divisionIds`, then 400 naming `name` (each zone carries a dimension, since #852)      | validation            |
| S5  | a Persian zone name with an em dash                                                                   | 201; the string persists byte for byte                                                                                    | happy + round-trip    |
| S6  | 🔴 the same name submitted twice concurrently                                                         | **two** 201s and two rows — `name` carries no unique constraint                                                           | conflict              |
| S7  | 🔴 any successful create                                                                              | one audit row, `action: shipping.create`, `targetType: "shipping"`, the resource in metadata                              | round-trip            |
| S8  | no cookie; then an admin without `shipping:manage`                                                    | 401, 403, and no row written by either                                                                                    | unauth + forbidden    |
| S9  | `{ name }` alone; every dimension explicitly empty; only a `sortOrder`                                | **422** each, `details.fields` naming all five dimensions; nothing written                                                | validation            |
| S10 | each of the five dimensions alone, including `matchesUnion: true`                                     | 201 each with `matchable: true` — the control that keeps the complimentary EU zone legal (AC3)                            | happy + round-trip    |
| S13 | 🔴 a `key` given; the same again; a malformed one; none, for two zones of one name and a Persian name | 201 with it; 409 `shipping.zone_key_exists`; 400; a key written from the name, each its own; `PATCH` refuses `key` (#222) | conflict + round-trip |

**Not applicable:** `notfound` (no id in the request), `list`, `ownership` (instance-wide by ruling),
`feature-gate`, `locale`, `pii`, `ratelimit` (admin default tier).
