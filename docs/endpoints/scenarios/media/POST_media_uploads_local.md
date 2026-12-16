---
id: POST /media/uploads/local
auth: public
feature: "—"
test: test/endpoint/media/local-upload.test.ts
dependsOn:
  - POST /admin/media/uploads
  - POST /admin/media/uploads/{id}/confirm
settings: []
i18n: per-locale
notes: "The bucket, when there is no bucket. No session by design — the signed policy IS the credential — so every scenario is about the document rather than about the caller, and the first question is whether the endpoint exists at all."
perf:
  notBenchable: "receives one direct upload against a signed, single-use upload policy: every request after the first is refused, so a load test measures the refusal"
---

# POST /media/uploads/local — scenarios

- **Auth:** public (see below — _public_ here means _unauthenticated_, not _uncredentialled_) · **Feature:** none · **Settings:** none

## 🔴 This issue's "Current state" is wrong, and the correction matters

#789 says, of `POST /media/uploads/local`:

> No test file in the suite reaches any of them — this bundle writes the first.

That is false. `test/endpoint/media/local-upload.test.ts` has existed since M60 T60.7 and tests
exactly this path through `LOCAL_UPLOAD_PATH`, with seven scenarios covering the mode gate, the happy
path with the bytes asserted **on disk**, a tampered `key`, an over-sized body, a forged signature,
the envelope naming the condition, and a post with no file part. Acceptance criteria 1 through 4
were already met on the day this bundle was opened.

The "Current state" block is generated, and it has been wrong before (T30.8's claimed eight
uncovered endpoints and two of its criteria were already satisfied). It is recorded here rather than
worked around because a lane that believes _no coverage_ writes a **second** suite for one rule, and
two tests of one rule disagree the day the rule changes — silently, with one of them still green.

So this bundle **extends** that file rather than adding a neighbour. What it actually owed was:

1. a scenario document (this file) — there was none;
2. `describe` titles in the `METHOD /path — …` form, because `conventions.test.ts` reads an
   endpoint out of them and the old `LU1 — …` titles named none (see § _What renaming the describes
   found_);
3. acceptance criterion 5, which no test asserted;
4. seven scenario classes nobody had written: the under-sized body, the content-type condition, the
   expired grant, one grant's fields against another grant's key, replay, the locale of the refusal,
   and the rate limit.

## What this endpoint is, and why _public_ is the wrong word for it

On an instance with a bucket, a browser posts its bytes to the bucket. On an instance without one —
a white-label install on a single box, which #50 says is a first-class shape and not a fallback —
it posts them here instead. This endpoint is that bucket.

It has no session, and that is the design rather than an oversight. **The signed policy document is
the credential**, exactly as it is on S3: holding one lets a caller write _one_ object, under a key
_the server chose_, inside conditions _the server set_, until it expires. Requiring a session on top
would make the two deployment shapes disagree about who may upload, and the single claim the mode
flag makes is that they do not.

That re-points three of the mandatory classes rather than excusing them:

- **`unauth`** is not _"no bearer token"_. It is _no `Policy` and no `Signature`_ — a post with no
  credential at all — and _a forged `Signature`_, which is this endpoint's garbage token. Both are
  written.
- **`forbidden`** is not _"an actor lacking a capability"_. It is _a holder of a real capability
  reaching past its edges_: a changed `key`, a body under or over the range, a content type outside
  the prefix, an expired window, and one grant's signature over another grant's key.
- **`ownership`** has no owner, because it has no actor. Its analogue is exact and is written:
  **grant A may not write to grant B's key**, proved with two real grants rather than one grant and
  an edited field.

## The three sharp things

### 1. Existence, not refusal (AC 1)

On an instance running `direct` this path answers **404** — not 400, not 403, not 503. It is not an
endpoint that refuses; it is one that does not exist. Any other code is a free answer to _which
shape is this deployment running_, handed to an unauthenticated caller who has not proved anything.

The gate is the **first statement** in the handler, ahead of `request.file()`, so a post to a
`direct` instance is refused before its body is parsed. That ordering is not decoration — see § 3.

The mode is read from `MEDIA_STORAGE_MODE`, an environment variable and deliberately **not** a
`Setting`: it is a fact about the machine (does a bucket exist and can a visitor's browser reach
it), and an operator toggling it in a dashboard would be claiming infrastructure into existence.
Hence `settings: []` above, and hence `feature: "—"` — the mode gate looks like a feature flag and
is not one.

### 2. The refusal names the condition and nothing about the bytes (AC 4)

`content-length-range`, `key`, `starts-with`, `expired`. Every one of those came from this server
and was handed to this caller inside the grant, so naming one discloses nothing they did not already
hold. Naming anything about the file would not: it would make an upload endpoint a **file-inspection
oracle** for anybody holding one spent grant — post a file, read back what the server thinks of it.

The test asserts both halves, because only the second can regress: the message contains
`content-length-range`, **and** the serialised envelope contains neither the observed size nor the
storage root. An assertion that only checked the first would stay green through a message that
appended "(got 1001 bytes)".

### 3. The route re-implements no condition (AC 5)

`postLocalUpload` calls `acceptLocalUpload` and evaluates nothing itself. A second enforcer at the
route is D60.1's failure arriving by the other door: it would drift from the S3 path the first time
either changed, and the two shapes would then disagree about what storage enforces while both
looking correct.

This is a claim about **absent** code, so the test is structural — it reads the controller source
and asserts that no condition name (`content-length-range`, `starts-with`, `expiration`) and no size
comparison appears in it. That is a weak test of a strong property, and it is written down as weak:
it would not catch a condition re-implemented under a different spelling. What it does catch is the
ordinary way this regresses — somebody adding "a quick size check before we buffer" to the route,
which is the _right_ instinct pointed at the wrong layer (see § _What the lenses found_, operator).

## Scenarios

| #   | Given / When                                                                           | Then                                                                                                                                        | Class        |
| --- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| 1   | `MEDIA_STORAGE_MODE=direct`, a valid grant, a satisfying body                          | 404 in the house envelope (`NOT_FOUND`) — the path does not exist here, and the answer discloses no deployment shape                        | feature-gate |
| 2   | `in_process`, a grant for a 10–1000 byte `image/png`, a 100-byte PNG                   | 204, `x-object-key` names the policy's key, and **the file on disk is 100 bytes**                                                           | happy        |
| 3   | A second grant, different key, different range, 700 bytes of `image/jpeg`              | 204 and the bytes land under _that_ key — the key comes from the policy, not from a fixture the first scenario left behind                  | happy        |
| 4   | A satisfying post                                                                      | **No row is written anywhere** — no `UploadGrant` mutation, no `MediaAsset`. The asset exists only after confirm                            | round-trip   |
| 5   | The form's `key` changed to another path                                               | 403, and **neither** address on disk exists — not the requested one and not the policy's                                                    | forbidden    |
| 6   | A body of 1001 bytes against a 10–1000 range                                           | 403 naming `content-length-range`; nothing written                                                                                          | forbidden    |
| 7   | A body of 9 bytes against the same range                                               | 403 naming `content-length-range`; nothing written                                                                                          | forbidden    |
| 8   | A file part declared `text/html` against a `starts-with $Content-Type image/png` grant | 403 naming `starts-with`; nothing written                                                                                                   | forbidden    |
| 9   | A grant minted already expired                                                         | 403 naming `expired`; nothing written                                                                                                       | forbidden    |
| 10  | `Signature` replaced with a string of the same length                                  | 403 — this endpoint's garbage token                                                                                                         | unauth       |
| 11  | No `Policy` and no `Signature` at all                                                  | 403 — this endpoint's _no credentials_                                                                                                      | unauth       |
| 12  | Grant A's `Policy`+`Signature` with grant B's `key`                                    | 403, and grant B's key is not written — a capability cannot be aimed at another capability's object                                         | ownership    |
| 13  | A multipart body carrying the grant's fields and no file part                          | 400 `BAD_REQUEST` (`media.expected_multipart`) — a shape error, not a credential one                                                        | validation   |
| 13b | A non-multipart body (`application/json`)                                              | **415** `UNSUPPORTED_MEDIA_TYPE` carrying the route's own `media.expected_multipart`, translated and declared (**#1038**, repaired in W7.7) | validation   |
| 13c | A body Fastify has no parser for (`application/xml`)                                   | the same **415** `UNSUPPORTED_MEDIA_TYPE` — the other door to the same fact, and the reason the answer is not a 400                         | validation   |
| 14  | The same satisfying grant posted twice                                                 | 204 twice; the object carries the second body. Replay is **permitted**, as it is on S3 — see below                                          | conflict     |
| 15  | An over-sized body with `Accept-Language: fa`                                          | the Persian `upload_grant.condition_refused`, `Content-Language: fa`, and the condition name still `content-length-range`                   | locale       |
| 16  | Any refusal                                                                            | the envelope carries no credential material, no storage root, no observed size                                                              | pii          |
| 17  | Posts past the tier ceiling from one address                                           | 429 in the house envelope (`RATE_LIMITED`) with `retry-after`                                                                               | ratelimit    |
| 18  | AC 5 — the controller source                                                           | mentions no condition name and performs no size comparison                                                                                  | —            |

**Not applicable, with reasons:**

- **`notfound`** — the endpoint takes no id, slug or key from its caller: the key comes from the
  signed policy. Scenario 1 is the only 404 it has, and it is a _feature-gate_ 404, which is why it
  is classed there. An unknown key cannot be requested.
- **`list`** — not a collection.
- **`conflict`** in its usual sense (409 on a duplicate) — see scenario 14: there is no unique key
  to collide on, because the key is chosen by the server and is 128 bits of randomness. The class is
  written as _replay_ instead.
- **`validation`** in its usual 400 `REQUEST_VALIDATION` + `details.fields` sense — this endpoint
  consumes `multipart/form-data` and declares no body schema, so AJV never runs on it and there is
  no field list to name. Scenarios 13 and 13b are the two shape errors it does have. A reader
  expecting `expectValidationError` here should not find it, and the reason is the content type.

  Those were one fact to a caller — _send multipart_ — answered with two different statuses, only one
  of which the route declared. Writing them as separate rows is what made that visible; a single row
  saying "no file part → 400" would have been wrong in a way nobody could see from the document.

  **#1038** proposed collapsing them to 400. W7.7 went the other way and for the reason the issue
  itself gives: 13c is the same fact through a third door — Fastify's own content-type check, which
  has always answered 415 — so a 400 would have left the split rather than closed it. 13b and 13c
  are one status now, and 13 stays a 400 because it is a different fact: the content type was right
  and the body was missing a part.

## Replay is allowed, and that is a decision

Nothing marks a grant spent. The same signed policy posted twice writes twice, and the second body
wins, until the policy expires. Three reasons this is right rather than merely current:

1. **S3 does the same.** A POST policy is valid until its expiration; the provider keeps no ledger
   of which ones have been redeemed. A local driver that refused a replay would make the two shapes
   disagree, which is the one thing the mode flag promises they do not.
2. **This endpoint has no database.** It is unauthenticated and stateless by design; giving it a
   read of `UploadGrant` to check a `consumedAt` would put a tenant-scoped table behind an anonymous
   route, and the refusal would then be a free existence oracle for grant ids.
3. **The window is the caller's own.** Between mint and confirm the only party holding the policy is
   the one who asked for it. `confirm` hashes the object _at confirm time_, so a re-upload before
   confirm changes what gets hashed and nothing is bypassed; after confirm the staging object has
   already been moved, and a re-upload writes an untracked file that the orphan sweep collects.

The scenario asserts it rather than leaving it undefined, because "we never decided" and "we decided
to allow it" look identical from outside and only one of them survives a reviewer.

## What the lenses found

**🖥 UI** — nothing survived. The only client is the uploader the grant was handed to, and it has no
choices to make: the fields are opaque and must be sent in the order the grant lists them.
_Dismissed: the `x-object-key` response header looked like something a client should read; it is not
— the client already knows the key, it is in the fields it just posted._

**🧭 UX** — the refusal text is the whole surface, and it is one sentence naming a condition the
caller cannot act on directly ("the condition `content-length-range` was not satisfied"). _Claim: a
human sees this and cannot tell whether their file was too big or too small._ **Survived, and is a
scenario rather than a fix**: scenarios 6 and 7 pin that both directions answer the same way, and
§ 2 says why that is deliberate — telling them which direction is telling them about their file, and
the caller who needs to know has the policy document in their hand.

**🛠 Operator** — _claim: buffering 200 MB before checking a signature is a denial-of-service
surface._ **Survived, and became #1034** (see below). The operator lens is also where the _wrong_
fix is most tempting: a size check at the route would answer it and would break AC 5.

**👤 Customer** — _claim: the refusal could be used to probe for objects._ Dismissed: the caller
supplies the bytes and the server compares them against conditions the caller was given. There is
nothing to learn. The real oracle risk is the one AC 4 closes, and it is about the _file_, not about
storage.

**🔐 Super-admin** — _claim: on a `direct` instance the endpoint is still registered and still
appears in the OpenAPI document, so "it does not exist" is only true of the response._ Dismissed,
with the reason written down: one spec for both shapes is what makes the two drivers checkable
against each other, and the document is only served when `DOCS_ENABLED`. A scanner without the docs
sees a 404, which is the claim AC 1 actually makes.

## What renaming the describes found

The old titles were `LU1 — 🔒 the mode gate`, and `conventions.test.ts` reads a file's endpoints out
of its `describe` titles. A title naming no endpoint makes the file invisible to **both** of that
meta-test's rules, not one:

- the orphan rule skips it explicitly — `if (claimed.length === 0) continue; // a helper-style
describe; the rule below covers writes`;
- the round-trip rule then also skips it, because `methodsIn()` reads the method out of **the same
  titles** and returns `[]`, so `violatesRoundTrip` returns `false` before it looks at anything.

The comment names a fallback that does not exist. Filed as **#1036**.

Renaming the titles to `POST /media/uploads/local — …`, which B-AC2 requires, made the file visible
and turned the round-trip rule **red** — correctly by its own lights and wrongly in substance, since
this endpoint's effect is bytes on disk and `ROUND_TRIP_MARKERS` is `["prisma", "expectPersisted",
"expectGone", "expectSoftDeleted", "expectRowCount"]`. Two ways out were available and one of them
was gaming: the rule is a **substring match over the file text**, so the word `prisma` in a comment
explaining why there is no row would have satisfied it. Scenario 4 is the honest way out — it is a
real assertion this endpoint owes (_a successful upload writes no row anywhere_, which is exactly
what separates it from confirm) and it uses the kit rather than the substring. Filed as **#1037**;
the marker set is a shared registry and was not edited from this lane.

## What the sabotage found

Eight sabotages, eight red — the mode gate removed, the key taken from the policy instead of the
form, the observed size appended to the message, the Persian catalogue replaced with English, a size
check added at the route, #1038 "fixed" so the 406 becomes a 400 (it became a **415** — see W7.7),
the grant row created `CONFIRMED`, and the fixture's expectation flipped. Each one turned exactly the scenario written for it red, with
a message naming the problem.

The instructive experiment was the ninth, and it was not a sabotage of the product at all.

**Diverging the fixture's signing secret from the hermetic env's left eleven of twenty-one scenarios
red and ten green.** Every one of those ten was refusing on `signature` — while carrying the name of
the condition it was written for. The endpoint answers **every** refusal with 403 and one message
key, so a status-only assertion cannot tell the tampered key from the closed window from the wrong
content type from the missing credential. Eight scenarios, one branch, all green.

The tripwire at the top of the file catches the divergence itself. The better answer, which the
experiment is what produced, is that each scenario proves its own branch: the refusals now assert
the **condition name** — and `the condition signature` rather than `signature`, because the
missing-credential refusal says _"missing policy or signature"_ and a substring check for
`signature` alone cannot tell those two apart either.

With that, the same divergence turns **fourteen** red. The six that stay green are exactly the ones
that never reach the signature check: the mode-gate 404, the forged signature, the missing
credential, the fields-without-a-file 400, the wrong-content-type 415 (then a 406 pin), and the
structural AC 5 test.

This is the lane contract's oldest shape — _the scenario passed, and the reason was not the one in
its name_ — and the general form of it here is worth keeping: **when an endpoint answers every
refusal with one status and one message key, the status is not an assertion.** It is a category, and
every scenario in the category is testing the same thing until something else distinguishes them.

## Issues filed

| Issue | What                                                                                                                                                                                           | Priority |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| #1034 | the body is buffered — up to the 200 MB multipart ceiling — before the signature is checked, on an unauthenticated route                                                                       | high     |
| #1036 | `conventions.test.ts` is vacuous on any test file whose `describe` titles name no endpoint; the orphan rule's stated fallback reads the same titles                                            | medium   |
| #1037 | `ROUND_TRIP_MARKERS` cannot express a storage round-trip, and is a substring match a comment can satisfy                                                                                       | low      |
| #1038 | a non-multipart post answers an undeclared 406 whose code says `BAD_REQUEST`, and `media.expected_multipart` is unreachable in both catalogues — **closed in W7.7**: 415, translated, declared | low      |

The last scenario — _an unsigned post is refused without its body being read_ — is `skip`ped against
#1034. It is written as the behaviour that should hold, not as the behaviour that does, because a
scenario rewritten until it passes is a lie that gets believed for months.
