---
id: POST /content/{typeKey}/{slug}/react
auth: user
feature: "per-content-type engagement switch (ContentType.config.engagement.reactions)"
test: test/endpoint/public/content-engagement.test.ts
dependsOn:
  - GET /content/{typeKey}/{slug}
settings:
  - engagement_reactions_per_minute
i18n: the locale selects WHICH sister document is reacted to
notes: "Whether this instance takes reactions is not a fact a caller may enumerate — off, absent, unpublished and unknown are one 404 with one body."
perf:
  notBenchable: "limited per member by design (`engagement_reactions_per_minute`, 20 a minute by default), so a load test from one member measures the limiter; an accepted reaction is one upsert and one counter update"
---

# POST /content/{typeKey}/{slug}/react — scenarios

- **Auth:** signed-in account, mandatory (D44.4) · **Test:** `test/endpoint/public/content-engagement.test.ts`

## What this endpoint is for

One person's opinion of one document, stored once and replaceable. `1` likes, `-1` dislikes, `0`
withdraws. The response is the fresh totals plus the caller's own value, and the entry's cached
`like_count` / `dislike_count` are what a listing reads.

Two configuration decisions sit in front of it, and they are the reason this endpoint is more
interesting than its three-value body suggests: **whether reactions exist at all** on this content
type, and **whether the negative value exists**. Both are per type, both default to off, and they
fail in deliberately different directions.

## 🔴 Off is 404, and the body has to match

A 403 says _this exists and you may not_. Whether this shop takes ratings is not a fact a caller is
entitled to enumerate, so a type with reactions off answers exactly what an unknown slug answers.

That is easy to half-implement. Both answers being 404 is not the property — the property is that
they are **the same answer**, and a message that said "reactions are not enabled for this type" would
satisfy every status-code assertion while restoring the oracle in prose. S3 therefore compares the
two response bodies whole, and adds a third: a content type that was never configured at all, whose
`config` is absent rather than `{ engagement: { reactions: false } }`. Three ways to be off, one
answer.

`S11` extends the same set to a draft entry and an unknown type key.

## 🔴 The refusal that must write nothing

A type may take reactions and not take the negative one. The refusal is a 400 with its own message —
`content.negative_reaction_not_offered` — rather than a silent clamp to zero, because a client
offering a thumbs-down against a type that has none has a bug, and clamping hides it behind a vote
the person did not cast.

From the status code alone a clamp and a refusal are indistinguishable, and so are a refusal and a
refusal-that-wrote-anyway. So `S4` reads the table back: no `ugc_reactions` row, and the entry's
counters still `0 / 0`. It then asserts the other side of the same coin — the refusal **is counted**,
as `engagement.reaction` in `abuse_counters` (threshold 50/hour). A client hammering a surface that
keeps saying no is what that counter exists for, and a refusal swallowed silently would leave the
campaign invisible. The write is fire-and-forget in the controller, so the assertion waits for it
rather than reading straight after the response.

## The credential gate runs before the body is looked at

`onRequest: fastify.authenticate` is the first thing on the route, so an anonymous caller is told
about the token whatever they sent — a valid body, an invalid one, or no body at all. A 400 there
would both leak that the surface exists and hand an anonymous caller the body schema. `S5` sends four
different payloads including none, plus a garbage token, and expects one answer.

## 🔴 The limit is a setting, and the test changes it

`engagement_reactions_per_minute` (default 20, clamped 1…10 000) is read per request — there is no
cache in front of `findSetting` — and the route passes it as a function so the limiter re-reads it
rather than capturing a number at boot.

"There is a rate limit" is not the acceptance criterion; "the limit comes from the setting" is. Those
two are indistinguishable to a test that trips one limit once. `S9` therefore sets the value to 3,
watches the fourth request 429, then raises it to 9 and watches a **fresh account** take four
requests without tripping — the same four that were a 429 a moment earlier. `X-RateLimit-Limit`
echoes the setting in both halves.

The key is the **account**, not the address, which only holds because the limiter's `keyGenerator`
runs after the credential is resolved. A hook reordering would silently key every signed-in caller in
an office to one bucket, so `S9` asserts a second account on the same address is unaffected.

## The cached counter is the defect this milestone exists not to repeat

Under READ COMMITTED, eight overlapping recounts each read a snapshot missing the seven siblings
nobody has committed yet, and the last to commit wins with a number that was never true — twelve
simultaneous likes once landed a cached count of six. Two mechanisms answer it: a `FOR UPDATE` lock
on the entry taken **before** the write, and a recount written as one `UPDATE … SET x = (SELECT …)`
rather than a read followed by a write.

`S8` asserts the **agreement** — the entry's `like_count` equals the number of positive rows — rather
than the number eight, because agreement is the invariant and eight is a fixture detail. Removing the
lock alone turns it red, which is worth recording: unlike the album grant and the M28 locale
fallback, these two guards are not interchangeable and the test can falsify each.

`S8` also pins what a caller may **not** conclude. The totals in a response are a snapshot taken
mid-flight, so an early responder legitimately reports fewer than the final count. The entry row is
the authority; the body is a courtesy.

## The locale chooses the document, and the aggregation happens elsewhere

Sister translations are separate entries with separate rows. Reacting to the English one is not
reacting to the Persian one — `S10` reacts to both and finds two rows for one person and one slug.
Counts are summed across a translation group on the **read** (T44.1c), never on the write, which is
why nothing here has to know about the group.

A document that exists only in `fa` is a 404 at the default locale, never a cross-locale swap onto
whatever else answers to that slug. An unknown locale degrades to the default rather than 500ing.

The route declares no querystring schema at all, so `?locale=` reaches `resolveRequestLocale`
unvalidated and unbounded. That is a different shape from #929 — which was a route declaring its own
weaker copy of a bound the codebase already owns, and is closed — and it is left as it is
deliberately: this route takes no locale parameter, so bounding one would be declaring an input it
does not have. `test/endpoint/_meta/public-locale-bound.test.ts` scans declared querystrings, so it
is silent here by construction, and that bound is stated in its own header.

## 🔒 A members-only entry, or another storefront's, is a 404 here (F-054)

A reaction reads the entry through the same gate the entry's own page uses
(`findReadableEntry` in `content-read.service.ts`): a published entry whose `data.requires_entitlement` the reader does not hold,
and an entry that belongs to another organisation's storefront, answer **404** in the standard
envelope, byte-identical to an unknown slug. It used to answer 200 for both, so the page was closed
and its satellite stayed open. Nothing is written on a refusal. A member whose entitlements open the page reads this surface
too. Proved in `test/endpoint/public/members-only-entry-surfaces.test.ts` (guest, signed-in non-member, member, other storefront).

| #   | Given / When                                                                                    | Then                                                                  | Class        |
| --- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ------------ |
| S1  | a type offering both values; `1` then `-1`                                                      | 200 twice, different columns, one row, counters follow                | happy 200    |
| S2  | `0` after a like                                                                                | 200, the row is DELETED rather than stored as zero                    | round-trip   |
| S3  | reactions off · never configured · unknown slug                                                 | one 404, one body — indistinguishable                                 | feature-gate |
| S4  | `-1` where the type offers no negative                                                          | 400 with its own key, nothing written, the refusal counted            | validation   |
| S5  | no credential, with four bodies and none; garbage token                                         | 401 every time — the gate precedes validation                         | unauth       |
| S6  | missing / null / string / `7` / `2` / an extra key                                              | 400 `REQUEST_VALIDATION` naming the field in `details.fields`         | validation   |
| S7  | one account twice, then a second account                                                        | one row each, replacement not duplication; A withdrawing spares B     | ownership    |
| S8  | eight accounts at once                                                                          | `like_count` equals the positive rows it summarises                   | conflict     |
| S9  | the setting at 3, then at 9                                                                     | 429 on the fourth, then four more accepted; header echoes the setting | ratelimit    |
| S10 | sister locales, an fa-only document, an unknown locale                                          | separate rows; 404 at the wrong locale; degrade, never 500            | locale       |
| S11 | a draft, an unknown slug, an unknown type                                                       | one 404 envelope, byte-identical                                      | notfound     |
| S12 | any accepted reaction                                                                           | body is exactly `{likeCount, dislikeCount, myReaction}`, `no-store`   | pii          |
| S13 | the entry read, signed in and anonymous                                                         | `mine` / `null`, `private, no-store` / `public, max-age=60`           | contract     |
| S14 | 🔒 a members-only entry as a signed-in non-member; a public entry on another storefront (F-054) | 404, and no reaction row is written; a member reacts normally         | feature-gate |

**Not applicable:** `forbidden` — there is no capability above "signed in"; every authenticated
account may react, and everything else is a 404 by design (see above). `conflict` in the
duplicate-create sense — the write is an upsert on `(entry, user)`, so a second submit replaces
rather than collides; `S7` asserts the replacement and `S8` the concurrent case, which is where the
real conflict lives. `list` — not a collection.

**Round-trip:** `S1`, `S2`, `S4`, `S7`, `S8` all read `ugc_reactions` and the entry's counters back.

**Perf:** pending — the coordinator benches per area after merge.

## Recorded, not fixed

- **#928 — closed in W7.22.** The anonymous read of the same entry is `public, max-age=60` and its
  `Vary` named `Origin, Accept-Language` but not the cookie that decides which body it is, so a
  signed-in caller could be matched against a stored guest copy and shown `mine: null`. The router
  now appends `Cookie, Authorization` on **both** branches — the guest one being the assertion that
  matters, since `Vary` decides matching through the stored response and the personalised body is
  never stored. `S13` asserts it on the anonymous copy.
