---
id: POST /admin/entries/{id}/preview-token
auth: admin
feature: "—"
test: test/endpoint/admin/preview-tokens.test.ts
dependsOn:
  - GET /admin/entries/{id}
settings:
  - content_preview_secret
i18n: n/a
notes: "This endpoint's output is a CREDENTIAL, not a payload — a bearer token that works with no session for fifteen minutes. 🔴 #983: it will mint one for another organisation's unpublished entry."
---

# POST /admin/entries/{id}/preview-token — scenarios

- **Auth:** admin · **Permission:** `content.*.create` · **Feature:** none
- **Depends on:** `GET /admin/entries/{id}`
- **Settings:** `content_preview_secret`
- **Test:** `test/endpoint/admin/preview-tokens.test.ts`

## What this endpoint produces is not a response

Every other admin write on this surface answers with a payload: read it, act on it, done. This one
answers with a **bearer credential**. The preview read it unlocks takes no cookie, so the token is
the whole of the authentication, it is valid for fifteen minutes, and it can be pasted into a
message to anybody.

That single fact is why the scenarios here are shaped the way they are. A scenario that asserts
`201` and a `token` field has tested a string. What has to be tested is what the string opens, so
every scenario that mints follows the token to `GET /content/{typeKey}/{slug}/preview` and asserts
what comes back — including the scenarios about refusal, where the point is that nothing comes back.

## The four properties that make a delegation safe, and they all hold

**Bound to one entry and one slug.** The payload carries `entryId`, `slug`, an expiry and the entry's
preview generation, signed with the instance secret. Editing the entry id inside the token breaks the
signature rather than reaching the other entry — the difference matters, because a system that
validated the id _after_ trusting the body would reach the other entry.

**Never written to the audit log.** The audit row records the delegation and deliberately omits the
credential, with a comment giving the reason: the audit log has a wider readership than the people
who may mint. The metadata is `{status, expiresInSeconds, generation}` and the scenario asserts the
token's own bytes appear nowhere in any audit row — over the whole serialised set, not key by key,
because a credential can be nested anywhere in a JSON column.

**Revocable per entry.** The generation inside the token is compared on every read, so bumping it
takes back every outstanding link for that entry and leaves every other entry's alone. Rotating the
shared secret would have been the alternative and would have revoked the whole instance to take back
one link.

**`no-store` and `noindex`, per route.** The preview response carries `cache-control: private,
no-store` and `x-robots-tag: noindex, nofollow`, while the published page beside it stays publicly
cacheable. A blanket rule would have cost the storefront its cache; the override is the point.

## 🔴 #983 — and none of the above asks whose entry it is

`mintPreviewToken(entryId, actorId)` resolves through `findEntryById(entryId, { includeDeleted: true })`
with no organisation predicate. So an editor in one organisation mints a working preview link to
another's **draft**:

```
alpha:  POST /admin/entries/{beta's DRAFT}/preview-token   -> 201 { token, … }
anyone: GET  /content/{type}/{slug}/preview?token=…        -> 200  beta's unpublished fields
```

The second request carries no cookie. Every other cross-tenant defect this round requires the actor
to keep using their own admin session; this one produces something forwardable. The `url` in the
response is built from the **acting** organisation's storefront setting, so the link arrives on
alpha's own front end carrying a token for beta's entry.

`entry.repository.ts → findEntryById` is exempt in the organisation-scope registry on the reason
_"ten callers, most of them public or internal — preview, references, downloads, specs."_ The word
_preview_ is in that sentence. The preview **read** is genuinely public and correctly unscoped; the
preview **mint** is an admin route with an acting organisation, and it is the same function call.

## Minting for a soft-deleted entry succeeds, and the link is dead on arrival

`includeDeleted: true` is deliberate — it is how the service gives a definite answer instead of
mistaking a deleted row for a missing one — but nothing checks `deletedAt` afterwards, so:

```
POST …/preview-token            on a soft-deleted entry  -> 201 with a token
GET  …/preview?token=…                                   -> 404 "Content not found."
```

Documented rather than filed. Nothing is disclosed, no access is granted, and the cost is one wasted
token. It does mean minting distinguishes _deleted_ (201) from _never existed_ (404) for a caller who
already holds the id, which is an existence oracle so narrow it is not worth closing on its own.

## Scenarios

| #   | Given / When                                        | Then                                                                          | Class        |
| --- | --------------------------------------------------- | ----------------------------------------------------------------------------- | ------------ |
| 1   | A DRAFT entry, secret configured                    | 201 `{ token, expiresInSeconds: 900, url }`                                   | `happy`      |
| 2   | A PUBLISHED entry                                   | 201 — preview is not only for drafts                                          | `happy`      |
| 3   | 🔴 The token followed to the preview read           | 200 with the draft's fields, from a request carrying no cookie                | `round-trip` |
| 4   | 🔴 Every audit row afterwards                       | records the mint with the actor, and the token's bytes appear in none of them | `round-trip` |
| 5   | 🔴 The preview response's headers                   | `cache-control: private, no-store` and `x-robots-tag: noindex, nofollow`      | `round-trip` |
| 6   | 🔴 The token presented for a different entry's slug | refused, and the other entry is not disclosed                                 | `ownership`  |
| 7   | 🔴 The entry id edited inside the token             | refused on the signature, not resolved against the new id                     | `ownership`  |
| 8   | No `content_preview_secret` set                     | 400 `BAD_REQUEST` naming the missing configuration                            | `validation` |
| 9   | An id no entry has                                  | 404 `NOT_FOUND`                                                               | `notfound`   |
| 10  | A soft-deleted entry                                | 201, and the token 404s when used — pinned, not filed                         | `notfound`   |
| 11  | No cookie, then a garbage token                     | 401 both times                                                                | `unauth`     |
| 12  | An admin without `content:manage`                   | 403 `FORBIDDEN`                                                               | `forbidden`  |
| 13  | 🔴 An editor acting in A mints for B's draft        | **should** 404; today 201 and the link works — `skip`, #983                   | `ownership`  |

**Not applicable.** `conflict` — minting twice is two valid links by design, which is what lets two
reviewers hold their own. `list`, `locale`, `pii` — the response carries a credential and no person;
the leak assertion that matters is scenario 4, over the audit log. `ratelimit` — no per-route
limiter, and worth noting as a gap rather than a defect: this endpoint mints credentials, so a
threshold here would be defensible. `feature-gate` — preview is configured by a setting, not a flag,
and scenario 8 is that setting.
