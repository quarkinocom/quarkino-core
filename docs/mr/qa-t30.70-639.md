# T30.70 — A person's own data export

Endpoint QA for the three endpoints of issue #639: asking for a copy of everything the instance
holds about you, finding out whether it is ready, and collecting it once.

`docs/endpoints/scenarios/profile/{POST,GET}_me_data_export.md` ·
`GET_me_data_export_token_download.md` · appended to `test/endpoint/account/data-export.test.ts`
(10 scenarios) · new `test/endpoint/account/data-export-download.test.ts` (9 scenarios).

## The download endpoint had no endpoint-level coverage at all

The issue's "Current state" said two of the three were reached by a test under `test/endpoint/` and
one only from elsewhere — and that was exactly right. `POST` and `GET /me/data-export` are covered
criterion by criterion against #547 T547.3a in `data-export.test.ts`, and none of it is repeated
here. The **collection** endpoint lived only in `test/integration/data-export-delivery.test.ts`,
which drives most of its assertions through the service function rather than the route.

It is the endpoint that most needed one. The file it serves is one person's entire account in a
single body, and its whole contract is the seam around that: who may collect it, how many times, and
what the browser is told to do with the bytes.

Its own file rather than an addition to `data-export.test.ts`, and the reason is mechanical: this
route reads the object back through the process-wide storage singleton, so the test has to replace
the singleton — and doing that in the existing file would change the environment of sixteen tests
that inject their own in-memory storage and whose `getObject` throws on purpose.

## What the new scenarios assert

**🔴 Two proofs, because the link travels by email.** A forwarded message, a shared inbox, a
corporate archive: none is proof of who is holding the URL. The route requires the caller's own
session as well as the token — and a token belonging to somebody else answers **exactly** as one
nobody ever issued, compared on status _and_ error code, so the link is not an oracle for whose
export exists. A foreign attempt also does not spend it: the owner collects successfully afterwards.

**🔴 The link is spent before the bytes go out**, and the round-trip asserts the row rather than
only the 200 — a handler that streamed first and marked afterwards would look identical on a
successful request. Every re-presentation is recorded as its own audit action, because whether a
second use is the owner double-clicking or somebody else holding the same message is a question only
the record can answer later.

**Four headers, asserted together**: `attachment` so it is never rendered inline in the site's
origin, `nosniff` so the extension does not decide what it is, `private, no-store` so it is not left
on a shared machine, and a sandbox CSP so nothing in the file executes if it is opened anyway.

**🔴 The account ceiling bites while the address is untouched (AC 2).** The existing block proves
one account's ceiling does not exhaust another's. The half added here proves it from the address's
side: the noisy account and the quiet one both send from **one address**, and the quiet one still
gets its 202. If the two were one limiter, an office router would be an outage and a stolen session
a free pass.

**🔴 A failure says why, in words nobody's database wrote (AC 4).** The reason is asserted to contain
none of `prisma`, a Prisma error code, `SELECT`, `relation` or `constraint` — a reason quoting a
driver error would put table and column names in front of the person the export is about, on the one
endpoint whose entire subject is what the instance knows about them.

**A second request is refused, not queued**, and the row count is asserted afterwards: a refusal
that still created a second request would satisfy the status code and leave the extra link behind it.

## The five sabotages

Each anchor was asserted present **and unique** before being written, and restored with
`git checkout -- <path>`; `git status --porcelain src/` was empty after every one.

| #   | What was broken                                              | What went red                                  |
| --- | ------------------------------------------------------------ | ---------------------------------------------- |
| 1   | the link's ownership check drops `request.userId !== userId` | the foreign-token scenario                     |
| 2   | the link is spent after the bytes rather than before         | the round-trip **and** the second-use scenario |
| 3   | the bundle is served `inline`, sniffable and cacheable       | the four-header scenario                       |
| 4   | a replay is refused but not recorded                         | the second-use scenario, on its audit half     |
| 5   | the daily ceiling counts the address instead of the account  | two criterion tests **and** the new AC 2 half  |

## Counts

```
npm run typecheck                     4 tsconfigs, clean
npx vitest run test/endpoint/account  8 files, 150 passed
npx vitest run test/endpoint/_meta/  21 files, 146 passed
```

Three scenario documents, 19 new scenarios, all three endpoints ☑ scen · ☑ tests · ☑ green, and the
one write endpoint ☑ round-trip. `npm run gen:inventory` was run to verify the front-matter parses
and its generated artifacts were reverted — the coordinator regenerates them after the merge.

`perf.notBenchable` on two: the request is metered at five an hour per address and a daily ceiling
per account, and the collection is single-use, so after the first request every other one measures
the 410. The status read carries no `perf` block and is benchable.

**No defect found, and no issue filed.**

## One note on the issue text

The Goal says _"Two endpoints"_ and the criteria say _"Neither response"_, while the sub-task list
holds three — the collection endpoint was added after the paragraph was written. AC 3 reads
naturally as being about the request and status pair, which is how it is verified; the collection
endpoint's whole job is to carry the bundle, so it cannot be held to the same sentence. Recorded
rather than reinterpreted.
