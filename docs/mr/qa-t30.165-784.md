# T30.165 — The translation memory: reading what was learned and what it saved

Closes #784

Endpoint QA for the two translation-memory reads (M61 T61.1, #451). The surface is unusual and the
issue names why: the memory is written **only by approvals** — a person correcting a machine-written
field — so the interesting claims are about what the surface must _not_ do. There is no write endpoint
at all. The unit list is the operator's own organisation with no parameter that widens it. And the
savings figure is a **record** summed from the ledger's frozen `MEMORY_HIT` rows, not an estimate
recomputed at today's price list.

## What was already covered, and what this adds

`test/endpoint/admin/translation-memory.test.ts` was 126 lines and 3 tests: the list's own-org total
with the #531 page envelope, a bare admin's 403 with an unknown query key, and the savings read of one
ledger row with `days=9000` refused. `test/integration/translation-memory.test.ts` owns what the memory
learns and serves — the human correction that teaches it, the field-kind discrimination, the stale
source miss, the serve that wrote no row because the sister failed, and the per-day price freezing —
and `test/unit/translation-memory.test.ts` owns the key's normalisation. Both are referenced from the
scenario documents rather than repeated.

Its describe title is `GET /admin/i18n/translation-memory` — no em dash, and no trailing slash — so the
conventions registry read **no endpoints** out of this file. The two new describes declare them.

The gaps worth the work were AC 1 asserted from **both** sides, AC 2 asserted so that a recomputation
could not pass, AC 3's boundaries rather than one absurd value, and AC 4 at all.

## Findings

| Issue                       | Sev | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --------------------------- | --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [#988](../../../issues/988) | low | **The savings read is instance-wide.** The list beside it is narrowed to the acting organisation and its description says there is no parameter that reads another's; `memorySavings(days)` takes no organisation and groups `ModelUsage` on `outcome` and `createdAt` alone. So a tenant operator reads every organisation's serves, units and avoided cost. It is a **declared** instance scope — `ModelUsage` is `scope: "instance"` in `scoped-tables.ts`, which is why the scope registry does not flag it — but the reason recorded there is about the spend **alerts**, an instance control, and this is the only endpoint where that decision reaches a tenant-facing read. Two ways to settle it on the issue. |

## Tests

`test/endpoint/admin/translation-memory.test.ts` — 3 existing tests kept, **21 appended**, 24 total,
none skipped.

Two assertions are worth calling out because they are the ones a plausible implementation would fail:

- **AC 2 without touching a provider.** Two `MEMORY_HIT` rows with the _same_ `units` and _different_
  frozen `avoidedCostMinor` — 12 and 54 — is what a price change between two serves leaves behind. The
  response must say 66. Any implementation that recomputed 12 units at a single price would return an
  even multiple of that price and can never return 66. The _freezing_ itself is `recordMemoryServe`'s
  job and stays in the integration file.
- **The absence of a write surface.** POST, PUT, PATCH and DELETE on both paths must be 404 **from the
  router** — not 401, not 403, not 400. An absence cannot be broken by deleting anything, so the
  sabotage for it had to _add_ a route (log entry 8).

## Scenario documents

`docs/endpoints/scenarios/admin-translation-memory/` — two new documents (25 counted scenarios: 11 and
14).

## Sabotage log

Eleven sabotages, ten red. Each applied at an anchor asserted unique and restored with
`git checkout -- <path>`.

| #   | Sabotage                                                                | Result                                                                                                |
| --- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| 1   | The unit list drops `whereForOrg`                                       | `its own approval of the same source string` red — two units, not one (AC 1)                          |
| 2   | The list orders by `createdAt desc`                                     | `newest change first, not newest row` red — the fixture's two orders disagree on purpose              |
| 3   | The savings recomputes `units × 2` instead of summing the frozen column | `sums each serve's own frozen figure` red (AC 2)                                                      |
| 4   | The `outcome: "MEMORY_HIT"` filter is dropped                           | `counts a memory serve and never a purchase` red — a 500-unit purchase became a saving                |
| 5   | The `createdAt: { gte: since }` window is dropped                       | `excludes a serve older than the window` red                                                          |
| 6   | Every group reported as `EUR`                                           | `keeps two currencies apart` red — `{ EUR: 900 }` instead of `{ EUR: 8, IRR: 900 }`                   |
| 7   | The list writes a `ModelUsage` row                                      | `writes no ledger row and reaches no provider` red (AC 4)                                             |
| 8   | A `POST /` route is **added** to the memory                             | `has no write surface at all` red — 200 where the router must answer 404                              |
| 9   | The DTO returns `sourceHash`                                            | **green** — the response schema strips it. One layer is not the guard.                                |
| 10  | …and `memoryUnitSchema` declares it                                     | red — the lookup hash on the wire                                                                     |
| 11  | The savings id added to `METERED_ENDPOINTS`                             | `is not in the metered tier` red — AC 4's structural half is asserted against the config, not assumed |

🔴 **Entry 8 is the one worth keeping.** Every other sabotage here removes something. "This surface has
no writes" has nothing to delete, so the only way to test it is to add the thing it forbids — and the
scenario is cheap, mechanical, and the only guard a future "import your approved translations" feature
would trip.

🔴 **9 and 10 are one experiment**, as in the two bundles before this one: the absence of `sourceHash`
is held by the DTO mapper _and_ by `additionalProperties: false`, so breaking either alone leaves the
assertion green. The document states the layer count.

## Fast check

```
npm run typecheck                                          4 tsconfigs, clean
npx vitest run test/endpoint/admin                         101 files · 2570 passed · 103 skipped · 0 failed (605s)
npx vitest run test/endpoint/_meta                          21 files ·  146 passed
npx vitest run test/endpoint/admin/translation-memory        1 file  ·   24 passed
```

No benchmark: `perf` is absent from both documents, so the coordinator benches the area after merge on
a quiet machine.

## The inventory rows

`npm run gen:inventory` names neither document and returns **11 and 14 scenarios** with the boxes
ticked. Every generated artefact was restored with `git checkout --`, so this branch carries none.
