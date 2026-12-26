---
id: GET /s/{key}
auth: public
feature: "—"
test: test/endpoint/admin/short-links.test.ts
dependsOn:
  - POST /admin/links/short-links
settings:
  - storefront_url
  - redirect_allowed_hosts
  - not_found_resurface_after_hits
i18n: n/a
notes: "A GET that writes. Every refusal is one byte-identical 404, and the count is buffered so the redirect never waits for it."
---

# GET /s/{key} — scenarios

- **Auth:** public · **Permission:** none · **Rate limit:** `public-unauthenticated`, 100/minute keyed by address
- **Test:** `test/endpoint/admin/short-links.test.ts`

## The endpoint is a GET that writes, and both halves of that are deliberate

Following a link increments a lifetime total and a per-day bucket, so this read has a side effect —
which is why `round-trip` applies to a `GET` here and to almost no other read in the inventory. The
write is **buffered**: `resolveShortLink` adds to an in-process map keyed by `(day, campaign)` and the
flush happens at 100 entries or every 30 seconds, so the redirect is served without waiting for a
database write. A thousand follows are one row that says a thousand.

The buffer is the reason the admin clicks endpoint flushes before it reads. It is also why
`pendingShortLinkClicks()` and `clearPendingShortLinkClicks()` exist as seams: without them a test
would have to assert the absence of a write by timing, which is the shape that fails on a busy
machine and nowhere else.

## 🔒 Every refusal is one refusal, and the 404 is not this route's

Five different failures — a key that never existed, a disabled link, an expired one, an entry target
that was deleted, an entry target that is not published — all return `reply.callNotFound()`, so the
answer is the application's ordinary 404 envelope. Not a bespoke body, and not a 410 for the expired
case: distinguishing them is how a key space gets walked, and a 410 would confirm "there was
something here" for every key an enumerator tried.

That has two consequences worth writing down, because neither is visible in the route file:

- The response passes through `setNotFoundHandler`, which **first consults the redirect table** and
  then **records the miss in the not-found queue**. So a dead short code shows up in the operator's
  broken-URL list, which is right — somebody printed it. And an enumerator's misses land there too,
  which is survivable only because T47.1a AC4 caps that table and evicts the least-hit rows first,
  i.e. exactly a scanner's output.
- A redirect whose source is `/s/<something>` **shadows the miss**: the request never matched this
  route's parameter in a way that produced a link, so the not-found handler's redirect lookup answers
  first and a nonexistent key gets a 301. That is a consequence of the two features sharing an address
  space, not a leak, and it is recorded here so the next reader does not treat S6 as a contradiction.

## The one answer that is NOT a 404

`shortLinkKeyParamsSchema` caps the key at 64 characters, so `/s/<65 characters>` is a 400
`REQUEST_VALIDATION` naming `key`. It discloses nothing — no key can exceed 64, so the answer is the
same for every over-long string — but it is the single place where the "all refusals are identical"
sentence has an exception, and a test asserting uniformity over a corpus that happened to include a
long key would fail for the right reason and be read as the wrong one.

## The query string is deliberately undeclared

A short link is shared into the wild and comes back carrying whatever a mail client, an ad network or
a chat app appended. A closed querystring schema would turn `?fbclid=…` into a 400 on a link that
works everywhere else, so there is no querystring schema at all; the bound is `readUtmParams` reading
five keys and looking at nothing else.

## Not applicable

`unauth` and `forbidden` (public by design — S9 asserts a guest is served rather than refused),
`conflict`, `list`, `ownership` (no actor), `locale` (the 302 has no body; the 404's message is
localised by the shared handler and is that handler's contract, not this route's), `feature-gate`
(short links are not behind a flag).

| #   | Given / When                                                                                              | Then                                                                                             | Class        |
| --- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ------------ |
| S1  | a link to an allow-listed URL                                                                             | 302, `location` the stored target                                                                | happy        |
| S2  | a link to a PUBLISHED entry, and the entry is then renamed                                                | 302 to the entry's CURRENT path both times — the link survives the rename                        | happy        |
| S3  | the same link followed twice                                                                              | 302 both times, never 301: a cached permanent redirect would outlive an expiry                   | happy        |
| S4  | one follow, then the buffer is flushed                                                                    | `clickCount` 1 and one `ShortLinkClickDay` row at midnight UTC holding 1                         | round-trip   |
| S5  | 20 follows, watching `prisma.shortLink.update`                                                            | 20 × 302 with no write at all; 20 clicks pending in the buffer                                   | round-trip   |
| S6  | a key that never existed · disabled · expired · deleted target · draft                                    | five byte-identical 404 envelopes — status, code, message and body length all equal              | notfound     |
| S7  | a request carrying an address, a user agent, a referrer and a language                                    | 302; no column anywhere on `ShortLinkClickDay` holds any of them                                 | pii          |
| S8  | `/s/` + 65 characters                                                                                     | 400 `REQUEST_VALIDATION` naming `key` — the one refusal that is not the uniform 404              | validation   |
| S9  | no cookie and no token at all                                                                             | 302 — a published short link is public, and asking for auth would break every printed code       | happy        |
| S10 | 101 follows from one address inside a minute                                                              | the 101st is 429 `RATE_LIMITED` in the standard envelope                                         | ratelimit    |
| S11 | a follow carrying `?utm_campaign=spring` and an unrelated `?fbclid=…`                                     | 302; the campaign reaches the destination and the unknown parameter does not; no 400             | happy · edge |
| S13 | 🔴 a link to a page below another in a type with composed URLs, then of a type with a path pattern (#264) | 302 to `/hub/piece`, then to the pattern's address: what the canonical names, not the short path | happy        |
| S12 | a miss on a key nobody minted                                                                             | the path is recorded in the not-found queue, so a dead printed code is visible to an operator    | round-trip   |

## 🔴 S6 is the scenario that cannot be proved by one sabotage

Five branches answer identically, and the guard is the identity rather than any single branch. Breaking
one of them — making the expired case a 410, say — reddens S6; breaking the expiry check itself makes
the expired link RESOLVE, which reddens S6 as well but for the opposite reason. Both are the guard
working. What S6 cannot catch is all five branches drifting together, which is why the assertion
compares the bodies to each other rather than each to a literal.

## 🔴 S7 is holding the schema, not the handler

The handler has no address, user agent or session in scope — the route passes the key and the query and
nothing else — so there is nothing for a careless line to store. That makes S7 unfalsifiable by editing
the resolver, and the assertion that can fail is the one over `ShortLinkClickDay`'s columns: the
existing suite reads the Prisma schema and asserts no visitor-shaped field exists. A column added later
fails there rather than leaking quietly.
