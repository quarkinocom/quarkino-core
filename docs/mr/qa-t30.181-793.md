# T30.181 — Curated collections: the public read that must not describe what it hid

Closes #793.

One endpoint, `GET /collections/{key}`, and it arrived with a suite already covering all eight
acceptance criteria. So this bundle asked the only question worth asking about a suite somebody else
wrote — **is it green for the right reasons** — and then wrote the scenarios the answer showed were
missing.

## The measurement first

Eight predicates in `collection-read.repository.ts`, removed one at a time, each at an anchor asserted
to appear exactly once, each restored with `git checkout -- <path>`.

| #   | Predicate removed                               | Scenario     | Result                             |
| --- | ----------------------------------------------- | ------------ | ---------------------------------- |
| 1   | `ren."status" = 'PUBLISHED'`                    | AC1          | ✅ red                             |
| 2   | `ren."organization_id" = gate.organizationId`   | AC7          | ✅ red                             |
| 3   | `tax."is_active" = true`                        | AC1 terms    | ✅ red                             |
| 4   | `pp."profile_status" = 'APPROVED'`              | AC6          | ✅ red                             |
| 5   | `gate.entitlement`                              | AC1 composed | ✅ red                             |
| 6   | `sqlFor(PUBLIC_VIEWER, …)`                      | AC1 composed | ✅ red                             |
| 7   | `ROW_NUMBER() OVER (…)` → the stored `position` | AC3          | ✅ red                             |
| 8   | `e."deleted_at" IS NULL`                        | —            | ⬜ **the whole file stayed green** |

## 🔴 What the eighth one turned out to be

That predicate carries a comment saying exactly why it exists:

> _The STORED anchor must be live, as well as the row that renders. Without this the lateral would
> find a live sister for a soft-deleted anchor and the member would stay on the storefront by
> accident._

The comment is right. It was also unfalsifiable by anything in the repository.

**At the default locale the lateral is `r."id" = e."id"`** — it resolves to the anchor itself, and its
own `deleted_at` check already excludes a deleted one. The anchor predicate is genuinely redundant on
that path. It is load-bearing **only when a locale is asked for**, where the lateral looks for a
sister and finds a live one. No scenario in the suite passed a locale.

This is **not** the two-independent-guards shape this round has met six times, and reading it that way
would have been wrong in the expensive direction:

> **A guard can be redundant on the path every scenario takes and load-bearing on the one path none of
> them takes.** The sabotage says "nothing depends on this". The truth is "nothing you asked depends on
> this". The remedy is the same — pin it where it is the only guard — but the diagnosis is different,
> and a lane that concluded "dead predicate, delete it" would have removed a real guard with a green
> suite behind the decision.

`S11` is that scenario: a soft-deleted anchor whose `fa` sister is live and published, read with
`?locale=fa`. Sabotage 8 now reddens it.

## What else was added, and why each one

| #     |                                                                                                     |                                                                                        |
| ----- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `S10` | a member with no sister in the asked-for locale is omitted, never rendered in the anchor's language | the declared D52.1 fallback had no endpoint coverage at all                            |
| `S11` | a soft-deleted anchor with a live sister                                                            | above                                                                                  |
| `S12` | a sister that exists and is unpublished is omitted, not fallen back to                              | the plausible failure: resolve, find it unpublished, render the anchor                 |
| `S13` | `?locale=zz` degrades to the default rather than emptying the rail                                  | the safe direction, asserted so it stays safe                                          |
| `S14` | the entitlement gate's **positive** half                                                            | see below                                                                              |
| `S15` | nothing about a hidden member reaches the document, over the whole serialised body                  | see below                                                                              |
| `S16` | an out-of-range `pageSize` is refused, never clamped                                                | a caller who asked for 100,000 and got 100 with a 200 believes they have seen the rail |
| `S17` | POST / PUT / PATCH / DELETE as a super-admin are 404                                                | a 403 would mean the route exists and is merely guarded                                |
| `S18` | the cache directive, both ways                                                                      | the rail varies by entitlement and must not land in a shared cache                     |

**The positive halves are the point of `S10`, `S14` and `S15`.** An absence assertion is worth only as
much as the proof that the thing could have appeared:

- `S14` — the suite proved a guest cannot see an entitlement-gated entry. On its own that is equally
  consistent with a typo in the key, a broken join, or a fixture that never wrote
  `requires_entitlement`. A member holding a plan that confers `content.read` now sees it, and the
  ordinals are 1 and 2 over what **that** reader sees.
- `S15` — the existing absence checks read `items.map(i => i.entry?.id)`. An id absent from a list says
  nothing about a title that arrived inside a resolved summary or an error string. The needles are now
  the titles, slugs, handle and display name, asserted over the whole body, with the visible member's
  title asserted **present** in the same body so the needles are known to be the kind of string that
  would show.

Sabotages proving the new scenarios can fail: the anchor predicate reddens `S11`; replacing the
lateral's locale match with the anchor reddens `S10`; the entitlement predicate reddens `S14`; the
taxonomy predicate reddens `S15`.

## The file now claims its endpoint

`conventions.test.ts` reads a file's endpoints out of its `describe` titles, and this file named none
— so the inventory called the endpoint untested while four hundred lines of adversarial coverage sat
here, and the write/round-trip rule had nothing to apply itself to. This bundle's block is titled
`GET /collections/{key} — …`, which claims it. **#944** is the sweep over the other sixty files and
is deliberately not touched here.

## A fixture hazard closed while it was cheap

The limiter's store is in memory under `NODE_ENV=test` (`rateLimit.plugin.ts:82` only reaches for
Redis outside it), so its counters survive `resetDatabase` and live as long as the app — built once
per file. The paging scenarios alone make eight tokenless requests against one IP-keyed ceiling of a
hundred. Every test now gets its own `remoteAddress`, because the way that budget runs out is a 429 on
a scenario nobody touched, which reads as flake.

## Files

| File                                                          |                                                                  |
| ------------------------------------------------------------- | ---------------------------------------------------------------- |
| `test/endpoint/public/collections.test.ts`                    | +9 scenarios (15 → 24), the endpoint claimed, per-test addresses |
| `docs/endpoints/scenarios/collections/GET_collections_key.md` | 21 scenarios                                                     |

No source file is touched. `gen:inventory` was run only to prove the front-matter parses and was
reverted; it fills the row completely — `☑ scen · ☑ tests · ☑ green · — rt`, 21 scenarios.

## Defects

**None filed.** Every acceptance criterion holds, and the one predicate that looked dead is not. #928
applies to this router as it does to `content.routes.ts` — the guest copy is `public, max-age=60` and
nothing in `Vary` names the cookie — and `S18` asserts it as it behaves with the inverting line named.

## Merge-order hazard

`S18`'s last line inverts to `toContain("cookie")` when #928 is fixed. Nothing else on this branch
inverts.

## Checks

```
npm run typecheck                       four tsconfigs, clean
npx vitest run test/endpoint/public      1 file, 24 tests passed
npx vitest run test/endpoint/_meta/      21 files, 146 tests passed
```

No benchmark — `perf: pending`, per the lane rules.
