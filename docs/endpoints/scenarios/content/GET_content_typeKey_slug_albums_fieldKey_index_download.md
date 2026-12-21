---
id: GET /content/{typeKey}/{slug}/albums/{fieldKey}/{index}/download
auth: public
feature: albums
test: test/endpoint/public/content-satellites.test.ts
dependsOn:
  - GET /content/{typeKey}/{slug}
  - POST /content/{typeKey}/{slug}/albums/{fieldKey}/lead
settings:
  - gated_download_ttl_hours
  - gated_download_bind_ip
i18n: n/a
notes: "Entry-scoped by construction: the caller names (type, slug, field, index) and never an asset id, which is the whole no-IDOR claim."
perf:
  notBenchable: "streams one album item through the same object proxy `GET /media/{assetId}` is measured on, behind an access gate that is one entry read; the perf seed carries no album to open"
---

# GET /content/{typeKey}/{slug}/albums/{fieldKey}/{index}/download — scenarios

- **Auth:** public, optional — `members` albums require a signed-in entitled caller · **Feature:** `albums` · **Test:** `test/endpoint/public/content-satellites.test.ts`

## A link means a file, not a position (F-186)

A grant (lead or purchase) records the asset it was minted for. When a request carries such a token, the
file is that asset wherever the album holds it now, so reordering the album between the mail and the click
changes nothing; if the asset has left the album the answer is 404 and the link stays unspent. The
position in the address must be the one the link was minted with: another position resolves to another
file, which the grant refuses (403 `album.link_invalid`). A grant minted before the asset was recorded
is matched by position.

## The gate IS the endpoint

Three access levels behind one URL, decided in one place (`resolveAlbumDownload`):

| access    | guest | signed in, unentitled | with the right credential |
| --------- | ----- | --------------------- | ------------------------- |
| `public`  | 200   | 200                   | —                         |
| `members` | 401   | **404**               | 200 (a member)            |
| `lead`    | 401   | 401                   | 200 (a valid grant token) |

The asymmetry in the `members` row is deliberate and worth pinning down: a guest gets 401 because
"sign in" is actionable and the album's existence is already public, while somebody already signed in
gets **404 rather than 403**, because a refusal that confirms the file is there tells them exactly
what to go and buy. S7 asserts the refusal carries no `Content-Disposition`, so it is byte-identical
to the 404 for a field that does not exist.

## No IDOR, and the public read is what makes that true

The caller names `(typeKey, slug, fieldKey, index)` and never an asset id, so one URL can only ever
return one item's bytes. That claim is only worth something if the asset id is not obtainable
elsewhere — and the public entry read is where it would be. For a **gated** album it emits
`gated: true`, item metadata and the download URL, and omits `assetId` and `previewUrl` entirely; for
a public album it emits all of them.

S11 asserts that as a claim about the **shape** of each item, not as a search for a string. The same
two keys are present on the open album in the same response, so a test that merely looked for an id
in the body would pass on a response where the gated album carried one too.

## Every refusal is its own scenario

AC 3 asks for expired, already-used and wrong-address each with its own scenario, and they are three
tests because they fail differently and in different layers:

- **expired** → 403, and the check runs before the spend, so the refusal does not consume the grant;
- **already used** → 410, which is the one status a client can act on ("ask for a new link");
- **wrong address** → 403, and the grant survives, so the person it belongs to can still use it. S5
  asserts that second half, because a refusal that also burned the link would be a denial-of-service
  by anybody who could guess a URL.

🔴 **The single-use property has two independent guards, and either alone holds for a serial
request.** `spendGrant` checks `grant.usedAt` before calling `consumeGrant`, and `consumeGrant`'s
UPDATE carries `AND "used_count" < "max_uses"`. Removing the SQL predicate leaves S4 green; removing
the `usedAt` pre-check leaves S4 green; removing **both** turns it red. That is worth recording,
because it means a serial endpoint test can only falsify their conjunction — and the SQL predicate is
the one that matters under concurrency, where two simultaneous clicks both pass the pre-check and
only the statement settles it. That half is not observable from here (see the T30.150 note: two
requests that serialise on the pool pass against any implementation), and it belongs to
`test/endpoint/_meta/grant-expiry-reads.test.ts`.

## 🔴 A refusal that hands over nothing still spends the link — #927

The gate consumes the grant, and only then does the scan verdict decide whether the bytes may leave.
So a reader whose file was quarantined between filling in the form and clicking the link gets 404,
their single use is gone, and asking again says the link is used. S12 asserts it as it behaves and
names the two lines that invert when #927 is fixed.

## A stray `?token=` must not turn a public download into a refusal

`consumeOrderGrant` answers "this is not the credential I handle" quietly rather than refusing, so a
tracking parameter or a leftover query string on an open album is ignored. S10 keeps it that way.

## 🔒 A members-only entry, or another storefront's, is a 404 here (F-054)

The album download reads the entry through the same gate the entry's own page uses
(`findReadableEntry` in `content-read.service.ts`): a published entry whose `data.requires_entitlement` the reader does not hold,
and an entry that belongs to another organisation's storefront, answer **404** in the standard
envelope, byte-identical to an unknown slug. It used to answer 200 for both, so the page was closed
and its satellite stayed open. A member whose entitlements open the page reads this surface
too. Proved in `test/endpoint/public/members-only-entry-surfaces.test.ts` (guest, signed-in non-member, member, other storefront).

## Not applicable

`round-trip` (a read — the write it spends is round-tripped in the `lead` document), `conflict`,
`list`, `ownership` (the grant's IP binding is the ownership test, and it is S5), `locale` (the
`locale` query selects which localized ENTRY row the item lives on; there is nothing translatable in
a byte stream, and an unknown locale is the 404 in S8).

| #   | Given / When                                                                               | Then                                                                                                    | Class        |
| --- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- | ------------ |
| S1  | a `public` item, as a guest                                                                | 200, `attachment` disposition, `nosniff`, locked CSP, `private, no-store`, the real bytes               | happy        |
| S2  | a `lead` item with the minted token                                                        | 200 with the same headers and the same bytes                                                            | happy        |
| S3  | 🔴 a grant whose `expiresAt` is in the past                                                | 403, and `used_count` still 0 — the expiry check runs before the spend                                  | forbidden    |
| S4  | 🔴 the same link twice                                                                     | 200 then 410; `used_count` 1, `used_at` stamped, `used_ip` recorded                                     | conflict     |
| S5  | 🔴 the link from a different address, then from the right one                              | 403, then 200 — the refusal left the link intact                                                        | forbidden    |
| S6  | a forged token; a valid token aimed at item 1 of the same album                            | 403 both                                                                                                | forbidden    |
| S7  | a `members` item as a guest, then as a signed-in non-member; a `lead` item with no token   | 401; 404 with no `Content-Disposition`; 401 with and without a session                                  | unauth       |
| S8  | unknown field, index past the end, draft entry, unknown type, wrong slug, a 20-digit index | 404 in the standard envelope, every one                                                                 | notfound     |
| S9  | `index=abc`, `index=-1`                                                                    | 400 `REQUEST_VALIDATION` naming `index`                                                                 | validation   |
| S10 | a stray `?token=…` on a `public` item                                                      | 200 with the bytes — a leftover parameter is not a reason to refuse                                     | happy        |
| S11 | 🔴 the public entry read, per album, by item key set                                       | the open album's items carry `assetId` + `previewUrl`; the gated ones carry neither, only `downloadUrl` | pii          |
| S12 | 🔴 the asset marked INFECTED after the link was minted                                     | 404, `used_count` 1, and the retry is 410 — #927                                                        | happy        |
| S13 | `albums` turned off                                                                        | 404, and no `Content-Disposition`                                                                       | feature-gate |
| S14 | a successful download's budget headers                                                     | `x-ratelimit-limit: 60` — the route runs its own, stricter budget than the public tier                  | ratelimit    |
| S15 | 🔒 a members-only entry, as a guest and as a signed-in non-member (F-054)                  | 404, the unknown-slug envelope                                                                          | notfound     |
| S16 | 🔒 the same entry as a member; a public entry on another organisation's storefront (F-054) | 200 for the member; 404 on the foreign storefront                                                       | feature-gate |

## Coverage referenced rather than repeated

`test/integration/content-gating.test.ts` holds the `members` **200** for an actually entitled member,
which needs the whole membership fixture. `test/endpoint/_meta/rate-limit-policy.test.ts` owns the
limiter's behaviour at its threshold; S14 asserts only that this route does not sit at the public
default.

## Sabotage

Each anchor asserted unique before patching and restored with `git checkout --` on the explicit path:

- the IP-binding condition forced false → S5 red;
- the expiry check forced false → S3 red;
- `if (!gated)` → `if (true)` in the album view mapper → S11 red;
- 🔴 `AND "used_count" < "max_uses"` removed → S4 **green**; the `usedAt` pre-check forced false →
  S4 **green**; both together → S4 red. Recorded above.
