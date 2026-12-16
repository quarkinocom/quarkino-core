# T30.166 — The glossary: terms that survive translation, and what changing one costs

Closes #785

Endpoint QA for the five-endpoint glossary surface (M61 T61.2, #452). The issue names two scenario
classes and they are the right two: **tenancy** — a glossary belongs to one organisation, the same term
coexists in two with different fixed targets, and neither reads the other's — and **the cost of a
change**, because every write advances the organisation's glossary revision, which is the key T61.1's
translation memory judges staleness by. One term added discards that tenant's memory, and the next bulk
translation re-buys from a vendor everything the memory would have served for nothing.

So every scenario here that changes anything says what happened to the revision: before and after, on
the acting organisation, and **not** on any other.

## What was already covered, and what this adds

`test/endpoint/admin/glossary.test.ts` was 155 lines and 3 tests: a CRUD walk asserting `base + 3`
across create, patch and delete together, the import's single advance with an unknown key and 501 rows
refused, and one gate test (three of the five paths) with the duplicate 409 and the tenancy 404s.
`test/unit/glossary.test.ts` owns the matching mechanics and `test/integration/glossary.test.ts` owns
the glossary inside a translation job, including the memory invalidation. Both are referenced from the
scenario documents rather than repeated.

The real gaps were:

- **AC 2's separate delete assertion.** `base + 3` over three writes does fail when the delete stops
  bumping, but it fails without naming the delete — and the natural repair to a failing total is to
  change the number. Now asserted alone.
- **AC 5's last-row-wins**, which nothing asserted at any level.
- **AC 6 as coexistence.** The old test proved a foreign term answers 404; it never proved the same
  term can exist twice with different targets, nor that a write in one organisation leaves the other's
  revision alone — which is the cross-tenant cost, and it shows up as a translation bill rather than as
  an error.
- **The whole refusal surface**: 401 for a guest and for a garbage token on all five paths, 403 for a
  signed-in customer, 403 for an admin without the capability on PATCH and DELETE (never reached
  before), and every boundary.

## Findings

| Issue                       | Sev    | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [#985](../../../issues/985) | medium | **An empty PATCH advances the revision.** `glossaryPatchBodySchema` declares no required properties — deliberately, so either field may be changed alone — so `{}` validates, and the handler updates nothing and bumps anyway. A panel that PATCHes the form it rendered, or a Save pressed with nothing edited, discards the tenant's whole translation memory for a change nobody made. Two candidate fixes on the issue; both change a contract surface, so filed rather than repaired.                                                                                                               |
| [#981](../../../issues/981) | medium | **AC 3 is not expressible.** It asks for the read/write split to be proved "by building both operators". The second operator does not exist: every `content.*` permission comes from the single capability `content:manage`, whose action set is every action, and roles hold capabilities as rows with no per-permission grant. So no role holds `content.*.view` without `content.*.edit` — and `asAdminWithout(app, "content.*.edit")` would silently return a **fully privileged** actor, which is the permission-string-for-capability trap in the lane contract. The AC amendment is noted on #785. |

## Tests

`test/endpoint/admin/glossary.test.ts` — 3 existing tests kept, **43 appended**, 46 total, none
skipped. Five new describes, one per endpoint, so the conventions registry reads this file's endpoints
out of the titles; the pre-existing block is titled `/admin/i18n/glossary` and declared none.

The second organisation is built the way the product builds one: a `Membership` row carrying the editor
role plus the `x-organization` header. That matters — acting inside an organisation **replaces** the
caller's capabilities with the ones their role grants there, so a membership without a role would make
every write a 403 for a reason that has nothing to do with the glossary.

## Scenario documents

`docs/endpoints/scenarios/admin-glossary/` — five new documents (50 counted scenarios: 10 / 12 / 10 / 8 / 10).

## Sabotage log

Fourteen sabotages, thirteen red. Every one applied at an anchor asserted unique, restored with
`git checkout -- <path>`.

| #   | Sabotage                                             | Result                                                                                                                                   |
| --- | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `bumpRevision` dropped from create                   | `advances the revision exactly once` red — 0, not 1                                                                                      |
| 2   | `bumpRevision` dropped from delete                   | `removes the term and advances the revision by exactly one` red, **naming the delete** (AC 2)                                            |
| 3   | The import bumps per row                             | `imports the full five hundred as ONE revision advance` red — 500, not 1                                                                 |
| 4   | The create bumps before the uniqueness check         | `duplicate with 409 and leaves the revision where it was` red                                                                            |
| 5   | `bumpRevision` always writes the root organisation   | `does not advance another organisation's revision` red — the cross-tenant cost                                                           |
| 6   | The import fills its map in reverse (first row wins) | `last-row-wins` red — `اول` instead of `آخر` (AC 5)                                                                                      |
| 7   | The list orders by `createdAt desc`                  | `reads alphabetically` red                                                                                                               |
| 8   | The list drops `whereForOrg`                         | `one organisation's vocabulary to that organisation only` red — two terms, not one (AC 6)                                                |
| 9   | The patch merges `targets` instead of replacing      | `REPLACES the targets map` red — the cleared German target survived                                                                      |
| 10  | `validTerm` stops refusing an empty trim             | `refuses a whitespace-only term through the DOMAIN bound` red — 201, not 400                                                             |
| 11  | `isUniqueViolation` no longer recognises P2002       | **three** scenarios red at 500 instead of 409, including the pre-existing suite's — the create's and the patch's guards are one function |
| 12  | The delete stops narrowing to its organisation       | `another organisation's term identically` red — `[404, 404, 204]` (AC 4)                                                                 |
| 13  | The DTO returns `organizationId`                     | **green** — the response schema strips it. One layer is not the guard.                                                                   |
| 14  | …and `glossaryTermSchema` declares it                | red — `organizationId` on the wire                                                                                                       |

🔴 **13 and 14 are one experiment.** The absence of the organisation id is held by the mapper _and_ by
`additionalProperties: false`; breaking either alone leaves the assertion green, which reads exactly
like "the test does not catch this". The POST document states the layer count for that reason.

🔴 **Sabotage 10 is the only reachable route to the domain bound, and it matters.** `term` is bounded
twice — `maxLength: 200` in the schema and `MAX_TERM_LENGTH` in `validTerm` — and the schema answers
first, so every over-length input is a `REQUEST_VALIDATION` that says nothing about whether the inner
guard is alive. A **whitespace-only** term is the single input that passes `minLength: 1` and fails
`validTerm`: 400 `BAD_REQUEST`, a different code. Without that pair the service's own validation could
be deleted and the suite would stay green. The import has the same shape at `maxItems: 500` versus
`MAX_IMPORT_ROWS`, where the inner bound is genuinely unreachable over HTTP — so the scenario asserts
the **code**, not just the 400, because the status cannot tell the two bounds apart.

## Fast check

```
npm run typecheck                                        4 tsconfigs, clean
npx vitest run test/endpoint/admin test/endpoint/_meta    111 files · 2238 passed · 82 skipped · 0 failed (261s)
npx vitest run test/endpoint/admin/glossary.test.ts        1 file  ·   46 passed
```

The area and the registries were run as one invocation, so the counts above are the combined figure:
90 admin files + 21 `_meta` files, and 2238 = the area's own total on this base plus the 43 appended
here plus the registries' 146. No benchmark — `perf` is absent from all five documents, so the
coordinator benches the area after merge, on a quiet machine.

## The inventory rows

`npm run gen:inventory` names none of the five documents and comes back with
**10 / 12 / 10 / 8 / 10 scenarios**, `☑ scen · ☑ tests · ☑ green · ☑ rt` on the four writes and
`— rt` on the read, correctly. Every generated artefact was restored with `git checkout --`, so this
branch carries none. Worth noting for the round: the generator runs again because `63c36b4a` fixed the
two `admin-orders` documents whose inline `dependsOn` sequence could not parse — it was throwing on
`main` for the whole fifty-merge wave.
