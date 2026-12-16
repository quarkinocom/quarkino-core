# T30.156 — Export delivery destinations: a credential that goes in and never comes out

Closes #780.

Five CRUD routes over somewhere files may be sent, outside this system. `test/endpoint/admin/export-destinations.test.ts`, 32 tests, and five scenario documents.

## What this adds to a surface that already had a good suite

`test/integration/export-destinations.test.ts` owns the **rules** — the sealing, the fingerprint's
derivation, the repository's own reads, and the three DNS outcomes with a resolver handed to the
service. It is good work and this branch does not restate it.

What it cannot own is the **route**, and two gaps follow from that.

**1. The DNS rule was proven of a function and never of an endpoint.**
`assertDeliverableEndpoint(raw, lookup)` takes an injectable resolver and **the controller passes
none**, so through HTTP the real `node:dns/promises` runs. All three DNS scenarios in the suite call
`createExportDestination(body, actor, lookup)` directly — the one shape a request can never take.
`S8` mocks the module instead, which is the only seam a request-level test has, and drives four
outcomes through the route: a name resolving privately, one that does not resolve, an **empty**
answer, and one resolving publicly. `S7` asserts the complement for the thirteen literal forms — the
resolver is never reached, because a literal is the answer already.

**2. Every egress case in the suite was a create, and a PATCH is a request shape.**
The route's own description says the refusals are absolute and that no request shape accepts a
plaintext or private endpoint. `S12` drives six of them through the edit, including one answered
privately by DNS, and asserts the refused edit **wrote nothing** — endpoint and `updatedAt` unchanged.

Removing only the **refusal** from the update branch — `new URL(patch.endpoint).toString()` in place of
`assertDeliverableEndpoint(...)`, so the normalisation stays — reddens `S12` and nothing else across
the four suites that touch this surface (86 tests). That is the measurement justifying the scenario.

🔴 **The first version of that sabotage measured something else, and the mistake is worth more than the
result.** Dropping the call entirely reddened **three** tests: `S12`, my own `S14`, and the integration
suite's `records BOTH values when the bucket or endpoint moves`. `assertDeliverableEndpoint` does two
jobs — it refuses, and it **normalises** the URL — and both audit scenarios assert the stored value is
`https://198.51.100.7/` with the trailing slash the normalisation adds. So the coarse sabotage removed
two behaviours and the extra red was about the second one.

> **A sabotage that removes two behaviours at once cannot tell you which one your scenario covers.**
> And the failure direction is the dangerous one: three reds read as "this is thoroughly covered" when
> what they actually said was "you measured something other than the thing you claimed".

## 🔴 The credential assertion, and the measurement that shaped it

§4a-terdecies says a plaintext search cannot fail against a secret-boxed column. That is true here and
the integration suite already knows it — it searches for the plaintext, for the **stored** blob, and
for the field name.

This branch adds the two shape assertions and then measured which of the four is load-bearing against
a leak the value pair cannot see: a credential **re-sealed on the way out under the benign key
`region`**.

|       | assertion                                | caught the re-seal                            |
| ----- | ---------------------------------------- | --------------------------------------------- |
| value | the plaintext secret is absent           | no — it is ciphertext                         |
| value | the **stored** sealed blob is absent     | no — a fresh encryption is a different string |
| shape | no `v\d+:` envelope anywhere in the body | **yes**                                       |
| shape | no credential-named key at any depth     | no — `region` is innocent                     |

```
AssertionError: read: a secret-box envelope: expected '{"destination":{"id":…' not to match /v\d+:[A-Za-z0-9_-]{10,}/
```

So the contract's "match the shape, not the literal" is not only about surviving a `v1:` → `v2:`
rename. **The shape assertion catches a class of leak no value assertion can reach**, because the
value it would have to search for does not exist until the response is built. `v\d+:` rather than
`v1:` for the reason the contract already gives.

Which layer guards this on this surface is written into the document, per §4a-duodecies:
`exportDestinationSchema` declares nine properties with `additionalProperties: false`, so the response
schema is the guard and a mapper that spread the row would be stripped on the way out.

## Sabotage log

Ten patches, each at an anchor asserted to appear exactly once, each restored with
`git checkout -- <path>`.

| #   | Patch                                                                           | Scenario                                | Result                                   |
| --- | ------------------------------------------------------------------------------- | --------------------------------------- | ---------------------------------------- |
| 1   | `exportDestinationSchema` **and** `selectSafe` widened with `credentialsSealed` | `S2`                                    | ✅ red                                   |
| 2   | the credential re-sealed into `region` on the read                              | `S2`                                    | ✅ red — by the envelope assertion alone |
| 3   | `url.protocol !== "https:"` never fires                                         | `S6`                                    | ✅ red                                   |
| 4   | `isLocalName \|\| isPrivateAddress` never fires                                 | `S7`                                    | ✅ red, all 13                           |
| 5   | the resolved-address check never fires                                          | `S8`                                    | ✅ red                                   |
| 6   | the **edit** stops checking the endpoint (refusal only, normalisation kept)     | `S12`                                   | ✅ red, and alone across 86 tests        |
| 6b  | the edit's call dropped entirely (refusal **and** normalisation)                | `S12`, `S14`, an integration audit case | ⚠️ three red — see above                 |
| 7   | the credential-half guard never fires                                           | `S13`                                   | ✅ red                                   |
| 8   | the audit entry names the secret instead of a fingerprint pair                  | `S14`                                   | ✅ red                                   |
| 9   | the in-use count never fires                                                    | `S16`                                   | ✅ red                                   |
| 10  | _(1 without the schema half)_ — covered by the integration suite's own note     | —                                       | not repeated                             |

## 🔴 AC 7 asks for an operator the permission model cannot express

The criterion asks for an operator without `export_destinations.edit`. **There is no such operator.**
`settings:manage` is the only capability that expands to this resource and it grants the whole CRUD
set, so `S19` proves the **capability** is required and cannot prove the **action** is — no role holds
`list` without `edit`.

This is §4a-quinvicies arriving on a second surface, and the honest response is the same as on #769's
AC 7: do not write the loop that reads as thoroughness and asserts what `S19` already does. `S20`
asserts the checkable fact instead — that exactly one capability grants this resource — so the day a
narrower one is added, the claim fails rather than quietly becoming false. Recorded in the scenario
document with the reason, and cross-referenced to #956.

## The acceptance criteria

| AC                                                              | Where                      |                                                           |
| --------------------------------------------------------------- | -------------------------- | --------------------------------------------------------- |
| 1 — no response carries the secret or the blob                  | `S2`                       | four assertions, two of them shape; see above             |
| 2 — the fingerprint follows the key id                          | `S3`                       | end to end through the route, not only through the helper |
| 3 — `http://` refused, no shape accepts it                      | `S6`                       | the absence asserted over **both** write schemas          |
| 4 — private, loopback, link-local literals                      | `S7`                       | thirteen forms, and the resolver proved unreached         |
| 5 — a name resolving privately; one that does not resolve       | `S8`                       | through the route, resolver mocked at the module          |
| 6 — the audit names both values; the credential as fingerprints | `S14`                      | plus: an unchanged field is not a change                  |
| 7 — without the permission; another organisation is 404         | `S19`, `S11`, `S15`, `S17` | see the caveat above                                      |
| 8 — deletion refused with the number named                      | `S16`                      | and the positive half once detached                       |
| 9 — both halves of a credential or neither                      | `S13`                      | asserted by read-back, not by status                      |
| 10 — a duplicate label; the same label elsewhere                | `S5`                       |                                                           |
| 11 — a guest is 401 on all five                                 | `S18`                      | plus a garbage token                                      |

## Files

| File                                                      |                                              |
| --------------------------------------------------------- | -------------------------------------------- |
| `test/endpoint/admin/export-destinations.test.ts`         | 32 tests                                     |
| `docs/endpoints/scenarios/admin-export-destinations/*.md` | five documents, 5 + 11 + 5 + 8 + 5 scenarios |

No source file is touched. `gen:inventory` was run only to prove the front-matter parses and was
reverted; it fills all five rows.

## Defects

**None filed.** Both properties hold and every criterion is satisfied or recorded. The two findings
are about instruments rather than about the product: the route's resolver had no endpoint-level
coverage, and the value assertions cannot see a re-sealed credential.

## Checks

```
npm run typecheck                       four tsconfigs, clean
npx vitest run test/endpoint/admin       91 files, 2081 passed, 82 skipped
npx vitest run test/endpoint/_meta/      21 files, 146 tests passed
```

No benchmark — `perf: pending`, per the lane rules.
