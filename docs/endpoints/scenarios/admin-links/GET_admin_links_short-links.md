---
id: GET /admin/links/short-links
auth: admin
feature: "—"
test: test/endpoint/admin/short-links.test.ts
dependsOn:
  - POST /admin/links/short-links
settings: []
i18n: n/a
notes: "A link belongs to an organisation and its key to the instance (#1006): the list narrows by the link's own organisation with the reach of the `links.list` grant."
---

# GET /admin/links/short-links — scenarios

- **Auth:** admin · **Permission:** `links.list` (expanded from `content:manage`)
- **Test:** `test/endpoint/admin/short-links.test.ts`

## The row is the organisation's; the key is the instance's (#1006)

`ShortLink` was declared `global_` in `scoped-tables.ts` — "two tenants cannot each decide where
`/s/spring` goes" — and the reason is sound about the KEY NAMESPACE. The admin surface read it as also
being about the table, so an operator acting in one organisation listed every organisation's links.

Held next to the create path, that was a contradiction inside one response body. `resolveTarget`
reports another organisation's entry as MISSING rather than as forbidden — "a 'you may not' would
confirm it exists" — and this list then returned that same `targetEntryId`, next to the `note` its
operator typed and the `displayName` of the account that created it.

`ShortLink` now carries an `organizationId` and is `scoped()`; `key @unique` stays instance-wide. The
list narrows by the link's own organisation with the reach of the caller's `links.list` grant, so S8
asserts that neither an entry link nor a URL link from A reaches B's list — and that the owner's list
still holds both. The same split is Bitly's: a custom back-half is unique per domain across every group
on it, while each group owns its own links.

## The search matches the key, case-sensitively, which is the wrong case

`{ key: { contains: query.search } }` is a PostgreSQL `LIKE` with no `mode: "insensitive"`, and every
stored key is lower-case by construction. So an upper-case term cannot match anything — not a
narrowing, an empty page. Upper case is also what an operator types, because the alphabet was chosen
for codes read off printed material and printed codes are set in capitals. S6 asserts both halves and
names **#1008**.

## What can be sorted and filtered, and what cannot

`defineListContract` gives `sort` a closed allow-list — `key`, `clickCount`, `createdAt`, `expiresAt`,
each with a `-` form — plus `ids`/`notIds` and three date ranges (`createdFrom/To`, `expiresFrom/To`,
`updatedFrom/To`). `clickCount` is the column an operator actually sorts by: a campaign link nobody
followed is the thing worth seeing.

The contract declares **no** ownership dimension, so there is no `createdBy` filter even though the
row carries `createdById` and the response exposes `actor`. An operator cannot ask for "the links I
made". That is a gap rather than a defect — and worth recording, because the absence of the parameter
is what makes `?createdBy=…` a 400 rather than something silently ignored.

## Not applicable

`round-trip` (a read), `conflict`, `notfound` (no identifier in the route — an unknown filter yields an
empty page, never a 404), `feature-gate`, `locale` (keys and notes are not translated; the injected
`locale` parameter is accepted and changes nothing), `ratelimit` at the endpoint level — the tier is
`authenticated-read` derived from the auth class and the method, keyed by actor at the deployment
ceiling, and proving it here would cost 100 requests to re-assert central machinery that
`test/unit/rate-limit-tiers.test.ts` already holds. `GET /s/{key}` proves the limiter end-to-end where
the key is an address and enumeration is the actual risk.

| #   | Given / When                                                          | Then                                                                                         | Class              |
| --- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------ |
| S1  | three links created in turn                                           | 200; newest first; `total` 3, `page` 1, `pageSize` 20                                        | happy · list       |
| S2  | an instance with no links at all                                      | 200 `{ shortLinks: [], total: 0, page: 1, pageSize: 20 }` — not a 404                        | list               |
| S3  | three links, `?page=1&pageSize=2` then `?page=2&pageSize=2`           | 2 then 1, no row on both pages; `total` stays 3                                              | list               |
| S4  | `?sort=clickCount` on links with 0, 2 and 5 clicks                    | 200 ascending by count; `?sort=-clickCount` reverses it                                      | list               |
| S5  | one enabled and one disabled link, `?enabled=false`                   | 200 with the disabled one only; `total` 1                                                    | list               |
| S6  | `?search=<the key's first four characters>` then the same in capitals | 1 then **0** — case-sensitive against lower-case-only keys (#1008)                           | list               |
| S7  | `?page=0` · `?pageSize=101` · `?sort=bogus` · `?nope=1`               | 400 `REQUEST_VALIDATION` naming `page` / `pageSize` / `sort` / `nope`, never a silent ignore | validation         |
| S8  | an entry link and a URL link created in A, listed by an operator in B | 200 with neither, `total` 0; the owner's list holds both (#1006)                             | ownership          |
| S9  | one link, the body read as raw text                                   | the declared fields only; no `passwordHash`, no `twoFactorSecret`, no full email address     | pii                |
| S10 | an admin lacking `content:manage`, then a customer, then no cookie    | 403 `FORBIDDEN`, 403, then 401 `UNAUTHORIZED` with no `details.fields`                       | forbidden · unauth |

## 🔴 S9 is a canary on a schema, not a live guard — and the actor is not a leak

`listShortLinks` returns the Prisma rows whole, through `withActors`, which only ADDS a key. What keeps
`ShortLink`'s internals out of the body is `shortLinkListResponseSchema` declaring the properties it
declares — and the model has nothing secret on it, so S9 can only fail when a future column arrives.
The sabotage that reddens it is therefore a SCHEMA sabotage, not a service one. Recorded because a PII
assertion that cannot fail today is worth keeping only if the next reader knows which layer it watches.

One thing S9 must not assert: that no fragment of an email appears. `resolveAdminActors` sets an admin
actor's `displayName` to the account name, falling back to **the email's local part** — deliberately,
and argued in `actor/actor.ts`: the back office reader is staff and the name is administrative fact,
where a user-set profile string would put unvetted text in front of them. So the local part is contract,
and the assertion is over the full address and the credential fields.
