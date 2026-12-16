---
id: GET /admin/claims/
auth: admin
feature: "—"
test: test/endpoint/admin/claims.test.ts
dependsOn:
  - POST /me/orders/{id}/claims
settings: []
i18n: n/a
notes: "The queue is gated on claims.list and every write beside it on claims.process — but one capability grants both, so the two cannot be held apart."
---

# GET /admin/claims/ — scenarios

- **Auth:** admin · **Permission:** `claims.list`
- **Test:** `test/endpoint/admin/claims.test.ts`

## What this endpoint is for

A return queue is worked from the top, and the claim at risk is the one that has been sitting longest —
so `raisedAt` ascending is the default sort rather than a preference. The filters exist for the same
reason: an operator asking "what has been waiting more than a week" wants a window that moves with
today, which is what `minAgeDays` is and what an absolute date range is not.

## The thing a status code does not describe: this surface had never served a request

Until #691 the route answered 403 to everybody, including a super-admin, because `claims.list` was a
permission no capability granted. The consequence is visible in the code: `page` and `pageSize` were
missing from the querystring schema while the response schema required both back, so `?pageSize=50` was
a 400 and the queue served page one for ever. Nobody had noticed, because no request had ever arrived.

That is the reason to be suspicious of everything else here rather than only of what looks fragile. Two
more of the same shape were in the table below — S8 was #1031, **repaired in W7.8**, and the whole of
`POST /admin/claims/{id}/transition` is #1028.

#1031 was the same defect one layer up: the route's TypeScript `Querystring` and the controller's
`QueueQuery` both named `raisedAtFrom`/`raisedAtTo`, and those were the **only** two places in the
repository that named the parameter at all. The real pair is `raisedFrom`/`raisedTo`, derived by
`defineListContract` from the `raisedAt` column by dropping the `At`. Nothing was broken at runtime —
a TypeScript type validates no request — but a reader looking for the date filter found the wrong
name twice and the endpoint answered `Unknown field.`, which reads as "there is no date filter here"
rather than "you spelled it differently".

The repair deletes rather than corrects: the handler's own type now names only the three keys the
handler reads (`stateKey`, `reasonKey`, `minAgeDays`) and inherits the rest from `ListQueryInput`,
which is what `claimListContract.resolve` takes. A set with one declaration cannot disagree with
itself. **No request changes meaning** — the spelling those types declared was refused before and is
refused now, so `docs/api-versioning.md` records it as a source change rather than a contract one.

## 🔴 The total and the page are one query or they are two answers

`listClaimQueue` builds one `where` and hands the same object to `findMany` and to `count`, inside one
`$transaction`. S5 is what makes that observable: three claims, `pageSize: 1`, and the assertion is not
that `total` is 3 but that **the two pages tile the set** — every claim once, none twice, and `total`
equal to the size of the union. A `total` that came from a different `where` passes "total is 3"
whenever the numbers happen to agree.

## 🔴 Two filters compose, and the composition is the scenario

Every fragment of that `where` is a conjunct of one `AND` array rather than a spread — #694, where an
`AND:` written on top of a spread silently dropped the contract's own `AND`, **only** for a caller who
asked for both a window and an age. S4 is that caller: a date window and `minAgeDays` in one request,
against a corpus where each filter alone admits a claim the other excludes. Either filter tested alone
is green against the defect.

## Two things the sabotage runs found about the tests themselves

**The queue's own default sort is unreachable.** `listClaimQueue` ends with
`orderBy: filter.orderBy ?? [{ raisedAt: "asc" }]`, and reversing that literal to `desc` reddens
nothing: `claimListContract.resolve()` always returns an `orderBy`, so through the route the `??` never
falls through. The default that governs S1 is `defaultSort: "raisedAt"` in `claim.schemas.ts`, and
reversing _that_ reddens S1 alone. Two statements of one default, one of them dead — and a sabotage
aimed at the visible one would have reported S1 as untested.

**A tiling assertion over a corpus that IS the filtered set is blind to the total's `where`.** S5 first
built three claims and queried all of them, so counting over `{}` instead of over the filter gave 3 —
the right answer for the wrong reason, and the sabotage passed. It now builds a fourth claim the filter
excludes, and the same sabotage reddens it.

## Not applicable

- `round-trip`, `conflict` — a read.
- `notfound` — the collection takes no id; an empty filter is S6, which is a 200 and not a 404.
- `feature-gate` — no flag.
- `locale` — nothing here is translated at read time; the state's own `nameKey` is returned so the panel
  localises it, which is asserted on `GET /admin/claims/{id}`.
- `ratelimit` — not rate-limited.
- `ownership` — a claim has no owner an operator could be measured against; its organisation reach is the
  equivalent, and `test/integration/claim-organization-scope.test.ts` drives it end to end (#692). Not
  restated here: two tests of one rule disagree the day the rule changes.

## Scenarios

| #   | Given / When                                                                                      | Then                                                                                                                              | Class      |
| --- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | Three claims raised on different days, no filters                                                 | 200, oldest first, and the default order is asserted against a corpus whose insert order is not its age order                     | happy      |
| S2  | `?stateKey=received`, then `?reasonKey=damaged`                                                   | each narrows to its own subset, and the two subsets differ — one filter is not standing in for the other                          | list       |
| S3  | `?minAgeDays=7` over claims raised 10 days and 1 day ago                                          | only the older one, and `minAgeDays=0` returns both                                                                               | list       |
| S4  | 🔴 `?raisedFrom=…&raisedTo=…&minAgeDays=7` where each filter alone admits what the other excludes | exactly the claim satisfying both — the conjuncts compose (#694)                                                                  | list       |
| S5  | 🔴 Three claims, `?pageSize=1`, pages 1 and 2 read                                                | the pages tile the set — each claim once, none twice — and `total` equals the size of the union                                   | list       |
| S6  | A filter matching nothing                                                                         | 200 with `claims: []` and `total: 0`, never a 404                                                                                 | list       |
| S7  | `?sort=email`, then `?raisedFrom=not-a-date`                                                      | 400 naming `sort` with the allow-list; 400 naming `raisedFrom` — refused rather than ignored (#544)                               | validation |
| S8  | `?raisedAtFrom=…`, then `?raisedFrom=…` at two bounds                                             | 400 `Unknown field.` for the first; the second filters, and the DOCUMENT names `raisedFrom`/`raisedTo` and no `raisedAt*` (#1031) | validation |
| S9  | No cookie, then a garbage token                                                                   | 401 both times, in the standard envelope                                                                                          | unauth     |
| S10 | An operator holding `orders:manage` and not `claims:manage`                                       | 403 — dispatching a parcel and deciding to refund one are different jobs                                                          | forbidden  |
| S11 | The queue read as an operator, over the whole serialised body                                     | no credential material at any depth                                                                                               | pii        |
| S12 | `?pageSize=0`, then `?page=0`                                                                     | 400 naming the field — the bounds are the schema's, not the handler's                                                             | validation |
