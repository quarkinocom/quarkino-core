# T30.171 — The buyer's library — a list in front of a capability mint

Endpoint QA for the two routes of issue #791: an ordinary authenticated read, and beside it an
endpoint that mints an unforgeable token which outlives the request.

`docs/endpoints/scenarios/profile/{GET_me_downloads,POST_me_downloads_id_link}.md` ·
`test/endpoint/account/me-downloads.test.ts` — 24 scenarios, none skipped.

## 🔴 Audit first: every acceptance criterion already had a test

The issue's generated "Current state" says both endpoints are "reached only from elsewhere in the
suite". True, and it undersells it: `test/integration/downloads-library.test.ts` is 539 lines written
**against these eight criteria** and covers every one of them by name — the tier read from the
generated spec, the identical-404 compared against the other body rather than against 404, and the
allowance asserted over the stored row after a re-issue.

This is the T30.8 shape, and the rule from that bundle applies: **reference the coverage, do not
duplicate it.** Two tests of one rule disagree the day the rule changes, and the one that is not
maintained is the one that gets believed. The audit table mapping each criterion to its existing test
is in the list endpoint's scenario document.

So this bundle adds the layer the flow file has no reason to hold — the **status-class matrix** —
and one extension. The integration file buys a product through a real checkout, which is the right
way to prove the flow and the wrong way to ask what happens on `?pageSize=101`. The endpoint file
seeds grants directly and works through validation, pagination bounds, the empty set, both
unauthenticated shapes, the leak surface over the raw body, and the rows a checkout cannot produce:
a vanished asset, a lead grant, a guest's order.

**The extension** is the 404 identity across all **four** reasons an entitlement can be invisible — a
stranger's, an invented id, a revoked grant, a lead grant — asserted against each other rather than
against 404. The existing test proves two of them.

## 🔴 Three sabotages were harmless, and each one taught something

| Sabotage                                                    | Result    | What it means                                                                                                                                                                                                                                                                                                     |
| ----------------------------------------------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| drop `orderId: { not: null }` from the entitlement filter   | **green** | A relation filter on a nullable relation already excludes null-relation rows, so a lead grant is refused by the ownership clause rather than by the clause that appears to be about it. The extra clause says what it means and is worth keeping; it is not load-bearing, and no scenario can tell the two apart. |
| drop the service's `usedCount >= maxUses \|\| usedAt` check | **green** | The statement guard in `reissueGrant` (`revokedAt: null, usedAt: null`) answers instead, through the `!reissued` branch.                                                                                                                                                                                          |
| drop the statement guard instead                            | **green** | The service's check answers. Only removing **both** turns the 409 scenario red — the pair is deliberate, because the statement guard is what makes two concurrent mints against the same last download safe.                                                                                                      |

And a fourth, which is the interesting one:

| Sabotage                                            | Result    | What it means                                                                                                                                                                            |
| --------------------------------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| add `tokenHash` and `email` to the library's mapper | **green** | `downloadListResponseSchema` declares its properties, so Fastify strips them on the way out. The leak scenario is held by the **schema**, not by the mapper. Breaking both turns it red. |

That last one is worth carrying beyond this bundle. The same PII assertion means something quite
different on the UGC surface in this lane, where every response is `additionalProperties: true` and
there is no net beneath the mapper. A reader who assumes a green leak scenario proves the mapper
correct is wrong here and right there, and only the document says which.

## The two failures worth more than the rest of the surface

Reaching somebody else's entitlement, and an allowance that quietly resets when a new link is minted.
The second is the subtle one: every test of "can I download my file" passes while `download_limit`
means nothing to anybody willing to click twice. Both are asserted over the **stored row** — the use
count after a re-issue, and the token hash replaced rather than added to — because the response
cannot show either.

## What the list is, and the three ways to be absent from it

One row per purchased file per order. The same file bought twice is two rows, because each purchase
carries its own allowance and expiry and collapsing them would have to pick one. A row whose asset
has vanished is still listed with a null file name: the buyer still owns what they paid for, and the
operator reading the same list is the person who can put the file back.

The exclusions are three different rules that look alike from outside: a **revoked** grant (what a
refund leaves behind), a grant with **no order** (M18's lead grants, which belong to an email address
rather than to an account), and an order with **no `userId`** — a guest's, because an entitlement is
scoped to the account and never to the email snapshot. The last one has its own scenario built the
dangerous way round: the guest order's email snapshot is set to the signed-in buyer's own address, so
a match on email would hand them the file.

## No defect filed

Nothing found. That is worth stating plainly rather than leaving as an absence, because a bundle
with no findings is usually a bundle with shallow tests: here the surface arrived with 539 lines of
adversarial coverage written by whoever built it, and this bundle's job turned out to be the class
matrix around it and the audit that says so.

## Every 🔴 scenario was proved able to fail

Thirteen sabotages, each applied at an anchor asserted unique, each restored with
`git checkout -- <path>`, with the file count read beside the test count on every run. Four of them
were harmless and are reported above rather than hidden; the rest:

| #   | What was broken                                 | What went red                                   |
| --- | ----------------------------------------------- | ----------------------------------------------- |
| 1   | the library stops asking whose orders these are | list S3, S4 and mint S5, S6 (AC1, AC7)          |
| 2   | a revoked grant is listed again                 | list S6 and mint S5 (AC5)                       |
| 3   | `orderId: { not: null }` removed                | _nothing_ — the relation filter already does it |
| 4   | a re-issue resets the purchase's allowance      | mint S3 (AC3)                                   |
| 5a  | only the service's spent check removed          | _nothing_ — the statement guard answers         |
| 5b  | only the statement guard removed                | _nothing_ — the service's check answers         |
| 5c  | **both** removed                                | mint S4 (AC3)                                   |
| 6   | expiry is never reported                        | list S9 (AC4)                                   |
| 7   | the mapper gains the token hash and the email   | _nothing_ — the schema strips them              |
| 7b  | the mapper **and** the schema gain them         | list S14                                        |
| 8   | the total describes the page instead of the set | list S2                                         |
| 9   | a re-issue keeps the old token alive            | mint S1 and S2 (AC2)                            |
| 10  | the mint stops being declared metered           | mint S10 (AC8)                                  |

## Fast check

| Command                                | Result                    |
| -------------------------------------- | ------------------------- |
| `npm run typecheck`                    | clean, all four tsconfigs |
| `npx vitest run test/endpoint/account` | 8 files, 155 passed       |
| `npx vitest run test/endpoint/_meta/`  | 21 files, 146 passed      |

`npm run gen:inventory` re-run: both rows complete and no further diff; generated files reverted per
the parallel-round rule. It derived 14 scenarios for the list and 10 for the mint.

No benchmark (rule 7). The mint carries a `notBenchable` reason — it is `metered` at 30 an hour per
actor, and every call mints a capability — and the list is benchable with no `perf` key.

## Skipped

Nothing, and nothing filed.

No file under `src/` is changed by this branch.
