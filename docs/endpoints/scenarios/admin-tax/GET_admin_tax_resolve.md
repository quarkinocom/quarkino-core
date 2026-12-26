---
id: GET /admin/tax/resolve
auth: admin
feature: "—"
test: test/endpoint/admin/tax.test.ts
dependsOn: [POST /admin/tax/rates]
settings: []
i18n: error messages only
notes: "Runs `resolveTaxContext` — the checkout engine's own entry point — so the rate, the treatment that may zero it and the place of supply are the engine's answers, not a second implementation of the rules (#953)."
---

# GET /admin/tax/resolve — what the engine would charge here, and why

- **Tier:** 3 · **Auth:** admin (`tax.list` ← `settings:manage`)
- **Test:** `test/endpoint/admin/tax.test.ts`

## It used to call one link of the chain and report it as the answer

Acceptance criterion 2 asks that this endpoint _"returns the same rate and treatment the checkout
engine would apply for the same inputs — the two must not be able to disagree."_

`resolveTaxRate` is one link: address → zone → rate. The engine's answer is `resolveTaxContext`,
which also reads the buyer's tax profile, the place-of-supply rules and any exemption certificate,
and produces a `treatment` that can zero the whole thing. Sharing the link is not sharing the
answer, so for every case an operator actually opens this endpoint to check — an intra-EU B2B sale
to a confirmed VAT id, an export, an in-date certificate — it reported the destination's standard
rate while the invoice said 0%.

It calls `resolveTaxContext` now. Not "agrees with"; **is**. That is what makes the two unable to
disagree rather than merely equal today, and it is what the criterion asks for.

## Three inputs were added, and one hypothetical was refused

`userId`, `supplyKind` and `typeKey`. The issue also offers _"a business flag plus a VAT id"_ as an
alternative to a customer id, and that half is deliberately **not** implemented: a treatment turns
on whether an id is _confirmed_ — format-valid **and** checked against a registry — and a query
string cannot carry a confirmed state. Accepting one would mean either a metered live registry call
from a preview GET, or inventing a confirmation this endpoint is not entitled to invent. Either
reproduces this very defect one step along: a preview asserting something checkout would not.
A stored customer already carries its confirmation, so `userId` answers the question honestly.

`typeKey` matters more than it looks: with no type named, the engine answers for the instance-wide
defaults rather than for any shop a real sale goes through — so the response echoes `typeKey`, and
`buyer` is `null` rather than absent when no customer was named (S4b). A preview must say which
question it answered.

## 🔴 The rate is resolved where the engine resolved it, which is not always the place of supply

A zero-rated sale out of a tax-**inclusive** price still has a rate to unwind, and it is the rate
baked into the price — the **seller's**, not the destination's. `resolveTaxContext` already made
that choice; it now publishes the address it made it at, as `TaxContext.ratesAddress`, and this
endpoint resolves the rate's metadata there. Publishing beat re-deriving: two copies of
`treatment.zeroRated !== null && behavior === "INCLUSIVE"` are two things to keep in step.

So an Italian shop exporting to the US reports the Italian 22% as the rate and `world` as the zone —
the zone where the sale is _taxed_, which is not the zone the number came from. S6b asserts exactly
that split, on a fixture where the two are different rows; with the seller falling through to the
default zone the scenario would pass either way, which is the fixture mistake this one avoids.

`behavior` is reported for the same reason: under `NONE` the components are empty however many rates
are configured, and without the field an empty list reads identically to "no rate is configured for
this destination" — a different answer with a different fix (S6d).

| #   | Given / When                                                                                                           | Then                                                                                                                               | Class              |
| --- | ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | a DE-coded zone and a default zone, resolving `country=DE`                                                             | 200; `zoneKey: "de"`, `zoneLevel: "country"`, the 19% components                                                                   | happy              |
| S2  | `country=US`, which no zone names                                                                                      | 200; the default zone and its rate — a fallback, said out loud                                                                     | happy              |
| S3  | the same inputs through the engine's context builder                                                                   | identical components                                                                                                               | round-trip         |
| S4  | a DE business with a confirmed VAT id, `typeKey` named                                                                 | `reverse_charge`, `zeroRated: true`, the note key — and the Italian 22%                                                            | round-trip         |
| S4b | the same destination with no `userId`                                                                                  | a consumer answer, 19% charged, `buyer: null` saying which question it was                                                         | happy              |
| S5  | `userId`, `supplyKind`, `typeKey` accepted; `isBusiness` is not                                                        | 200 and the echo; 400 for anything else, and for `supplyKind=RENTAL`                                                               | validation         |
| S6  | five shapes — domestic, intra-union, B2B, export, digital                                                              | treatment, place, components and zone all equal the engine's (**AC2**)                                                             | round-trip         |
| S6b | an export out of a tax-inclusive price                                                                                 | the **seller's** 22%, and `zoneKey: "world"` where it is taxed                                                                     | round-trip         |
| S6c | the confirmed-VAT-id buyer                                                                                             | `buyer` masked from the snapshot; the id itself is nowhere in the body                                                             | pii                |
| S6d | a type whose `tax_behavior` is `NONE`                                                                                  | `behavior: "NONE"` and empty components, though DE 19% is configured                                                               | happy              |
| S6e | 🔒 an operator of one organisation names another's customer; its own                                                   | 404 `user.not_found`, the body of an unknown id (#348); 200                                                                        | ownership          |
| S7  | no cookie; an admin without `settings:manage`; a customer                                                              | 401, 403, 403                                                                                                                      | unauth + forbidden |
| S8  | `country=DE` for a `DIGITAL` and for a `SERVICE` supply                                                                | one item of evidence: `digital_evidence_fallback`, `satisfied: false` (#1317)                                                      | happy              |
| S9  | the same with `ipCountry=de`, then `ipCountry=FR`, then `ipCountry=Germany`                                            | the rule met; a recorded conflict; 400                                                                                             | happy + validation |
| S10 | `supplyKind=SERVICE_IN_PERSON` for a German consumer; with `performedIn=de`; for a German business with a confirmed id | the supplier's establishment (IT, domestic); DE, `service_performed`; DE, `service_customer_establishment`, reverse charge (#1322) | happy + validation |

**Not applicable:** `conflict`, `notfound` (an unmatched destination is a null rate, not a 404),
`list`, `feature-gate`, `locale`, `ratelimit`.
