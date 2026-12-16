# T30.11 — Public content satellites: specs, comparison, relations & gated albums

Closes #580.

Seven public endpoints that hang off a published entry, each with a scenario document and endpoint
tests: the spec sheet and its comparison matrix, reverse relations, the case and UGC form
descriptors, and the two gated-album endpoints. **65 scenarios in one new file**, four defects filed.

## What is here

| file                                              | what                                                |
| ------------------------------------------------- | --------------------------------------------------- |
| `test/endpoint/public/content-satellites.test.ts` | 65 tests, seven `describe` blocks, one per endpoint |
| `docs/endpoints/scenarios/content/*.md` (7)       | the scenario documents                              |

Nothing under `src/` is touched. Every finding is filed rather than fixed.

## The counts

```
npm run typecheck                        4 tsconfigs, clean
npx vitest run test/endpoint/public       2 files, 80 tests passed
npx vitest run test/endpoint/_meta/      21 files, 146 tests passed
```

`gen:inventory` was run to validate the seven front-matter blocks and its output reverted — the
generated artifacts belong to the coordinator. It reports all seven rows as
`☑ scen · ☑ tests · ☑ green`, the lead endpoint additionally `☑ rt`, with 14/9/8/8/9/8/9 scenarios.

## Acceptance criteria

**AC 1 — the spec sheet's ETag.** `S3` of the specs block, both halves in one test: the current
validator returns 304 with an empty body, an edited spec value moves the ETag, and the stale
validator stops matching. Proved by sabotage — `etagOf` replaced with a constant turns it red.

**AC 2 — the compare bound and the sparse matrix.** The bound is a claim about **order**, not about a
status code. `compareEntrySpecs` deduplicates, checks the count, and only then reads anything — so
six ids against an **unknown type** answer the bound's 400 rather than the type's 404, and `S2`
asserts the two messages are identical. `S3` shows the bound counts distinct ids. `S4` compares two
entries on different spec forms in **both orders**: the foreign column is present and all-`null`,
flagged differing under `diff=true`, and reversing the slugs redraws the whole table in the other
form. Both proved by sabotage.

**AC 3 — the album gate.** `S11` asserts the public entry read hands out `assetId` and `previewUrl`
for an open album and neither for a gated one, as a claim about the item's **key set** rather than a
search for a string. The three refusals are three tests, because they fail in different layers:
expired → 403 with the grant unspent; already used → 410; wrong address → 403 with the grant still
usable by the person it belongs to. All proved by sabotage.

**AC 4 — the lead round-trip.** `S1` and `S2` read the row back: normalised email, trimmed name, the
chosen `itemIndex`, the form answers, `maxUses` 1, the IP, a future expiry, `orderId` null, and
`tokenHash` equal to the SHA-256 of the emailed token and not to the token. **The second clause of
AC 4 is false of the code and the scenario document argues the criterion should change** — see below.

## Four defects filed

| #    | what                                                                                                 | priority |
| ---- | ---------------------------------------------------------------------------------------------------- | -------- |
| #926 | a case type serves an **unpublished** form's fields, while `GET /forms/{slug}` refuses the same form | medium   |
| #927 | a single-use download link is **spent** even when the file turns out to be unservable                | medium   |
| #928 | a personalised public content response is not varied by the credential that personalises it          | low      |
| #929 | the spec-compare route validates `locale` differently from its six sibling endpoints                 | low      |

#926 is the one worth reading first. `getPublishedForm` refuses a non-`PUBLISHED` form and says why
in its own doc comment; `getCaseFormView` reaches the same repository function and never asks. The
guard that was meant to cover this runs at attach time only, so unpublishing a form has no effect on
any case type already using it. The test asserts **both halves together**, because the finding is not
that one endpoint lacks a check — it is that its sibling has one.

Nothing is skipped. Every criterion is verified by a named test; the three findings that contradict
current behaviour are asserted **as the code behaves**, each with the line that inverts named in a
comment and in the scenario document.

## AC 4's second clause, and why the criterion should change rather than the code

AC 4 asks that a repeated submission "does not mint a second usable grant". It mints one, and both
links work. `S4` asserts that, and the scenario document carries the argument:

- resubmitting is the **only** recovery a reader has for an email that never arrived — one live grant
  per address makes a lost email unrecoverable without an operator;
- what bounds the mint is the route's own budget, 10 per 10 minutes per address, asserted at the
  threshold in `S9`;
- a link mailed to somebody else's address is useless to them, because the grant binds to the
  **submitter's** address, not the recipient's — so the shape the criterion was reaching for is
  already closed, by the binding rather than by uniqueness.

## Two things the sabotage runs found

**The single-use guarantee is defended twice, and either half alone holds.** `spendGrant` checks
`grant.usedAt` before spending, and `consumeGrant`'s UPDATE carries `AND "used_count" < "max_uses"`.
Removing the SQL predicate leaves the scenario green. Removing the `usedAt` pre-check leaves it
green. Removing **both** turns it red. A serial endpoint test can only falsify their conjunction —
and the SQL predicate is the half that matters under concurrency, where both requests pass the
pre-check and only the statement settles it. That half is not observable from an endpoint test and
belongs to `_meta/grant-expiry-reads.test.ts`; the download document records the whole thing.

**The spec sheet's response schema is not a guard.** It declares `groups` as
`items: { type: "object", additionalProperties: true }`, so Fastify strips nothing inside a group —
unlike the reverse-relation list, whose `entrySummarySchema` is complete and is what keeps `data`,
`status` and `publishedAt` out of the body. The two documents say which layer is load-bearing in each
case, and both leak assertions are written over **key sets** rather than as searches for a string,
because only that form can fail.

## Coverage referenced rather than repeated

Two tests of one rule disagree the day the rule changes. Referenced from the scenario documents and
deliberately not duplicated: `specs-e2e.test.ts` and `spec-public.test.ts` (the authoring → publish →
compare flow, and the form structure's cache busting), `content-gating.test.ts` (a `members` album's
200 for an actually entitled member), `spec-i18n.test.ts` (per-locale spec labels), and
`_meta/rate-limit-policy.test.ts` (the limiter at its threshold — `S14` asserts only that the
download route does not sit at the public default).

## Notes for the reviewer

- Every test gets **its own client address**. Public content reads are 100/minute keyed by IP in an
  in-memory store that lives as long as the app, and a file this size would otherwise exhaust one
  bucket partway through and report 429s as endpoint behaviour. It is also what makes the grant's IP
  binding testable at all.
- The spec fixtures mint a **unique form key per seed**. `loadFormStructure` caches a form's
  assembled skeleton in Redis for an hour and `resetDatabase` does not flush it, so a reused key
  would read a skeleton naming the previous case's key ids and every value would resolve to `null`.
- `perf` is omitted from all seven front-matter blocks: benchmarking is serial and belongs to the
  coordinator.
