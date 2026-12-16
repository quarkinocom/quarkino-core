# T30.24 — Case documents: upload, signed download & removal

Endpoint QA for the five endpoints of issue #593. These are identity documents — a passport scan, a
birth certificate — so the access boundary is the feature and almost every scenario is a refusal.

`docs/endpoints/scenarios/cases/*documents*.md` (five) ·
`test/endpoint/cases/case-documents.test.ts` — 32 scenarios.

There was no endpoint-level coverage of this surface; the "Current state" said all five were reached
only from elsewhere, and that was right. `test/integration/case-documents.test.ts` is referenced
from the documents rather than repeated.

## 🔴 Filed: #893 — deleting a case document leaves the file in storage

`deleteCaseDocumentForUser` calls `deleteAsset(doc.assetId)`, which is `prisma.asset.delete` — the
**row**. There is no storage call anywhere on that path. The `CaseDocument` row goes, the `Asset`
row goes, and the bytes stay.

Compare `media.service.ts`, which deletes the row and _then_ the objects, with the ordering argued
in a comment and a shared-checksum check before it; and `export/retention.ts`, which does the same
for expired data exports. **The same product already wrote this rule down twice**, and case
documents — the most sensitive files this instance holds — are the one path that does not follow it.

Nothing in the API can serve the bytes afterwards, because every read path resolves an asset row for
the storage key. So it is a **retention** failure rather than an access-control one. But a person
who deleted their passport scan has not deleted their passport scan, every backup taken afterwards
contains it, and a right-to-erasure request answered by deleting the documents does not delete the
documents. `S1b` measures it against an in-memory S3 whose store the test can see, and pins it.

Not fixed here: the correct fix goes through the media service's guarded delete — which already
handles the shared-checksum case a naive `storage.delete` would get wrong — and that is shared logic
outside lane L4.

## 🔴 Filed: #894 — AC 2's fourth clause does not hold

> _"A download token is short-lived, single-use and bound to the case and the caller — reuse,
> expiry and use by another user each fail with the documented status."_

Reuse is a 410, expiry a 403, a foreign address a 403. **Use by another user is a 200.**
`redeemDownloadToken(token, ip)` checks the token, its use, its expiry and the minting address, and
never the caller — while `mintDownloadToken` next door runs `accessibleDocument` and correctly
refuses a stranger. The hole is only in redemption.

"Same address" is a household, an office, a school, a mobile carrier's NAT — and the raw token
travels in a **query string**, so it reaches access logs, proxy logs and browser history.
Mitigating, and why it is medium rather than high: two minutes, single-use, minted into the owner's
own browser. `S7` asserts the current behaviour so the fix turns it red.

## AC 1 — the allowlist reads the content, and the refusal leaves nothing

The file in the sharp scenario is named `passport.pdf`, declares `application/pdf`, and begins `MZ`.
An allowlist reading the extension or the declared type accepts it. The second half of the criterion
is what a status-code assertion misses: **no `Asset` row survives**, and nothing reached storage — a
refusal that had already written leaves a row nothing references and bytes nothing will ever sweep,
which is exactly the state #893 describes arriving by a different route.

A real PNG honestly declared is refused too, and a PDF is then uploaded successfully in its own
scenario — without that, both refusals would pass for an allowlist that refused everything.

## AC 3 — an outstanding token dies by cascade, and a reviewed document does not vanish

`CaseDownloadToken.document` is `onDelete: Cascade`, so a link minted a minute ago stops working the
moment the document is deleted. Nothing in the delete path mentions tokens, which is why it is
asserted rather than assumed.

`deletePendingDocument` matches only a `pending` row and a zero-row result becomes a 403, so an
approved document cannot be withdrawn — otherwise a case could be assembled, approved, and then
emptied of the evidence it was approved on. The scenario asserts the refusal **and** that the row,
the asset and the bytes all survive it.

## 🔴 Single use is guarded twice, and either guard alone holds

Removing the early `if (grant.usedAt) throw GoneError` left every scenario green. So did making
`consumeCaseDownloadToken`'s `updateMany` unconditional. Only removing **both** turned the reuse
scenario red.

Not a weak test — a correctly redundant implementation, whose redundancy a single-threaded test
cannot show. The early check is a fast path with a precise message; the conditional update,
`where: { id, usedAt: null }`, is the one that makes two simultaneous redemptions safe, because it
is a single atomic statement and exactly one caller gets `count === 1`. Recorded in the scenario
document because the obvious simplification is to delete one of them and the suite would say
nothing. The one to keep is the conditional update.

## AC 4 — no raw key, no pre-signed URL

Asserted on the upload's answer, on the listing and on the mint, each against the row's own
`storageKey` and `id` values plus a check that no `http` URL appears at all — a pre-signed URL
arriving under a new name would pass a key check. The mint stores only `sha256(token)`, so a leaked
grant row is not a download.

## The six sabotages

Each anchor was asserted present **and unique** before being written, and restored with
`git checkout -- <path>`; `git status --porcelain src/` was empty after every one.

| #   | What was broken                               | What went red                  |
| --- | --------------------------------------------- | ------------------------------ |
| 1   | the token loses its network binding           | the foreign-address scenario   |
| 2   | the early `usedAt` check is removed           | _nothing_ — 32/32 green        |
| 3   | an approved document may be deleted           | the reviewed-document scenario |
| 4   | the mint stops checking who is asking         | the stranger-mints scenario    |
| 5   | the conditional consume becomes unconditional | _nothing_ — 32/32 green        |
| 6   | **both** single-use guards removed            | the reuse scenario             |

Numbers 2, 5 and 6 together are the measurement above: single use is guarded twice and either guard
alone holds.

## Counts

```
npm run typecheck                    4 tsconfigs, clean
npx vitest run test/endpoint/cases   1 file, 32 passed
npx vitest run test/endpoint/_meta/ 21 files, 146 passed
```

Five scenario documents, 32 scenarios, all five endpoints ☑ scen · ☑ tests · ☑ green, and every
write endpoint ☑ round-trip. `npm run gen:inventory` was run to verify the front-matter parses and
its generated artifacts were reverted. No `src/` file changed.

No `perf` block on any of the five: all are benchable after merge, though a bench of the download
needs a freshly minted token per iteration.

**Filed: #893** (high) and **#894** (medium). Neither fixed; both pinned.

## Added after review: the mechanism, pinned where it is the only guard

The coordinator's reading of sabotages 2, 5 and 6 was that the single-use guarantee is held twice —
the service's early `usedAt` check and the conditional `updateMany where usedAt: null` — and that
either alone leaves the 410 exactly where it was, so no endpoint scenario can tell them apart. The
two are not equivalent: the early check is a check-then-act with a window between the read and the
write, and the conditional update is the atomic statement that makes two simultaneous redemptions
safe.

`test/integration/case-download-token-repository.test.ts` pins that statement one level down, four
scenarios, deterministically — two sequential calls rather than a raced pair, because a race is red
only _sometimes_ on a broken build and a suite that fails one run in five teaches people to re-run
it.

Widening the `where` to `{ id }` turns **three of the four** repository scenarios red and leaves the
whole endpoint suite green:

```
 Test Files  1 failed | 1 passed (2)
      Tests  3 failed | 33 passed (36)
```

That green endpoint suite is the point. Thirty-two scenarios over the download surface, and not one
of them can see the atomic guard disappear.
