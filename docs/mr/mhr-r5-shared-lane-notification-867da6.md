# M51 — Notification Preferences & Delivery Truth

Round 5, lane C. Branch `mhr/r5-shared-lane-notification-867da6`, rebased onto `59afc4f5` (M50 merged).

Closes #344, #341, #343, #342, #346, #350, #349, #228, #317, #671, #685.

## Running report

Hashes are as of the **2026-09-02 rebase onto `59afc4f5`** (M50 merged) and move whenever the branch
is replayed onto `main`; the order is what is load-bearing.

**Final gate, on the rebased branch, every command unpiped with its exit code read:**
`typecheck 0 · lint 0 · format:check 0 · build 0 · gen:inventory:check 0 · gen:bundles:check 0` and
`TEST_WORKERS=5 npx vitest run` → **EXIT=0**, **632 files, 6160 passed, 1 skipped**, no `Unhandled`
anywhere in the log. The first run after the rebase was `EXIT=1` on four tests; see the rebase
section near the end for what they were and why no per-task gate had caught two of them.

| task      | commit     | state                                                            |
| --------- | ---------- | ---------------------------------------------------------------- |
| breakdown | `1c16e466` | done — 17 tasks, D51.1–D51.10                                    |
| rulings   | `a3b4484c` | folded in, running report opened                                 |
| T51.1a    | `4c68364c` | done — groups vocabulary, 101 events declared                    |
| #671      | `43f5f055` | done — two membership reminders freed from consent               |
| T51.1b    | `f7d90305` | done — the admin surface pages over groups                       |
| T51.1c    | `4309aa68` | done — `NEVER_SILENCED` deleted, groups are the source           |
| T51.2a–c  | `1073d8e0` | done — model, endpoints, one resolver on the send path           |
| T51.3a    | `eac24307` | done — preview: named warnings, and the SEND's chain             |
| T51.3b    | `95480979` | done — test send: no destination field, billed, marked           |
| T51.4a    | `7953ad2e` | done — receipts declared per provider, health reads them         |
| T51.4b    | `c526c158` | done — the signed receipt webhook, and the parked callback       |
| T51.4c    | `d93a62d8` | done — open and click tracking, and who is excluded from it      |
| T51.5a    | `ed72b24a` | done — the window, what accumulates, and how long it stays open  |
| T51.5b    | `1beea3ee` | done — the window closes once, and what it carries               |
| #685      | `183e986d` | done — three call sites reading a memo nothing had filled        |
| T51.6a    | `225cc43e` | done — a sender identity per locale, refused when it is saved    |
| T51.7a    | `2c6c08f7` | done — mentions, checked against the mentioned person's own read |
| T51.8a    | `35e4a93a` | done — the return queue's alarm, recorded rather than only sent  |
| T51.9a    | `d481f1be` | done — the spend report, reading the alerts' own functions       |
| sweep     | `f13f06f3` | done — the four the full suite caught after the rebase onto M50  |

## ⚠️ This MR is a breaking change, and wants the `breaking-change` label

One response shape is removed, deliberately and as the point of the issue:
**`GET /admin/notifications/events` returns `groups`, not `events`** (T51.1b, #344 AC3). That is a
removed response field under M49's T49.7 gate (`scripts/spec-diff/`), which merges after this branch
and will run on this MR's next pipeline if it is still open.

Flagged on its own merits rather than to satisfy a gate: a breaking change belongs in the review
record whether or not something is watching for it. Safe here and nowhere else — the set is bounded
by the code registry, the surface is admin-only, and the flat list of 101 rows is the screen the
issue exists to replace.

Nothing else in this branch is breaking. `previewResponseSchema` GAINS a required `unresolved` and
the test-send endpoint is new; both are additions, which the gate does not fail and no consumer can
notice as a loss.

## Behaviour changes a reviewer should look at

- **`GET /admin/notifications/events` returns `groups`, not `events`** (T51.1b, #344 AC3). Breaking
  by construction and the point of the issue: a flat list of 101 rows is the screen it replaces. The
  page unit moved from the event to the GROUP, because paginating events and grouping afterwards
  renders one group as two with the same name. Safe here and nowhere else — the set is bounded by
  the code registry, and pagination is for sets that grow with use. `total` stays the #531 contract:
  matching rows across all pages, in the unit the page is in.
- **`membership.expiring` / `membership.allowance_low` now send without marketing consent** (#671).
- **A newsletter subscriber's marketing switch reads ON and their marketing still sends** (D51.2 as
  refined at T51.2c). A literal "no preference row ⇒ refuse" would have required a second opt-in from
  everybody who had already given the first, and muted every inherited subscriber with nothing in a
  diff to show it. The consent record remains the opt-in; the switch is how it is turned off, per
  channel, and beats the consent record when set. **Found by a sabotage that did not fail a test** —
  see the table below.
- **Events that a person could not switch off, and now can** (T51.1c, D51.5): the rest of `case.`,
  the rest of `organization.`, `form.submission_ack`, `privacy.erasure_deferred`, and the order
  lifecycle including `order.confirmation`, `order.cancelled` and `order.withdrawal`. The owner
  ruled it and named the order lifecycle explicitly. Asserted by key in
  `preference-registry.test.ts` rather than left as an absence — a consequence nobody can see in a
  diff is a consequence nobody reviewed.

### T51.3a is narrower than the brief assumed, and says so

**A preview endpoint already existed** — `POST …/templates/:channelKind/preview`, rendering sample
context derived from the event's declared `variables` through the real render path. #343 AC1 and AC5
were already met, so this task is the two halves that were not:

1. **`unresolved: string[]`** on the response (#343 AC2). `interpolate` leaves an unknown placeholder
   as a visible `{{marker}}`, which is better than blanking it and still very nearly invisible in a
   body somebody is skimming. Read off the SOURCE, not the rendered output: a `text` contract strips
   markup and a `pattern` one produces no body at all, so scanning the result would miss it on two of
   the five shapes. Always present, empty when there are none — a client that must test for the key's
   absence is a client that will forget to.
2. **The preview now resolves through the SEND path's chain**, not the admin surface's. They differed
   in the last step: the admin chain 404s when no row exists, the send chain falls back to the copy
   the event ships with. An event nobody has saved a template for is exactly the one an operator
   wants to preview, so the shorter chain was previewing something that would never be sent.

`resolveTemplateForSend` moved out of `notify.ts` into
`src/services/notifications/render/resolve-template.ts` — same code, no behaviour change, one home.
Copying it would have been the divergence T41.1d's own doc comment warns about.

### T51.3b — the security property is the shape of the endpoint

**There is no destination field.** Not in the body, not in the params, not in the query. #343 AC4
asks that a test send only ever reach the requesting operator's own verified address, and the
strongest form of that is not a check — it is the absence of the field. `additionalProperties: false`
means a request carrying `to`, `recipient` or `email` is refused by the schema before a handler runs,
and no later refactor can soften a parameter that does not exist. The address is read server-side
from the acting account, which is the rule `NotificationDelivery.originType` already states in its
own doc comment.

Verification is required per kind and the refusal names which of the operator's own is missing:
`email` needs `emailVerifiedAt`, `sms` needs `phoneVerifiedAt`, `push` needs a registered browser,
and `inbox` needs nothing because it addresses the account the session already proves.

It is a **real** send — the ordinary delivery row, the ordinary queue job, so the attempt, the
provider call and the charge are all ordinary (#343 AC5). What it is not is part of the delivery
analytics: `NotificationDelivery.isTest` keeps an operator checking an SMS template out of
`notificationFailures()`, the ops dashboard's figure for how the shop is serving customers.

Not `candidateChannels`: that walks the event's configured ROUTE, and a test send is addressed rather
than routed — an operator should not need a route step for the ADMIN audience to exist before they
can see their own template.

#### AC6 is met by construction and CANNOT be tested end to end today, and that is stated rather than claimed

The kill switch covers metered kinds — `sms` and `push` — and **no event in the registry declares
either**. Every event routes to `EMAIL_SMTP` or `inbox`, so a test send on a metered kind is refused
one step earlier, by the event's own channel list. There is no way to reach the kill-switch branch
through the endpoint until an event declares a metered kind, and inventing one to make a test pass
would be changing the product to satisfy the test.

What was done instead is worth more than that test would have been: the reason string
`"metered channels are switched off (kill switch)"` existed as **four hand-written copies** — in
`notify.ts`, twice in `notification-delivery.worker.ts`, and now here. They are one exported
constant, `KILL_SWITCH_SKIP_REASON` in `limits.ts`. "The same error an ordinary send would get" is
now structural rather than textual, which is the property AC6 actually wants; a string repeated four
times is a claim that holds only until somebody edits one of them.

**AC6 is therefore reported as met by construction and NOT verified by test.**

### Two defects found in passing, neither worked around

1. **`notify()` sends a push notification to an email address.** `dispatchRouteGroup` sets
   `destination: group.kind === "inbox" ? profile.id : address`, so `push` gets the address — while
   `push.provider.ts` documents `to` as a user id and `listPushSubscriptions(message.to)` queries
   `where: { userId }`. Every push send would therefore look up subscriptions by an email address and
   find none. Not reached today because no event declares `push`, which is why it has gone unnoticed.
   **M41's code, not mine — reported, not patched.** The test send does the right thing (the
   operator's user id) and says so in a comment, because a test send that reproduced the defect would
   be testing the defect.
2. **`admin-notification-templates.test.ts` never cleared its queue mock between tests.** The mock is
   module-level and survives `resetDatabase()`, so "nothing was queued" was reading the previous
   test's send. Caught by T51.3b's unverified-operator case failing on a call it did not make — an
   assertion that would otherwise have passed for the wrong reason. One line in `beforeEach`, with
   the reason.

### T51.4a — three answers where there was one

`NotificationAttempt` gains `receiptState` / `receiptCode` / `receiptAt`, and the vocabulary is what
carries the issue: **`not_supported`, `pending`, `delivered`, `undelivered`.** Before this, a
transport that cannot report and a transport that reported failure were the same row — which is how
"a number disconnected six months ago looks identical to one that received the message" (#342's
opening line) came to be true.

**Declared per provider, and required rather than optional.** `NotificationChannelProvider.receipts`
is `"none" | "webhook"` with no default, because both defaults are wrong: `"none"` on a provider that
does report silently discards receipts, and `"webhook"` on one that does not leaves every message
pending forever — which looks exactly like an outage. The compiler asks the question; the registry
refuses a value outside the two at boot; and the test asserts the shipped matrix contains **one of
each**, so "declared per provider" is not a rule with a single answer in it.

The matrix: SMTP `none` (the 250 at handover is all the protocol says; a bounce is an email hours
later in no agreed format, and an ESP with a webhook would be a different provider type), Twilio
`webhook`, web push `none` (the 201 means the push service accepted it for a subscription; whether
the browser ran the worker is not reported by design), inbox `none` (the insert IS the delivery).

**Delivery health is a second reading, not a change to the breaker.** `deliveryHealthFor()` is
deliberately not folded into `breakerStateOf()`: the breaker decides whether to SEND and answers
"can this provider be reached", while this decides what an operator is TOLD and answers "did its
messages arrive". Feeding receipts into the breaker would take a channel out of service hours after
the fact, on asynchronous evidence — a gateway that is up and whose numbers are dead is a fact to
show somebody, not a provider to stop using.

`deliveryRate` is **null** when the provider does not report, and that null is the AC: a
supported-nothing channel reads `unreported`, never sick. A reporting channel with nothing resolved
reads `unknown` — waiting is not failing, and `degraded` there would alarm on every batch minutes
before its callbacks land. Refused attempts are excluded, because a send the gateway refused has no
receipt to wait for; counting it would let a batch of bad addresses make a working gateway look like
it never delivers, which is the mistake `OUTAGE_FAILURE_CLASSES` avoids one level up.

### T51.4b — verify, deduplicate, persist, answer, resolve

`POST /webhooks/notifications/:providerKey`, appended to the **existing** "Signed machine webhooks"
bundle (`T30.22`) rather than given one of its own — its scenario class IS that bundle's, and a second
bundle would give two of them a claim on one area. Two extra ACs added there, so the byte-identity and
the parking are the bundle's obligations rather than only this branch's.

Each step of the order is there because skipping it has a known failure, and the doc comment says
which: verify before parsing (a parser is code, and running it on an unauthenticated body is the
surface); deduplicate on the **provider's** event id in the database, by unique constraint and caught
violation (check-then-insert is the canonical webhook race); persist before answering (a 202 is a
promise the callback will not be lost, and one made before the row exists is not); resolve afterwards.

**The secret lives on the CHANNEL, not in an env var.** `webhookSecret` is a declared
`secret: true` config field, so it is secret-boxed by the same declaration that hides `authToken`. An
instance may configure two gateway accounts and each signs with its own; a white-label instance can
generate one without a deploy. Every armed channel of the type is tried, constant-time, and a miss is
indistinguishable from any other miss.

**`NotificationReceipt.attemptId` is a value, not a foreign key.** The row exists precisely for the
case where the attempt does not exist yet, and a foreign key would refuse exactly the callback the
table was built to hold.

The sweep rides **M43's existing scheduler** (D51.6, T43.3c's precedent) — the third feature on that
`scan` tick rather than the third clock to watch. `queue-mocks.ts` therefore gets no diff, which is
expected and not an omission. An expired receipt is left alone and left visible: a callback nobody
could place after a day is a fact about an integration, and deleting it takes that fact away from
whoever is trying to work out what is wrong.

#### The race test that was not a race

The first version of the idempotency test was `Promise.all([post(raw), post(raw)])`, and a deliberate
**check-then-insert passed it three runs out of three** — two `app.inject` calls serialise, exactly
the failure §5 of the shared contract warns about. Rewritten to stage the interleaving by hand: an
open transaction inserts the receipt and does not commit, `recordReceipt` runs for the same provider
event id so its own INSERT blocks on the unique index rather than a SELECT missing an uncommitted
row, then the transaction commits and the blocked insert fails P2002. Check-then-insert reaches that
point having seen nothing and throws. The sabotage now fails twice out of two.

That interleaving is the only one check-then-insert actually loses to, and it is not reachable by
racing two requests.

#### A third registry that is a hand-written list, and this one made tests order-dependent

`resetDatabase()` in `test/helpers/db.ts` truncates a **hand-written list of table names**.
`notification_receipts` has no foreign key — deliberately, see above — so `CASCADE` never reaches it
and it was never cleared. The symptom was not a failure in the new file's own assertions: it was the
DEFAULT provider event id in a fixture colliding with a row a previous test had left behind, so a
receipt was silently deduplicated away and a later test failed on a count that had nothing to do with
it. Fixed by naming the table. It is §6's shape exactly — a hand-written list making a claim about
the schema — and the failure it produces points at the wrong test.

### T51.4c — the tracking half, and the four questions it forced

The owner chose open and click tracking over the narrower delivery-only option knowing what it
costs, so this task is the obligations, not the pixel. The pixel is thirty lines.

**A token names a delivery, and nothing else.** `<deliveryId>.<hmac>` under `ENCRYPTION_KEY`,
base64url, compared with `timingSafeEqual`. A click token carries an **index into the list of links
stored on the delivery row**, never a URL — so there is no caller-supplied target to sanitise,
because there is no caller-supplied target at all. That is #342's open-redirect obligation answered
by shape rather than by a validator: the redirector's only reachable destinations are the ones the
message itself contained.

**One canonical spelling per index.** The index parser started as `Number.parseInt`, which accepts
`00`, `0x0`, ` 0` and `0abc` as zero — four spellings of one token, each with a different HMAC, and
my own comment beside it claimed the token was unique per link. Tightened to `/^(0|[1-9]\d*)$/`.
Nothing exploited it; it was a comment that had become false, which is the kind that survives.

**An unknown token answers exactly as a known one does.** The open endpoint returns the same 43-byte
GIF, the same headers and the same status whether the token verifies, names a delivery that does not
exist, or is refused outright — asserted as a **byte comparison between two responses**, not as two
expectations that happen to agree. The click endpoint answers 302 either way, to the stored
destination or to the tracking base. There is no shape of request that distinguishes a real delivery
id from an invented one, which is what "never an oracle" means when the caller can try a million.

**Exclusion is a person's answer, and the messages look different.** `User.trackingOptOut` is
surfaced on the preferences endpoint as `tracking`, the same GET and PATCH that carry the groups, so
a recipient has one place to answer. An excluded recipient's message has **no pixel and unrewritten
links** — asserted on the rendered body, not on a flag. An **anonymous** recipient is never tracked
at all: there is no account to hold the answer, and one whose address later became an account
inherits that account's answer rather than defaulting to yes.

The tracking events are personal data throughout: classified `personal` in `personal-data.ts`, linked
through the delivery so erasure cascades, rendered into the person's own export, and given a **30-day**
retention against the delivery's own 90. The aggregate is what has lasting value; the per-person
event does not, and the shorter window is the difference between the two written down.

#### The write-back is per recipient although the render is per locale

`dispatchRouteGroup` renders once per locale and then loops recipients. A tracked body cannot be
shared: every token names one delivery. So the links are extracted **before** `createDelivery` (they
are stored on the row) and the body is rewritten **after** (a token names a row that does not exist
until then), and the rewrite writes back into the per-locale `rendered` object. That is safe only
because `rendered` is rebuilt inside the loop for the next recipient — stated in a comment at the
site, because it is exactly the kind of aliasing a later reader would tidy away.

#### A column default that Prisma will not write for you

`trackedLinks` was added as `TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[]`, and `prisma migrate diff`
then wanted the default dropped, since the Prisma field had none. Dropping it made **every SKIPPED
delivery** fail on a null constraint: those creates do not name the column, and without a Prisma-side
default the client omits it from the INSERT rather than falling back to the database's. Fixed the
other way round — `@default([])` on the field, the database default kept. The rule this leaves: a
database default only covers an INSERT that omits the column, and Prisma omits it only when the model
says it may.

#### 🔴 I destroyed my own uncommitted work with `git checkout --`, for the second time this round

Debugging a failing tracking test, I removed a temporary `console.error` from `notify.ts` with
`git checkout -- src/services/notifications/notify.ts`. The file was **tracked and dirty**, and the
command took every T51.4c edit in it with the debug line: the recipient's `trackingOptOut`, the
base-URL read, the extract, the `trackedLinks` write and the rewrite. Nothing warned; the next test
run simply reported that no link had been rewritten, and I spent two probes proving the tracking code
was never called before I looked at what I had run.

It is recorded here because §5 of the shared contract names this exact hazard, and I read it, and did
it anyway — the sabotage discipline trains the hand to reach for `git checkout --`, and the hand does
not check whether the tree is clean first. The rule that would have saved it is narrower than "be
careful": **remove a debug line with the editor, never with the tree.** `git checkout --` is a
sabotage-restore command and belongs nowhere else. The edits were re-applied from the report and the
suites are green; nothing was lost but the time.

### T51.5a — the digest window, and the default I implemented and then reverted

A window is one row per (recipient, group, channel kind) with `closed_at IS NULL`, and the events
waiting in it are items. Two claims, both the database's rather than the application's:

- **Opening** is an INSERT against a **partial unique index**,
  `notification_digest_windows_one_open ON (user_id, group_key, channel_kind) WHERE closed_at IS
NULL` — raw in the migration because Prisma cannot express the WHERE, on the
  `reservations_one_active_per_unit` precedent. Two events in the same millisecond therefore
  accumulate into one window: the loser of the INSERT re-reads and gets the winner's window.
- **Closing** (T51.5b) is the mirror: a conditional UPDATE against `closed_at IS NULL`, where exactly
  one racer sees one row affected.

Neither is a lock. A lock is a convention that holds while everybody remembers it; an index is a
constraint the database enforces against code nobody has written yet.

#### 🔴 D51.10 — digesting is OPT-IN, and the other reading was written first

The brief's AC5 reads "the window is the **group's** declared window unless the person's cadence
names another", which taken literally means a group declaring `digestible: { windowMinutes: 60 }`
batches by default. I implemented that, and it is wrong for a reason no acceptance criterion
mentions: **it delays every order confirmation on this instance by up to an hour, for every recipient
who has never opened the settings page.** No producer changes, no endpoint changes, no diff a reviewer
would stop at — the messages simply start arriving later. That is a product decision the owner did
not take.

It also disagrees with what T51.2a had already shipped, where a stored row's cadence defaults to
`realtime`.

So the default is **realtime**, and a person opts in. What is kept from the other reading is the
group's window as a **floor**: `claim_progress` declares four hours because its content needs that
long to settle, so somebody asking for hourly gets four hours and somebody asking for daily gets a
day. Both numbers are used and neither silently overrides the other.

**This is the one decision in M51 I would most like overruled if the owner disagrees**, and it is a
single function to overrule: `digestWindowMinutesFor`'s `if (!row) return null`, four lines with the
argument written beside them.

#### How a recipient actually turns it on

The coordinator upheld the reversal on the condition that this MR says so plainly, so:

`GET /account/notification-preferences` returns one row per **group × channel kind**, each carrying
`enabled`, `cadence` and `windowMinutes`. `PATCH` the same path with `cadence: "hourly"` or
`"daily"` on the rows you want batched — the same call that switches a group off, one field over.
`windowMinutes` on the response then says what that cadence resolves to for that group, which is not
always the named period: a group declaring a longer window wins, so `claim_progress` answers 240 to
an `hourly` request rather than sending at sixty minutes.

`realtime` — or a `cadence` of `null`, which is what an untouched switch reports — is the default and
means what it has always meant: the message goes out when the event fires. Nothing an operator does
in the admin panel enables digesting for somebody else. It is the recipient's own switch, on the
recipient's own preferences screen.

#### The preference DTO stopped saying `realtime` when nobody had said anything

`cadence` on `ChannelPreferenceDTO` is now `Cadence | null`, and a new `windowMinutes` says what null
resolves to. Reporting `"realtime"` for a switch nobody had touched was harmless while cadence meant
nothing; the moment it decided whether a message waits, it became the screen stating a choice the
person had not made. `isDefault` already said the row was absent — but a client reading `cadence`
alone would have been told the wrong thing. Not a breaking change: the endpoint ships in this MR.

#### What accumulation does NOT change

The delivery row is written exactly as before, and only the enqueue is skipped (#346 AC8). A digest
that swallowed its events would take them out of the delivery log, the export, the analytics and the
answer to "was I told" — so the row exists from the moment the producer fires, and the item points at
it. Six tests cover the shape; the mandatory refusal has its own.

### T51.5b — a digest is one message with several bodies, not a new kind of message

There is **no digest event and no digest template**. The carrier is the first item's own delivery row
and the body is the items concatenated, which is what guarantees #346 AC2 by shape: with one item
there is nothing to concatenate, so a window of one delivers the ordinary message the producer would
have sent, down to its own subject. There is no branch to forget.

What the count changes is the **subject**, and only above one. Two keys in both catalogues chosen by
count — `subject_one` and `subject_many` — rather than one string with a number in it, because "1
updates" is the reader-facing failure and English and Farsi do not agree about where a plural starts.
`subject_one` is unreachable while the rule above holds, and it is there precisely so that breaking
the rule produces correct grammar rather than the failure #346 names.

#### The claim, and a race that actually raced

`claimWindowClose` is a conditional `UPDATE … WHERE closed_at IS NULL`, and the winner is whoever
sees one row affected. The concurrency test does **not** run two closes under `Promise.all` — the
mistake sabotage 20 caught a task earlier. It stages the interleaving: a transaction writes
`closed_at` and holds it uncommitted, the contender's UPDATE blocks on that row lock, the holder
commits, and the contender re-evaluates its WHERE against the committed row and gets zero. A
check-then-write implementation reads around the lock instead, finds `closed_at IS NULL`, and sends —
which is the failure the test has to be able to see.

#### One provider call, one billable attempt

Each carried event keeps its own delivery row and gets its own attempt when the carrier resolves
(#346 AC8), but a passenger's attempt carries **no cost, no units and no channel**. There was one
call to one provider. Costing the passengers too would make T51.9a's report say a digest of five cost
five times what the provider charged, and **a report that disagrees with the invoice is worse than no
report** — which is the whole reason #349 exists. Asserted as the printed figures, not as a count.

#### AC5's "underlying record deleted" is narrower than it sounds

Deleting a template does **not** make an item unrenderable: `resolveTemplateForSend` falls back to the
event's own built-in default, which is behaviour a shop relies on. The item that genuinely cannot be
rendered is one naming an event **the registry no longer declares** — retired in a later milestone
while the window was open. That is what the test builds, and the omission lands on the item's own
delivery row as `SKIPPED` with the reason, so "why did I not get this" stays answerable.

#### It is the fourth feature on one clock

`digest-window` is a job name on `notificationReminderQueue`, beside `scan`, `remind` and
`report-schedule`, and the sweep rides the same `scan` tick as the receipt sweep. **`queue-mocks.ts`
is untouched** (D51.6). The sweep only ENQUEUES — the claim that decides who sends is in the job, so
two overlapping sweeps produce one send rather than a race the sweep has to win.

`channelsForKind` moved out of `test-send.service.ts` into `channels/for-kind.ts` when the digest
became its second caller. A copy would have been the second answer to "which channel carries this".

### #685 — a memo nothing had filled, and the comment that swore otherwise

`locale.plugin.ts` registers only an **`onSend`** hook, and `resolveRequestLocale` memoizes onto
`request.localeCode` at that point. So the memo is empty for the entire life of every handler, and
three call sites read it directly. No error, no warning — a correct-looking value that was simply the
fallback.

| where                              | what it did                                  | what it does now                                         |
| ---------------------------------- | -------------------------------------------- | -------------------------------------------------------- |
| `claim.controller.ts`              | stored `null` on **every claim ever raised** | resolves the locale in the handler                       |
| `inventory/verification.routes.ts` | stored `undefined` on every waitlist join    | the same                                                 |
| `abuse-gate.ts`                    | refused **every blocked address in English** | answers in the language the request asked in, at no cost |

The claim one is why this was high. Guest claimants have no account preference to fall back on, so
they were answered in the instance default **about a return of their own goods** — the one flow where
they are already unhappy.

#### The abuse gate is the decision, and it is NOT `resolveRequestLocale`

That resolver reads the enabled-locale set, and **AC1 of this gate is that a refusal costs no
query** — a blocked address is hostile by definition, and a lookup per hostile request is the
amplifier the whole path is shaped around. So `languageOfHeader` picks the first `Accept-Language`
tag the **catalogue** has words for: a pure function, no I/O, and the catalogue is the enabled-set
check for this purpose. A catalogued-but-disabled locale would be answered in, which is an acceptable
trade for a refusal message and better than answering everybody in English.

It also needed a string to answer WITH: `RATE_LIMITED` was in no catalogue, so the corrected plumbing
resolved to the English fallback and changed nothing a reader would notice. Added to **both**
catalogues. **This is worth generalising: a locale fix that cannot be seen in the response is not
finished, and the way to find out is to assert on the bytes rather than on the code path.**

#### The comment gets a test, in three places

`claim.controller.ts:42` asserted, in as many words, that the locale was "resolved by the locale
plugin and memoized on the request". It was not, and that is the fourth comment this round asserting
a property that is not true. Per §4 of the lane contract each now has a test that fails when it stops
being true:

- `test/endpoint/order/claim-locale.test.ts` — a claim raised with `Accept-Language: fa` stores `fa`,
  and one raised with no preference stores `en`. **A pair, deliberately**: a resolver stuck on either
  language passes one and fails the other.
- `stock-waitlist.test.ts` — the same pair on the waitlist join.
- `abuse-control.test.ts` — a blocked address gets two different messages for two different headers,
  **and `prisma.setting.findMany` is asserted not to have been called**, so the fix cannot later be
  "improved" into the query AC1 forbids.

Verified by sabotage: putting `request.localeCode ?? null` back fails the claim pair with `expected
null to be 'fa'`.

### T51.6a — a sender identity per locale, and two things that are declarations rather than checks

The overrides live inside the channel's existing JSON config, under `identities`, keyed by locale:

```json
{
  "fromEmail": "hello@shop.test",
  "fromName": "The Shop",
  "identities": { "fa": { "fromName": "فروشگاه" } }
}
```

A locale added next year needs a **key, not a column** (#350 AC6), and a locale with no entry falls
through to the channel's own values, so a missing override is never a failed send (AC2).

#### AC5 is a declaration the registry enforces, not a rule this code follows

A field is `identity: true` or `secret: true` and **the registry throws at module load if a provider
declares both** — beside the `receipts` checks, in the same block, for the same reason. So the write
path cannot be argued into putting a from-name through the secret box, and the read path cannot leak
a credential onto the admin screen: the only branch that returns a value in the clear is the one for
fields that are not secret, and `identities` is beside it because it holds none.

The acceptance criterion warns this is easy to get backwards, and it is right about why: the config
blob already holds secrets, so adding a non-secret beside them invites boxing it "for consistency" —
which would make it unreadable on the screen it exists for, for no gain.

#### AC3 is enforced where the mistake is made

An SMS sender id that is one character too long fails **every send it is ever used for**, so it is
refused when it is SAVED. The base `fromNumber` keeps its E.164 pattern — an override may also be an
alphanumeric sender id, which is a different shape with its own rules (≤11 characters, letters digits
and spaces, at least one letter, because a purely numeric "sender id" is read as a number by the
carriers and rejected). That is what `identityPattern` is for: the same field, a different rule for
the override.

Every refusal names `identities.<locale>.<field>` and never echoes the value, in the shape the
existing per-field errors use.

#### AC4 is bytes, and the encoding is ours on purpose

A `From` header is ASCII by protocol, and a Persian shop name put in it raw is mangled or dropped by
whichever relay is strictest — a failure nobody reports, because it looks like the recipient's mail
app. `encodeDisplayName` emits an RFC 2047 encoded-word, and the test asserts the **exact header
bytes** — `=?UTF-8?B?2YHYsdmI2LTar9in2Yc=?=` — rather than the string it renders back to. Leaving it
to the transport would have made the property nodemailer's and untestable here.

#### A read-side filter as well as a write-side rule

`identityForLocale` applies only fields the provider declares as identity. The write path is what
refuses a bad identity; the read filter is what makes a row that predates a provider change — or one
written by hand — harmless rather than a way to set an arbitrary config field per locale. Tested by
storing `{ fa: { host: "evil.test" } }` directly on the row and asserting the host does not move.

#### `configFields` needed the flag ADDED to a response schema to be visible

`identity` had to be listed in `configFieldsSchema` or fastify's serialiser would drop it: a response
schema serialises to its declared properties, so a flag missing from that list is a flag the admin
screen never sees however carefully the provider declares it (#350 AC7). Same family as the
`RATE_LIMITED` catalogue gap — **the code path was right and the surface showed nothing.**

### T51.7a — a mention is a disclosure, and the check is the mentioned person's own read

A mention notification says which record it is about and quotes part of what a colleague wrote about
it. So `mentions.ts` asks `assertTargetReadable` — the same function the remark surface asks of the
CALLER — again, of the RECIPIENT, built the way the request pipeline builds an actor: memberships,
acting organisation, capabilities narrowed to it. Not an approximation of that answer, the answer.

Everything that turns an `@handle` into somebody to notify is in that one file, so there is one place
the check can be forgotten and one place to look for it.

**Tested per target type, four tests rather than one example**, because readability differs by
target: `order`, `entry` and `case` are narrowed by organisation and each of the four is guarded by a
different capability, so one passing test is evidence about one branch of a four-way conditional.

**What the author is told, and what they are not.** A mention that did not deliver comes back as the
**handle**, and nothing else — learning that a colleague lacks `orders:manage` is a smaller
disclosure than the record, but it is still one (#228 AC3). A handle matching **nobody** is in
neither list: it is plain text, and reporting it would be a way to enumerate handles.

**Deliberate refusals.** `pickActingOrganization` throws for somebody with several active memberships
and no chosen context — we cannot know which organisation they would be reading in, so we do not
notify. A missed notification is recoverable; a leaked one is not.

#### `ops_collaboration` is a nineteenth group, not a fifth member of `ops_inbox`

`ops_inbox`'s stated test is "somebody outside sent something in". A mention comes from **inside**, it
names one person rather than an inbox, and it carries a reference to a record the recipient has
already been checked as able to read. Filing it with the leads would have meant a rule about outside
contact quietly covering internal conversation. Two catalogue keys per locale; no group count is
pinned anywhere (checked).

#### AC7's "not notified again" needs no stored mention set

The newly added handles are the new body's minus the pre-edit body's, and the pre-edit row is already
in hand in `updateRemark`. Storing a mention set would be a second copy of a fact the text already
carries — one that goes stale the first time a remark is edited by a path that forgot to update it.

#### An email address in the body is not a mention of its domain

`marco@shop.test` parses to nothing, because a handle must not be preceded by a word character or a
second `@`. Its own test, since that is the kind of thing a regex quietly gets wrong.

### T51.8a — one row that is the record, the guard and the lock

`ClaimAgeingAlert`'s unique key is `(claim, state, threshold)`, and that one constraint does three
jobs:

- **the record** (#317 AC8): the state, the reason, the threshold and the age it actually reached, so
  "how long do returns take, by reason" is answerable from rows rather than from somebody's inbox;
- **the already-alerted guard** (#317 AC2): a threshold crossed once has a row and the next sweep
  skips it — an alarm that fires hourly is an alarm somebody mutes, and a muted alarm is worse than
  none;
- **the claim between two sweeping workers** (#317 AC5): both INSERT, one loses on P2002 and does not
  send.

The concurrency test races **the claim**, not two whole sweeps: two sweeps under `Promise.all` each do
several queries first and serialise on the pool, which passes whether or not the claim works. That is
the same mistake sabotage 20 caught in T51.4b, avoided here by construction.

#### Thresholds are a LIST, and the highest crossed one wins

A single number makes half of AC2 unimplementable — there is no "next threshold" to escalate to. So
`ClaimState.slaThresholdsMinutes` is `Int[]`, empty by default, and every existing row keeps exactly
what it had. The sweep announces the **highest** threshold a claim has already crossed: four days
overdue on a one-day threshold arrives as four days, rather than as a one-day alert that then has to
escalate one sweep at a time.

#### `stateSince`, because `updatedAt` is not what was being asked

The SLA question is how long a claim has been waiting **here**, and `updatedAt` moves when an
operator adds a note. `Claim.stateSince` is set by `transitionClaim` and by nothing else.

#### Terminal is read from the flag, never from a key

`ClaimState.isTerminal` decides whether a claim is still waiting. Comparing keys would be a second
list of what "finished" means, wrong the first time an owner adds a state — which M40 built the
workflow as rows specifically to allow. Tested by configuring a threshold on the terminal state,
which is exactly the operator mistake the flag has to survive.

#### It is the fifth feature on one clock, and the second with a job name

`claim-sla` rides `notificationReminderQueue`, enqueued from the same `scan` tick. Its own job rather
than inline, because the sweep reads the whole non-terminal queue and a slow one must not delay the
reminder scan sharing that tick; the job id collapses per minute, and the per-alert unique key makes
even two of them harmless. **`queue-mocks.ts` unchanged** (D51.6).

### T51.9a — the report that the missing ceiling assumes

The metered-provider policy has **no hard spend ceiling** — the owner's explicit call, risk stated.
That makes this a control rather than a dashboard, and three things follow from it.

**Uncosted is a row, not a zero.** `cost_minor` defaults to `0`, so a zero says nothing: an
unmetered email and a metered SMS nobody priced look identical. What separates them is
`currency_code`, which only a provider that priced the send fills in. Every group therefore reports
`costing` as `costed` or `uncosted`, and an uncosted row carries `costMinor: null`. A metered
provider appearing in an uncosted row is the configuration gap the column exists to surface.

**Costed at what it cost when it was sent — by construction, not by care.** The cost is on the
attempt row, written by the provider at send time and never revised. The price list is not consulted
and could not be. The same property is why this report's new cache dataset has no invalidation hook:
a closed period cannot reopen when nothing rewrites the rows, which is exactly the property `orders`
and `inventory` lack. That reasoning is written into `REPORT_DATASETS`, along with the thing a later
feature must not do — start UPDATING an attempt's cost without adding a bump.

**Agreement with the alerts is one query, not two numbers.** #349 AC6 asks that the report and the
two alerts agree. Comparing figures is the weak way; the strong way is that there is only one
function. `spendSince()` and `countAttemptsSince()` were reduced to one-line delegates of
`spendBetween(since, until?)` and `countAttemptsBetween(since, until?)`, and the report calls the
same two. The test then runs `checkUsageAlerts()` **for real** and asserts the alert's own
`spentMinor` payload equals the report's `meta.alertBasisMinor`.

Two decisions worth a reviewer's eye:

- **`meta.alertBasisMinor` is published with a warning attached.** It is the figure the monthly alert
  compares against its threshold, and it is a naive sum of minor units across currencies — a €1
  charge and a $1 charge add to 200. That is M41's existing behaviour and this branch does **not**
  silently correct it: the per-row converted column is the honest figure, the meta key is the
  alarm's, and printing both beside a note is how a reader sees they are different questions.
  Correcting the alert is a change to M41's behaviour to make M51's numbers prettier, which is the
  thing the lane contract forbids. **It is worth an issue.**
- **The conversion date is part of the answer.** A closed window converts at the newest rate
  effective on or before the window's end, an open one at `now`, and both the rate and its
  `effectiveAt` are columns. Converting last March at today's rate would contradict "the rate in
  effect when it was sent" in the other dimension — the sabotage below is exactly that break.

**A missing rate is `null`, never `0`.** A provider currency with no rate, or one the instance does
not carry at all, reports no converted cost and says so in `meta.conversionNote`.

**Scope: `unscoped`, with the reason recorded.** An attempt carries no organisation and could not:
the providers are configured once for the instance and bill it once, and narrowing this would print
a portion of an invoice nobody receives in portions. The engine writes an `ReportUnscopedRun` audit
entry for every run, which is the trace an unrestricted total leaves.

**No migration, and that is the answer to #349's "its migration does not insert blind".** There is
no capability to insert. Permissions are DERIVED from `catalog.ts`, and roles hold coarse
capabilities in rows (#537); adding `report` to the `notifications` resource makes
`notifications.report` reachable by exactly the holders of `notifications:manage` — super-admin and
developer, not fulfilment, editor or support. The test proves it the way the skill demands: it
builds an operator, resolves their grants **from the rows**, and runs the report through the gate.

### Rate-limit tiers, for M49's T49.8

Under D49.4's provisional vocabulary, one endpoint on this branch does not derive:
**`POST /admin/notifications/events/:key/templates/:channelKind/test-send` is `metered`** — it bills a
real message through a real gateway. It carries its own per-OPERATOR limit today (5/min, keyed on the
account rather than the IP, so operators sharing an office do not spend each other's allowance);
M49's tier is the one that should win if the two disagree.

The two tracking endpoints in T51.4c are `public-unauthenticated` and derive. The receipt webhook is
`webhook` and derives. The preference endpoints derive.

## Registries touched

- `src/i18n/messages/{en,fa}/notification-preferences.ts` — **new domain file** per the registry
  protocol, plus one import and one array entry in each `index.ts`. 48 keys (18 group labels, 18
  hints, 6 refusals per locale), single-brace dialect.
- `prisma/schema.prisma` — one appended model block, plus one relation line on `User`.
- `prisma/migrations/20260902400000_m51_notification_preferences/` — inside the M51 timestamp block.
- `src/services/privacy/personal-data.ts` — `NotificationPreference`, `personal` / `delete`.
- `src/services/authz/scoped-tables.ts` — `global_()`, with the reason.
- `src/services/retention/policy.ts` — `retained()`, with the reason.
- `scripts/endpoint-inventory/bundle-map.ts` — bundle **T30.135**, appended as phase 3.
- `test/unit/endpoint-bundles.test.ts` — reserved **130–134** for M50, the gap below my block.
- `test/endpoint/_meta/list-pagination-contract.test.ts` — `EXEMPT` entry, with the reason.
- `test/endpoint/_meta/bundle-map.test.ts` — under-floor entry for T30.135, with the reason.
- `prisma/migrations/20260902401000_m51_test_send_marker/` — `notification_deliveries.is_test`,
  defaulted false and NOT NULL, so every existing row stays what it was and no backfill is needed.
  Verified with `prisma migrate diff --exit-code` → 0, "No difference detected".
- `src/services/audit/audit.service.ts` — one action, `notification_template.test_send`.
- `prisma/migrations/20260902403000_m51_notification_receipts/` — the `notification_receipts` table.
- `scripts/endpoint-inventory/bundle-map.ts` — the webhook route appended to **`T30.22`**, plus two
  extra ACs on that bundle. No new bundle.
- `src/services/privacy/personal-data.ts` — `NotificationReceipt`, `holds: "none"`.
- `src/services/authz/scoped-tables.ts` — `NotificationReceipt`, `global_()`. `scopingColumns()` does
  not yield it, so no leakage-matrix factory; the same position `NotificationPreference` is in.
- `src/services/retention/policy.ts` — `NotificationReceipt`, `purgeable` at 90 days / floor 7, the
  same window as the attempt it explains.
- `test/helpers/db.ts` — `notification_receipts` added to the truncate list. See below.
- `prisma/migrations/20260902402000_m51_delivery_receipts/` — three columns on
  `notification_attempts` and one index. `receipt_state` defaults `not_supported`, so every row
  already in the table stays what it was; a default of `pending` would put the whole history into a
  state nothing will ever resolve. **Timestamp note:** the breakdown predicted `…400010` and
  `…400020` for T51.4; the actual sequence is `400000`, `401000`, `402000`. Inside the M51 block
  either way, and increasing, which is what matters.
- `src/i18n/messages/{en,fa}/notification.ts` — three refusals, single-brace dialect (no params).
- `src/services/privacy/export-sections.ts` — `NotificationPreference: "notifications"`, and the
  section rendered in `export-bundle.ts` as `channelPreferences`. **A twenty-eighth fail-closed
  registry, and one no checklist names** — see below.
- `prisma/migrations/20260902404000_m51_tracking/` — the `notification_tracking_events` table,
  `notification_deliveries.tracked_links` and `users.tracking_opt_out`. The array column keeps its
  `DEFAULT ARRAY[]::TEXT[]` and the Prisma field carries `@default([])`; see the note above for why
  the two must agree.
- `src/services/privacy/personal-data.ts` — `NotificationTrackingEvent`, `holds: "personal"`, linked
  `by: "parent"` through the delivery, `export: "full"`, `erase: "delete"`.
- `src/services/authz/scoped-tables.ts` — `NotificationTrackingEvent`, `global_()`.
  `scopingColumns()` does not yield it; the same position the other two M51 models are in.
- `src/services/retention/policy.ts` — `purgeable` at **30 days / floor 1**, deliberately shorter
  than the 90 the delivery it belongs to keeps.
- `src/services/privacy/export-sections.ts` + `export-bundle.ts` — rendered as
  `sections.notifications.reading`, the twenty-eighth registry again.
- `scripts/endpoint-inventory/bundle-map.ts` — bundle **T30.136**, the two public tracking routes,
  appended as phase 3. Seven extra ACs, since the security properties are the feature.
- `test/endpoint/_meta/bundle-map.test.ts` — under-floor entry for T30.136, with the reason: two
  endpoints that must answer identically to every caller have little to page or filter.
- `src/routes/index.ts` — one registration at prefix `/notifications`.
- `prisma/migrations/20260902405000_m51_digest/` — `notification_digest_windows`,
  `notification_digest_items`, and the partial unique index. `migrate diff --exit-code` → 0.
- `src/services/privacy/personal-data.ts` — `NotificationDigestWindow` (`personal`, by column,
  `summary`, `delete`) and `NotificationDigestItem` (`personal`, by parent, `summary`, `delete`).
- `src/services/authz/scoped-tables.ts` — both `global_()`.
- `src/services/retention/policy.ts` — both `purgeable` at 30 days / floor 1. A window lives for
  hours, so what is purged is always a spent one; the delivery rows it produced keep their own 90.
- `src/services/privacy/export-sections.ts` + `export-bundle.ts` — `sections.notifications
.pendingDigests`, a summary. **The twenty-eighth registry caught this one too**, and for a model
  classified `summary` rather than `full` — so the obligation is not about the export MODE, it is
  about the model being personal at all.
- `src/i18n/messages/{en,fa}/notification.ts` — `notification.digest.subject_one` and
  `subject_many`, single-brace dialect, `{count}` and `{siteName}`.
- `src/lib/queue/workers/notification-reminder.worker.ts` — the `digest-window` job name and the
  sweep on the existing `scan` tick. **No new queue and no new scheduler** (D51.6).
- `src/lib/queue/workers/notification-delivery.worker.ts` — one call after the SENT mark and one
  after each terminal failure, settling a digest's passengers. A no-op for every ordinary delivery.
- `src/services/notifications/channels/for-kind.ts` — **new file**, `channelsForKind` extracted from
  `test-send.service.ts` on its second caller.
- `src/i18n/messages/{en,fa}/common.ts` — `RATE_LIMITED`, the generic refusal an address block and a
  rate limit share. Keyed by ERROR_CODE, which is how that file's generic entries are keyed.
- `src/services/notifications/providers/types.ts` — `identity` and `identityPattern` on
  `ChannelConfigField`; `registry.ts` — the load-time refusal of a field declared as both an identity
  and a secret.
- `src/models/notifications/notification.schemas.ts` — `identity` added to `configFieldsSchema`, or
  the serialiser drops it.
- `src/lib/queue/workers/notification-delivery.worker.ts` — the identity overlay applied to the
  config handed to `provider.send`.
- `src/services/notifications/events/groups.ts` — **`ops_collaboration`**, a nineteenth group, with
  the reason it is not a fifth `ops_inbox` member; `src/i18n/messages/{en,fa}/notification-preferences.ts`
  — its label and hint.
- `src/services/notifications/events/remark.events.ts` — **new file**, one event, registered in
  `registry.ts`.
- `src/services/remarks/remark.service.ts` — `assertTargetReadable` is now exported, so the mention
  resolver asks the same question rather than a copy of it.
- `test/endpoint/_meta/list-pagination-contract.test.ts` — `EXEMPT` entry for
  `remarkWriteResponseSchema`, with the reason.
- `prisma/migrations/20260902406000_m51_claim_sla/` — `ClaimState.sla_thresholds_minutes`,
  `Claim.state_since`, and the `claim_ageing_alerts` table. `migrate diff --exit-code` → 0.
- `src/services/authz/scoped-tables.ts` — `ClaimAgeingAlert: scoped("Claim")`, beside `ClaimItem`.
  Scoped through the parent, so `scopingColumns()` does not yield it and the leakage matrix has
  nothing to prove about it — verified by running it (35 tests, still green).
- `src/services/privacy/personal-data.ts` — `holds: "none"`, with the reason: it names the claim and
  deliberately carries no address of its own.
- `src/services/retention/policy.ts` — `retained()`, like the claim it describes: a service-level
  record purged at ninety days can answer "how long do returns take" about this quarter and not about
  last year, which is the comparison it exists for.
- **`test/helpers/queue-mocks.ts` — deliberately NOT touched.** See D51.6: no queue is added, and
  that file is keyed by the exports of `queues.ts`. The absence is expected, not an omission.
- `src/services/authz/catalog.ts` — `report` added to the `notifications` resource (T51.9a). **No
  migration**: permissions are derived from this file and roles hold coarse capabilities in rows, so
  the new permission is reachable by every holder of `notifications:manage` the moment the process
  restarts. That is #349's "does not insert blind" answered by there being nothing to insert.
- `src/services/reports/types.ts` — `REPORT_CATEGORIES` and `REPORT_DATASETS`, both with the reason
  on the constant. See the pinned counts.
- `src/services/reports/registry.ts` — one import and one spread, the shape the file documents.
- `src/services/reports/definitions/notification.reports.ts` — **new definition file.**
- `src/services/notifications/limits.ts` — the metered-provider policy note now names this report as
  the visibility the absent ceiling relies on, and says removing it takes the control away.

### The registry the model checklist does not name: the export bundle

The full suite failed on `test/integration/export-bundle.test.ts`, not on anything in the two gate
blocks the skill quotes. `personal-data.ts` classifying a model `export: "full"` obliges the bundle
to render it or to defer it on the record, and the check that enforces that lives in an
**integration** test — so neither the ten-file model block nor the endpoint-meta block runs it. Every
lane adding a personal-data model this round is exposed to it, M50 included.

Rendered rather than deferred: `sections.notifications.channelPreferences`. Named
`channelPreferences` and not `preferences` because the bundle already has a top-level `preferences`
section carrying the M34 switch bag — two sections with one name is how a reader concludes the export
contradicts itself. Only rows the person actually set are exported; the eighteen defaults are not
dressed up as eighteen decisions they made.

### No leakage-matrix factory, and that is checked rather than assumed

`NotificationPreference` is `global_`, so `scopingColumns()` does not yield it — verified by running
it (17 models, this is not one). **The matrix passing is therefore NOT coverage of this model.** What
protects it is the endpoint shape: no route parameter names a person, so every read and write is
scoped by the session and there is no ownership check to forget. Asserted directly, with two accounts.

## Pinned counts changed

- `notificationEvents` **101 → 102** at T51.7a (#228), `remark.mention`. **Counted by executing the
  registry on this branch**, not by adding one to 101 — M49 and M50 are in flight beside this lane,
  and if either adds an event the merged total is neither number. **102 → 103** at T51.8a (#317),
  `claim.ageing`. Both moves counted by execution, not by arithmetic.
- **`preference-registry.test.ts`'s proportional assertion did NOT move**, contrary to what the
  breakdown predicted. It bounds `silencingPreference` — which events an M34 _preference_ names —
  and D51.5 changes `protectionFor`, which is what may be silenced _in principle_. The two M34
  preferences still name the same eight events, so the figure is unchanged at 8 of 101. Recorded
  because a prediction that did not come true is worth as much as one that did: had it moved, the
  fix would have been to state the real proportion, never to raise the divisor.
- `REPORT_CATEGORIES` **4 → 5** at T51.9a — `operations` joins `commerce`, `catalog`, `people`,
  `tax`. Notification spend is not any of the four, and filing it under one of them would have made
  the report unfindable in the panel's picker.
- `REPORT_DATASETS` **2 → 3** at T51.9a — `notifications`, the first dataset with no invalidation
  hook. The reason is on the constant, not only here.
- The `notifications` resource's actions **10 → 11** — `report` joins them. No count test pins the
  catalog's total, and none failed.

## Guards verified by sabotage

Each one on a **committed, clean** tree, restored with `git checkout --` and verified with
`sha256sum -c`. `git checkout --` on a dirty file destroys the uncommitted work in it, which is how
M42 lost a purge job.

| #   | the break                                                   | what failed, and how it named the problem                                                                                                                                |
| --- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | deleted `group: "money"` from `wallet.credited`             | throws **at module load**, naming `wallet.credited` and quoting the vocabulary's location. No tests run at all, which is the strongest form: the process does not start. |
| 2   | changed it to `group: "invented_group"`                     | same throw, naming **both** the event and the unknown group.                                                                                                             |
| 3   | moved `order.confirmation` into the mandatory `money` group | `pins the mandatory set` fails, printing `+ "order.confirmation"` — the exact drift D51.1 rejected the per-event flag to prevent.                                        |
| 4   | flipped `membership_reminders.marketing` to `false`         | `agrees with consent.ts` fails, naming **both** members and printing each side of the disagreement.                                                                      |

| 5 | deleted `if (group.mandatory) return DELIVER` from the resolver | `sends a MANDATORY event despite a row that would suppress it` fails, printing `status: "SKIPPED", error: "recipient switched off account_security on email"` — the exact row a security alert must never have. |
| 6 | made the marketing default ignore the consent record | `reads a newsletter subscriber's marketing switch as ON` fails, labelled `marketing/email`. |
| 7 | dropped `channelKind` from the stored-row match | `suppresses ONE kind and leaves the others delivering` fails on `email — a row about the inbox reached it`. |
| 8 | deleted the mandatory refusal on the write path | two endpoint tests fail with `expected 200 to be 422` — the switch was accepted and silently ignored, which is the failure #341 AC3 names. |
| 9 | made the export bundle render an empty preference list | `hands back the channel preferences a person actually set` fails. Not a count: the row the test wrote is the row it looks for. |
| 10 | dropped the `userId` filter from `listPreferencesForUser` | `keeps one account's preferences out of another's` fails, printing the OTHER person's answer (`enabled: false, isDefault: false`). |

| 11 | pointed the preview back at the admin surface's shorter chain | `previews an event whose template has never been saved` fails with `expected 404 to be 200` — the chain difference, in one number. |
| 12 | made every placeholder report as unresolved | all three preview tests fail, printing `[ 'siteName', 'orderNumber', … ]` where one name or none belonged. The pair is what pins it: reporting nothing passes the second test, reporting everything passes neither. |
| 13 | made the preview call `notify()` before rendering | `sends nothing, queues nothing and bills nothing` fails on the delivery rows, not on the queue mock — the row is written even when the queue is not reached. |

| 14 | gave the test-send body a `to` field and honoured it | the sabotage the lane brief names. `refuses a caller-supplied destination outright` fails with `{"audience":"USER","to":"victim@elsewhere.test"}: expected 200 to be 400` — the forged payload is printed in the failure. |
| 15 | wrote `isTest: false` on both delivery rows the test send creates | two tests fail, on the QUEUED row and on the SKIPPED one — the marker is asserted on both paths, not only the happy one. |
| 16 | dropped `isTest: false` from `notificationFailures()` | `system.notification_failures counts FAILED deliveries in range only` fails with `expected 3 to be 2`. The seed writes an operator's failed test send precisely so this number can move. |

| 17 | made delivery health count acceptance as delivery | `a channel with 100 accepted and 0 delivered is visibly DEGRADED` and the `UNKNOWN` case both fail, printing the whole figure — `delivered 0 → 100`, `deliveryRate 0 → 1`, `state degraded → healthy`. |
| 18 | made `reports` true for any registered provider | `a provider that reports NOTHING never reads as sick` fails on `reports` and `state`, which is #342 AC5 exactly: the supported-nothing channel starts looking unwell. |
| 19 | wrote `receiptState: "not_supported"` unconditionally in the worker | **found a real omission before it could be recorded as verified.** `recordAttempt` built its `data` field by field and silently dropped `receiptState` — so the "pending" test failed on the honest code, not on the sabotage. Fixed, then the pair passed and the sabotage failed them properly. |

| 20 | replaced the unique constraint with check-then-insert | **the second break that did not fail a test, and the second real finding.** Three runs out of three passed: `Promise.all` over two `app.inject` calls is not concurrency. Rewritten to stage the interleaving by hand — an open transaction holds the row uncommitted while `recordReceipt` runs, so its INSERT blocks rather than a SELECT missing. The sabotage then fails twice out of two, on `promise rejected "PrismaClientKnownRequestError" instead of resolving`. |
| 21 | parsed and applied the payload BEFORE verifying the signature | both signature tests fail on the receipt row that should not exist — including the valid-signature-over-modified-content case, which is the one a re-serialising implementation passes. |
| 22 | answered 404 for a callback whose attempt does not exist | the byte-identity comparison fails with `status: 202 → 404`, and so does the unreadable-payload case. Two responses compared rather than two expectations that agree, so a reason added to one of them reopens the oracle here. |

| 23 | made the click redirector honour a `?to=` query parameter | `ignores a caller-supplied target in every shape it could take` fails on the first shape, printing the whole header set with `"location":"https://evil.test"` in it. The three other shapes — fragment, extra path segment, encoded — are separate assertions in the same test. |
| 24 | answered 404 for an open token that does not verify | `returns the same pixel bytes for a forged token as for a real one` fails as a whole-response comparison: `expected { status: 404, …(4) } to deeply equal { status: 200, …(4) }`, listing the body, the cache header and the length. Two responses compared, so a difference added to either side reopens the oracle. |
| 25 | made `mayTrack` return true regardless of the recipient's answer | `gives an excluded recipient no pixel and unrewritten links` fails on the rendered body containing `/notifications/track/` — the bytes the person would receive, not a flag. |
| 26 | deleted the "no account, no tracking" line from `mayTrack` | `never tracks a recipient with no account` fails with `expected [ 'https://shop.test/orders/1' ] to deeply equal []` — the stored link list on the delivery row, which is the thing a later report would read. |
| 27 | recorded every click under one `linkRef` | **the third break that did not fail a test, and the third real finding.** See below. After the test was rewritten it fails with `expected [ '' ] to deeply equal [ '0', '1' ]`. |

**Sabotage 27 is the counting mistake the contract warns about, in my own test.** The original
assertion fetched **one** link twice and asserted `count({ kind: "click" }) === 1`. Collapsing every
click onto a single `linkRef` still produces exactly one row, so the sabotage passed: the test proved
"not per fetch" and named itself "per link". Rewritten to send **two** links, fetch the first twice
and the second once, and assert the rows' `linkRef` values are `["0", "1"]` — three fetches, two
links, two rows, and the instrument is the rows rather than their number. The general form is the one
§5 already states and I still walked into: a count cannot distinguish two things collapsing into one
from one thing happening once.

| 28 | made `money` DECLARE a digest window, then removed the mandatory check | a **two-step** sabotage, because all three mandatory groups declare `digestible: false` — so removing the mandatory check alone changes nothing and would have "passed". Step one (money declares a window, check intact): 31 tests green, which is the guard doing its job. Step two (check removed as well): `never digests a MANDATORY group` fails with `expected [ 'money/email' ] to deeply equal []`. |
| 29 | replaced the window claim with check-then-write | both concurrency tests fail. The staged one — a transaction holding `closed_at` uncommitted while the contender's UPDATE blocks — fails on `expected true to be false`, and the `Promise.all` claim pair fails too, so the property has two independent proofs rather than one that might have serialised. |
| 30 | removed the "one item is not a digest" line | `delivers a window of ONE as the ordinary message` fails with `expected '1 updates from Quarkino' to be 'Your Quarkino order is confirmed'` — the sabotage prints, verbatim, the reader-facing failure #346 AC2 names. |
| 31 | billed each digest passenger as its own send | the settlement test fails printing `channelId: null → "cmtk…"` and `costMinor: 0 → 7`. The figures are compared rather than counted, because a cost of zero and a cost of nothing are the same number and a different mistake. |

| 32 | put `request.localeCode ?? null` back in the claim handler | the claim pair fails with `expected null to be 'fa'` — which is the value every claim in the database currently holds. |
| 33 | made the abuse gate resolve the locale through `resolveRequestLocale` | **the fourth break that did not fail a test, and the fourth real finding.** See below. After the test was rewritten it fails with `expected 'Too many requests.' not to be 'Too many requests.'`. |

**Sabotage 33 is the counting mistake again, in a different disguise.** The first version of that
test asserted `prisma.setting.findMany` was never called — wrong method (`findSetting` uses
`findUnique`) and, once corrected, wrong instrument: **the locale plugin negotiates on the way out
for `Content-Language` whatever the gate did**, so both implementations produce the same number of
settings reads per response. Counting could not tell them apart, and the sabotage passed 24/24.

Rewritten to assert the one thing that actually differs: `fa` is **disabled** on the instance and the
refusal is still in Farsi. `resolveRequestLocale` validates against the enabled set — which is the
query — so under it the disabled locale falls back to English and the pair collapses. The general
form, for the third time this milestone: **when two implementations produce the same counts, the
count is not the instrument; find the observable they disagree about.**

| 34 | widened the SMS sender-id pattern to accept anything | both AC3 tests fail with `expected { …(11) } to be an instance of Error` — the over-length id and the numeric-only one were both SAVED, which is the configuration that fails every send it is ever used for. |
| 35 | declared Twilio's `authToken` as an identity as well as a secret | throws **at module load**, naming the provider, the field and the reason: "An identity is shown to an operator and put in a header; a credential is neither". No test runs, which is the strongest form — the process does not start. |

| 36 | resolved mentions without asking whether the recipient may READ the record | **all four** per-target tests fail with `expected [ Array(1) ] to deeply equal []` — the array being the addresses `notify()` was asked to reach. Four, not one: the check is a four-way conditional and a single example would have been evidence about one branch of it. |

| 37 | removed the already-alerted guard, then ran the sweep twice | `alerts once and stays quiet on the next sweep` fails with `expected { alerted: 1, alreadyKnown: 1 } to deeply equal { alerted: 0, alreadyKnown: 1 }` — the row was written AND the alert sent, which is the alarm that fires hourly until somebody mutes it. Two other tests fail with it. |
| 38 | decided "finished" by a key comparison instead of `isTerminal` | `never alerts on a claim that has finished, however old` fails with `alerted: 1`. The test configures a threshold on a terminal state deliberately: that is the operator mistake the flag has to survive, and a key list survives only the keys somebody remembered. |
| 39 | reported an uncosted send's cost as `0` instead of `null` | `splits one provider's costed and uncosted sends into two rows` fails with the assertion's own words: "an uncosted send must report NO cost; a zero says the provider was free". The first attempt failed with `expected +0 to be null`, which names the value and not the property — so the assertion was given a message and the break re-run. |
| 40 | converted at `new Date()` instead of the window's own end | `converts a closed period at the rate in effect then, not the newest one` fails `expected '0.5' to be '0.9'`. The fixture stages a June rate against a March window precisely so the right and wrong answers are different numbers rather than one number reached twice. |
| 41 | dropped `outcome: { not: "REFUSED" }` from both ledger reads | `excludes it from the rows and from the send count` fails `expected [ … ] to have a length of 1 but got 2` — a refusal became a row in a SPEND report, for a message no provider was ever handed. |
| 42 | removed `report` from the `notifications` resource in `catalog.ts` | throws **at module load**: `Report "notifications.provider_cost" declares a permission that is not in the catalog`. The file fails to load and no test runs, which is the strongest form. |
| 43 | published the honest converted total as `alertBasisMinor` rather than the alarm's own figure | `publishes the very figure the alert compares against its threshold` fails `expected 1000 to be 1500`. The case seeds a dollar charge beside two euro ones for exactly this reason: with one currency the two figures coincide and the sabotage would have passed for the wrong reason. |

**Sabotage 6 is the one that paid for itself, and it paid by NOT failing.** The first form of it —
`defaultEnabledFor` returning `true` for everything — failed the endpoint test and left every
send-path test green. A guard that cannot see a break is a finding, so I went looking for why, and
the answer was that the resolver's marketing branch was reachable in exactly one case nothing
covered: a person who had already subscribed to the newsletter. Left alone it would have muted every
inherited subscriber. See D51.2's refinement.

Three assertions were rewritten during this pass because the break made them fail with `expected
false to be true`, which names nothing. A guard that fails uninformatively is half a guard.

Sabotages 1 and 2 fail before any test executes. That is not a test passing for the wrong reason —
the guard is in `defineNotificationEvent`, which `buildRegistry` re-runs over every definition, so a
definition that never went through the helper is still validated. The test file's assertion of the
same property covers the case where somebody removes the module-load throw.

## Coordinator decisions

- **D51.5 ruled**: the group's `mandatory` flag is the single source; `NEVER_SILENCED` becomes a
  projection of it. The admin-audience rule is kept and is orthogonal.
- **D51.10**: the mandatory set is **ten**, not seven — D51.1's security-and-money seven plus a
  third category, _the message that IS the thing the person is owed_: `content.gated_download`,
  `organization.invitation` (not the rest of `organization.`), and the newsletter double opt-in
  confirmation (not the newsletter).
- **D51.6 confirmed**: neither #317 nor #346 adds a queue — both ride `notificationReminderQueue`
  under new job names, per T43.3c. **`test/helpers/queue-mocks.ts` is deliberately not touched**;
  the brief's line asking for two entries per new queue does not apply because no queue is new.
- Bundle block moved to **T30.135–T30.139** (`06f03ae3`).
- Rate-limit tiers: M49's D49.4 derives everything but `metered`. Only the test send declares it.

## Constraints this branch adds to other lanes

Per §2 of the shared contract — a guard you add is a change to every branch in flight.

- **`defineNotificationEvent` now requires a `group`**, refused at module load. Any lane adding a
  notification event must declare one from `events/groups.ts`. This is the only new refusal that can
  make another branch red, and it fails loudly with the event named rather than subtly.
- `groups.test.ts` pins the mandatory event set by key, so moving an event between groups is a
  deliberate edit. It fails printing the key.
- `GET /admin/notifications/events` changed shape (see above).

## Blocked on another lane, worked around

`test/helpers/db-snapshot.ts` is **not on `main`** — it is on M42's branch, which merges first. The
breakdown cited it for T51.3a AC3 ("the usage ledger did not move") and T51.5b AC3 ("exactly one
send"). Rather than write a second one — two implementations of one helper is the "second answer to
one question" this project refuses — those two assertions use the instrument the shared contract
recommends first: assert over the **specific rows** the thing under test would touch, in a context
where it is the only possible writer. That is a stronger assertion than a global `sum(xmin)` anyway,
and it does not need the helper. Neither task is blocked.

## Open with the coordinator

- **A possible fourth member of D51.10's category: `account.data_export_ready`.** Placed in
  `essential_delivery` **provisionally** and flagged rather than decided here. It passes the owner's
  own test — suppressing it stops a feature rather than degrading one, because the export is a link
  that expires and a person never told is a person who never collects it — and the event's existing
  description in `account.events.ts` already reads "Never silenceable: it answers a legal request the
  person made." The owner named three. Mandatory is the safe error, so it sits there until ruled on;
  moving it is one line in `groups.test.ts` and one in `account.events.ts`.

  Two neighbours were tested against the same bar and **failed** it, so they are suppressible:
  `privacy.erasure_deferred` (the erasure happens either way) and `order.withdrawal` (the withdrawal
  is processed either way).

- ~~`membership.expiring` / `membership.allowance_low`~~ — **resolved.** Raised rather than
  worked around, triaged by the coordinator as a defect, cut as
  [#671](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/671) and assigned to this
  lane. Fixed below.

- **A candidate fourth member of D51.10's category: `account.data_export_ready`** — **approved.** It
  stays in `essential_delivery`. The argument that carried it: this is not widening the list, it is
  preventing a silent loss, because the event is protected today by the `account.` prefix that D51.5
  dissolves. `privacy.erasure_deferred` and `order.withdrawal` were held to the same bar and
  **rejected** — both sound legal and both fail for the same reason, the thing happens either way and
  the person is merely not told. The rejections are recorded in the doc comment beside the
  acceptances, because a bar that admits everything that sounds important is not a bar.

## The rebase onto M50, and the four things the full suite caught

`main` moved under this branch while it was being written: M50 (money traceability) merged, and the
2026-09-02 round's blocks are now spent. Seven conflicts, all of them additive, all resolved by
taking BOTH sides in a fixed order — never by hand-merging a generated file:

- **`prisma/schema.prisma`**, twice. The model block appends after M50's, and the `User` relation
  list is a whitespace-realignment conflict; the two sides were diffed **by field name** rather than
  read, and M50 adds nothing my side lacks. `prisma format` afterwards, then
  `migrate diff --from-config-datasource --to-schema --exit-code` → **0, "No difference detected"**.
  Migration order is right by construction: M50 sits at `202609023003xx` and this lane at
  `2026090240xxxx`.
- **`bundle-map.ts`**, **`bundle-map.test.ts`**, **`endpoint-bundles.test.ts`** — the block
  bookkeeping. M50's reservation of 135–139 is now stale and is deleted; this lane took **two** ids
  of its five, so **137–139 move to `SKIPPED_BY_BLOCK_ALLOCATION`** and the round's blocks are fully
  spent.
- **`INVENTORY.md`, `endpoints.graph.*`, `M30-...md`** — generated. Either side taken, then
  `gen:inventory` and `gen:bundles` re-run, per the rule that a generated file is never hand-merged.

Then the full suite, and it found **four** failures that no per-task run had:

1. **`endpoint-bundles.test.ts`** — my own first draft of the skipped list said M51 needed ONE id and
   listed 136 as skipped, while `T30.136` exists. The self-cleaning assertion named it immediately.
   Corrected to two ids; the comment now says the first draft was wrong, because that is what the
   assertion is for.
2. **`short-links.test.ts`** — T51.4c's tracking endpoints add a **new top-level route segment**,
   `/notifications`, and nothing reserved it. A short link on that key would have shadowed the
   segment and stopped every open and click being recorded — a failure that reads as "nobody opens
   our email" rather than as an outage. `notifications` added to `RESERVED_KEYS`.
3. **`conformance.test.ts` · `spec-response-schema`** — both tracking endpoints declared no response
   at all, so the document promised a 200 with no content: nothing validated, nothing documented.
   Each now declares its real media type per response (`image/gif`, and the 302 for the redirector),
   the way the export downloads do — never an operation-level `produces`, which would claim the error
   bodies are images too (#532).
4. **`conformance.test.ts` · `spec-error-envelope`** — the receipt webhook's 401/404/503 use the flat
   provider-facing `{error}` shape rather than the shared envelope. That is deliberate and has three
   precedents (Stripe, carrier, payment), so the fix is an **allowlist entry stating the reason**,
   not a change to the shape: the reader is the provider's retry logic, and a provider that receives
   an unexpected body re-delivers the event.

Two and three are defects this branch introduced and shipped past every per-task gate, because both
live in whole-app sweeps rather than in the feature's own tests. Worth saying plainly: **the model
and endpoint gate blocks the skill quotes would not have caught either.**

## Not done / deliberately out of scope

_(nothing yet)_
