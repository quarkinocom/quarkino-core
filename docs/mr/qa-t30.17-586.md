# T30.17 — Profile, public profile & the member directory

Endpoint QA for the ten endpoints of issue #586: the member's own profile, the two-phase email
change, preferences, the opt-in public profile, and the anonymous directory read of it.

## The public profile pair and the directory read

`docs/endpoints/scenarios/profile/{GET_profiles_handle,GET_me_profile_public,PUT_me_profile_public}.md`
· `test/endpoint/account/public-profile.test.ts` — 27 scenarios.

**AC 1 — `GET /profiles/{handle}` leaks nothing.** The route declares
`{ 200: { type: "object", additionalProperties: true } }`, so Fastify strips **nothing** on the one
anonymous route on this surface. The only thing holding AC 1 up is the explicit DTO literal in
`getPublicProfile`. That is why the leak assertion is written over the whole serialised body and
against the **exact key set**, top level and per post, rather than key by key: a key-by-key check
passes the day a field arrives under a new name, which is exactly what a missing schema permits.
`expectNoPii` runs as well but cannot carry this alone — its list is credential material, and an
email address is not on it.

**AC 3 — hidden vs unknown.** Both 404, and S7 asserts they are the **same response, body
included**. A distinguishable 404 would turn the directory into an index of precisely the handles
that are taken but private, which is the thing the setting exists to hide. The owner still reads the
same row at `/me/profile/public`, asserted in the same test so the two halves cannot drift.

**AC 2 — a refused handle changes nothing.** The easy half is that `TakenHandle` collides with
`takenhandle`. The half that can fail quietly is the second clause of the criterion: a 409 thrown
from inside an upsert is the shape that leaves a partial write behind. S3 and S4 check the caller's
own row afterwards — no profile created in one case, the previous handle and `APPROVED` status
intact in the other.

**Pinned, not filed:** `GET /me/profile/public` answers `{ profile }` and the `PUT` of the same path
answers the DTO bare. Both declare `additionalProperties: true`, so no generated client would catch
it. The tests assert each as it is; unifying them is a breaking change that should be made
deliberately rather than as a side effect of a QA pass.

## The two-phase email change, and the link that ends it

`docs/endpoints/scenarios/profile/{POST,DELETE}_me_profile_email.md` ·
`docs/endpoints/scenarios/auth/GET_auth_verify_email_token.md` ·
appended to `test/endpoint/account/email-change.test.ts` — 12 scenarios.

**AC 5 was already met, and by a good suite.** The flow is covered block by block against M34
T34.6b's own criteria in that file: the current address stays authoritative and still signs you in
while a change is pending, the swap happens only on the link, and a request naming a taken address
is answered exactly as one naming a free address. None of it is duplicated.

🔴 **It registered as covering nothing.** Those blocks are titled by acceptance criterion, and
`_meta/conventions.test.ts` reads a file's endpoints out of its `describe` titles by splitting on an
em dash. Three endpoints with eleven tests between them were invisible to the registry. The
endpoint-shaped block appended here is what puts them in it, and it carries the classes the flow
tests do not ask.

**The ceiling has to follow the account.** This endpoint mails a message to an address the caller
names, so an unmetered version is a relay at somebody else's domain. Five an hour is only a ceiling
if it is keyed to something the caller cannot change: the new scenario sends every request from a
**different source address** on one session and asserts exactly five succeed. An IP-keyed limiter
passes "does it 429" and fails this.

**The cancel endpoint takes no id**, so a handler that cleared by pending address, or with an
unscoped `updateMany`, would pass all eleven existing single-actor tests. The added scenario is two
people with a change open at once.

**Measured and dismissed:** a token over 100 characters never reaches the handler — `maxParamLength`
is unset, so Fastify answers 414 with a JSON body, the raw error page the redirect exists to avoid.
Not filed: `generateOpaqueToken` is 48 bytes base64url, 64 characters, leaving 36 of headroom. Both
numbers are pinned in a test so that shortening the margin is a decision rather than a discovery.

## The account holder's own record

`docs/endpoints/scenarios/profile/{GET,PATCH}_me_profile.md` ·
`test/endpoint/account/profile.test.ts` — 17 scenarios.

🔴 **AC 4 asks for a field this endpoint does not have.** The criterion names "phone format,
country". The phone half is exact — the E.164 pattern is on the request schema, so a bad number is
a 400 naming `phone`. There is no country COLUMN on the profile; the account's country lives on an
address, in another bundle's route file. On this endpoint the shape the criterion describes is a
field the **instance declares** through the M35 registry, which is how the scenarios read it.
Recorded rather than worked around — the criterion is generated, and a generated criterion has been
wrong before.

**The sharp half of AC 4** is that a declared required field bites on an edit that never mentions
it. `updateProfile` runs the registry over `body.metadata ?? {}` whether or not the caller sent
metadata, and writes only when they did. Validated on mention alone, somebody who has never answered
sails past a required question forever by editing their name. Both directions are asserted: the
refusal, and the same edit succeeding once the field is answered — without the second, the first
proves only that the endpoint is broken.

🔴 **Which layer is the real guard, measured on both endpoints.** `profileResponseSchema` names its
properties and does not open `additionalProperties`, so fast-json-stringify strips whatever the
mapper grows — the opposite of `GET /profiles/{handle}` in the same bundle. Making
`toProfileDTO` return `passwordHash` left **all 17 tests green**; the compiler caught it (`TS2353`,
excess property on `ProfileDTO`). Declaring the key in the schema as well turned 4 red. So no
response-level test on this endpoint can see a mapper-only leak, and the exact-key-set assertion is
there to catch the schema, which is the layer that can actually ship one.

The hole in the type guard is the regression that actually happens: a **spread** is not an
excess-property error, so `return { ...user, … }` compiles. Here the schema still strips it. On
`GET /profiles/{handle}` there is no schema, so the same spread compiles and ships — which is why
that endpoint's scenarios assert the whole serialised body and this one asserts the key set. A
scenario copied between them proves nothing.

**Filed: #870** — `PATCH /me/profile` answers "that phone number is already in use", so any
authenticated caller can determine whether a mobile number has an account here, one request at a
time, in traffic that looks like somebody editing their profile. One endpoint away the same product
refuses to answer that question about an email address, byte-for-byte (M34 T34.6b AC 6). The defect
is that both positions are held at once. Not fixed here: choosing between the two shapes is a
product decision. The current behaviour is **pinned** by S9 with the issue referenced, so whichever
way it is decided the test goes red.

## The account's own choices

`docs/endpoints/scenarios/profile/{GET,PATCH}_me_preferences.md` ·
appended to `test/endpoint/account/preferences.test.ts` — 9 scenarios.

Same story as the email change: the registry behaviour is covered criterion by criterion against M34
T34.6a and is not repeated, and the same em-dash rule meant both endpoints registered as covered by
nothing.

🔴 **The body schema is open by design, so the service is the only gate.** The failure that shape
invites is not an unknown key getting through — that is already proved — it is a request that is
partly valid being partly applied. One valid answer and one invented key in the same body, with the
column checked afterwards, is the scenario; every single-key test in the file passes for a loop that
validates and writes in one pass.

**Only what was answered is stored**, never the resolved set, because writing defaults in freezes
today's default into every account that has never been asked. That is invisible from any response —
a frozen default and a real default read identically — so the empty-body scenario asserts the column
holds an empty bag rather than a full set of defaults. It also records what an empty request does
do: the column moves from null to `{}`.

## The eighteen sabotages

Every 🔴 scenario was proved able to fail. Each anchor was asserted present **and unique** before
being written, and each was restored with `git checkout -- <path>`; `git status --porcelain src/`
was empty after every one.

| #   | What was broken                                   | What went red                                      |
| --- | ------------------------------------------------- | -------------------------------------------------- |
| 1   | the public DTO spreads the profile row            | AC 1 key set + whole-body leak                     |
| 2   | the public read stops filtering `isPublic`        | AC 3 hidden, hidden-vs-unknown, owner's read       |
| 3   | the public read stops filtering `profileStatus`   | AC 3 pending/rejected, owner's read, re-moderation |
| 4   | the post projection spreads the row               | AC 1 per-post key set                              |
| 5   | the handle is no longer lower-cased               | AC 2 case-insensitive conflict + the round-trip    |
| 6   | the PUT body stops being closed                   | self-approval scenario                             |
| 7   | the reserved-handle guard is dropped              | reserved handle                                    |
| 8   | the rate-limit key becomes the address            | the five-an-hour ceiling, both scenarios           |
| 9   | cancelling clears everybody's pending change      | the two-actor ownership scenario                   |
| 10  | verifying does not clear the token columns        | the link's single use                              |
| 11  | the expiry check is removed                       | expired link does not verify                       |
| 12  | **the mapper** returns `passwordHash`             | _nothing_ — 17/17 green; the compiler caught it    |
| 13  | the schema declares it too                        | 4 red, `expectNoPii` among them                    |
| 14  | the E.164 pattern is dropped                      | AC 4 phone                                         |
| 15  | an unknown preference key is ignored              | the mixed-body scenario + two criterion tests      |
| 16  | the write freezes today's defaults                | the empty-body scenario + two criterion tests      |
| 17  | a declared field is validated only when mentioned | AC 4's required-on-every-edit scenario             |
| 18  | the raw token is stored where the hash belongs    | the three-column round-trip + six flow tests       |

Number 12 is the one worth reading twice: it is the only sabotage that left every test green, and
what caught it was `tsc`, not the suite.

## What was filed, and what was deliberately not

- **#870** (medium, `type::bug`) — `PATCH /me/profile` says whether a phone number is already
  registered, one endpoint away from a flow that deliberately does not. Pinned, not fixed.
- **Not filed:** the 414 on a token past Fastify's parameter limit — measured, 36 characters of
  headroom, pinned.
- **Not filed:** `GET /me/profile/public` answers `{ profile }` and the `PUT` of the same path
  answers the DTO bare. Both are asserted as they are, so unifying them stays a deliberate
  breaking change rather than a side effect.
- **Corrected on the issue:** AC 4 names a `country` field that does not exist on this endpoint.

## Counts

```
npm run typecheck                     4 tsconfigs, clean
npx vitest run test/endpoint/account  9 files, 200 passed
npx vitest run test/endpoint/_meta/  21 files, 146 passed
```

Ten scenario documents, 68 scenarios, all ten endpoints ☑ scen · ☑ tests · ☑ green, and every write
endpoint ☑ round-trip. `npm run gen:inventory` was run to verify the front-matter parses and its
three generated artifacts were reverted — the coordinator regenerates them after the merge.

No benchmark: `perf.notBenchable` is recorded only on `POST /me/profile/email`, which is metered at
five an hour by design. The other nine carry no `perf` block, so they are benchable after merge.
