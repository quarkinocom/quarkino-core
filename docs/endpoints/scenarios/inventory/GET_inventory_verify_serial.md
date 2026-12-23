---
id: GET /inventory/verify/{serial}
auth: public
feature: "—"
test: test/endpoint/inventory/verification.test.ts
dependsOn: []
settings:
  - inventory_serial_verification_enabled
  - inventory_serial_verification_fields
i18n: n/a
notes: "An enumeration oracle unless built not to be. Every refusal is one 404 from one branch, and the disclosable fields are an allow-list in CODE."
perf:
  notBenchable: "limited to 20 a minute per client by a route limit of its own, against serial enumeration, which `RATE_LIMIT_MAX` does not raise by design, so a load test from one client measures the limiter"
---

# GET /inventory/verify/{serial} — scenarios

- **Auth:** public · **Permission:** none · **Rate limit:** bespoke, 20/minute keyed by address
- **Test:** `test/endpoint/inventory/verification.test.ts`

## The endpoint is a serial oracle unless it is designed not to be

"Is this piece one of yours?" is a question anybody may ask about any string, so an attacker walks the
numbering space and learns which serials exist — which models a shop sells, roughly how many, and whether
a specific piece offered on a resale site has records. That is the whole security story, and everything
below is the defence.

**Every negative path throws the same error from the same branch.** Verification switched off, serial
unknown, serial held by another organisation: one `notFound()` closure, one message key, one body. Not
"a similar answer" — the identical one. S5 asserts the three against each other rather than each against
a literal, because the property is sameness and a test that compared each to a fixed string would stay
green while all three drifted together into something informative.

There is no timing tell worth the name either: the switch is one setting read and the lookup is one
indexed read, and the disabled path does not reach the lookup at all. So the disabled case is FASTER,
which is the one asymmetry that exists — and it distinguishes "this instance does not verify" from
"this instance does", which is not a fact about any serial.

## 🔴 Closed by default, and the allow-list lives in the code

Verification is off until an operator turns it on, and each disclosable field is opted into separately.
The settings are an allow-list rather than a deny-list on purpose: a field added to `InventoryItem` next
year is invisible until somebody decides otherwise, where a deny-list would publish it on the day it was
added.

`acquisitionCostMinor` is **absent from `DISCLOSABLE_FIELDS` and cannot be added by configuration.** What
a shop paid is not a fact about authenticity, and no setting should be one mis-click from publishing a
margin. S7 is the assertion that proves it: the setting is written naming `acquisitionCostMinor`, and the
field does not appear — because `disclosedFields()` filters the operator's list against the constant
rather than trusting it.

## Scoped to the storefront's organisation, stated rather than hidden

A public request carries no acting organisation, and serials are unique PER organisation, so an unscoped
lookup would answer with whichever tenant happened to match. The service narrows to the storefront's
organisation, the one `x-storefront-key` names (#1106), and to root when the request names none, which is
every request of a single-shop instance. The operator lookup one level up narrows to the acting
organisation's reach (#1032, F-073) (F-632).

## A serial whose product is gone is a 200 without the title (F-633)

The product is read only for `productTitle`, and only when that field is disclosed. A piece whose product
was deleted is still a piece: the answer is 200 with the fields it has and no `productTitle` key. It is not
a 404, so the "three identical refusals" are the three above (switched off, unknown, another tenant's),
not a gone product.

## The declared serial bound is the real one now (#1035, fixed by #876)

`serialParamsSchema` says `maxLength: 128` — and until W7.5 that was a number nobody could reach.
Fastify's `maxParamLength` defaulted to **100** and was not configured, so a serial of 101 to 128
characters was refused during ROUTE MATCHING, before validation, with a 414 the route did not declare
and a body that was not the application envelope
(`{"error":"Bad Request","code":"FST_ERR_MAX_PARAM_LENGTH", …}`). `setErrorHandler` never saw it,
because the failure happened before there was a route to handle.

It mattered most here: a serial is whatever a manufacturer stamps on a piece, and 128 was presumably
chosen with that in mind — so a long serial was documented as acceptable and was unusable. The ceiling
is now `MAX_PATH_PARAM_LENGTH` (512, the largest declared path bound), set once and asserted against
every declared bound by the conformance sweep, so the schema is what refuses and the refusal is the
ordinary envelope. S8 asserts both sides of the boundary, which is what makes it about the LENGTH
rather than about the serial being unknown.

## Not applicable

`unauth` and `forbidden` (public by design), `conflict`, `list`, `ownership` (no actor), `round-trip`
(a read that writes nothing), `feature-gate` (the enable setting is not a feature flag — S1 covers the
off case), `locale` (the body carries a product title in whichever language it was first written, which
is a decision about provenance rather than a translation).

| #   | Given / When                                                                                   | Then                                                                                                                                    | Class               |
| --- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| S1  | verification switched off, a serial that really exists                                         | 404 — closed by default, and the existence of the piece is not disclosed                                                                | happy · security    |
| S2  | switched on with no fields opted into, a real serial                                           | 200 `{ serial }` and nothing else — the bare confirmation is the whole answer                                                           | happy               |
| S3  | switched on with `state,condition,acquiredAt` opted into                                       | 200 carrying exactly those three beside the serial, and no other key                                                                    | happy               |
| S4  | switched on with `productTitle` opted into                                                     | 200 with the product's title, taken from the oldest sister in the translation group                                                     | happy               |
| S5  | a serial that never existed · one whose verification is off · one held by another organisation | three byte-identical 404s — status, code, message and body length all equal                                                             | notfound · security |
| S6  | a serial in ANOTHER organisation, verification on for root                                     | 404 — the public lookup is scoped to the storefront's organisation (root when none is named), so a second tenant is not a second oracle | security            |
| S7  | the setting naming `acquisitionCostMinor` alongside `state`                                    | 200 with `state` and NO cost — the allow-list is in the code, not in the setting                                                        | security            |
| S8  | a 129-character serial                                                                         | 400 `REQUEST_VALIDATION` in the envelope, from the schema (#1035 · #876); 99 characters reaches the schema and the ordinary 404         | validation          |
| S9  | 21 requests from one address inside a minute                                                   | the 21st is 429 `RATE_LIMITED` in the standard envelope                                                                                 | ratelimit           |
| S10 | any answer, success or refusal                                                                 | `Cache-Control: private, max-age=60` — never `public`, so disclosure being switched off is not outlived by a shared cache               | security            |
| S11 | a 200 body read as raw text                                                                    | no `acquisitionCostMinor`, no `note`, no `id`, no `organizationId`, no order reference                                                  | pii                 |

## 🔴 S5 is the scenario a single sabotage cannot prove

Three branches must answer identically, and the guard IS the identity rather than any one branch. Making
the unknown-serial case a 410 reddens S5; making the disabled case return 200 reddens S5 as well, for the
opposite reason. Both are the guard working. What S5 cannot catch is all three drifting together, which
is why the assertion compares the three bodies to each other and asserts the SHAPE of one of them
separately.

## 🔴 S7 stands on three layers, and not the one the AC names

The cost is kept out of the answer three times over, and a staged sabotage was needed to find out which
one S7 is actually holding.

| Sabotage                                                   | S7        |
| ---------------------------------------------------------- | --------- |
| `acquisitionCostMinor` added to `DISCLOSABLE_FIELDS`       | **green** |
| the handler selects and assigns the cost, schema untouched | **green** |
| both of the above together                                 | **red**   |

The first result is the surprise, and it is not the response schema doing the work. `disclosedFields()`
returns a list of names, but `verifySerial` does not map over it — it asks `fields.includes(…)` in four
hard-coded `if` blocks, one per field. **A fifth name in the allow-list has no branch to reach**, so the
list is a gate in front of four fixed assignments rather than a filter over the row. The
`select` does not ask for the cost either.

The second result is the response schema: `serialVerificationResponseSchema` is `additionalProperties:
false` and declares only the five keys, so Fastify strips a cost the handler has already put in the
object. That is the layer S7 fails on, and it is the outermost of the three.

None of this is a defect — the field is unreachable and the comment above `DISCLOSABLE_FIELDS` is right
about the outcome. It is written down because the comment credits the allow-list for a guarantee three
things are providing, and a future refactor that turns the four `if` blocks into a loop over
`disclosedFields()` would quietly move the whole weight onto the response schema without any test
noticing.
