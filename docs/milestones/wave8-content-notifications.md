# Wave 8 — S + N · Content, i18n, SEO and notifications (task breakdown)

> **Status:** 📝 **written 2026-09-19, awaiting the owner's approval.** No code has been written.
> **Source:** families **S** and **N** of `docs/milestones/issue-triage-2026-09-14.md`, re-measured
> live against the labels on 2026-09-19.
>
> 🔴 **Twelve decisions in §6 are the owner's.** Each states the options, the cost of each, and my
> recommendation. §12 will record what was actually decided, and the option that lost, as each task
> lands.

## 1. Recap

**The write happened; the thing that shows it did not.** Where wave 7's defects were invisible from
inside the process and visible in the document, this family's are invisible from inside the _write_
and visible on the _next read_: an asset is deleted and the menu still serves its URL for an hour, a
review is hidden and its stars stay on the cached page, a translation is stored and nothing renders
it, a reply is accepted and never appears. The write is correct, returns 200, and is the last honest
thing that happens.

The second half of the family is the mirror: **the refusal names the wrong thing.** A cancelled
order is told it was dispatched, a rejected filter surface is reported as a rejected filter, an
operator is shown the literal text `{purpose}`, and a translation refused for one reason is given
another reason's sentence.

Base: `main` at **`8fe42eb3`** (the wave-7 merge).

### The population is 44, and it is neither of the two numbers already written down

| measurement                                                              |  count |
| ------------------------------------------------------------------------ | -----: |
| the triage's table, snapshot of 2026-09-14 — **S** 32 + **N** 9          |     41 |
| of those, still open today (four closed by waves 1–7)                    |     37 |
| live label sweep `area::content \| i18n \| seo \| notifications`, opened |     42 |
| …of which **not** in the triage's S+N list                               |     11 |
| …and triage members **not** carrying any of those labels                 |      6 |
| **this wave**                                                            | **44** |

Closed since the snapshot, by earlier waves: **#898** (wave 6), **#923** (W7.18), **#969** (W7.6),
**#1012** (W7.21). Nobody re-triaged them; they were simply in the path of another repair, which is
the third wave running where that has happened.

**The label is not the family, and the family is not the population** — wave 7's finding, and it
held again. Six of the triage's own members carry no content/i18n/SEO/notification label at all
(**#849** `leads-forms`, **#888** `cases`, **#906** `shipping`, **#926** `leads-forms·ugc-cases`,
**#935** `media`, **#1002** `automation`), and the label sweep returns eleven the list never had.

### The seven added, each for a stated reason

| added     | why it belongs here                                                                                                                                                                                       |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **#1100** | 59 message keys translated into both locales and producible by no request. The i18n catalogue's dead weight is this family's subject, and the census that found them is the instrument W8.5 has to build. |
| **#997**  | The same shape one level down: a key thrown from nowhere, kept alive by two doc comments that are both wrong about it. It is one task with #1100 or it is a second sweep of the same corpus.              |
| **#1092** | A profile avatar may name any IMAGE asset in the instance. Its sibling **#898** — the UGC ownership check skipping both unowned sides — was in the triage's S list and is already closed.                 |
| **#1090** | An import preview has no per-row error handler while apply does. Content, and filed while closing a wave-6 content task.                                                                                  |
| **#1089** | A lossless field-type widening is refused with the destructive ones — the escape hatch wave 6 deliberately did not build, now that the refusal is in place and measured.                                  |
| **#1088** | A field's attach position is taken on trust and its default collides after a detach. Content-type authoring, same surface as #1089.                                                                       |
| **#1099** | The content-TYPE config rejection still carries no field — the half **#833** did not move, recorded in wave 7 §12.15 as deliberately left. It is one more surface of a repair that already exists.        |

### The four excluded, each for a stated reason

- **#1097** — five routes compute their organisation reach from a permission other than the one they
  gate on. That is **authorisation** (family Z) wearing a `content` label, and it is the shape wave 2
  built its registry for. It belongs to a Z follow-up, not here.
- **#1006** — cross-organisation short links, `status::blocked` since wave 1: a URL-target short link
  has no organisation anywhere on it, so the fix needs a product answer first. Tenancy (family T).
- **#406**, **#407** — ideas, `status::backlog`. Wave 7 excluded ideas and epics on the same ground.

### Three numbers, measured today rather than quoted

| claim                                            | measured 2026-09-19                                                                  |
| ------------------------------------------------ | ------------------------------------------------------------------------------------ |
| cache modules under `src/lib/cache/`             | **15**, of which exactly **one** (`content-page-cache`) has a dependency-token model |
| `bustAllEntityTranslations` call sites in `src/` | **0** — a cache with an invalidator nothing calls                                    |
| issues in this wave carrying `area::security`    | **3** (#918, #1041, plus #906's subject) — 0 critical, 4 high                        |

## 2. Entry criteria

- Wave 7 merged (`8fe42eb3`) — **met**.
- `main` green: gate 9/10 with `spec:diff` failing by design on the wave-7 breaking set; every other
  step green at 14 718 tests.
- Nothing `status::in-progress` in the project — **met**, verified 2026-09-19.

## 3. Exit criteria (the wave DoD)

1. All 44 issues closed, each from **its own commit body**, each read back `closed` + `status::done`.
2. `closes-audit verify <mr>` reports `by hand 0` and `description 0`.
3. The full gate run and its result recorded — including, if `spec:diff` breaks, a row in
   `docs/api-versioning.md` per break, written **before** the code.
4. Every new guard **sabotage-verified**, and any bound a sabotage reveals written into the guard's
   own header.
5. `docs/mr/wave8-content-notifications.md` written, and §12 carrying one entry per task with the
   decision taken and the option that lost.

## 4. The shape of the wave

```
phase 0  the credential and the two ownership checks   W8.1  – W8.3    (3 tasks,  4 issues) 🔒
phase 1  the instruments                               W8.4  – W8.5    (2 tasks,  5 issues)
phase 2  the i18n catalogue, both directions           W8.6  – W8.8    (3 tasks,  4 issues)
phase 3  the SEO documents that disagree               W8.9  – W8.12   (4 tasks,  5 issues)
phase 4  notification channels, routes and templates   W8.13 – W8.17   (5 tasks,  7 issues)
phase 5  content writes that half-apply                W8.18 – W8.23   (6 tasks,  7 issues)
phase 6  reads that disagree with their own switch     W8.24 – W8.27   (4 tasks,  6 issues)
phase 7  the rest, by the surface they sit in          W8.28 – W8.32   (5 tasks,  6 issues)

                                                     32 tasks, 44 issues
```

**Phase 0 goes first because none of its three is a content question.** #918 turns
`notifications:manage` into "may exfiltrate the notification credential"; #1092 lets any signed-in
user attach any private image in the instance to their profile; #1041 writes personal data about an
account that asked to be erased. Putting a live 🔒 defect behind an instrument because the instrument
has more leverage is the trade this ordering refuses — the same call wave 7 made for #939 and #894.

**Phase 1 goes before phase 2 for the reason wave 7's phase 1 did.** #935 and #958 are two sightings
of one thing: **the dependency-token model covers exactly one of fifteen caches, and every other
cache has a hand-maintained bust list that a write reaches only if its author remembered.** Repairing
two call sites and moving on leaves thirteen caches under the same rule and no way to see the next
one. The same argument makes the message-key rule a phase-1 task rather than a footnote to #962.

**Phase 7 is last because its members share a surface rather than a root.** They are genuine
per-issue repairs and they are ordered by the code they sit in, so one reading of a file serves
several.

## 5. The plan

### W8.1 — a stored credential is not usable against a destination the operator just changed · #918 `effort:M` · deps: none · §6.1 🔒

**Goal / why:** An operator who **cannot read** a channel's SMTP password can still make the instance
send it to a server they choose, in two requests, and read the result. The read mask holds and the
egress path defeats it.

**Personas:** 🔒 security · 🧭 platform · 🔎 auditor

**Current state:** Three properties compose, each correct alone.
`src/services/notifications/channel-admin.service.ts` stores secret-declared fields secret-boxed and
serves `has<Field>: true`; `buildStoredConfig` merges a PATCH over `existing`, so omitting the secret
keeps it — **necessary**, or every edit would demand the password;
`src/services/notifications/providers/smtp.provider.ts:94` then decrypts it in `buildTransport` and
opens an authenticated connection to whatever `host` now says.
`POST /admin/notifications/channels/{id}/verify` returns the result of the attempt.

**Target state:** A change to a field the credential is **scoped to** invalidates the stored
credential for that channel: either the request re-supplies it, or the write is refused naming the
field. Declared once, by the provider, beside `secret` and `identity` — which already exist on
`ChannelConfigField` (`src/services/notifications/providers/types.ts:24`).

**Affected files (likely):** `src/services/notifications/providers/types.ts` ·
`src/services/notifications/providers/smtp.provider.ts` · `.../channel-admin.service.ts` ·
`src/models/notifications/notification.schemas.ts` · `src/i18n/messages/{en,fa}/notification.ts` ·
`test/endpoint/admin/notification-channels.test.ts` · a new `test/endpoint/_meta/` rule

**Sub-tasks:**

- [ ] Add `scopesSecret?: boolean` to `ChannelConfigField`, with the doc block saying what it means
      and why it is not `identity`'s opposite.
- [ ] Declare it on SMTP's `host` and `user`; audit every registered provider for the same shape.
- [ ] Refuse the PATCH when a `scopesSecret` field changes and the secret is not re-supplied.
- [ ] A load-time registry rule, beside the existing "a secret field may never be an identity field".
- [ ] Rewrite S5 of the channel PATCH scenario, which currently **records** the defect.

**Acceptance Criteria:**

1. Given a channel with a stored secret, When `PATCH` changes `host` without supplying the secret,
   Then the response is **422 `VALIDATION_FAILED`** with `details.fields.host` naming the reason, and
   the stored config is unchanged.
2. The same PATCH **with** the secret re-supplied succeeds, and the new secret is what
   `/verify` uses.
3. A PATCH that changes a field **not** declared `scopesSecret` (e.g. `name`, `isActive`) is
   unaffected — no secret required, no refusal.
4. Given the refusal, When the caller then calls `/verify`, Then the connection is attempted against
   the **stored** host, not the rejected one. (The refusal must not half-apply.)
5. 🔒 A provider declaring a field both `secret` and `scopesSecret` is refused **at module load**,
   like the existing secret/identity rule — a credential cannot scope itself.
6. 🔒 A `_meta` rule: every provider whose config declares a field whose name matches the host/URL
   shape (`host`, `url`, `endpoint`, `baseUrl`, `accountSid`) declares it `scopesSecret` or carries a
   row saying why the credential is not scoped to it. **Fail-closed**, with the row required.
7. The `/verify` and `/test` responses do not change shape — this is a write-path refusal.

**DoD:** as above · 🔒 the reproduction in the issue (`PATCH` host, then `/verify`) is a test that
fails before and passes after · the scenario document's S5 rewritten, not un-skipped · a row in
`docs/api-versioning.md` (200 → 422 on a PATCH that used to succeed) · no AI trace.

**Test notes:** The existing S5 asserts the _precondition_ (the secret is unreadable) and then the
defect. Keep the precondition; replace the second half. The provider must be mocked at the transport
seam so the test can assert **which host the credential reached**, not merely that a call happened.

**Risks / edge cases:** A PATCH that changes `host` **and** supplies the secret must not be refused.
An `identities` per-locale override touching a `scopesSecret` field. A channel created with no secret
at all (`hasPassword: false`) must not be refused for changing its host.

### W8.2 — a carrier's settings blob is not a place to keep a secret · #906 `effort:S` · deps: none · §6.2 🔒

**Goal / why:** `settings` is stored and returned in plaintext beside a `credentials` field that is
encrypted and masked. Neither is wrong about itself; nothing says which of the two a new key belongs
in, so the next integration puts an API key in the readable one.

**Current state:** `src/services/shipping/carrier.service.ts` encrypts `credentials` through
`mergeCredentials` and passes `settings` straight through. `carrierSchema` declares `settings` and
deliberately omits `credentials` — which is what makes the masking hold for reads.

**Target state:** The distinction is **declared and enforced**, not remembered: a key that looks like
a credential cannot be stored in `settings`.

**Acceptance Criteria:**

1. A documented rule, at the declaration, saying what belongs in each and why.
2. Given a `PATCH` whose `settings` carries a key matching the credential shape
   (`*key*`, `*secret*`, `*token*`, `*password*`), Then it is refused **422** naming the key.
3. The refusal lists the offending keys **all at once**, not the first.
4. 🔒 A `_meta` rule that no shipping provider's declared `settings` schema names such a key.
5. Existing carriers with such a key in `settings` are enumerated by the task and migrated or
   recorded — **the census runs before the guard**, and its result is written into §12.

**DoD:** as above · the census recorded whether or not it is empty · no AI trace.

**Risks / edge cases:** A legitimate non-secret key containing the word "key" (`routingKeyPrefix`).
The census is what decides whether the matcher needs an exemption list on day one.

### W8.3 — an asset and a member are checked for ownership and for life · #1092 · #1041 `effort:M` · deps: none · §6.3 🔒

**Goal / why:** Two writes resolve a foreign row and check less about it than the surface implies.
`PUT /me/profile` accepts **any** IMAGE asset id in the instance as an avatar; a collection accepts a
**soft-deleted** user as a member, creating personal data about an erased account.

**Current state:** `putMyProfile` (`src/services/ugc/ugc-profile.service.ts`) checks the asset exists
and `kind === "IMAGE"` — neither is ownership. `resolveMember`
(`src/services/content/collection-admin.service.ts`) resolves three member types with **three
different liveness rules** and only one is written down.

**Target state:** One rule per member kind, written at the resolver, and the same rule for all three.

**Acceptance Criteria:**

1. Given user A's private asset, When user B sets it as their avatar, Then **422** naming
   `avatarAssetId`, and the profile is unchanged.
2. A user's **own** asset still works, and a **public** asset's treatment is decided in §6.3 and
   asserted either way.
3. Given a soft-deleted user, When added to a collection, Then **422** naming the member, and no row
   is written.
4. All three member kinds (`entry`, `user`, `term`) are asserted for the deleted case in one test, so
   a fourth kind added later has a place to fail.
5. 🔒 A collection that **already** holds a member deleted afterwards is covered by the read side:
   the decision in §6.3 says whether the read filters or the erasure cascades, and the test asserts
   that answer rather than assuming one.

**DoD:** as above · 🔒 the erasure path (`/me/account`) exercised end to end for AC5 · no AI trace.

**Risks / edge cases:** An avatar asset that becomes private _after_ it was set. A collection member
whose user is deleted between the resolve and the write.

### W8.4 — what a write invalidates, derived instead of remembered · #935 · #958 `effort:L` · deps: none · §6.4

**Goal / why:** The two reported leaks are one root. Deleting an asset busts the composed-page cache
and **not** the menu cache, so the public navigation serves a dead icon URL for an hour; hiding a
review busts **nothing**, because the privacy toggle is a different function from the moderation
decision and only the moderation decision remembered.

🔴 **Measured before designing:** `src/lib/cache/` holds **15** cache modules. Exactly **one** —
`content-page-cache` — has a dependency model, and it is a good one: the assembler records what it
read as a token (M46 T46.3b) and a write busts by token, so _"a payload input added next year is
invalidated by the line that reads it"_. The other fourteen are hand-maintained bust lists. That is
the defect, and #935 and #958 are two of its sightings.

**Current state, per sighting:**

- `deleteMedia` (`src/services/media/media.service.ts:477`) calls `bustPageDependency("asset", id)`
  and nothing else. `bustMenu` is called from **the two menu services only**, and
  `src/services/media/orphans.ts` already counts a menu icon as a use — so one module knows the edge
  exists and the other does not.
- `setUgcPrivate` (`src/services/ugc/ugc-admin.service.ts:256`) records an audit and returns.
  `moderateUgc`, forty lines above, calls `bustContentPagesForEntry` with the comment _"A decision
  changes what the public page's aggregate shows — bust its cache."_ Both change what the aggregate
  shows.

**Target state:** §6.4 decides between extending the dependency model and a registry over the
existing busts. Either way the outcome is the same shape: **an invalidation that is derived from the
read, or a rule that fails closed when a write touches an entity a cache records.**

**What the wider practice says.** Tag-based invalidation (Fastly/Varnish _surrogate keys_, Next.js
`revalidateTag`, Rails' russian-doll keys) is the standard answer to exactly this: _"surrogate keys,
also called cache tags, let you purge every page tied to one change with a single call instead of
listing URLs by hand"_, and the usual switching rule is _"if you find yourself purging 100+ URLs per
deploy, switch to surrogate keys"_ ([Fastly surrogate keys](https://hackernoon.com/fastly-surrogate-keys-a-better-way-to-purge-api-caches),
[tag-based invalidation](https://oneuptime.com/blog/post/2026-01-30-tag-based-invalidation/view)).
The practice also says the mature shape is **hybrid** — TTL **plus** tags **plus** a manual purge as
fallback ([cache invalidation strategies](https://oneuptime.com/blog/post/2026-01-30-cache-invalidation-strategies/view)) —
which is what this repository already has for one cache and for one only. **So the wider practice
does not ask us to invent anything; it says finish what `content-page-cache` started, and it is the
argument against fourteen more hand lists rather than against the two repairs.**

**Affected files (likely):** `src/lib/cache/*.ts` · `src/services/media/media.service.ts` ·
`src/services/ugc/ugc-admin.service.ts` · a new `test/endpoint/_meta/cache-invalidation-sites.test.ts`

**Sub-tasks:**

- [ ] Census: for each of the 15 caches, what it keys on, which entities it embeds, and every
      `bust*` call site. **The census is the deliverable of the first sub-task**, and it decides the
      rest — including whether `bustAllEntityTranslations`, which has **0** call sites, is a gap or
      dead code.
- [ ] Fix the two reported leaks.
- [ ] Build the instrument §6.4 chooses, and give it a positive control.

**Acceptance Criteria:**

1. Given an asset used as a menu item's icon, When it is deleted, Then the next public menu read does
   **not** contain its URL — asserted against the cache, not the database.
2. Given an approved review on a cached entry page, When it is made private, Then the next public
   page read's aggregate no longer counts it.
3. The census is written into §12 as a table, whether or not it finds a third leak.
4. 🔴 The instrument has a **positive control**: a deliberately-added write that touches a cached
   entity and busts nothing is reported by it. Without this the rule is unfalsifiable.
5. The instrument's header states what it **cannot** see — at minimum, a cache read through a
   helper it does not recognise, and an entity embedded transitively.
6. `bustAllEntityTranslations` is called from the write that needs it, or removed with the reason.
7. Non-functional: the two repairs add at most one Redis round trip to each write path, and the
   fan-out reporting threshold (`FAN_OUT_REPORT_THRESHOLD = 200`) is respected.

**DoD:** as above · 🔴 the census table in §12 · the instrument sabotage-verified · no AI trace.

**Test notes:** Integration, against a real Redis, because the defect is between two caches and a
mock of either hides it. The menu case needs the asset genuinely referenced by a menu item — a
fixture that does not reference it makes both directions vacuous.

**Risks / edge cases:** A bust that is correct to skip (an asset referenced by nothing). A cache
whose entity is embedded through two hops. The registry's cost on every gate run — wave 6's #1094
is the precedent for an expensive `_meta` sweep, and this one reads 15 modules plus their callers.

### W8.5 — a refusal's message names the thing it refused · #962 · #974 · #873 `effort:M` · deps: none · §6.5

**Goal / why:** Three refusals say something that is not true of the request. A **cancelled** order is
told _"already been dispatched"_; a rejected **surface** is reported with the wrong-**filter**
message, naming the parameter as if it were a filter; an operator is shown the literal `{purpose}`.

**Current state:**

- `src/services/content/filters/discovery.ts:38` reuses `content.filter_wrong_surface` with
  `params: { key: "surface", … }` — the key is the _parameter name_, and the message is written for a
  filter key.
- The bulk-translate refusal interpolates `{purpose}` into a sentence whose parameter is never bound.
- `POST /me/orders/{id}/cancel` renders every "you can no longer cancel" case as one sentence.

**Target state:** One message key per reason, and a rule that makes the next one hard to write.

**Acceptance Criteria:**

1. A cancelled order's cancel attempt answers a message naming **cancellation**, and a dispatched
   order's answers the dispatch one. Each state that refuses a cancel has its own key, enumerated in
   the test from the state machine rather than listed by hand.
2. A refused filter **surface** answers a surface-level key naming the surface and the accepted set.
3. The bulk-translate refusal binds every parameter it interpolates; no `{` reaches a response body.
4. 🔴 A `_meta` rule: **no rendered message may contain an unbound `{placeholder}`.** Rendered, not
   catalogued — the catalogue legitimately contains them. Both locales.
5. The rule has a positive control, and its header states that it can only see keys some test
   renders.
6. 🔴 A second rule, if §6.5 takes it: a message key's `params` at the throw site are a superset of
   the placeholders its catalogue entry declares — which is #974 checked statically rather than by
   rendering.

**DoD:** as above · both locales asserted · the `{purpose}` reproduction is a test · no AI trace.

**Risks / edge cases:** A catalogue entry whose placeholder is optional by design. A message rendered
only on a path no test exercises — which is exactly what AC5 has to admit to.

### W8.6 — 59 keys nothing can produce, and one thrown from nowhere · #1100 · #997 `effort:M` · deps: none · §6.6

**Goal / why:** 59 message keys are translated into **both** locales and referenced by nothing — no
code, no migration, no seed, and none behind a dynamically-built prefix. `transfer.saved_view_not_yours`
is the same thing one level down: thrown from nowhere, and kept alive by two doc comments that are
both **wrong** about why it is still there.

**Current state:** The census that found the 59 was written for wave 7's message-key reachability
rule and reported them as informational. Nothing acts on it, so the catalogue grows.

**Target state:** A key is reachable, or it is gone, or it is declared unreachable-on-purpose with
the reason at the declaration.

**Acceptance Criteria:**

1. Each of the 59 is classified: **removed**, **wired to the throw it was written for**, or
   **declared** with a reason. The classification is a table in §12 — a count is not a classification.
2. 🔴 The rule is **fail-closed**: a new key reachable from nothing fails the gate unless declared.
3. Both locale catalogues stay in step — a key removed from `en` is removed from `fa`, and the
   existing parity rule proves it.
4. The two wrong doc comments at `src/services/export/filters.ts:47` and its sibling are corrected or
   deleted **in the same commit** as the key they describe — a comment that outlives its subject is
   how this one survived.
5. The rule's header states its bound: it reads source, so a key named only by a runtime-built string
   is invisible to it, and the dynamic prefixes it knows about are listed.

**DoD:** as above · the classification table in §12 · sabotage-verified · no AI trace.

**Risks / edge cases:** A key referenced only from a seed or a migration. A key a plugin will name
later. The parity rule and this rule can disagree about a key removed from one locale only.

### W8.7 — a translation that is stored and never read · #886 `effort:M` · deps: none · §6.7

**Goal / why:** `PUT /admin/spec-forms/{id}/translations/{locale}` stores a spec form's translated
name and description, and **no reader anywhere renders them**. The write succeeds, the round trip
through the public spec sheet returns the base language, and nothing says so.

**Current state:** Found by T30.35 while checking that bundle's AC3 — _"a form-level translation
round-trips and appears in the public spec sheet under `?locale=fa`"_. It does not.

**Target state:** §6.7 decides: **wire the reader** (the endpoint means what it says) or **withdraw
the endpoint** (it was a mistake and the 200 is a lie). Either is defensible; leaving a storing write
with no reader is not.

**Acceptance Criteria:**

1. Given a stored `fa` translation of a spec form's name, When the public spec sheet is read with
   `?locale=fa`, Then the translated name is returned — **or** the endpoint is gone and its route,
   schema, scenario and message keys with it.
2. The fallback is asserted: a locale with no translation returns the base value, not empty.
3. 🔴 If the endpoint is withdrawn, the stored rows are dealt with by a migration that says what it
   did — orphaned translation rows are how this comes back.
4. The scenario document's AC3 is rewritten to assert the decision, not the defect.

**DoD:** as above · the decision recorded in §12 with the option that lost · no AI trace.

**Risks / edge cases:** Other translation endpoints with the same shape — the task sweeps for a
storing write whose entity type no reader passes to `bustEntityTranslations`, which is the same
`0 call sites` finding W8.4's census turns up.

### W8.8 — `staleOnly` means what it says, and says why when it refuses · #993 `effort:S` · deps: none

**Goal / why:** `POST /admin/entries/{id}/translate` with `staleOnly: true` is refused **every time**
unless `force: true` is also sent. Nothing documents the coupling — not the route description, not
the schema, not the setting — and the refusal describes the **opposite** situation: _"every language
already has a version"_.

**Current state:** The two flags interact in the service and neither the schema nor the description
says so.

**Target state:** Either the coupling goes, or it is declared and the refusal names it.

**Acceptance Criteria:**

1. Given an entry with a stale translation, When `{ staleOnly: true }` is sent **without** `force`,
   Then the stale translations are regenerated — **or** the request is refused with a message naming
   `force`, and the schema and route description say so in as many words.
2. The refusal for "nothing is stale" and the refusal for "you need force" are **different messages**.
3. The route's `staleOnly` and `force` descriptions state the interaction, so the generated document
   carries it.
4. The scenario document is rewritten; it currently records the coupling as behaviour.

**DoD:** as above · a row in `docs/api-versioning.md` if a 400 becomes a 200 · no AI trace.

**Risks / edge cases:** `staleOnly` with nothing stale, and `staleOnly` with nothing translated at
all, are three distinct answers with two messages today.

### W8.9 — two locale sisters sharing a slug · #948 `effort:M` · deps: none · §6.8

**Goal / why:** Two entries that are locale sisters and share a slug break **two** SEO documents at
once: one of them is dropped from the sitemap entirely, and both surfaces emit an `hreflang`
pointing at **themselves**. A self-referential `hreflang` is not a hint a crawler can act on.

**Current state:** `src/services/seo/sitemap/assemble.ts:69` de-duplicates by **path** across the
whole assembled set **before** `byLocale` splits it. The comment is right about why dedup exists —
_"two contributors can legitimately reach the same page"_ — and does not anticipate two locales
legitimately reaching two different pages at the same path.

**Target state:** The dedup key includes the locale, and the hreflang set is built from the sister
group rather than from the page.

**What the wider practice says.** Google's own rule is that every page in an hreflang set must list
**all** sisters **including itself**, and that the set must be reciprocal; a set whose members each
name only themselves is the documented failure mode ("no return tags"). So the self-pointing tag is
not merely useless — it is the shape crawlers are told to discard. That makes AC3 the one that
matters: reciprocity, asserted across the group.

**Acceptance Criteria:**

1. Given two published entries with the same slug in two locales, When the sitemap is assembled, Then
   **both** appear, each in its own locale shard.
2. Each emits an `hreflang` set naming **both** sisters and itself, and the set is identical from
   either side (reciprocal).
3. 🔴 A group of **three** locales is asserted, not two — a pairwise implementation passes the
   two-locale case and fails the third.
4. The existing dedup still removes a genuine duplicate: two contributors reaching the same path **in
   the same locale** produce one entry.
5. `x-default` is emitted per §6.8's decision, and the test asserts that decision.

**DoD:** as above · the sitemap fixture regenerated and its diff reviewed, not accepted · no AI trace.

**Risks / edge cases:** A sister group where one member is unpublished. A locale with no sister. The
dedup's original defect — two contributors, one path — must not come back; it needs its own test in
the same file.

### W8.10 — robots and the sitemap index name one path · #950 `effort:S` · deps: none

**Goal / why:** Three places name the sitemap's own documents on the storefront origin and one of
them uses a different path convention. Only one can be right, and if it is the wrong one **every
shard a crawler asks for is a 404** — which makes the whole sitemap worthless while every part of it
looks healthy.

**Current state:** Two conventions, three call sites, no shared constant.

**Target state:** One constant, three readers, and a test that fetches what `robots.txt` advertises.

**Acceptance Criteria:**

1. The path is built in one place and imported by all three sites.
2. 🔴 Given `robots.txt`, When each `Sitemap:` line it advertises is fetched, Then each answers
   **200** — the test follows the advertisement rather than asserting a string.
3. The same for every `<loc>` in the sitemap **index**.
4. A `_meta` rule that no second convention can be introduced: the sitemap path appears as a literal
   in exactly one module.

**DoD:** as above · AC2 is an integration test against the built app · no AI trace.

**Risks / edge cases:** A locale-sharded path (`sitemap-fa-1.xml`) versus an unsharded one. The
storefront origin differing from the API origin.

### W8.11 — re-publishing a live entry keeps its publication date · #861 `effort:S` · deps: none · §6.9

**Goal / why:** `POST /admin/entries/{id}/publish` sets `publishedAt: new Date()` **unconditionally**,
including when the entry is already published. So correcting a typo on a live page moves its
publication date to now — and `publishedAt` is public, on the page and in the sitemap.

**Target state:** §6.9 decides whether "publish an already-published entry" means _re-publish_ or
_update_. My reading: the date records **first** publication; a separate `updatedAt` already records
the edit.

**Acceptance Criteria:**

1. Given a published entry, When `publish` is called again, Then `publishedAt` is **unchanged** and
   the response says so.
2. Given an entry published, unpublished and published again, Then §6.9's answer is asserted
   explicitly — this is the case where "first publication" needs defining.
3. A scheduled publish sets it; a schedule that fires twice does not move it.
4. The sitemap's `lastmod` continues to reflect the **edit**, so the repair does not make the page
   look frozen to a crawler.

**DoD:** as above · a row in `docs/api-versioning.md` (a field that used to move stops moving) ·
no AI trace.

**Risks / edge cases:** An entry whose `publishedAt` is null because it was published before the
column existed. The unpublish→republish case is the one §6.9 exists for.

### W8.12 — the short-link surface: the key it generates, and the case it was typed in · #1007 · #1008 `effort:S` · deps: none

**Goal / why:** Two small defects on one surface, both of which make the feature behave differently
from its own documentation. The entropy re-check **misses the generated key** — the exact case its
own comment describes — and the search is case-sensitive, so a code read off a printed box in
capitals finds nothing.

**Current state:** `short-link.service.ts:235` re-checks the entropy rule when a link is repointed,
under a comment naming the case it is closing; the check reads the supplied key and a generated key
is not supplied. `listShortLinks` matches with a plain Prisma `contains`, which is `LIKE` on
PostgreSQL and case-sensitive, with no `mode: "insensitive"`.

**Acceptance Criteria:**

1. Given a link whose key was **generated** against a published entry, When it is repointed at a
   draft, Then the entropy rule refuses or re-mints — per the comment's own stated intent.
2. The supplied-key case keeps working exactly as it does now.
3. Searching for a key in the opposite case finds it; searching for a substring in mixed case finds
   it.
4. 🔴 The search change does not turn the query into a sequential scan — the index situation is
   measured and recorded, and if `citext` or a functional index is needed, it is a migration in this
   task rather than a follow-up.
5. A Persian-digit or non-ASCII key is asserted, because case-insensitivity in PostgreSQL is
   locale-dependent and this repository serves two scripts.

**DoD:** as above · AC4's measurement recorded in §12 · no AI trace.

**Risks / edge cases:** `contains` + `insensitive` on a large table. A key containing a `%` or `_`.

### W8.13 — a test-send does not send through a switch that is off · #931 `effort:S` · deps: none

**Goal / why:** `POST /admin/notifications/events/{key}/test` sends a real message through the event's
channel **regardless** of whether that event, or that route, is switched on — and reports plain
success. So an operator testing a disabled event is told it works, and a recipient gets a message the
configuration says they should never get.

**Current state:** Measured in the issue, with the provider mocked and calls counted: `notify()`
correctly sends nothing when the event is disabled; `POST .../test` sends anyway.

**Acceptance Criteria:**

1. Given an event with `isEnabled: false`, When `/test` is called, Then **no** message is sent and the
   response says which switch stopped it.
2. The same for a disabled **route**, which is the second half and a different switch.
3. Given everything enabled, `/test` sends exactly one message — the existing behaviour, pinned so
   the repair cannot be "disable test-send".
4. 🔴 The test asserts **the provider call count**, not the response body: a response that says
   "sent" while the provider was never called, and one that says "blocked" while it was, are the two
   failures this endpoint is for.
5. The response distinguishes _"not sent because disabled"_ from _"attempted and failed"_.

**DoD:** as above · the provider mocked at the transport seam · no AI trace.

**Risks / edge cases:** An event enabled with every route disabled. A test-send to a channel that is
itself inactive — a third switch, which the task must enumerate rather than assume is covered.

### W8.14 — the channel delete guard protects the last reachable channel, not the default · #919 `effort:M` · deps: none · §6.10

**Goal / why:** `deleteChannelForAdmin` refuses to delete a channel flagged `isDefault`. The property
that matters is **reachability**: deleting the last channel an enabled event still routes to drops
those notifications silently, default or not. And `PATCH` walks round the guard — clear `isDefault`,
then delete.

**Current state:** The guard is on the flag. The bundle's AC3 asks for the other property: _"deleting
a channel still routed to by an enabled event is refused or falls back, never silently dropping
notifications"_.

**Acceptance Criteria:**

1. Given an enabled event routed to exactly one channel, When that channel is deleted, Then §6.10's
   answer — refused naming the events, or fallen back to a named channel — and **never** a silent drop.
2. Given a channel no enabled event routes to, When it is deleted, Then it is deleted, `isDefault`
   or not.
3. 🔴 The `PATCH`-then-`DELETE` sequence is a test: the guard must be on the same property both
   endpoints can change, or it is not a guard.
4. The refusal names **which** events would lose their route — a refusal an operator cannot act on is
   a wall.
5. Deactivating (`isActive: false`) a last-reachable channel is covered too, or explicitly declared
   out of scope with the reason — it is the same silent drop through a different door.

**DoD:** as above · AC3 and AC5 are the two that decide whether this is a repair or a patch ·
no AI trace.

**Risks / edge cases:** Two events sharing one channel. A route pointing at a channel that no longer
exists (already-broken data). The default flag's own purpose after this change.

### W8.15 — a template's stored pattern survives an edit · #934 `effort:S` · deps: none

**Goal / why:** Three layers disagree. The request schema **declares** `patternRef`/`patternArgs` and
is `additionalProperties: false`, so they are valid input; the service **discards** them; and the
write **erases a stored pattern on every edit**. So a template configured with a pattern loses it the
first time anybody changes its subject line.

**Current state:** `saveTemplateBodySchema`
(`src/models/notifications/notification.schemas.ts:391`) declares both.

**Acceptance Criteria:**

1. Given a template with a stored pattern, When its body is edited without naming the pattern, Then
   the pattern is **unchanged** — `patchedValue` semantics, the wave-7 rule.
2. Supplying `patternRef`/`patternArgs` stores them.
3. Supplying `null` clears them, and that is a different request from omitting them.
4. 🔴 The three layers are asserted **together** in one test: schema accepts, service stores, read
   returns. A repair in one layer with the other two untested is how this shape returns.
5. An unknown `patternRef` is refused naming the field, not stored.

**DoD:** as above · the `patch-null-clears` registry consulted for the merge site · no AI trace.

**Risks / edge cases:** A pattern referenced by a provider that no longer registers it.

### W8.16 — what a provider failure may say, and when a reply was actually delivered · #917 · #915 `effort:M` · deps: none · §6.11 🔒

**Goal / why:** Two halves of the same seam. `/verify` and `/test` answer `200 {ok:false, error}` where
`error` is the **provider's own exception message**, truncated — so an SMTP server's banner, an
internal hostname or a stack fragment reaches an admin response. And a staff reply's `emailedAt`
records the **hand-off to the notifier**, not the delivery, so the column says "emailed" for a message
that was never sent — `notify` cannot fail, by design.

**Current state:** `safeError` in `channel-admin.service.ts` truncates and returns.
`FormSubmissionReply.emailedAt` is set at hand-off and nothing downstream corrects it.

**Acceptance Criteria:**

1. 🔒 A provider failure answers a **classified** reason (auth / connection / timeout / refused /
   unknown) from a closed set, plus a correlation id; the raw message goes to the log, not the body.
2. The log line carries the raw message and the correlation id, so support can still resolve it.
3. A test asserts that a provider error containing a host name and a credential fragment produces a
   response body containing **neither**.
4. `emailedAt` is set when the delivery is **reported**, not when it is queued, or the column is
   renamed to what it actually records and the reader corrected. §6.11 decides which.
5. 🔴 If the rename is taken, every reader of `emailedAt` is enumerated first — the admin list, the
   export, the scenario documents — because a column that means something new is worse than one that
   means nothing.
6. A delivery that fails leaves a state an operator can see and retry from.

**DoD:** as above · 🔒 AC3 is the security assertion and it is written from an attacker's reading of
the response · no AI trace.

**Risks / edge cases:** A provider whose error classification is genuinely unknown — the closed set
needs an `unknown` member and a log. The notifier's queue retrying after `emailedAt` was set.

### W8.17 — the provider registry's purposes, and an exemption that describes its neighbour · #1002 · #920 `effort:S` · deps: none

**Goal / why:** Provider configuration validates **every** purpose against the **translation**
registry, so a generation-only or vision-only adapter cannot be configured at all — found while
building fixtures, when an `assist` provider failed with `automation.provider_unknown` until an
unrelated translation adapter of the same key was registered beside it. And the channel-list
pagination exemption states a reason belonging to the **provider registry nested inside** the thing
it exempts — the same shape as #845 and #850.

**Acceptance Criteria:**

1. Given an adapter registered for `assist` only, When a provider is configured for `assist`, Then it
   is accepted.
2. A purpose with **no** registered adapter is still refused, naming the purpose.
3. The refusal names the purpose that failed, not the first purpose in the list.
4. The pagination exemption's reason describes **the list it exempts**; if the true reason is the
   nested registry, the exemption moves to where that registry is declared.
5. 🔴 A `_meta` rule that an exemption's reason mentions the schema it is keyed on — which is the
   generalisation #845, #850 and #920 are three sightings of.

**DoD:** as above · AC5's rule sabotage-verified against one of the three known cases · no AI trace.

**Risks / edge cases:** An adapter registered for two purposes. The rule in AC5 matching prose
loosely — wave 7's lesson is that a phrase match cannot tell a claim from an explanation, so this one
is keyed on the schema **name** appearing, not on the sentence reading well.

### W8.18 — a duplicate mints every url key from one list · #996 `effort:M` · deps: none

**Goal / why:** `POST /admin/entries/{id}/duplicate` answers **500** whenever two copies want the same
url key — and `count > 1` on an entry with a subtree **always** does. This is not malformed input; it
is the ordinary editorial act the endpoint exists for.

**Current state:** The root copy and the child copies de-collide from **two different sources**, and
only one can see what this call has already written. The root loads
`listUrlEncodesForType(...)` once before the transaction and appends to it as it mints; each child
rebuilds the list from scratch **through the module-level `prisma`, not `tx`** — so inside the
transaction the children cannot see the root's rows, nor each other's.

**Target state:** One taken-set per call, carried, and read through `tx`.

**Acceptance Criteria:**

1. `count: 1` on an entry with children succeeds, and every copied node has a distinct url key.
2. 🔴 `count: 3` on an entry with a two-level subtree succeeds — the case that "always" 500s.
3. Duplicating twice in a row succeeds, and the second call's keys do not collide with the first's.
4. The slug and the url key are de-collided from the **same** transaction-visible view — today the
   slug reads through `tx` and the url key does not, which is the asymmetry that hides the bug.
5. A P2002 from a genuine race (two concurrent duplicates) answers **409**, not 500 — the wave-6 rule
   that the index decides.
6. Non-functional: the taken-set is read **once** per call, not once per node; a 50-node subtree does
   not issue 50 queries.

**DoD:** as above · AC2 fails before the repair and passes after · a concurrency test for AC5 ·
no AI trace.

**Risks / edge cases:** A child whose title differs only by case. A locale-scoped url key namespace —
the root reads per `(contentTypeId, locale)` and the children per their own locale.

### W8.19 — a soft-deleted entry releases its slug, or says why it cannot · #858 `effort:M` · deps: none · §6.12

**Goal / why:** Deleting an entry is a soft delete. The row keeps its `slug` and its `urlEncode`, both
enforced by database constraints that do **not** exclude soft-deleted rows. The row is then absent
from every admin surface, so the name is taken by something the operator cannot see, cannot restore
and cannot rename.

**Current state:** A unique index over live and dead rows alike, and no restore path.

**Target state:** §6.12 chooses: a partial unique index excluding soft-deleted rows, a rename-on-delete,
or a restore surface. Each has a migration and each answers a different product question.

**Acceptance Criteria:**

1. Given a soft-deleted entry, When a new entry claims its slug, Then §6.12's answer — and it is
   **not** a 409 naming a row the operator cannot see.
2. If restore is taken: a restored entry whose slug was re-claimed is handled explicitly, not by a
   constraint violation.
3. The migration is hand-written SQL and **refuses to run** over data it cannot resolve, listing the
   conflicts — the wave-7 pattern from `20260919100000_spec_key_unique_per_form`.
4. `urlEncode` and `slug` are treated the same way; they are two columns with one question.
5. The admin list's `includeDeleted` (if §6.12 adds one) is a declared filter with a capability, not
   a query flag anybody can pass.

**DoD:** as above · the migration's refusal path tested · no AI trace.

**Risks / edge cases:** Instances already holding a soft-deleted row whose slug a live row now wants.
The public router's reserved-slug rule from W7.21 interacts with any rename-on-delete scheme.

### W8.20 — a saved search can hold the filters its surface declares · #933 `effort:M` · deps: none

**Goal / why:** A saved search cannot hold a search. **Every** field predicate is refused — at save
**and**, for a row that already holds one, at every run — with `400` / `Unknown filter field`, for a
field the content type genuinely declares and that the public list filters on happily.

**Current state:** `compileFilterTree` checks each predicate's key against an allow-list held in a
module-level seam (`src/services/content/filters/content.filters.ts`) set by
`withAllowedFilterFields()` and restored in a `finally`. `listPublishedEntries` sets it from the
content type's declared fields. `saveSearch` and `resolveSavedSearch`
(`src/services/content/saved-search.service.ts:81` and `:151`) both call `compileFilters` **outside**
that scope, so the allow-list is the empty set every time.

**Acceptance Criteria:**

1. Given a content type declaring a filterable field, When a saved search is created naming it, Then
   **201**, and the stored tree round-trips.
2. Running that saved search returns the same rows the equivalent ad-hoc list query returns — asserted
   against each other, not against a fixture.
3. A predicate naming a field the type does **not** declare is still refused, at save, naming the field.
4. 🔴 A saved search created against a type that **later drops** the field: the run's answer is decided
   and asserted — refuse naming the field, or ignore the predicate, never "unknown filter field" for
   a field the operator did declare.
5. 🔴 A `_meta` rule that every caller of `compileFilters` establishes the allow-list first. A
   module-level seam set by a wrapper is invisible at the call site — which is precisely how two
   callers missed it.
6. 🔒 The allow-list is per content type, so a saved search cannot reach a field of another type.

**DoD:** as above · AC5's rule is the one that prevents a third caller · no AI trace.

**Risks / edge cases:** The seam is module-level state — a concurrent request inside
`withAllowedFilterFields` for a different type. AC6 is the security question hiding in this defect.

### W8.21 — an empty PATCH changes nothing, including the revision · #985 `effort:S` · deps: none

**Goal / why:** `PATCH /admin/i18n/glossary/{id}` with an empty body answers 200 and **advances the
organisation's glossary revision**, although nothing changed — and the revision is what invalidates
the tenant's whole translation memory.

**Acceptance Criteria:**

1. Given `PATCH {}`, Then the revision is unchanged and the response is unchanged.
2. Given a PATCH whose values equal the stored ones, Then §6-level judgement applies: the revision
   moves only if something actually differs. Asserted either way, explicitly.
3. A PATCH that **does** change something advances the revision exactly once.
4. 🔴 Every other write that advances a revision or a cache generation is swept for the same shape —
   the issue is one sighting and the sweep is the deliverable.
5. An empty PATCH is not turned into a 400: it is a no-op, which is what a caller retrying a partial
   form does.

**DoD:** as above · the sweep's result in §12 · no AI trace.

**Risks / edge cases:** A revision used as an optimistic-concurrency token elsewhere — the sweep must
say so before the behaviour changes.

### W8.22 — a field's position is assigned, and its type may widen without losing anything · #1088 · #1089 `effort:M` · deps: none · §6.13

**Goal / why:** Two content-type authoring defects that meet in the same file.
`POST /admin/content-types/{id}/fields` writes `sortOrder: body.sortOrder ?? type.fields.length`
(`content-type-admin.service.ts:288`) and **neither half is checked** against the positions already
stored — an explicit value is taken on trust and the default collides after a detach. And wave 6 /
#825 made a `type` change refuse while entries hold values, with **no `force` escape** — correct for
a destructive change and wrong for a lossless widening.

**Acceptance Criteria:**

1. Given a type whose fields occupy positions 0,1,2, When a field is attached with no `sortOrder`,
   Then it lands after the last one — including after a detach has left a gap.
2. An explicit `sortOrder` that collides is resolved by the same rule the reorder endpoint uses
   (wave 6's permutation guard), not by writing a duplicate.
3. 🔴 The lossless set is **declared**, not inferred: §6.13 fixes the conversion matrix
   (e.g. `SHORT_TEXT → LONG_TEXT`, `INTEGER → DECIMAL`), and a widening inside it is allowed with the
   stored values **read back and compared** afterwards.
4. A conversion outside the matrix is refused with the existing message, unchanged.
5. 🔴 The matrix is asserted **both ways**: every allowed pair is exercised with a real stored value,
   and one disallowed pair is exercised, so the table cannot become "allow everything".
6. The conversion runs inside a transaction and a failure leaves the type and its entries untouched.

**DoD:** as above · the matrix in §12 with the reasoning for each pair · no AI trace.

**Risks / edge cases:** A widening that is lossless in the column and lossy in the **editor** (a
select whose options no longer cover a stored value). Locale-specific number formats on
`INTEGER → DECIMAL`.

### W8.23 — a preview survives one unwritable row · #1090 `effort:S` · deps: none

**Goal / why:** `previewImport` runs each row through the definition's **real `apply`** inside a
transaction it rolls back — deliberate, and what makes the preview predictive. But it has **no
per-row error handler** while `apply` does, so one unwritable row takes the whole preview down and
the operator sees an error instead of the 499 rows that would have imported.

**Acceptance Criteria:**

1. Given 10 rows of which row 4 is unwritable, When previewed, Then the response describes 9 writable
   rows and row 4's failure, with its reason and its row number.
2. The transaction is still rolled back — nothing is written.
3. The failure shape matches `apply`'s per-row failure shape, so the panel renders one thing.
4. A row that fails for a **schema** reason and one that fails for a **service** reason are both
   reported, and distinguished.
5. 🔴 The preview's counts and apply's counts agree on the same file — asserted by running both.

**DoD:** as above · AC5 is what makes the preview worth having · no AI trace.

**Risks / edge cases:** An error that poisons the transaction (a PostgreSQL error aborting it), where
per-row catching inside one transaction is not enough — the task must measure this rather than assume
a `try` works, and use savepoints if it does not.

### W8.24 — one switch, one answer, on both UGC surfaces · #899 · #901 `effort:M` · deps: none · §6.14

**Goal / why:** `config.ugc.displayActive: false` is the operator's switch for _"do not show this
surface"_, and the two public reads answer it differently: `getPublicComments` checks it first and
returns an empty page; `getPublicReviews` computes the **rating summary first** and returns it
anyway. So turning reviews off withdraws the list and keeps publishing the stars. And the spam mask —
a post stored `SPAM` is reported to its author as `PENDING`, deliberately, so a spammer gets no
signal — **is defeated by the edit refusal**, which 409s with the real state.

**Acceptance Criteria:**

1. Given `displayActive: false` for reviews, When the public read runs, Then neither the list **nor**
   the aggregate is served, matching comments.
2. The two readers derive the switch check from **one** helper, so a third surface cannot answer a
   third way.
3. 🔒 Given a `SPAM` post, When its author edits it, Then the response is **indistinguishable** from
   the same edit on a `PENDING` post — status, code and message.
4. 🔒 The indistinguishability is asserted by **comparing two responses**, not by asserting one
   string: an oracle is a difference, and a test that checks one response cannot see a difference.
5. Timing is out of scope and said so — the mask is about content, and a timing oracle is a separate
   question this task does not claim to have closed.

**DoD:** as above · 🔒 AC4 is the test that matters · no AI trace.

**Risks / edge cases:** An author with two posts, one SPAM and one PENDING, editing both. The
moderator's view must keep showing the true state.

### W8.25 — a total counts what the page shows · #900 · #916 `effort:S` · deps: none

**Goal / why:** Two list reads whose count and page disagree. `GET /me/ugc/` accepts the list
contract's date filters, the page respects them and the **total ignores them**. The first-run tour is
read with the shared entry lister and **no page size**, so `take: params.take ?? 20` silently
truncates a tour at twenty steps.

**Acceptance Criteria:**

1. Given 30 own posts of which 10 match a date filter, Then `total` is **10** and the page holds 10.
2. The total and the page are derived from **one** `where` — asserted by filtering on something the
   fixture makes uneven, so an accidental pass is impossible.
3. A tour with 25 steps returns 25.
4. 🔴 A `_meta` rule: a read that pages and counts builds both from the same filter — this is the
   generalisation, and #900 is its first member. If the rule is not derivable, it becomes a row in an
   existing registry and the substitution is recorded rather than dropped.
5. The tour read declares its bound explicitly rather than inheriting a default — an unbounded read
   is a different defect and the task says which it chose.

**DoD:** as above · AC4's outcome recorded either way · no AI trace.

**Risks / edge cases:** A count that is legitimately unfiltered (a badge showing "3 new of 40 total").
AC4's rule needs that distinction declared or it will be answered with exemptions.

### W8.26 — an unpublished form is unpublished on every surface · #926 `effort:S` · deps: none

**Goal / why:** `getCaseFormView` serves an **unpublished** form's fields, while `/forms/{slug}`
refuses the same form. One surface's draft is another surface's live form.

**Current state:** `getCaseFormFields` calls `findFormBySlug` — a bare `findUnique` that does not look
at `Form.status`. Its sibling `getPublishedForm` does.

**Acceptance Criteria:**

1. Given an unpublished form, When a case type referencing it is read publicly, Then the same refusal
   `/forms/{slug}` gives.
2. A published form is served by both, identically.
3. 🔴 A `_meta` rule or a repository-level guard: a public read of a `Form` goes through the status
   check. The bare `findUnique` sibling is the shape wave 1's registry was built for, and this is the
   same defect on a different model.
4. The admin preview path (if one exists) keeps working and is named in the test, so the repair does
   not make drafts unpreviewable.

**DoD:** as above · AC3 decides whether this is one repair or a class · no AI trace.

**Risks / edge cases:** A case type referencing a form that is later unpublished — the case surface's
answer must be the refusal, not a cached field list.

### W8.27 — a reply past the configured depth is refused, not stored and hidden · #960 `effort:M` · deps: none · §6.15

**Goal / why:** `POST /admin/ugc/{id}/reply` accepts a reply deeper than the content type's configured
`ugc.maxDepth`, answers **201**, stores it `APPROVED` and `isOfficial: true` — and the public thread
**never renders it**. The moderator is then emailed about a reply nobody will see.

**Acceptance Criteria:**

1. Given a thread at `maxDepth`, When an official reply is posted, Then §6.15's answer — refused
   naming the depth, or accepted **and rendered**.
2. The configured depth is read from the content type, and a type with no configuration uses the
   documented default, asserted.
3. The notification is not sent for a reply that will not be rendered — under either answer, the
   email and the visibility agree.
4. 🔴 The public renderer's depth limit and the write's depth limit are derived from **one** value.
   Two constants agreeing today is the defect, not the fix.
5. The existing at-depth case (one below the limit) keeps working.

**DoD:** as above · AC4 is the structural half · no AI trace.

**Risks / edge cases:** A thread that exceeds the depth because the configuration was **lowered**
after the fact — existing rows must not disappear without a decision.

### W8.28 — an export's columns are the union of what was answered · #849 `effort:M` · deps: none · §6.16

**Goal / why:** `high`. The submissions export resolves its columns from the form's **current** fields,
so removing a field erases every historical answer from the file. The stored values are safe; the
export is not — and an export is what a regulator or a customer is shown.

**Current state:** Changing the column set changes the file, and the file is pinned **byte for byte**
by `test/fixtures/exports/form-submissions.csv` and
`test/integration/submissions-export-migration.test.ts` under an acceptance criterion that
deliberately froze it. **Widening it is a decision about that fixture, not a local fix** — which is
why this is §6.16 and not a one-line repair.

**Acceptance Criteria:**

1. Given a submission answering a field that has since been removed, When the export runs, Then the
   answer appears under a column naming that field.
2. The column order is **deterministic** and documented — current fields in their order, then
   historical ones in a stated order.
3. A field **renamed** is one column or two, per §6.16, and the test asserts that answer.
4. 🔴 The frozen fixture is regenerated **and its diff reviewed line by line in the commit message** —
   a fixture that changes silently is how the next freeze becomes meaningless.
5. The migration test's intent is preserved: it exists so an old file stays readable, and the task
   states how that still holds.
6. Non-functional: the union is computed without loading every submission — the column set comes from
   a distinct query, not from scanning the rows in memory.

**DoD:** as above · 🔴 the fixture diff explained in the commit · no AI trace.

**Risks / edge cases:** A form with hundreds of historical fields producing a very wide file. Two
removed fields that shared a key.

### W8.29 — a case moved backwards can be answered · #888 `effort:M` · deps: none · §6.17

**Goal / why:** An operator moves a case backwards to a _"needs more information"_ status to ask the
customer a question. `submittedAt` stays stamped, the case stays **uneditable**, and the customer
cannot answer the question they were just asked.

**Current state:** Editability is derived from `submittedAt` being set, which is a proxy for "the
customer has finished". A backwards move does not clear it, and clearing it would lose when the case
was first submitted.

**Target state:** Editability is its own property, derived from the **status**, so moving backwards
re-opens the case without rewriting its history.

**Acceptance Criteria:**

1. Given a case moved to a status configured as _awaiting the customer_, When the customer reads it,
   Then it is editable, and `submittedAt` is unchanged.
2. Answering re-submits it: the case returns to the forward status, and the timeline records both
   moves.
3. Which statuses are "awaiting the customer" is **configured**, not hardcoded — §6.17 says whether
   that is a per-status flag or a convention, and the test asserts the configured answer.
4. 🔒 A customer may edit only their own case, and only while it is in such a status — both halves
   asserted, including the negative for a case in a forward status.
5. The admin surface's view of editability matches the customer's — one predicate, two readers.

**DoD:** as above · 🔒 AC4 · the scenario document rewritten · no AI trace.

**Risks / edge cases:** A case moved backwards twice. A case whose type's status set changes after
the move. Documents attached during the second edit.

### W8.30 — a single-use grant is spent when the file is served, not before · #927 `effort:M` · deps: none

**Goal / why:** `resolveAlbumDownload` runs the access gate first — `consumeLeadGrant` → `spendGrant`
→ the atomic `consumeGrant` UPDATE — and **only then** continues. So a single-use download link is
spent even when the file turns out to be unservable, and the customer has neither the file nor the
link.

**Current state:** `src/services/content/album-download.service.ts:41`. The atomicity is right and
the ordering is wrong.

**Acceptance Criteria:**

1. Given a single-use grant and a **missing** storage object, When the download is requested, Then the
   response is the documented error **and the grant is unspent** — a second attempt is still possible.
2. Given a servable file, the grant is spent exactly once, and a second request is refused.
3. 🔴 Two concurrent requests for the same single-use grant spend it **once** — the atomicity that
   already exists must survive the reordering. This is the assertion that makes the change safe
   rather than a swap of one bug for a worse one.
4. A failure **after** the bytes start streaming is stated: the grant stays spent, and the reason is
   written down.
5. Every other single-use grant consumer is swept for the same ordering — the album download is one
   caller of `spendGrant`.

**DoD:** as above · 🔴 AC3 is a concurrency test, not a sequential one — wave 3's rule: volume is not
discrimination · no AI trace.

**Risks / edge cases:** Storage that fails intermittently, turning a single-use link into an unlimited
one under retry. The sweep in AC5 may find a consumer where spending first is correct.

### W8.31 — the two assist actions that cannot be accepted, and the gate in front of the per-action check · #1000 · #1001 `effort:M` · deps: none

**Goal / why:** Two of the six assist actions **cannot be accepted at all**: `acceptSuggestion` writes
every action's answer into the entry's `data` under the action's `outputField`, so an SEO suggestion
never reaches the `seo` column and a term suggestion never becomes a term. And the two **media**
actions are unreachable by media operators, because a blanket `content.*.edit` gate sits in front of
the per-action capability check that exists.

**Current state:** One writer for six actions with three different destinations; one blanket gate in
front of a per-action check whose bundle AC asks for exactly the opposite.

**Acceptance Criteria:**

1. Accepting an SEO suggestion writes the **seo column**; accepting a term suggestion **creates or
   links the term**; accepting a data-field suggestion keeps writing `data`.
2. Each of the six actions has an accept test — a table with one row per action and a completeness
   check that the table covers the registry, so a seventh action cannot be added without one.
3. 🔴 An operator holding **only** the per-action capability can run that action; the blanket gate no
   longer refuses them. Asserted per action, because the actions differ in which capability they need.
4. An operator holding **neither** is a 403, and the refusal names the capability the action declares.
5. Rejecting a suggestion is unaffected, and asserted, so the repair does not move the refusal path.

**DoD:** as above · AC2's completeness check is what stops this recurring · no AI trace.

**Risks / edge cases:** An action whose destination needs a second write (a term that must also be
attached to the entry) — partial application, which AC1 must specify and test.

### W8.32 — the content-TYPE config rejection carries its field · #1099 `effort:S` · deps: none

**Goal / why:** Wave 7's **#833** moved every per-**field** config rejection to one envelope — `422
VALIDATION_FAILED` carrying `details.fields` with the path inside the config that failed — across four
surfaces. The content **TYPE** config rejection was the half it did not move, recorded at the time as
deliberately left. It is one more surface of a repair that already exists.

**Acceptance Criteria:**

1. A content-type config rejection answers **422 `VALIDATION_FAILED`** with `details.fields` naming
   the path inside the config that failed — the same shape as the four surfaces #833 moved.
2. The path is dotted and reaches **inside** arrays (`config.sections[1].key`), like the existing four.
3. All offenders are reported at once, not the first.
4. 🔴 The `_meta` rule wave 7 built for the four surfaces covers this fifth one **without a new
   exemption** — if it needs one, the rule was keyed on the wrong thing and that is the finding.
5. The scenario document's recording of today's behaviour is rewritten.

**DoD:** as above · a row in `docs/api-versioning.md` · AC4 checked before the repair, not after ·
no AI trace.

**Risks / edge cases:** A config whose failure is structural rather than per-key — the envelope needs
an answer for "the whole object is the wrong shape".

## 6. Decisions the owner owns

Seventeen. Each states the options, the cost, and my recommendation. Nothing in §5 proceeds past a
task whose decision is open.

### §6.1 — the barrier between "changed where this points" and "used the stored credential there" (W8.1) 🔒

| option                                                                                     | cost                                                                                                                                                         |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **A. re-supply the secret when a field it is scoped to changes** — provider declares which | one declaration per provider; an operator changing a host must have the password; reuses `ChannelConfigField`, which already carries `secret` and `identity` |
| B. pin the secret to the host it was set for and refuse to decrypt against another         | stronger, and it makes a legitimate host change a delete-and-recreate; the secret box would need the host in its AAD                                         |
| C. allowlist outbound provider hosts at the instance level                                 | strongest and the most operational; a new setting, a new failure mode on every send, and it does not stop a host **inside** the allowlist                    |

**Recommendation: A, now; C recorded as a candidate.** A is the issue's own first option, it is the
smallest, and it reuses machinery that exists — including the precedent of a **load-time** registry
rule (_"a secret field may never be an identity field"_, refused at module load rather than at send).
B's cost lands on the legitimate case: an SMTP host genuinely changes when a provider migrates, and
making that a delete-and-recreate loses the channel's routes.

**What the wider practice says.** OWASP's SSRF guidance is that the input should be _"an IP address or
domain name rather than a whole URL, compared against an explicit allowlist of permitted
destinations"_, with **deny by default**, and that denylists alone are insufficient
([SSRF Prevention Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)).
That is an argument **for C eventually** and it does not contradict A: A closes the credential-replay
path, C closes the destination path, and they are different attacks. 🔴 **The honest statement is
that A does not make the egress safe** — it makes the _credential_ unusable at a destination the
operator just chose. An operator can still point a channel with **no** stored secret at anything. That
is why C is a candidate rather than a footnote.

### §6.2 — where a secret may be stored on a carrier (W8.2) 🔒

**A.** refuse credential-shaped keys in `settings` and migrate existing ones · **B.** encrypt
`settings` too, making the distinction moot · **C.** document the rule and add the guard only.

**Recommendation: A.** B doubles the encrypted surface for a field whose whole purpose is to be
readable by the admin form, and it would mask values operators need to see. C leaves existing
instances holding a plaintext key. **The census in W8.2 AC5 runs first** and may change this: if it
finds a legitimate key that matches the shape, the matcher needs an exemption row on day one.

### §6.3 — what "may be attached" means for an asset and a member (W8.3) 🔒

**A.** the uploader's own assets only · **B.** own assets plus assets explicitly marked public ·
**C.** any asset in the caller's organisation.

**Recommendation: B**, and for collection members: **refuse a soft-deleted user at write, and filter
at read.** A is safest and breaks the ordinary case of an avatar chosen from a shared library. C
restores the defect at organisation scope. For the erasure path, refusing at write is not enough on
its own — a member deleted _after_ being added is the same personal data, so the read must filter
too. 🔴 **Both halves or neither**: doing only the write check leaves the case the issue is actually
about, which is an account erased later.

### §6.4 — how an invalidation stops being remembered (W8.4)

| option                                                                     | cost                                                                                                               |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| **A. extend the dependency-token model to the caches that embed entities** | the real fix; each cache's read must record what it read; large, and it touches fifteen modules                    |
| **B. a fail-closed `_meta` registry over the existing busts**              | small; every write touching a cached entity declares which caches it busts, or says why none; catches the next one |
| C. fix the two reported leaks                                              | an afternoon, and the thirteenth cache is somebody's incident next quarter                                         |

**Recommendation: B now, A as the shape B pushes towards.** The wider practice is unambiguous that
tags beat hand lists — _"tracking all those keys manually leads to bugs, stale data and frustrated
users"_ ([tag-based invalidation](https://oneuptime.com/blog/post/2026-01-30-tag-based-invalidation/view)) —
and this repository already proved the model works for `content-page-cache`. But A is a wave of its
own: fifteen caches, each with a different read path, and the menu cache's entity edge (an asset
inside a menu item's icon) is exactly the transitive case a token model has to be designed for rather
than extended into. B makes the next omission **fail the gate** at a fraction of the cost, and its
registry is the census A would need anyway. C is refused: the issue's own value is that it is two
sightings of one thing.

### §6.5 — one rule about messages, or two (W8.5)

**A.** rendered-message rule only (no unbound `{placeholder}` reaches a response) · **B.** rendered
**plus** a static rule that a throw site's `params` cover its catalogue entry's placeholders.

**Recommendation: B.** A alone can only see keys some test renders, and it says so in its header —
which means the 59 keys of W8.6 are exactly the population it cannot check. The static rule covers
them and is cheap: both halves are already parseable, since the catalogues are TypeScript objects and
the throw sites are `ValidationError`/`BadRequestError` literals.

### §6.6 — what happens to the 59 unreachable keys (W8.6)

**A.** delete them · **B.** wire each to the throw it was written for · **C.** keep them, declared.

**Recommendation: A for the majority, B where the throw is obviously missing, C for none.** The
classification is per key and it is the task's deliverable — but the default has to be deletion, or
"declared" becomes the answer for all 59 and the catalogue never shrinks. 🔴 The risk to state: a key
deleted that a **plugin or a seed** names at runtime. The rule's header must list the dynamic
prefixes it knows about, and the deletion commit must be separable so a single key can be restored.

### §6.7 — the spec-form translation endpoint: reader or withdrawal (W8.7)

**A.** wire the reader so the public spec sheet serves the translated name · **B.** withdraw the
endpoint and migrate away the stored rows.

**Recommendation: A.** The feature is coherent — every other translatable entity in this codebase has
a reader — and the endpoint was written because somebody wanted it. B is cheaper today and throws away
data an operator has already entered, which is the more expensive mistake. 🔴 Either way, the stored
rows are dealt with **explicitly**: A must render them, B must delete them.

### §6.8 — `x-default` in the hreflang set (W8.9)

**A.** emit `x-default` pointing at the default locale's sister · **B.** emit none.

**Recommendation: A.** It is what a crawler uses for an unmatched language and this instance always
has a default locale. The cost is one more tag and one more assertion.

### §6.9 — what `publish` means for an already-published entry (W8.11)

**A.** `publishedAt` records **first** publication and does not move · **B.** it records the latest
publication and moves every time · **C.** it does not move on re-publish, but **does** move after an
unpublish.

**Recommendation: C.** A is right for the reported case — a typo fix must not re-date a page — and
wrong for the case where an entry was taken down for a month and put back, which is a new publication
by any reading. B is what the code does today and it makes the field meaningless. C needs one extra
column or one audit read to distinguish the two, and that cost is the reason this is a decision.

### §6.10 — refuse or fall back, when the last reachable channel is deleted (W8.14)

**A.** refuse, naming the events that would lose their route · **B.** fall back to a named default
channel · **C.** allow, and disable the affected events.

**Recommendation: A.** B needs a default that is guaranteed to exist, which is the very thing #919
shows is not guaranteed. C silently changes what the instance does. A is the only one where the
operator's next action is obvious, and the refusal naming the events is what makes it actionable
rather than a wall.

### §6.11 — `emailedAt`: correct it, or rename it (W8.16)

**A.** set it when delivery is reported · **B.** rename it to `queuedAt` and add a delivery column ·
**C.** rename only.

**Recommendation: B.** A requires the notifier to report back, which is real work and the right work —
but the column that exists today is genuinely a _queued_ timestamp, and calling it `emailedAt` is the
defect independent of whether delivery reporting lands. B does both: the honest name now, the honest
value when the notifier can provide it. 🔴 **Every reader is enumerated first** (AC5) — a column that
changes meaning is worse than one that changes name.

### §6.12 — a soft-deleted entry's slug (W8.19)

| option                                                  | cost                                                                                        |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| **A. partial unique index excluding soft-deleted rows** | a migration; a restore can then collide, which needs an answer                              |
| B. rename on delete (`slug` → `slug-deleted-<id>`)      | no index change; the name is released immediately; the original is unrecoverable on restore |
| C. build a restore surface and keep the constraint      | the biggest, and the only one that makes soft delete mean what its name says                |

**Recommendation: A + a restore that re-mints on collision.** B destroys information to solve an index
problem. C is a feature this wave did not plan for, but A alone leaves a restored entry colliding with
whatever took its slug — so the minimum is A plus a documented re-mint. Whether a restore **surface**
exists is a separate product call; A does not require one.

### §6.13 — the lossless conversion matrix (W8.22)

**A.** a declared matrix of allowed widenings · **B.** a `force` flag on any conversion, with the loss
reported first · **C.** leave it refused.

**Recommendation: A.** B hands the operator a decision they cannot evaluate — "3 entries will lose
values" is not something a person can check field by field. A is conservative, testable in both
directions (W8.22 AC5), and grows by one row when somebody needs a pair it does not have. C is the
status quo and the issue is that it refuses work that loses nothing.

### §6.14 — `displayActive: false` and the aggregate (W8.24)

**A.** withdraw both the list and the aggregate, matching comments · **B.** keep the aggregate,
document it, and change comments to match reviews.

**Recommendation: A.** The switch's name and its documentation both say _do not show this surface_;
the star average **is** the surface, in the only place most visitors see it. B would need a reason the
operator's own toggle means something different on two surfaces, and there is none.

### §6.15 — a reply past `maxDepth` (W8.27)

**A.** refuse at the write, naming the depth · **B.** accept and render it, raising the render limit ·
**C.** accept, store, and do not notify.

**Recommendation: A.** B changes what the type's configuration means for every existing thread. C is
the current behaviour minus the email, which leaves the operator's reply invisible and unexplained.
A is the only one where the moderator learns immediately that the thread is at its limit.

### §6.16 — the export's column set, and the frozen fixture (W8.28)

**A.** union of current and historical fields, current first · **B.** current fields only, plus a
separate "orphaned answers" file · **C.** leave it, and document the loss.

**Recommendation: A.** The export is what a regulator or a customer is shown, and a column that
silently disappears takes its answers with it. B is defensible and doubles the artefacts an operator
must keep together. C is refused: the issue is `high` because the data loss is invisible at the moment
it happens. 🔴 **The frozen fixture is the real subject of this decision** — it was frozen under an
acceptance criterion, and unfreezing it is the owner's call, not mine.

### §6.17 — which statuses re-open a case for its customer (W8.29)

**A.** a per-status `awaitsCustomer` flag on the case type's status set · **B.** a convention on the
status key · **C.** any backwards move re-opens.

**Recommendation: A.** B is a convention nobody can see from the admin screen. C is wrong for a
backwards move between two internal statuses, which is an ordinary triage action and must not hand the
case back to the customer.

## 7. Task dependency order

Almost nothing here depends on anything else, which is a property of the family rather than an
accident: these are per-surface defects sharing two roots. The three real edges:

```
W8.4 (cache instrument) ─────► W8.24 (#899 the aggregate) ── the review aggregate is a cached value,
                                                              and W8.24's assertion reads the cache
W8.5 (message rule)     ─────► W8.6 (#1100 the 59 keys)   ── §6.5's static half is what can see keys
                                                              no test renders
W8.1 (scopesSecret)     ─────► W8.13 · W8.14 · W8.15      ── all four touch the channel admin service;
                                                              ordering them avoids four-way conflicts
```

Everything else may run in any order. **Phase 0 still goes first** — not for a code dependency, but
because it is the 🔒 work and the wave should not be able to end without it.

## 8. Effort roll-up

| phase |  tasks |      S |      M |     L | issues |
| ----- | -----: | -----: | -----: | ----: | -----: |
| 0     |      3 |      1 |      2 |     0 |      4 |
| 1     |      2 |      0 |      1 |     1 |      5 |
| 2     |      3 |      1 |      2 |     0 |      4 |
| 3     |      4 |      3 |      1 |     0 |      5 |
| 4     |      5 |      3 |      2 |     0 |      7 |
| 5     |      6 |      2 |      4 |     0 |      7 |
| 6     |      4 |      2 |      2 |     0 |      6 |
| 7     |      5 |      1 |      4 |     0 |      6 |
| **—** | **32** | **13** | **18** | **1** | **44** |

One `L`: **W8.4**, and it is the census plus the instrument. If §6.4 takes option A instead of B it
becomes a wave of its own and this breakdown is wrong about it — which is the single largest estimate
risk on this page.

## 9. 🔔 The notifications sweep

Per the breakdown rule, every task's implied notifications are enumerated rather than discovered
later. Most of this wave **removes** a notification or corrects one; only two add.

| task  | to the user                                                    | to the admin / ops inbox                                                                                              | decision                                                                                         |
| ----- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| W8.1  | —                                                              | 🔴 **add**: a `scopesSecret` field changed and the secret was re-supplied is a security-relevant configuration change | audit row, not an email — it is already an audited surface                                       |
| W8.3  | —                                                              | —                                                                                                                     | explicit none: a refused write notifies nobody                                                   |
| W8.13 | —                                                              | —                                                                                                                     | the test-send **is** the notification; the fix is not sending it                                 |
| W8.14 | —                                                              | 🔴 **add**: deleting the last reachable channel is refused — the refusal names the events, which is the notification  | in-band, in the response, not an email                                                           |
| W8.16 | a reply whose delivery **failed** is the user-visible half     | the operator needs to see the failure in the admin list                                                               | §6.11's answer decides the column; the surfacing is AC6                                          |
| W8.24 | —                                                              | —                                                                                                                     | 🔒 explicit none: notifying on a masked-spam edit would be the oracle the mask exists to prevent |
| W8.27 | the author of a refused too-deep reply learns at the write     | the moderator must **stop** being emailed about an invisible reply                                                    | AC3 — the email and the visibility agree under either answer                                     |
| W8.29 | 🔴 **add**: the customer is told a case needs more information | —                                                                                                                     | otherwise a case is re-opened and nobody tells the person who must answer                        |
| W8.31 | —                                                              | —                                                                                                                     | explicit none: accepting a suggestion is an operator's own action                                |

🔴 **W8.29's notification is the one that would otherwise ship missing.** The whole point of moving a
case backwards is to ask the customer a question; re-opening the case without telling them leaves the
defect intact in a new form.

## 10. Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-8.1 — an instance-level outbound allowlist for provider hosts.** §6.1 option C. Closes the
  destination half that W8.1 explicitly does not: a channel with **no** stored secret can still be
  pointed anywhere, and OWASP's position is that a denylist is not a control. · wave 9 or an ops
  milestone · `effort:M`
- **IDEA-8.2 — extend the dependency-token model to the menu, taxonomy and spec caches.** §6.4 option
  A, once W8.4's registry has produced the census it needs. · own milestone · `effort:L`
- **IDEA-8.3 — a restore surface for soft-deleted entries.** §6.12 names it and does not require it;
  without it, "soft delete" means "invisible forever" and the slug question keeps coming back. ·
  product decision · `effort:M`
- **IDEA-8.4 — delivery reporting from the notifier.** §6.11 option B leaves the delivery column
  unpopulated until something reports back. That something is a webhook per provider. · wave 9 ·
  `effort:L`
- **IDEA-8.5 — a `_meta` rule that a storing write has a reader.** W8.7's shape generalises: an
  endpoint that persists an entity nothing ever reads is a defect class, and
  `bustAllEntityTranslations`'s **zero** call sites is a second sighting. · `effort:M`

- **IDEA-8.6**: derive the SIDE of every unknown-thing refusal, not just its consistency — the
  wave-7 registry (`named-reference-answers.test.ts`) checks that one message key is thrown with one
  error class, which finds a question answered two ways and is blind to one answered consistently on
  the wrong side. #1041 was exactly that: `collection.member_not_found` was a 404 everywhere, and the
  value it refuses comes from the request body. There are **220** unknown-thing keys; classifying
  each by side is a task, not a side effect. · wave 9 · `effort:M`

## 11. Risks and open questions

1. 🔴 **§6.4 is the estimate.** If the owner takes option A, W8.4 is not an `L` task — it is the next
   wave. The breakdown is written for B and says so.
2. 🔴 **W8.28 changes a fixture that was frozen on purpose.** Regenerating it is the decision in
   §6.16; the risk is that the freeze was protecting a property nobody wrote down. The task's AC4
   makes the diff reviewable rather than accepted.
3. **Two tasks depend on a measurement that has not been taken yet** — W8.2's census of carrier
   `settings` keys and W8.12's index measurement for a case-insensitive search. Both are written so
   the measurement runs first and can change the plan.
4. **The 59 keys may not be 59 by the time W8.6 runs.** The census is from wave 7; it is re-run at the
   start of the task, and the number in §12 is the one measured then.
5. **Open, needing the owner beyond §6:** whether `#1006` (cross-organisation short links,
   `status::blocked` since wave 1) is unblocked by anything here. It is excluded from this wave, and
   the answer it waits for — which organisation a URL-target short link belongs to — is the same
   answer `#712` owes.
6. **Instances in the wild.** W8.19 (slug index) and W8.28 (export columns) are the two that change
   what an existing instance does without anybody asking. Both need their migration or their
   regeneration to say, in the commit, what it did to data that already exists.

## 12. The decisions as taken

_(written as each task lands, with the option that lost — the wave-4/5/6/7 pattern)_

### 12.1 W8.1 / #918 — a declaration on the provider, not a check on the endpoint

**§6.1 option A, as recommended.** `ChannelConfigField` gained `scopesSecret` — _the stored
credential is scoped to this field, so changing it invalidates the stored one_ — declared on SMTP's
`host` and `user`, and on Twilio's `accountSid`. `buildStoredConfig` refuses a write that moves a
scoped field while a held secret is not re-supplied: `422` naming both the field that moved and the
secret that was about to travel. Option C (an outbound allowlist) is filed as **IDEA-8.1** and is
written into the issue's note and the `docs/api-versioning.md` row, so the bound is stated rather
than discovered by the next person who reads "fixed" and assumes egress is controlled.

**Why a declaration rather than a check.** The endpoint does not know what a field means; the
provider does. A check on the channel write would have had to name `host` — and the next provider
with an endpoint-shaped field would have had the same defect with a different field name and no
reason for anybody to look. Two load-time registry rules carry the weight instead: a field may not
be both a secret and the scope of one (a credential cannot be its own scope, or the operator would
need the password to set the password), and **every shipped provider holding a secret must scope its
endpoint-shaped fields**, by name, at boot. The second rule is what found Twilio's `accountSid`; the
issue reported SMTP.

`port` is deliberately not scoped, and the scenario pins it. It selects a service on a host the
credential was already given for, and scoping it would demand a password for the most ordinary edit
there is — a refusal that also blocks the legitimate change is a worse answer than the hole.

#### 🔴 Two things the sabotages found that the issue did not report

**The scenario mocks the registry, so the declaration never reached the test.** The first sabotage —
deleting the `assertScopedSecretsResupplied` call — reddened S5, correctly. The first _run_ of the
finished code did not go red where it should have, because
`test/endpoint/admin/notification-channels.test.ts` stands a hand-copied `configFields` in for the
real provider, and the copy predated `scopesSecret`. A mock of a **declaration** is a second copy of
the thing being declared, and it drifts silently: the guard was reading the mock's fields and finding
nothing to scope. Fixed by declaring it on the mock **and** by adding a drift guard that compares the
mock's field shape to `vi.importActual` of the real `smtpProvider` — which immediately reported that
the mock was **also missing `replyTo`**, drift nobody had noticed and nothing would have.

**A census enumerating a set an earlier test empties is green by construction.** Sabotaging SMTP's
`host` declaration reddened the drift guard but **not** the census rule that exists to catch exactly
that. `registry.test.ts` has a test that unregisters `EMAIL_SMTP` to prove the boot check names the
missing member, and its `finally` put back a **stub wearing the type** — restoring the registry's
_shape_ while emptying its _content_. Every later test in the file that reads a provider's fields was
therefore reading `configFields: []`. Two repairs: the `finally` restores the real `smtpProvider`,
and the census enumerates the provider **modules** rather than `registeredProviders()`, because a
census whose population another test can empty proves nothing. A companion rule reads the directory
and fails if a `*.provider.ts` ships that the census does not read — the hand-written list is the
next way this goes stale. Both now redden under their own sabotage.

_(This is the lane contract's `an enumeration over a set that is empty by construction`, met in a new
disguise: the set was not empty at module load, it was emptied at test 2 of 14.)_

### 12.2 W8.2 / #906 — the issue named one model; the schema named three

**AC5 said the census runs first, and it changed the shape of the task.** Not the matcher — the
matcher needed no exemption — but the _population_. The issue reports `ShippingCarrier`. Every model
in `prisma/schema.prisma` that declares a plaintext config `Json` column beside an encrypted
credentials `Json` column is the real set, and there are **three**: `ShippingCarrier`,
`PaymentMethod`, `AutomationProvider`. Fixing the carrier would have left two copies of #906 in
place, each waiting for its own bug report.

So the guard is one module — `src/lib/crypto/plaintext-config.ts`, deliberately beside
`secret-box.ts`, because it is that module's companion: one says how a secret is stored, the other
says what may not be stored without it — and `test/endpoint/_meta/plaintext-config-blobs.test.ts`
derives the population from the schema. A fourth model with the same pair of columns fails by name
on the day it is added, both directions (a model with no row, and a row whose model the schema no
longer has).

**§6.2 option A, and the census is why.** The census result, recorded as AC5 requires:

| where                             | settings keys found                                                                      |
| --------------------------------- | ---------------------------------------------------------------------------------------- |
| the development database          | one carrier, `settings = {}`; no payment methods; the automation table unmigrated        |
| the seed                          | the `manual` carrier, no settings                                                        |
| every settings key read in `src/` | `endpoint` · `model` · `timeoutMs` · `callback_url` · `sandbox` · `pricePerMillionMinor` |

**Nothing matches the matcher**, so the strict form ships and `EXEMPT_KEYS` is empty — and that is a
measured result, not an omission. Option B (encrypt `settings` too) would have masked values the
admin form exists to show; option C (document it and guard nothing) leaves the plaintext key in the
next instance.

**The matcher is on the NAME, and it descends.** A value-shaped heuristic cannot tell a token from an
opaque account identifier, and being wrong that way refuses legitimate configuration for a reason the
operator cannot act on. It descends into nested objects **and arrays** — `{ headers: [{ token }] }`
is the same secret one container down, and a guard that stops at the first container is one shape
away from useless.

**The bound, in the module and on the row:** it does not stop a secret stored under `region`. Nothing
here can. It stops the mistake people actually make, because a vendor's documentation calls it
`apiKey`.

#### The census, made standing

The manual sweep that decided the exemption set is empty would have been a one-day measurement. It is
now a rule: **no code in the three owning services reads a credential-shaped key out of a settings
blob.** The failure it catches is the one that would otherwise arrive as a support ticket — a
provider written to expect `settings.apiKey`, whose configuration the guard has just made unwritable.
It reddens on its own (verified by renaming one Zarinpal read to `apiToken`).

Scoped to `src/services/{shipping,payments,automation}/` on purpose: elsewhere `settings.` is a module
path or an i18n key, and a matcher that cannot tell those apart reports `settings.setting_not_found`
as a config read. A census that counts its own vocabulary is measuring the file, not the system.

### 12.3 W8.3 / #1092 · #1041 — two doors, and the registry that already knew about one of them

**§6.3 option B for the avatar**, and the collection member gets **both** halves it asked for. The
two issues are one shape — a write resolves a foreign row and checks less about it than the surface
implies — and each was answered with the rule its own traffic needs rather than with one predicate
stretched over both.

#### The avatar was already filed, by the registry, as a door nobody had closed

`test/endpoint/_meta/asset-reference-guard.test.ts` (wave 7, #910 · #898) classifies every read of an
asset by id and has three states, the third being `unguarded` **with an issue number**. #1092 is one
of the two rows that state was invented for. Closing it was therefore not a search: the door, its
reason and its issue were written down a wave earlier, which is the whole argument for a registry
with an honest third state instead of a boolean.

🔴 **And closing it broke the registry's own definition of `guarded`,** which was "the source contains
`assetReferenceRefusal(`". The avatar is guarded by a **different** rule — ownership-or-public, not
intent — because an avatar is chosen from a library the member browses, not uploaded for one
reference, and `mayReferenceAsset` would refuse the ordinary case. A row that runs a different
predicate had nowhere honest to sit: it was either mis-declared or demoted back to `unguarded`, and
neither is true. So a `guarded` row now **names its rule** and the assertion checks the site calls
_that_ — strictly stronger than the string it replaced, with a companion assertion that at least one
row still runs the shared rule, so the default cannot quietly stop being measured.

#### The member liveness rule is the READ's rule, and only half of it

Three types, three answers, one written down. The user is the one that matters: `User` is
`erase: "scrub"`, so the account row survives an erasure as a tombstone and `findUserById` keeps
returning it — an operator could create a fresh `CollectionItem` (`holds: "personal"`,
`erase: "delete"`) about a person whose erasure had already run.

Taking the predicate from `visibleMembersFrom` is what stops the write and the storefront drifting:
curating a member the storefront is guaranteed never to render is not a feature. **Only the liveness
half**, and that bound is in the service: PUBLISHED, public and approved are states that come back,
and refusing to curate a draft would break the ordinary editorial case of building a rail before its
contents go live. Liveness is the half that does not come back.

#### AC5's question had an answer nobody had looked up

§6.3 asked whether the read filters or the erasure cascades, and said **both halves or neither**.
Measured: `CollectionItem` is `erase: "delete"`, so the erasure removes the placement outright and
there is nothing left to filter — the test asserts the row is gone, through `deleteUserForAdmin`
rather than by setting `deletedAt` by hand, because a hand-set column proves the FILTER and says
nothing about the disposition, which is the half that actually runs. `u."deleted_at" IS NULL` in the
read is the second line, for a tombstone a future disposition change would leave behind.

#### 404 → 422, and why the anti-probe argument does not forbid it

`memberId` is a body field, so §1 of `docs/api-contract-standards.md` makes it a 422 with the field
named. The endpoint's own document argues at length that a foreign-organisation entry must be refused
**exactly** as a made-up id is — and that argument is about **sameness**, not about which status. All
of them moved together, a scenario asserts an erased account and a fictional id are byte-identical,
and the collection id in the PATH keeps its 404, so the two are now telling a client apart instead of
both saying "not found".

🔴 **Why wave 7's registry did not catch this.** `named-reference-answers.test.ts` checks that a
message key is thrown with **one** error class — it finds a question answered two ways.
`collection.member_not_found` was answered **consistently**, and consistently on the wrong side. A
consistency check cannot see that, and the honest derivation — the side each of 220 unknown-thing
keys belongs to — is a task-sized measurement rather than a side effect of this one. Filed as
**IDEA-8.6** and written into the lane contract.

### 12.4 W8.4 / #935 · #958 — the census found five, and the issues named two

**§6.4 option B, and the census AC3 asks for is the deliverable.** Fifteen cache
modules; exactly one has a dependency model. `content-page-cache` records what the assembler read as
a token and busts by token, so _a payload input added next year is invalidated by the line that reads
it_. The other fourteen are hand-maintained bust lists, and a hand-maintained list is a thing
somebody forgets — twice, in the two reported issues, and three more times in writes nobody had
looked at.

| cache                 | keyed on                             | embeds                                                              | bust                      |
| --------------------- | ------------------------------------ | ------------------------------------------------------------------- | ------------------------- |
| `content-page-cache`  | type · slug · locale · audience      | **derived** — a dependency token per input                          | `bustByDependency`        |
| `menu-cache`          | slug                                 | `Menu` `MenuItem` **`Asset`**                                       | `bustMenu`                |
| `taxonomy-cache`      | taxonomy key · locale                | `Taxonomy` `Term`                                                   | `bustTaxonomy`            |
| `spec-cache`          | form key                             | `SpecForm` `SpecGroup` `SpecKey`                                    | `bustSpecForm`            |
| `redirect-cache`      | path (incl. the **negative** answer) | `Redirect`                                                          | `bustRedirects`           |
| `translation-cache`   | entity type · id                     | `Translation`                                                       | `bustEntityTranslations`  |
| `currency-cache`      | —                                    | `Currency`                                                          | `bustCurrencyConfigCache` |
| `locale-cache`        | —                                    | `Setting` `OrganizationSetting`                                     | `bustLocaleConfigCache`   |
| `feature-flags-cache` | —                                    | `FeatureFlag`                                                       | `bustFeatureStatesCache`  |
| `sale-rules-cache`    | type key                             | `ContentType` `FeatureFlag` `Setting`                               | `bustSaleRulesCache`      |
| `entitlement-cache`   | user                                 | `Subscription` `MembershipPlan`                                     | `bustEntitlements`        |
| `capability-cache`    | user                                 | `RoleAssignment`                                                    | `bustUserCapabilities`    |
| `impersonation-cache` | operator                             | — (a **signal**, not a cache of rows)                               | none, by design           |
| `nav-badge-cache`     | badge key                            | — (TTL-only; a badge a minute behind is not a correctness question) | none, by design           |
| `widget-cache`        | widget key                           | — (TTL-only, same reason)                                           | none, by design           |

`bustAllEntityTranslations` has **0** call sites. It is kept: the sub-task asked whether it is a gap
or dead code, and the answer is neither — it is the whole-store drop a restore or a locale removal
would need, and deleting it would make that job invent one. Recorded rather than left ambiguous.

#### The three rules, because there are three shapes

- **Rule A — a write touches a model a cache embeds and busts nothing.** The model join: derived on
  both sides except `embeds`.
- **Rule B — a write busts SOMETHING and misses a second cache.** #935 exactly, and the shape Rule A
  is blind to by construction: `deleteMedia` busted the composed pages, so any rule asking "does this
  write bust" saw a call and passed.
- **Rule C — inside a module that busts the composed-page cache, a write that does not.** The page
  cache declares no `embeds` — it is keyed by what its assembler read, which is the right design and
  exactly why a model join cannot see it. #958 is this rule.

Each reddens under its own sabotage, naming the site: removing `deleteMedia`'s menu bust reports
`deleteMedia — destroys Asset → never busts menu-cache.ts`; removing `setUgcPrivate`'s reports
`setUgcPrivate`; removing `updateMenuForAdmin`'s reports it with the model and the cache.

#### What the census found that nobody had reported

1. **Both organisation-override paths on a setting.** Writing an override and clearing one changed
   the effective value and busted neither the composed pages nor the locale cache, while the
   instance-level edit beside them busted both. 🔴 The write branch **returns early**, which is why a
   function-level reading of "does this write bust" saw the calls below it and called it covered — a
   branch is not a function, and Rule C is scoped to the module for exactly that reason.
2. **An operator's reply.** `page.ugc` carries `comments.count`, and a reply is APPROVED the moment
   it is written, so the cached page was one comment behind.
3. **A term delete.** The RENAME path busts `bustPageDependency("term", …)`; the delete busted only
   the taxonomy tree. A page holding a term that no longer exists is the same staleness with less to
   go on.
4. **Both halves of the content-type field attach.** Attaching or detaching a field changes what
   every entry of that type renders; the type's own update busts and these did not.

#### The delete guard and the orphan report were asking different questions

#935's second half. `orphans.ts` counts five declared relations as uses — and that list is checked
against the schema by `test/unit/asset-references.test.ts` — while the delete guard counted
`Attachment` rows plus a text scan of entry JSON. A menu icon is neither. **Two modules each knew
half the fact**, and the asset the report called used was the asset the delete called free.

The repair is one question, and the number is read from **one call**:
`countUsages` returns `usagesOf(...).length`. `media-library.test.ts` states the property in its own
words — _two counts from two queries drifting apart is how "it says it is used but shows nothing"
happens_ — and a count added beside the list would have been precisely that. The `/usages` read
gained the relation rows, so an operator refused a delete can find the menu item.

#### Both skipped scenarios were flipped, not deleted

`menus-and-items.test.ts` S7 and `ugc-moderation.test.ts`'s #958 case were written against the
defects and skipped with a link. Each now asserts the fixed behaviour with the assertions it already
had — the 409 **and** the cache, in S7's case — plus one addition: that the item still holds its icon
after the refusal. Nothing was weakened to make them pass.

### 12.5 W8.5 / #962 · #974 · #873 — one of the three was already fixed, and the rule found five more

**#974's premise was stale.** `bulk-translate.service.ts` binds `purpose`, has bound it since
`9459c2fd` (2026-09-13), and carries a comment naming the issue. Its endpoint scenario asserts the
rendered message and that no `{` reaches the body. So the deliverable for that issue is not a fix —
it is the **rule**, because the class it belongs to is what the issue is worth. _Read the code before
accepting an issue's premise_ is the lane contract's own instruction and it applied here.

**§6.5 option B: two rules, because each sees what the other cannot.**

- **Static** — `test/endpoint/_meta/message-params-bound.test.ts`: every throw of a message that
  interpolates binds every placeholder its catalogue entry declares. It reads **every** site,
  including the ones no test renders. It reproduces #974 exactly: removing the `params` from the
  bulk-translate throw reddens it, naming the file, the key and the placeholder.
- **Rendered** — inside `expectError` in `test/helpers/contract.ts`: no refusal whose `error.message`
  still contains `{…}` may pass. Put there rather than in a test of its own so it runs on **every
  refusal the endpoint suite asserts** — a population no hand-written list could reach, and one that
  grows with the suite instead of going stale. AC5's admission is in its header: it can only see keys
  something renders. What it catches and the static rule cannot is a placeholder the catalogue spells
  one way and the throw site another.

**The static rule found five sites nobody had reported**, each a brace an operator would have been
shown: `layout.block_type_not_a_container` (no params at all), `layout.nesting_too_deep` (the cap
without the depth asked for), `upload_policy.unknown_key`, `order_desk.piece_not_sellable` on the
hold-transfer path, and `order_workflow.state_not_found` on the state delete. All five fixed.

#### 🔴 Two parser traps, both found by measuring before asserting

**A shorthand property is a property.** The first version of the matcher read `params: { param }` as
binding nothing, because it looked for `name:`. That reported **134** violations — a number large
enough to look like a finding and wrong enough to have wasted a day. The honest count is five.

**A matcher can find its own syntax inside a string builder.** The second version flagged any
`...` in the params body as "assembled elsewhere", and reported three sites whose _value_ is
`[...set].join(", ")`. A spread has to be detected at the object's **top level**, not anywhere in
its text.

#### #873 — the reason is derived from the state, not from a list of keys

`cancelMyOrder` answers "no customer transition reaches a CANCELLED state" and rendered every such
case as `order.already_dispatched`: a customer who double-clicked Cancel was told their cancelled
order was on its way and sent to the returns flow for goods that were never sent. A shop invents
states, so a hand-written map of keys would have been right for the seed and silent for every
instance that used the feature — the reason comes from `category` and `fulfilled`, which every state
declares.

The scenario that pinned the defect is inverted rather than replaced, and a second one walks **every
customer-visible state in the seeded workflow** and asserts that no two different reasons share one
sentence. That is the property worth asserting: a test cannot know a message is _right_, but it can
know that one sentence is not standing for five situations, which is the defect.

#### #962 — a filter's message doing a surface's job, and the probe it must not become

`content.filter_wrong_surface` reads _"{key}" is not available on the {surface} list_ and was reused
for an unknown surface with `params: { key: "surface" }` — naming the query PARAMETER as if it were a
filter, and the bad value as if it were a list that exists. 🔒 Both refusals still answer
**identically**, because the audience check depends on it: a public caller must not be able to tell
an admin surface from a fictional name. The `allowed` set named is the asking audience's, so the
answer discloses nothing — and a scenario asserts the two answers are byte-identical once the
caller's own input is normalised out.

### 12.6 W8.6 / #1100 · #997 — the default was deletion, and it was right fifty times out of fifty

**Every one of the fifty was dead vocabulary. None was a refusal waiting to be wired.** §6.6's
recommendation was "A for the majority, B where the throw is obviously missing, C for none", and
the B column came out empty. That is the finding, because the alternative hypothesis was the
interesting one: a catalogue entry describing a real condition that the code answers generically or
not at all is #968 one layer out, and there were none.

But the census did not start at fifty. It started at 59, and **nine of them were never unreachable**.

#### 🔴 The detector could not see a key assembled with `_`

`dynamicPrefixes()` scanned for `` `<prefix>.${ `` — a prefix ending at a **segment** boundary. A key
is also assembled by ending a **word** inside one:

```ts
throw new BadRequestError({ messageKey: `collection.arrangement_${error.reason}` });
```

Nine live refusals read as dead that way: three `collection.arrangement_*` (the reorder refusing a
non-permutation), four `tax.vat_id_*` and two `report.drill_through_*`. **#1100's own text nominates
`collection.arrangement_missing` as a likely "written and never wired"** — it is thrown on every
malformed reorder. The separator is now `[._]`, and a prefix must contain a `.` so a partial
namespace (`order_`) cannot claim `order_desk.*`.

The instrument lesson is the one worth keeping: a detector for a naming convention has to cover
**every spelling the convention permits**, because the triage it feeds defaults to deletion and the
cost of a miss is paid by whoever trusts the list.

#### The fifty, by why they became unreachable

| #                                                              | Keys                                                                                                                                                                                                               | Why                                                                                                            | Evidence                                                                                                  |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| **Renamed** — a live sibling answers the same question         |                                                                                                                                                                                                                    |                                                                                                                |                                                                                                           |
| 4                                                              | `media.file_too_large_mb`, `media.document_too_large`, `media.unsupported_media_type`, `media.unsupported_file_type`                                                                                               | the door became kind-specific                                                                                  | `media.video_too_large`, `media.unsupported_video_type`, `media.unsupported_image_type` are thrown        |
| 2                                                              | `order.only_delivered_withdrawable`, `order.withdrawal_window_closed`                                                                                                                                              | M40 T40.1f turned withdrawal into a CLAIM                                                                      | `claim.not_delivered`, `claim.window_closed`, `days` param kept                                           |
| 1                                                              | `transfer.download_not_ready`                                                                                                                                                                                      | a not-ready download is refused as a not-permitted one, deliberately                                           | `export.service.ts:347` `transfer.download_refused`                                                       |
| 2                                                              | `refund_resolution.capability_required`, `transfer.import.not_permitted`                                                                                                                                           | capability refusals are answered by the authz layer, not per-surface                                           | `auth.you_do_not_have_permission_to`; the import service's own refusals are `transfer.unknown_definition` |
| 2                                                              | `field.album.title_too_long`, `field.album.caption_too_long`                                                                                                                                                       | the limit moved into the field config                                                                          | `media.types.ts` `MAX_ALBUM_TEXT` + `maxLength`                                                           |
| 2                                                              | `case.file_contents_don_t_match_the`, `case.document_type_not_allowed`                                                                                                                                             | case documents go through the shared upload door                                                               | `upload_grant.content_rejected`, `upload_policy.*`                                                        |
| **Designed away** — the case deliberately does not exist       |                                                                                                                                                                                                                    |                                                                                                                |                                                                                                           |
| 1                                                              | `notification.digest.subject_one`                                                                                                                                                                                  | a one-item digest **is** the notification, and carries its own subject                                         | `digest/close.ts:199` says so in its header                                                               |
| 2                                                              | `media.scan_not_clean`, `media.scan_infected`                                                                                                                                                                      | the verdict is not disclosed; all four readers answer one uniform 404                                          | `media.media_not_found` ×4 via `resolution.ts`                                                            |
| 1                                                              | `media.regeneration_already_running`                                                                                                                                                                               | a second click is the **same** job, not a refusal                                                              | BullMQ `jobId: regenerate:<id>`                                                                           |
| 1                                                              | `media.regeneration_started`                                                                                                                                                                                       | the endpoint answers 202 with a typed body, not a message                                                      | `{ policyId, assetCount }`                                                                                |
| 1                                                              | `upload_policy.key_immutable`                                                                                                                                                                                      | `key` is absent from the update schema under `additionalProperties: false`                                     | "its absence is the feature (AC5 of T36.1a)"                                                              |
| 1                                                              | `invoice.immutable`                                                                                                                                                                                                | there is no invoice mutator to refuse; correction is a credit note                                             | `invoice.nothing_left_to_credit`                                                                          |
| **Never built** — the surface the key describes does not exist |                                                                                                                                                                                                                    |                                                                                                                |                                                                                                           |
| 2                                                              | `transfer.already_finished`, `transfer.cancelled`                                                                                                                                                                  | no cancel endpoint; `CANCELLED` is written by the runner                                                       | `run-file.ts:128`                                                                                         |
| 6                                                              | `transfer.failed_timeout`, `transfer.failed_too_many_rows`, `transfer.import.file.wrong_format`, `transfer.import.apply.aborted`, `transfer.import.report.not_available`, `transfer.schedule.unknown_destination`  | no failure-reason vocabulary is stored on a job                                                                | only `transfer.failed_unknown` is written                                                                 |
| 5                                                              | `user.developer_only_manage`, `user.no_self_developer_elevation`, `user.last_developer`, `user.not_admin_for_role`, `user.last_super_admin`                                                                        | the developer/owner tier is a CAPABILITY set, not an assignable role with these rules                          | `actions.ts:46`; live guards are `user.last_admin`, `user.no_self_demote`                                 |
| 5                                                              | `order_desk.draft_expired`, `order_desk.finalised`, `order_desk.abandoned`, `order_desk.expired_sweep`, `order_desk.adjustment_amount_required`                                                                    | the desk has payments and holds; it has no DRAFT lifecycle                                                     | live: `order_desk.payment_amount_invalid`, `order_desk.payment_exceeds_owed`                              |
| 2                                                              | `report.run_failed`, `report.queue_unavailable`                                                                                                                                                                    | a failed run is a row, not a refusal; the queue has no caller-facing outage path                               | live: `report.run_not_found`                                                                              |
| 6                                                              | `inventory.option_combination_taken`, `inventory.price_quantity_positive`, `inventory.no_item_available`, `inventory.composite_unavailable`, `inventory.waitlist_consent_required`, `inventory.movement_immutable` | movements and composites were never built; the waitlist RECORDS consent (`consentAt`) rather than demanding it | live: `inventory.unit_not_found`, `inventory.stocktake_not_open`, `inventory.serial_not_verified`         |
| 3                                                              | `currency.inactive`, `currency.rate_not_found`, `tax.profile_not_found`                                                                                                                                            | callers answer with their own surface's key                                                                    | `shipping.rate_currency_unknown`, `tax.rate_not_found`                                                    |
| 1                                                              | `upload_grant.storage_unavailable`                                                                                                                                                                                 | storage faults are 5xx, not a translated refusal                                                               | nothing maps an S3 fault to a message key                                                                 |

#### 🔴 The risk §6.6 named, and how it was retired

> _"a key deleted that a **plugin or a seed** names at runtime."_

The rule already reads `prisma/` (migrations and seed). What it cannot read is the **database** — a
`name_key` column or a settings row holding a key that no file contains. So the fifty were checked
against the live dev database before deletion: every `text`/`varchar` column whose name contains
`key`, `message`, `label`, `template`, `subject`, or is `value` — **70 columns, 0 hits**. That is
recorded in the rule's header as a bound with a date, not as a permanent guarantee.

#### #997 — a doc comment is not a producer

`transfer.saved_view_not_yours` was not in the 59, and could not have been: `nameableText()` read
sources **with comments**, and the key's only two occurrences were comments. Both were wrong about
it — one justified keeping the key by naming a path (`requireOwnedView`) that throws two different
ones, and the other warned of a disagreement that had already been repaired, asking for it to be
filed, and nothing was filed. So the key survived on the strength of a sentence describing it, and
a sentence is exactly the artefact that rots when a throw is removed.

`nameableText()` now strips comments. That surfaced `transfer.saved_view_not_yours` and nothing
else, which bounds the blindness at one key. All three wrong comments were corrected — the two
#997 names, plus a third the census turned up in `order-cancel.service.ts` claiming the withdrawal
refusals "keep the same keys", which is how two of the fifty came to exist.

**#997 AC2 asked for a liveness check in `test/unit/message-catalog.test.ts`. It was not added**, and
the reason is in that file's header: W7.17 had already built one for #968 AC3 in
`message-key-reachability.test.ts`. A second implementation of one question is how two rules drift
while each is believed to cover the other. The parity test now points at it instead.

#### `UNREACHABLE` is empty, and an empty expectation is the dangerous kind

The list is now `[]`, so the rule asserts an empty set — the shape rule 2 in the same file already
warns about. A positive control was added: `reachable()` must still return `true` for a key the code
throws and `false` for one nothing names, and both halves — literal and dynamic prefix — are
exercised. Sabotaged in three steps: a key in both catalogues is named; **a key named only by a doc
comment is still named** (green before this change); a key named by a real literal passes.

### 12.7 W8.7 / #886 — §6.7 chose the reader, and the registry said seven more were missing

**A, as recommended.** The endpoint stored a spec form's translated name and description and answered
200; the public sheet carried the form's name **in no language at all**, so there was not even a base
value for the translation to fail to override. `hydrateSpecStructure` now loads `specForm` beside
`specGroup` and `specKey` — a third batched load, no extra query per cell — and `SpecSheet` carries
`name` and `description`, required-and-nullable.

Three things the repair needed that the issue did not mention:

- **The cached skeleton had to move to `spec:v3:`.** It now carries the form's row id, which is what
  its translations are keyed on. A `v2` blob has no `formId` and would have resolved every form's
  name to the base until the TTL expired — invisible, and self-healing an hour later, which is the
  worst kind of bug to be told about. The prefix has been moved once before for the same reason
  (v1 → v2 at M28 T28.7), so the precedent chose itself.
- **AC3's second half needed a Persian sister of the ENTRY**, not only of the form. The sheet is
  reached through the entry and the entry resolves per locale, so the criterion's own URL 404s
  without one. A test written to the criterion's text would have asserted a 404 and called it
  coverage — which is what the scenario doc had already worked out and recorded as "AC3 asks for
  something that has no surface".
- **The admin write still echoes the base name.** It answers with the form, not with the translation
  it just stored, and that was never the defect. Asserting otherwise would have been a second repair
  nobody asked for.

#### 🔴 A guard that reads as careful and discards exactly what the repair serves

The first version resolved the description like this:

```ts
description:
  structure.description === null
    ? null
    : resolveField(structure.description, ft, "description", locale, defaultLocale),
```

It looks like the considerate thing to do — a form with no description has nothing to translate. It
is wrong, and the endpoint says so: it accepts a `fa` description for a form whose base description
is null, and the test in this very task stores one. The guard threw away the translation the task
exists to serve, and the test caught it (`expected null to be 'توضیح'`).

> **A null base is a fallback, not a precondition.** A translation exists independently of whether
> the base column was ever filled in, so resolve first and let the base — null and all — be the last
> resort. Any short-circuit on the base value asserts that the base and the translation are written
> together, which nothing in the write path requires.

#### The sweep: the registry's own header states an obligation nothing checked

`TRANSLATABLE` says it in the file that defines it —

> Adding a field to localize is one entry in {@link TRANSLATABLE} **(+ wiring its read path)**

— and appearing there gets a type a writer, the admin translate UX, a coverage report and a
validator, every half except the one the operator is doing it for.
`test/endpoint/_meta/translatable-has-a-reader.test.ts` derives both sides and found **seven** more:
`shippingZone`, `taxClass`, `taxZone`, `orderState`, `customerGroup`, `priceList`, `campaign`. Filed
as **#1101** with a per-type reason, declared in the rule so it stays green, and each declaration is
removed as it is answered.

Two resolutions were needed before the number could be trusted, both found by measuring rather than
assuming — the wave's recurring method:

| naive count | what it missed                                                                            | honest count |
| ----------- | ----------------------------------------------------------------------------------------- | ------------ |
| 9           | a seam called with a CONSTANT (`loadEntityTranslations(ENTITY, [id])`) — `uploadPolicy`   | 8            |
| 8           | a translation QUERIED rather than rendered — `division`'s name is searched across locales | 7            |

Neither is exotic and both would have been a false accusation in an issue. `shippingZone` is the row
that makes the class concrete: its sibling `shippingMethod` **is** localized on the checkout path, so
a customer already sees a translated method name beside an untranslated zone name.

### 12.8 W8.8 / #993 — the coupling was not undocumented, it was backwards

The task offered two answers: drop the coupling, or declare it. **Dropped**, and the reason is not
convenience — it is that the coupling inverted the rule it was enforcing.

`force` exists for one thing, and `resolveTargets` says so: _"naming a locale that already has a
sister is only honoured with `force` — otherwise a job would silently overwrite a person's work"_.
Now read what `staleOnly` operates on, defined two files away in `entry-coverage.service.ts`:

> `staleFields` — the field paths worth re-translating: **machine-written AND stale**
> `machineFields` — which fields a machine wrote and **no person has touched**

and its human-authored counterpart, `reviewNeeded`, carrying its own rule: _"only for a sister a
person wrote … **nothing may act on it automatically**"_.

So the codebase already draws the person's-work line, in a strictly more precise place than `force`
does. `staleOnly` is the one operation on this endpoint that **provably cannot** overwrite a person's
work — and it was the only one that could not run without the flag that guards against exactly that.
Declaring the coupling would have documented a rule that is wrong.

The mechanics made it worse than an inconvenience: `resolveTargets` skipped every locale with a
sister, a locale can only be stale if it HAS one, so the target list came back empty and the refusal
was `no_targets` — _"every enabled language already has a version"_. The situation the caller was
reporting, read back to them as the reason they could not act on it.

#### Three situations, two sentences, and the one that fitted neither

| Situation                                       | Was                                    | Now                                      |
| ----------------------------------------------- | -------------------------------------- | ---------------------------------------- |
| No sister in any target locale                  | "every language already has a version" | `translation_job.nothing_translated_yet` |
| Sisters exist, nothing machine-written is stale | `translation_job.nothing_stale`        | unchanged                                |
| Something is stale                              | "every language already has a version" | 202, targeting only the stale locales    |

A third repair fell out of separating them: the union of stale paths used to be applied to **every**
resolved locale, so one sister's stale field was re-translated in a sister that had nothing wrong
with it. Targeting the locales that actually have something stale is what the flag always meant.

#### 🔴 A flag tested only beside its companion cannot reveal that it needs one

T45.2e AC3 was green. Every exercise of `staleOnly` in the tree — three call sites, including
`test/integration/entry-coverage.test.ts` — passed `force: true` alongside it, so the flag was never
once measured on its own, and the suite agreed with the documentation that it worked.

> **A parameter's test must include the request an operator would actually send**, which is the one
> with nothing else in it. Coverage of a flag IN COMBINATION is not coverage of the flag: it cannot
> distinguish "this works" from "this works when something else is also true", and those differ by
> exactly the defect this was.

The scenario document had already worked this out and recorded it as behaviour, with a skipped test
carrying the expected answer. That skip is now flipped rather than weakened — the second time this
wave (W8.4 flipped two) — and `stale-skips.mjs` is the reason a skip like it does not just sit there.

### 12.9 W8.9 / #948 — the dedup was right, and AC1 asks for the failure it warns about

**The repair is not where the issue puts it.** `assemble.ts` de-duplicates by path, and that rule is
correct: two contributors legitimately reaching one page must be listed once. Keying it by locale
would let the sitemap list one `<loc>` twice — a duplicate the protocol forbids — so the fix belongs
where the sister group is known, in the entries contributor, and `assemble.ts` is untouched.

#### Why the paths collide, and why that is the common case

A canonical path is `/{slug}` and carries **no locale**: the public read is `/{typeKey}/{slug}` with
the language negotiated per request. And `createTranslation` sets a new sister's slug to
`input.slug ?? source.slug` — the machine-translation worker passes no slug, so **every
machine-translated sister inherits its source's**. Two sisters at one path is not an edge case; it is
the default for the feature the rest of this wave has been repairing.

#### 🔴 AC1 asks for the failure mode AC2 cites

> _"Given two published entries with the same slug in two locales … **both** appear, each in its own
> locale shard"_ and _"each emits an hreflang set naming both sisters and itself"_.

Both sisters at one path are **one URL**. Listing it twice is a duplicate `<loc>`; annotating it as
`hreflang="en"` and `hreflang="fa"` claims one URL is two language versions, which is the
self-pointing set the issue is complaining about — emitting it deliberately instead of by accident is
not a repair. The standard's answer for a URL that serves several languages by negotiation is
**`x-default` alone**, and that is what an ambiguous group now gets: one entry for the shared path,
`x-default`, no per-language tags, and a logged warning naming the path and the group so an operator
whose Persian page is "missing" has something to read. AC1 is satisfied for every group where it is
meaningful — sisters with distinct slugs, which is what the reciprocity assertions are built on.

#### Self was excluded by construction, on both surfaces

`if (sister.locale !== row.locale)` in the sitemap contributor, and `id: { not: entry.id }` in the
canonical service. Google's rule is that every page in a set lists **all** versions including itself
and that the set is reciprocal; a set whose members name only the others is "no return tags", the
documented failure a crawler discards. So **every multi-locale entry in this instance emitted a set
the protocol rejects** — independent of any collision, and the half of #948 that has nothing to do
with shared slugs. The two sets are now identical from either side rather than mirror images, which
is the property the test asserts.

#### 🔴 A sabotage that passes is a badly chosen sabotage — until you check which

Three clauses, three sabotages, and two of them stayed green:

| sabotage                                            | result | what it actually meant                                                       |
| --------------------------------------------------- | ------ | ---------------------------------------------------------------------------- |
| restore `if (sister.locale !== locale)` in the loop | green  | the loop was no longer the thing adding self — a redundant line below it was |
| `preferred = sisters[last]`                         | green  | the fixture's row order happened to make it the same answer                  |
| `ambiguous = false`                                 | red    | a genuine sabotage of a live clause                                          |

The first is the interesting one. Re-sabotaged against the line that _actually_ added self, it was
still green — because the contributor's sister list already contains the page itself, so
`alternates[locale] = path` was **dead code**. The clause was untestable through the integration
surface, which is exactly how it could have been deleted later by someone tidying up.

Testing the rule directly, as an exported function with a caller-supplied member list, made it live —
and immediately found a bug nothing else could have: **`x-default` was chosen before self was added
to the set**, so a page that WAS the default locale handed `x-default` to a sister. The function now
builds one member map with self in it and derives everything from that.

> **A sabotage that leaves the suite green has two readings and they need opposite responses.** The
> test may be blind — or the line may be dead. Deciding which takes re-sabotaging the line that
> actually produces the effect, and the answer changes what you fix. Reaching for "the test is
> weak" first would have added an assertion for a clause that does nothing.

#### The second surface

#948's title says "both surfaces", and `GET /seo/canonical` had the same defect for the same reason:
a sister's address is very often the canonical's own, and a storefront building `hreflang` from that
list emitted a tag pointing at the page it was on. It now reports `localeAmbiguous` and empties
`alternates` in that case — **the whole set, not only the colliding member**, because a set missing
one locale is a reciprocity failure from that locale's side. `xDefault` is additive and never absent,
so a storefront has one rule rather than a branch.

### 12.10 W8.10 / #950 — the assertion that was true of the broken value

Two conventions, three sites: the routes served `/seo/sitemap.xml`, the index's `<loc>` entries
agreed, and `robots.txt` advertised `/sitemap.xml`. So the one document a crawler is pointed at
answered **404**, and it never reached a shard — while every part of the sitemap was correct.

The paths now live in `src/services/seo/sitemap/paths.ts` and are imported by the routes, the
registration prefix, the index renderer and robots. `shardPath` is a re-export, so the two halves
cannot drift.

#### 🔴 Three tests covered this and none of them could see it

| test                  | what it asserted                                        | why it passed                               |
| --------------------- | ------------------------------------------------------- | ------------------------------------------- |
| the robots endpoint   | `sitemapUrl` matches `/^https?:\/\/.+\.xml$/`           | true of the broken value and the right one  |
| `seo-sitemap.test.ts` | `sitemapUrl` **is** `http://localhost:3000/sitemap.xml` | it pinned the defect, written from the code |
| the shard routes      | each path serves a document                             | the routes were never the wrong half        |

The second is the one to sit with. It is a precise assertion, of exactly the right field, and it made
the repair show up as a **test failure** — a test written from the implementation rather than from
what the consumer needs will hold a defect in place and charge you for removing it.

> **A path is a contract between a producer and a consumer that never share a file.** The types do
> not meet, so nothing typechecks it; each side asserts its own string, so both pass. There is no
> assertion about the string that can tell right from wrong — only **following** it can. AC2 is
> written that way: read `robots.txt`, fetch what it advertises, then fetch every `<loc>` in what
> that returns, and require 200 from each.

Sabotaged by restoring the old value: the follow-the-advertisement test reports
`robots advertises http://localhost:3000/sitemap.xml: expected 404 to be 200`, which is the incident
verbatim. The `_meta` rule names the file that reintroduced the second spelling.

One occurrence is declared as not-a-route with its reason: `short-link-key.ts` lists `sitemap.xml`
among the words an operator may not claim as a short link. A judgement in a regex is a judgement
nobody can read, so it is a row rather than a pattern.

### 12.11 W8.11 / #861 — §6.9 budgeted for a column the state machine had already written

**C, as recommended**, and it cost nothing it was expected to. §6.9 said C "needs one extra column or
one audit read to distinguish the two" — a typo fix from a page taken down for a month and put back.
It needs neither: **`unpublishEntry` sets `publishedAt` to `null`**, so "has no date" already means
"is not currently published", and the whole rule is

```ts
...(row?.publishedAt ? {} : { publishedAt: new Date() }),
```

> Before paying for a new column to record a distinction, check whether an existing transition
> already destroys or creates the value that encodes it. A state machine that nulls a field on the
> way out has recorded "this was not published" as precisely as a boolean would, and for free.

#### The three surfaces, and which one the repair could have broken

| column        | question                      | who reads it                                     |
| ------------- | ----------------------------- | ------------------------------------------------ |
| `publishedAt` | when was this first published | the public body, the page, the sitemap's display |
| `updatedAt`   | when did this last change     | the sitemap's `<lastmod>`, the admin list        |

AC4 is the assertion that the repair did not take the second question with it: a crawler must still
be told the page changed when an editor fixes a typo. It never could have — `lastModified` reads
`row.updatedAt ?? row.publishedAt` — but "it never could have" is exactly the kind of claim that is
true until somebody simplifies the `??`.

The scheduled path needed its own case for the same reason. `findDuePublish` asks for
`status: { not: "PUBLISHED" }`, so the sweep cannot fire on a live entry at all — but the test
asserts the rule **and** then calls `publishEntry` directly, bypassing that guard, so what is pinned
is the rule rather than the query that happens to stop short of it.

The skipped test carrying the expected answer is flipped rather than weakened — the third this wave.

### 12.12 W8.12 / #1007 · #1008 — AC4's measurement, and a guard asked about the wrong thing

#### #1007 — the conjunct made the re-check cover nothing the create had not

```ts
if (visibility === "private" && row.isManual) { … }
```

The comment above it names the case: _"a link pointed at a DRAFT after being created against a
published entry would otherwise keep its short key"_. A link created against a published entry has a
**generated** key, so `row.isManual` is false and the guard never fires on it. What the conjunct does
cover — a hand-picked key — is refused by `resolveKey` at CREATE time already. The re-check protected
the case that could not arise and missed the one it was written for.

The repair asks about the **key**, not about who chose it: does it carry enough entropy for a target
that is not public? That is strictly better than removing the conjunct, because it also lets the safe
case through — a link minted while the entry was a draft already has the 26-character key and may be
repointed freely, and a rule on `isManual` would have refused it.

**Refused, not re-minted** (AC1 allows either). The code may be printed on a box; replacing it
silently destroys a URL that is in the world, to satisfy a rule about a target that is not public
yet. Making a new link is the operator's call and one they can make.

> A guard whose condition is about **provenance** when the risk is about a **property** will be
> right for the wrong reason until the day the two come apart. `isManual` was a proxy for "short",
> and it stopped being one the moment a key could be short without being typed.

#### #1008 — AC4 measured rather than assumed

`contains` is `LIKE` on PostgreSQL. AC4 asks whether `mode: "insensitive"` turns the query into a
sequential scan and whether a migration is owed. Measured on the test database:

| query                        | plan                                                     |
| ---------------------------- | -------------------------------------------------------- |
| `key LIKE '%abc%'` (today)   | `Seq Scan on short_links (cost=0.00..11.25)`             |
| `key ILIKE '%abc%'` (after)  | `Seq Scan on short_links (cost=0.00..11.25)`             |
| `key = 'abc'` (for contrast) | `Index Scan using short_links_key_key (cost=0.14..8.16)` |

**Identical plan, identical cost.** A leading wildcard cannot use a btree, so the search was already
a sequential scan and case-insensitivity buys nothing and costs nothing. **No migration is owed** —
`citext` or a functional index would both be answers to a question the measurement says nobody is
asking. When the table is large enough to need one, the right index is a **trigram GIN** (`pg_trgm`),
which serves `LIKE` and `ILIKE` alike; a `citext` column or a `lower(key)` index would serve only the
case half and leave the substring scan exactly where it is.

The dev database has no `short_links` table at all — the model postdates it — so the measurement was
taken against the test database, which the suite migrates. Worth recording: the obvious instrument
was the wrong one.

#### The metacharacters, from the Risks list

Prisma parameterises the **value** of a `contains`, which stops SQL injection and does nothing about
`%` and `_`: they are not SQL syntax, they are pattern syntax _inside the string_, so a parameter
carries them through intact. A search for `%` returned every row. A key can contain neither character,
so escaping them costs nothing and turns a search that silently meant something else into one that
truthfully finds nothing.

#### AC5, answered by the charset rule rather than by the search

A key must match `/^[a-z0-9-]+$/`, so a Persian-digit key cannot be created and case folding cannot
reach it. The test asserts that refusal rather than skipping, so the reason is recorded where
somebody would go looking for it.

#### 🔴 Still open, and filed: the other door to the same state

Refusing the repoint does not stop the same state arising by **unpublishing the target entry** —
nothing in `unpublishEntry` touches a short link, so a 7-character key ends up in front of a draft by
a route this task does not close. The exposure is bounded, and that is why it is filed rather than
fixed here: `short-link-resolver.ts` refuses a target that is not `PUBLISHED` and returns the same
`null` as a key that never existed, so what a guesser gains is knowing the instant it publishes —
which matters for an embargo and not much else. Filed as **#1102** with the four options and the
reason none is obviously right.

### 12.13 W8.13 / #931 — three switches, and the endpoint read the one that was already honoured

`notify()` returns on a disabled event and skips a disabled route. `testEventForAdmin` read neither,
and reported `{ok: true}` — so an operator pressing Test immediately after switching an event off,
which is the most likely moment for that button to be used, received the message and concluded the
event was live. A test that does not go through the thing it is testing is worse than no test,
because it is believed.

The task's risk note asked for the switches to be **enumerated** rather than for the third to be
assumed covered. Enumerated:

| switch                 | `notify()` | `/test` was | `/test` now                     |
| ---------------------- | ---------- | ----------- | ------------------------------- |
| `event.isEnabled`      | returns    | **ignored** | `blockedBy: "event_disabled"`   |
| route step `isEnabled` | skips      | **ignored** | `blockedBy: "route_disabled"`   |
| `channel.isActive`     | skips      | honoured    | `blockedBy: "channel_inactive"` |

The third was the only one it read, which is the shape worth naming: **the guard that exists is not
evidence the others do**, and a reviewer seeing `channel.isActive` a few lines down reasonably reads
it as "the switches are checked here".

#### Reported, not refused

A 4xx would make the endpoint useless at the moment it is most used: testing a channel before
enabling it is a legitimate thing to want. The send is withheld and the answer names the switch, so
the operator's next action is one click away rather than a search.

#### `blockedBy` carries the distinction `ok` cannot (AC5)

- `ok:false, blockedBy:"route_disabled"` — we refused to try. Go and switch it on.
- `ok:false, blockedBy:null` — we tried and the provider said no. Go and look at the provider.

`null` means the provider was reached, whatever `ok` then says. Both rows are asserted, because a
repair that reported everything as blocked would satisfy every other scenario on this endpoint.

#### 🔴 AC4, and why it is the acceptance criterion with teeth

The two failures this endpoint can have are a body that says "sent" while the provider was never
called, and one that says "blocked" while it was. **Neither is visible from the body.** So every
scenario counts `providerMock.send` and reads the body second, and the enabled case is pinned at
**exactly one** call — otherwise "disable test-send" would have satisfied every other assertion here
and destroyed the feature.

The existing S3/S4 already counted provider calls. They were asserting the defect, with
`expect(providerMock.send).toHaveBeenCalledOnce()` beside a comment explaining why that was wrong —
which is the honest way to leave a defect in a suite, and it made this repair a matter of inverting
two assertions rather than discovering the behaviour again.

#### Left alone deliberately

S5 asserts that a provider failure echoes the raw message — a third copy of **#917**, which is
W8.16's, three tasks from here. It is owned, so it stays as it is rather than being half-fixed in a
function this task happens to be editing.

### 12.14 W8.14 / #919 — a guard on a flag one of the guarded endpoints can clear

`deleteChannelForAdmin` refused to delete a channel flagged `isDefault`. `PATCH` clears that flag
with no check at all, so the sequence was: demote, delete, done.

> **A guard on a property one of the guarded endpoints can change is not a guard, it is a speed
> bump.** Before writing one, ask which endpoints can move the value it reads — and if the answer
> includes the endpoint being guarded, or its sibling, the guard is decorative.

The property that matters is **reachability**: deleting the last channel an enabled event still
routes to drops those notifications, `isDefault` or not. §6.10 chose refusal over fallback, because a
fallback needs a default guaranteed to exist and that guarantee is precisely what this issue shows is
missing.

#### One implementation, not two

`eventsLosingTheirRoute` computes the answer from the same grouping and the same channel resolution
the send uses. `candidateChannels` was split so the structural half — `reachableChannels` — can be
asked twice, once as things are and once as they would be. A second predicate in the admin service
would have agreed with the send until the day it did not, which is the shape half this lane contract
is made of.

It must NOT apply `channelsAccepting`: that filters on a destination, and a destination is a property
of a message that does not exist yet. "Would any channel remain" is structural, and asking it with an
invented destination answers a different question.

#### 🔴 Delete and deactivate leave different states behind

The first version simulated both by excluding the channel, and S4d caught it: deleting a channel a
route explicitly binds was refused even though a spare of the same kind existed.

The route's FK is `onDelete: SetNull`. So a **delete** UNBINDS the step — it stops naming a channel
and starts falling back to every active channel of its kind — while a **deactivate** leaves the
binding in place and the step simply yields nothing. Conflating them refuses a delete that is
perfectly safe.

> When a guard simulates an operation, the simulation owes the operation's SIDE EFFECTS, not just the
> absence of the row. A cascade, a `SetNull`, a trigger — each changes what the world looks like
> afterwards, and a guard that models only the deletion is answering about a state the database will
> never be in.

#### AC5 was the difference between a repair and a patch

`candidateChannels` skips an inactive channel exactly as it skips a deleted one. An operator who
cannot delete a channel can switch it off — same silent drop, different door — so the guard sits on
both. This is the third time this wave that a fix had to be asked "and what about the other door":
W8.12 found one it could not close and filed it (#1102), and this one could.

#### A key the previous task's rule caught

Replacing the refusal orphaned `notification.set_another_channel_as_the_default` — named by nothing,
in both catalogues. W8.6's reachability rule is fail-closed with an empty list now, so it would have
failed the build on the next run. Deleted here, in the commit that orphaned it, which is what that
rule exists to make happen.

### 12.15 W8.15 / #934 — three layers, and the fourth thing the repair nearly broke

The schema declared `patternRef`/`patternArgs` under `additionalProperties: false` — valid input by
design. The controller destructured `{ audience, subject, body }` and dropped them. The service
validated them three ways and then wrote `patternRef: input.patternRef ?? null` on every save. So:

1. a pattern set through the API was accepted with a 200 and stored nowhere;
2. a pattern already stored was erased by the next edit, including a subject-only one.

AC4 asks for the three layers to be asserted **together**, and the reason is visible in the repair:
fixing the controller alone makes the fields arrive and still lets the next edit erase them; fixing
the write alone leaves the fields unreachable. Either repair passes a test written against its own
layer. S4 proves schema→service by its STATUS — `email` supports no patterns, so a 200 could only
mean the service never saw the fields — and S5 proves write→read by storing, editing something else,
and reading it back.

#### 🔴 The repair refused the exact edit it exists to allow

The first version resolved the pattern and then validated the RESOLVED values, on the reasoning that
an edit leaving a pattern in place should not skip the checks that pattern had to pass. It reads as
more thorough. It refuses a subject-only PUT on a row carrying a pattern: the resolution puts one
back, the block opens, and the operator is told their channel kind does not support patterns — about
a value they never sent.

> **A carry-forward is not a submission.** A stored value passed its checks when it was set; judging
> it again on an edit that never mentioned it turns "unchanged" into a refusal. Validate what the
> request SAYS, and resolve the rest for the write only.

So the guards open on `input.patternRef !== undefined || input.patternArgs !== undefined`, and then
judge both resolved values together — because supplying `patternArgs` alone is a real request that
has to be checked against the reference already stored.

#### AC5, read against §1 rather than invented

"An unknown `patternRef` is refused naming the field" has no literal reading here: a `patternRef` is
a provider-side id this system cannot enumerate. What it can name is the field, and §1 of the
contract standards says how — a request-body field the caller can correct is a **422 with
`details.fields.<field>`**, not a 400. All three pattern refusals moved, which is the same
reconciliation W7.14 applied elsewhere and the route already declared the status.

#### One AC could not be reached, and that is recorded rather than skipped

The `patternArgs`-undeclared guard needs a kind that supports patterns, which is `sms` — and **no
declared event declares an SMS channel**, so `requireEvent(key, "sms")` refuses before the guard is
reached. The scenario was written, found unreachable, and removed rather than left as a skip with a
misleading name. The guard is exercised through the first refusal, which is reachable, and the
reason the second is not is here.

### §12.16 — W8.16 · what a provider failure may say, and when a reply was actually delivered (#917 · #915)

**Both halves turned on the same thing: a field whose name promised more than the code could keep.**

🔒 **The security half.** `safeError` was `err.message.slice(0, 200)`, and truncation is not
redaction — the first 200 characters of an SMTP rejection are exactly the part that names the
account, the host and the credential. The endpoint that exists so a stored secret cannot be read back
was handing one out. The tree already held the counter-example: `TwilioError` refuses to carry the
vendor message, with a comment saying why — "an error string can carry a key back". Two providers on
one surface, opposite postures, one of them safe.

The answer is a closed set (`auth` · `connection` · `timeout` · `refused` · `unknown`) plus a
correlation id; the raw error goes to `logger.warn` under that id. `classifyProviderFailure` reads
`name`, `message`, `code`, `errno`, `responseCode`, `status` and `statusCode`, because Node's network
errors carry the useful part in `code` and nothing in the text.

**Deliberately NOT `ChannelFailureClass`.** That set — `retry_here` / `retry_elsewhere` / `terminal`
— answers _what should the system do next_. This one answers _what went wrong, for a person_. They
are different axes: an auth failure and a refused recipient are both `terminal` and want completely
different sentences; a timeout and a connection refusal are both `retry_elsewhere` and an operator
fixes them in different places. Reusing the existing enum was the cheaper move and would have
produced a diagnosis that cannot tell "your password is wrong" from "that address does not exist".

**All three copies.** W8.13's S5 had already recorded that `testEventForAdmin` wrote `safeError`'s
body out inline rather than sharing it. `providerFailure` is exported for that reason, and the
sabotage confirms it: restoring the echo reddens the scenario in **both** suites at once.

**The edge resolves the key.** `error` is now a message key, and the repo's own rule is that labels
resolve at the edge while services deal in keys. `localisedTestResult` is that edge — in its own file
rather than in one of the two controllers, because #917 exists precisely because this logic was
copied into two services and repaired in one. The five `blockedBy` sentences became keys in the same
commit: one surface, one field, one convention. Nothing asserted them, so nothing broke.

**The rename half**, §6.11 option **B**. `notify()` returns `Promise<void>` and swallows by design,
so the stamp ran on every path and nothing corrected it. That was never the bug — the bug was the
name. `emailedAt` → `queuedAt`, and the delivery is read from `NotificationDelivery`, which owns it.

**🔴 The enumeration came first (AC5), and the compiler walked it.** Six readers, then two suites and
two documents. After the schema rename the build named `form-submission-admin.service.ts:87` twice
and the missing export once — the enumeration and the type checker agreed, which is the cheapest
possible confirmation that the list was complete.

**The join is measured, not assumed.** The obvious candidate was the dedupe key: `replyToSubmission`
already passes `form-reply-${reply.id}`. But `notify()` composes it as
`eventKey:audience:kind:recipient:locale:root`, so the caller's handle is the **last** of six parts,
and finding a record's rows means a leading-wildcard `LIKE`. Measured on a 200 000-row copy of
`notification_deliveries`: a 16 ms parallel sequential scan, and the trailing-wildcard form is no
better, because under this database's `en_US.utf8` collation the default btree opclass cannot serve
`LIKE 'prefix%'` either. On an endpoint that renders one submission, growing with every notification
the instance has ever sent.

So the join is `originType`/`originId` — columns that already exist and already mean "the record this
address was read from". Until now only an anonymous recipient set them, because a guest checkout was
the only caller that needed to say so; the meaning is unchanged, the caller set is wider. One new
index, and an exact lookup batched across a whole thread.

**Three fields, not one.** `deliveredAt` alone cannot tell "still on its way" from "it will never
arrive", and those are the two answers an operator acts on differently — the same distinction W8.13
drew with `blockedBy`. Hence `deliveryState`, with `SKIPPED` collapsing into `failed`: to the person
looking at a customer who never heard back, "we decided not to send it" and "we sent it and it
bounced" are one actionable fact, and `deliveryError` carries which.

**🔴 A sabotage that stayed green, and the hole under it.** Deleting the origin stamp from the
**skip** site cost nothing — no scenario exercised that path. Re-aimed at the send site it reddened
three scenarios, so the guard was sound and the _line_ was untested. That is the second reading of a
green sabotage, and it was the right one: a skip is the commonest answer to "the customer never heard
back", and without the origin on that row the reader reports `deliveryState: null` — "we have no
idea" — for the outcome the log knows most about.

**🔴 And the scenario written to close it was vacuous.** The first version disabled the route and
asserted _conditionally_ on a `SKIPPED` row appearing. Probed, it produced **zero** rows: a disabled
route makes `notify()` return before writing anything. It passed over an empty set and would have
done so for ever — the same shape as the enumeration-over-an-empty-set entry added days earlier. It
now switches `enquiries` off for the recipient (`mandatory: false`, so the refusal is real) and
asserts unconditionally; re-aiming the sabotage at the skip site now reddens it.

**Where the delivery scenarios live.** In `notify-real-queue-form-reply.test.ts`, not the endpoint
suite — that suite doubles `notify()`, so no delivery row is ever written and the reading is `null`
on every path. A guard that only ever sees `null` cannot tell a correct reader from one that returns
nothing.

### §12.17 — W8.17 · the provider registry's purposes, and an exemption that describes its neighbour (#1002 · #920)

**🔴 The task's premise was half stale, and reading the code first is what caught it.**

The breakdown says a generation-only adapter "cannot be configured at all", which is true, and
implies the port needs a purpose dimension it does not have. It has one. There are **three**
registries — `registry.ts`, `generation-registry.ts`, `vision-registry.ts` — each with its own
adapter type, and `generation-registry.ts` states the design in as many words:

> its own map rather than a shared one keyed by purpose: a provider that can translate is not
> thereby a provider that can generate, and one registry would let a configuration name a translator
> for the assist purpose and fail at the first invocation instead of at the configuration.

That is exactly right, and I had already built the thing it rejects — a `purposes: UsagePurpose[]`
declared on one shared adapter type, with `translate` made optional — before finding the barrel that
exports the other two registries. It was reverted. The repo had answered the question better than
the answer I was writing, and the only reason to keep mine would have been that it was already
typed.

**What was actually wrong** is that `provider-config.service.ts` asked the translation registry at
**all four** of its lookups, whatever the row's purpose: the configuration guard, the route
resolution, the DTO's `requiredCredentialFields`, and the credential-completeness check. So the
configuration surface got the precise failure the three-way split exists to prevent, with the sign
flipped — instead of accepting a translator for `assist` and failing at the vendor, it **refused** a
real generation adapter as unknown.

`providers/by-purpose.ts` is now the one place that says which registry a purpose asks, and
deliberately does not fall through between them: an adapter registered for `translation` is not an
answer to a question about `vision`.

**Why nobody saw it.** Both shipped keys — `echo` and `http_json` — are registered in all three
registries, so every real configuration satisfied the wrong guard by coincidence. The defect is
reachable only with a purpose-specific adapter, which is how the issue says it was found, and it is
why the new scenarios register a fake `assist`-only vendor: a test using the shipped keys would have
passed against the defect.

**Two refusals, not one.** "We have never heard of this key" and "we know this key, for translation,
and you asked for vision" send an operator to different places, and the second names both what was
asked and what the key can actually do (AC3). The update path judges the **effective** pair and only
when the request mentions one half of it — W8.15's lesson in both directions: judging only what was
sent lets a purpose change land on an adapter that cannot serve it, and judging the pair on every
update refuses an unrelated edit over a value the caller never sent.

**A second resolver was written, found to have no caller, and deleted.** `ResolvedProvider.adapter`
is now typed as only what all three purposes share, and the translate job re-looks-up in the
translation registry — which is the shape `assist.service.ts` was already using for generation. A
narrowed `resolveTranslationProviders()` would have been a second way to do it with one caller.

#### AC5's rule, and the two that were measured and discarded

The generalisation behind #845, #850 and #920 is an exemption whose reason describes something
**other** than the thing it exempts. Prose cannot be checked, and wave 7 is explicit that a phrase
match cannot tell a claim from an explanation — so three candidate rules were measured against the
128-entry table before one was kept:

| candidate                                             | measured                                                                       | verdict        |
| ----------------------------------------------------- | ------------------------------------------------------------------------------ | -------------- |
| the reason mentions every significant word of its key | **77 of 120** EXEMPT entries fail                                              | a wall         |
| the reason must not name a DIFFERENT schema           | all **10** that name one are `on the X precedent` citations; #920's names none | catches nobody |
| a code-owned claim, keyed on a list a POST mints into | **9** claims, **1** violation — `channelListResponseSchema`                    | kept           |

The kept rule checks a claim the **code** contradicts rather than a sentence that reads oddly. Two
refinements came out of measuring it: it must be scoped to the route's own path (a file-level check
called `membership-plans.routes.ts` an offender for a POST that mints a _plan_), and the mint must
be a POST returning the list's own `items:` schema (`POST /admin/exports` sits beside the exporter
catalogue and requests an export **job**, which is a legitimate "run this" POST, not a "create one
of these").

**🔴 And the rule fired on the corrected entry.** The rewritten `channelListResponseSchema` reason
explained its own history _in the old claim's words_, and the matcher cannot tell a claim from a
quotation of a discarded claim — wave 7's lesson landing on the very entry that prompted the rule.
The entry was reworded rather than the matcher taught about quotation marks, because a matcher that
punctuation can silence is not a guard.

### §12.18 — W8.18 · a duplicate mints every url key from one list (#996)

**Two names for one fact, minted from two views, and only one of them could see the call's own
writes.**

The root loaded `listUrlEncodesForType(...)` once before the transaction opened and appended to the
array as it minted, so the roots agreed among themselves. Each child rebuilt that list from scratch
**through the module-level `prisma` client rather than `tx`** — so inside the transaction a child
could see neither the root's rows nor its siblings'. `count: 3` on an entry with a subtree therefore
minted the same url key three times and lost at the unique index, every time.

**The asymmetry is what hid it.** The slug on the adjacent line read through `tx` and was correct. A
node came out with a right slug and a wrong url key, so the failure read as a url-key bug rather
than as a visibility one, and the url-key generator is not where the defect was.

`takenNamesIn(tx)` is now one reader for both spellings, memoised per (content type, locale): "the
set of names taken" is one fact, a caller cannot ask half of it, and it cannot be asked through the
wrong client. Two queries per **namespace** the call touches, never two per node — a 50-node subtree
in one namespace costs one read (AC6).

**AC5 — the index decides.** Within one call nothing can collide any more, but two duplicates of one
source running at once each read their own snapshot and mint the same next name. That is a genuine
race and it answers **409**, not a retry loop that would paper over it and not a 500 that tells the
caller nothing. Measured over three runs the scenario gives `409,409,409,201` every time.

**🔴 Three sabotages, and the third one silently missed.** Restoring the child's own view reddens
four scenarios; removing the `isUniqueViolation` catch reddens AC5. Emptying the root's initial read
appeared to redden nothing — and the edit had simply not applied: wrapping the transaction in a
`try` had reindented the target by two spaces, so a `replace` keyed on the old indentation matched
nothing and reported success. Re-aimed, it reddens five.

That is the third reading of a green sabotage, arriving three tasks after it was written into the
lane contract, and this time through a different door: not the wrong site, but **no site at all**. A
string replace that matches nothing is indistinguishable from a sabotage the guards do not catch,
and the only defence is to confirm the edit landed before believing the green.

**AC5's scenario was probed before being trusted.** Four concurrent duplicates could all have won,
which would satisfy every assertion in it while testing nothing — the vacuous-scenario failure this
lane has now hit twice. The measured split is asserted, so a future change that serialises the
requests fails here rather than passing quietly.

### §12.19 — W8.19 · a soft-deleted entry releases its slug (#858)

**The name was owned by a ghost.** Both constraints covered live and dead rows, so a deleted piece
kept `about-us` for ever: absent from every admin surface, un-renameable, un-restorable, and the next
editor to want the address got a 409 pointing at it. §6.12 took **A**, a partial unique index on each
of the two spellings. B renames on delete and destroys the original at the exact moment it matters —
somebody deleting a draft by mistake — to solve an index problem.

**AC3, answered in the negative, deliberately.** The wave-7 pattern makes a migration REFUSE over
data it cannot resolve, and it belongs wherever a constraint tightens. This one strictly **widens**:
every row satisfying `UNIQUE(a,b,c)` satisfies `UNIQUE(a,b,c) WHERE deleted_at IS NULL`. A refusal
branch here could never execute, and an unreachable branch that reads as a guard is worse than none —
the same call W8.15 made when it deleted an unreachable scenario instead of skipping it. The reason
is in the migration, so nobody re-derives it.

**AC4 — two columns, one question.** The url key is the public address and the slug is the admin one.
Freeing one and leaving the other would move the ghost rather than remove it, and the half left
behind would be the half a reader sees.

**AC2 and AC5 have false preconditions, and that is the finding.** Both are written as _if restore is
taken_ / _if §6.12 adds one_. Measured: nothing in `src/` clears `deletedAt` on an entry, and the
admin list offers no `includeDeleted`. §6.12 says in as many words that the restore **surface** is a
separate product call. So the surface is filed as #1103 rather than built — silently widening a
task's scope is how a wave stops being reviewable — and what ships here is A plus the obligation A
creates, enforced rather than only written down.

**The tripwire, and why it is not the empty-set mistake.** `soft-delete-name-release.test.ts` fails
the day any production code clears `deletedAt` on an entry without declaring how it re-mints.
Widening the index moves the collision to the other end: a deleted entry releases `about-us`,
somebody takes it, and un-deleting the first row then puts two live rows on one name. Meeting that as
a P2002 in production, on a row dead for six months, is the outcome this prevents.

Its registry is empty today, which is exactly the shape this lane has twice got wrong — so the
difference is stated in the file and asserted in it. A vacuous scenario claims to measure BEHAVIOUR
and measures nothing; a fail-closed registry claims A SET IS EMPTY, and the emptiness is the
assertion. The separator in practice is the **positive control**: the predicate is run against a
sample that must match and a `where`-filter sample that must not, because a rule whose regex matches
nothing would also pass on an empty tree.

**A helper was written and deleted.** `nextFreeEntryName` had no caller — the restore that would call
it does not exist — so it went the way W8.17's narrowed resolver went one commit earlier. The rule it
encoded is written out in the tripwire's own words instead, where the person who needs it will be
standing.

### §12.20 — W8.20 · a saved search can hold the filters its surface declares (#933)

**An empty allow-list is the worst possible default, because it looks safe.**

`compileFilterTree` checked each predicate's key against a set held in **module-level state**, set by
`withAllowedFilterFields(keys, work)` and restored in a `finally`. The reasoning in its comment was
sound as far as it went — the allowed set is a property of the REQUEST, not of the filter — and the
conclusion did not follow. A property of the request belongs in the request's own argument. In module
state it was invisible at the call site, and two callers missed it: `saveSearch` and
`resolveSavedSearch` both compiled outside the wrapper and got the empty set. Every field predicate
was refused with `Unknown filter field`, at save and at every run, for a field the type declares.

A set that refuses everything reads as conservative. It is also completely broken, and those are
indistinguishable from the outside — which is why the security AC (AC6) was hiding here: while the
list was empty, "cannot name another type's field" was true by accident.

**AC5 asked for a `_meta` rule; the repair made one unnecessary, which is better.** A rule checks
that callers remember. A required argument means there is nothing to remember: `fieldKeys` is now a
member of `FilterAudience` for any content-type surface, and the audience is a discriminated union so
a surface with a content type cannot omit it. The conversion found **four** call sites — two more
than the issue named, one in the catalog repository and one in a performance test — and named every
one at compile time. The reasoning is recorded as a comment where the seam used to be, so the next
author reads why it is not a `_meta` rule rather than adding one.

**🔴 The second half was the dangerous half.** The run controller forwarded `filters.fields` only
when `typeof … === "string"`, because `listPublishedEntries` declared `filter?: string`. A stored
TREE — the documented form — became `undefined`, and the run answered the **unfiltered** list. Fixing
only the compile would have converted a visible 400 into a silent widening. The scenario that guards
it asserts the ROWS, not the status, for exactly that reason. The skipped scenario in the suite had
already written this down; reading it before starting is what stopped a half-repair shipping.

**AC4 decided, and it was already decided.** A field the type has since dropped is **refused by
name**. Dropping the clause is how a saved search widens, and a query that returns more than it was
saved to return is the one failure this surface must not have — `resolveSavedSearch`'s own comment
says so, and the answer for a retired FILTER (S9) and a retired FIELD are now the same answer.

**🔴 A new lookup nearly changed an old contract.** The allow-list has to come from the content type,
so `resolveSavedSearch` now loads it — and a type deleted since the save had to answer something. A
`BadRequestError` was written, and S8 turned red: the repo decided years ago that a stored question
about a subject that no longer exists is a **404**. The new code was told the existing answer rather
than allowed to pick one.

**A test helper was found comparing JSON by key order.** `expectPersisted`'s `matches` was
`JSON.stringify(a) === JSON.stringify(b)`, and Postgres `jsonb` normalises key order on write (by key
length, then bytewise). So every assertion about a stored JSON column compared against whatever order
the author happened to type and passed by luck; a saved search storing `{field, op, value}` came back
as `{op, field, value}` and the round-trip scenario failed for a reason that had nothing to do with
saved searches. Now key-order-insensitive at every depth. No assertion is weaker — key order carries
no meaning in `jsonb`, so nothing can have been asserting it deliberately.

### §12.21 — W8.21 · an empty PATCH changes nothing, including the revision (#985)

**The revision is not a modification counter.** `Organization.glossaryRevision` is what invalidates
the tenant's **entire** translation memory: `TranslationUnit.glossaryRevision` is compared against
it, and a unit approved under an older one is stale and is not served. Advancing it discards every
translation that organisation has paid a human to approve.

`PATCH {}` advanced it. The update's `data` object was built from spread guards, so an empty body
wrote nothing — and `bumpRevision` sat beside it in the same `$transaction`, unconditional. A caller
retrying a partial form, or a panel saving a dialog nobody touched, threw the memory away and got a
200 saying it worked.

**AC2's judgement: a PATCH whose values equal the stored ones is the same event.** What the revision
means is "the compiled glossary changed", and it did not. Both cases now compare the effective next
values against the row and return the stored DTO unchanged when they match — and it stays a **no-op,
not a 400** (AC5), because retrying a partial form is the ordinary thing a client does and refusing
it would make the endpoint harder to use in order to protect a counter.

#### AC4 — the sweep

Every write in `src/` that advances a revision or a cache generation, and whether it has this shape:

| site                                           | what it advances                | same shape?                                                                  |
| ---------------------------------------------- | ------------------------------- | ---------------------------------------------------------------------------- |
| `glossary.service.ts::updateGlossaryTerm`      | `Organization.glossaryRevision` | **yes** — the reported defect, fixed                                         |
| `glossary.service.ts::importGlossaryTerms`     | `Organization.glossaryRevision` | **yes** — found by the sweep, fixed                                          |
| `glossary.service.ts::createGlossaryTerm`      | `Organization.glossaryRevision` | no — a create always changes the compiled glossary                           |
| `glossary.service.ts::deleteGlossaryTerm`      | `Organization.glossaryRevision` | no — a delete always does, and `max(updatedAt)` could never see it           |
| `entry.repository.ts::bumpPreviewTokenVersion` | `Entry.previewTokenVersion`     | no — the bump IS the operation; "revoke every outstanding link" has no no-op |
| `order-desk.service.ts` draft claim            | `Order.version`                 | **no, and deliberately** — see below                                         |

**🔴 `Order.version` is an optimistic-concurrency token, not a cache generation.** The risk note
anticipated exactly this: _"a revision used as an optimistic-concurrency token elsewhere — the sweep
must say so before the behaviour changes."_ It must advance on **every accepted write**, including
one that changes no field, because that is how a second writer learns their read is stale. Applying
this task's rule there would break the guarantee it exists for. Recorded here so the next sweep does
not have to re-derive it.

The import fix needed one extra column in a pre-read: it selected only `term`, and a row COUNT cannot
tell a re-upload from a change. Re-uploading a file is what an operator does after a failed import or
a browser refresh.

**🔴 A fixture chosen for the feature, not for the sabotage.** The comparison is key-order-insensitive
because `jsonb` normalises key order on write (by key length, then bytewise: `{fa, en}` is stored as
`{en, fa}`). The scenario re-sent `{ en, fa }` — the order Postgres had already normalised to — so a
deliberately broken `JSON.stringify` comparison matched and the sabotage stayed green. Measured
against Postgres directly, then re-aimed at `{ fa, en }`, the spelling that does not match storage
and is the only one that tells the two implementations apart.

### §12.22 — W8.22 · a field's position is assigned, and its type may widen (#1088 · #1089)

**#1088 — the count is not the next free position.** `sortOrder: body.sortOrder ?? type.fields.length`
consulted neither the stored positions nor the requested one. `type.fields.length` is the next free
ordinal only while the positions are a gapless `0..n-1`; a **detach leaves a gap**, so after removing
the middle of 0,1,2 the count is 2 — which is taken — and the next attach collided, silently, with
nobody doing anything unusual. An explicit value was written on trust, so two fields could sit on one
ordinal and the builder's order became whatever the database returned.

Both halves are one question, so both get one answer: the requested position if it is free, otherwise
after the last. **Not a refusal** — attaching a field is an act the operator asked for, and a 409 over
an ordinal they cannot see is a wall. Contiguity is still not promised; #843 owns that, and the
existing scenario pinning `[0, 7]` is left exactly as it was.

#### #1089 — the matrix (§6.13 A)

The blanket refusal's own comment set the bar, and it is worth quoting because it is the reason this
row-by-row care is not excessive:

> a table that is wrong in one row corrupts silently in exactly the way this guard exists to prevent
> … A refusal is reversible by a person; a wrong widening is reversible by nobody.

So "lossless" was given three conditions, and a pair satisfying only the first is the corruption:

1. every stored value is representable in the new type, after this table's own migration;
2. the new type's `validate` **accepts** what the migration produces — read back, never assumed;
3. the value still **means** the same thing to a reader and an editor.

| pair                   | migration       | why it loses nothing                                                                                                                                 |
| ---------------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TEXT → TEXTAREA`      | none            | the same type twice — both are `stringType(key, label, trim: true)`; same kind, schema, trimming and length bounds. Only the editor control differs. |
| `SELECT → MULTISELECT` | `"x"` → `["x"]` | one chosen option becomes a list of one, validated against the same `config.options`, which this change does not touch.                              |

**Deliberately absent, with reasons**, because a short table is the design and not an oversight:
`TEXT → RICHTEXT` (a stored `A < B` is text today and broken markup tomorrow — condition 3);
`TEXTAREA → TEXT` (a narrowing dressed as a rename: newlines are one save from gone);
`IMAGE → GALLERY` (structurally the same widening as SELECT → MULTISELECT, but a gallery drives
`syncEntryAttachments`, so the attachment mirror would have to be re-derived — omitted because it
could not be asserted here, which is the only honest reason to omit a pair); `NUMBER → TEXT`
(`String(raw)` never fails, and sorting, filtering and every comparison change meaning underneath).
The breakdown's `INTEGER → DECIMAL` example has no counterpart: this vocabulary has one `NUMBER`.

**AC5 both ways, and the loop is driven from the module.** The allowed-pairs scenario iterates
`LOSSLESS_WIDENINGS` itself, so a row added without a fixture fails rather than passing unexercised.
Each pair stores a real value, converts, **reads the value back**, and then re-saves the entry
through the API so the new type's validator judges what the migration produced — because a widening
whose output the validator refuses has only moved the loss one save later, which is the delay that
made #825 read as safe in review. The refused direction is exercised too: a table can rot into "allow
everything" one permissive row at a time, and a suite that only tries the allowed pairs cannot tell.
The sabotage confirms it — loosening the lookup to ignore `to` reddens both the new scenario and
#825's own S7.

**A widening and a rename in one request is refused.** Two migrations over the same values; sequencing
them means choosing an order, and neither order is obviously right to the person who asked.

Both migrations run in the **same transaction** as the definition write (AC6) — a conversion that
rewrote the values and failed to write the declaration, or the reverse, is the state the guard exists
to prevent, arrived at from the other side.

### §12.23 — W8.23 · a preview survives one unwritable row (#1090)

`previewImport` runs every row through the definition's **real `apply`**, inside a transaction it
always rolls back. That is what makes the preview predictive rather than plausible — the same code
decides both times, so the two phases cannot disagree. It also meant that one unwritable row threw
out of the whole preview and the operator saw an error where 499 importable rows should have been.

**The fix is not a `try`, and the task was told to measure that rather than assume it.** It was
measured, against this database:

| the row's work                             | plain `try/catch` | with a savepoint          |
| ------------------------------------------ | ----------------- | ------------------------- |
| duplicate key through `tx.taxonomy.create` | transaction dead  | later rows fine           |
| any statement in the next row              | `25P02`           | succeeds                  |
| a Prisma **model** call after the recovery | —                 | succeeds                  |
| the outer rollback                         | —                 | still discards everything |

PostgreSQL aborts a transaction on any server-side error, so a plain `try` would have turned one
genuine failure into one genuine failure followed by a spurious one per remaining row. That is worse
than the crash it replaced, because it looks like an answer: an operator reading "rows 4–500 could
not be saved" fixes the wrong file. `ROLLBACK TO SAVEPOINT` restores the transaction to the point
before the row, and — measured, not assumed — a Prisma model call works again afterwards.

The savepoint name is a constant rather than one per row: `runRowInSavepoint` always releases before
it returns, so at most one exists at a time and nothing accumulates over a long file.

**AC4's two failures are told apart by asking the database, because the error cannot be asked.** The
inviting classifier is the error's class or code, and it does not work:

| what happened                      | error                                   | aborts? |
| ---------------------------------- | --------------------------------------- | ------- |
| duplicate key                      | `PrismaClientKnownRequestError` `P2002` | yes     |
| `findFirstOrThrow` matched nothing | `PrismaClientKnownRequestError` `P2025` | no      |

The same class, opposite consequences, and the list of codes that abort is Prisma's to change. So
after a row throws, a trivial `SELECT 1` says which happened — and it is not a proxy for the
question, it **is** the question: every server-side error aborts the transaction and every
client-side one leaves it usable. It costs one round trip per failed row and none per successful one.

**`applyBestEffort` classifies the same way, and pays nothing for it.** It already gives each row its
own transaction, so it has nothing to restore and takes no savepoint — but the transaction must be
**live** to be asked, so it probes inside the callback and rethrows a private `RowFailed` carrying
the answer. Returning the failure instead would have committed whatever the row wrote before it
threw, which is the half-applied row that mode exists to prevent. Both phases then build the failure
with `rowFailureErrors`, so AC3 holds by construction rather than by review — and the scenario
asserts it by comparing the preview's error row to the apply's failure, not by reading the code.

**AC5 is the point of the task.** The 10-row scenario runs the preview and then the apply on the same
file and asserts `{create: 9, error: 1}` against `{created: 9, failed: 1}`. Rows 5–11 sit after the
offender deliberately: they are what a plain `try` would have got wrong, and they are the reason the
fixture is ten rows rather than two.

The new key is `transfer.import.row.service_failed`; `write_failed` keeps its meaning and its
wording, so every existing assertion and every report already on disk still reads correctly. Neither
key quotes the error back — a database error can carry column values from records this operator never
asked about, so only the row number travels, which is also why the two kinds are separate keys rather
than one key with a detail string.

### §12.24 — W8.24 · one switch, one answer, on both UGC surfaces (#899 · #901)

#### #899 — the switch that three readers answered three ways

`config.ugc.displayActive: false` is the operator saying **do not show this surface**, and the three
public readers each decided for themselves what that meant: `getPublicComments` withheld everything,
`buildContentPage` omitted its section, and `getPublicReviews` withheld the list while continuing to
publish the **rating summary**. Switching reviews off withdrew the opinions and kept publishing the
stars — computed from reviews nobody could read.

**The repair takes the read as a callback, and that is the whole of it.** The defect was not a
missing check: reviews _had_ the check. It ran one statement too late, after the aggregate it was
supposed to withhold. A `displayIsActive(config)` helper — the obvious reading of AC2 — would have
been called in exactly the same wrong place and changed nothing; it standardises the question and
leaves the ORDER, which is where the answer leaked. `ifDisplayed(config, withdrawn, read)` puts
everything the surface would serve inside a function that is not called, so a reader cannot compute
an aggregate before the switch is consulted. Not because an author remembered — because there is
nowhere to put it.

The withdrawn value stays the caller's, because the three surfaces genuinely answer in different
shapes: an empty page, an empty page with an empty summary, an omitted section. What they may not
differ on is **whether**, and that is the part the gate owns.

**The withdrawn summary is the one an unreviewed entry gives** — `{average: null, count: 0,
breakdown: {}}`, exactly S5's assertion. "Off" and "none yet" are one answer to a reader, so the
switch discloses nothing about what is behind it.

**AC2 needed a rule as well as a helper**, because a helper is only the one answer while everybody
calls it — and all three readers were written by people who knew about the switch. So the field is
confined: `test/endpoint/_meta/ugc-display-switch.test.ts` allows `displayActive` in the gate and in
the three places that DEFINE it (parse/serialise/defaults, the admin merge, the route schema), and
nowhere else. Its positive control asserts both ends — that the gate is reached twice in
`ugc-read.service.ts` and once in `content-page.service.ts`, and that every exempt file still names
the field — because an allow-list that has grown to cover everything refuses nothing.

#### #901 — a mask defeated from one step away, and the repair that nearly inverted it

A post caught as spam is stored `SPAM` and reported to its author as `PENDING`, so a spammer gets no
signal. `editOwnPost` refused on `post.status !== "PENDING"` — the **real** status — so an author
shown "pending" who tried to edit was told the post "can no longer be edited", which happens only to
a post that is not pending. Ten lines that never mention spam, defeating the mask completely.

**The obvious repair is wrong in the other configuration, and that is the finding.** Masking `SPAM`
to a hard-coded `PENDING` and refusing on that closes the oracle under `moderation: "manual"`, where
a clean post is also `PENDING`. Under `"auto"` a clean post is `APPROVED` and therefore **not**
editable — so the spam post would have become the only post its author could edit. The same oracle,
read backwards, introduced by the fix for it.

So the mask asks what a **clean post in this configuration** would have been:
`maskStatusForAuthor(status, config)` returns `initialPostStatus(config)` for a `SPAM` row. The edit
path already loads the type config for `editWindowMinutes`, so this costs nothing — only a
reordering, moving the config read above the status check. Both settings then answer identically:
200 under `manual`, 409 under `auto`.

| moderation | a clean post          | a SPAM post                  | the author sees |
| ---------- | --------------------- | ---------------------------- | --------------- |
| `manual`   | `PENDING` → edit 200  | masked `PENDING` → edit 200  | the same        |
| `auto`     | `APPROVED` → edit 409 | masked `APPROVED` → edit 409 | the same        |

**AC4 is the test that matters and it is a comparison.** An oracle is a _difference_, and a scenario
that inspects one response cannot see one — "expect the spam edit to be 200" passes just as well when
the clean edit is 403. So both posts are created by the same author on the same entry, both are
edited, and the two responses are compared whole, with only ids and timestamps normalised away. The
shared status code is **pinned** in each case so neither half can drift into agreeing for the wrong
reason: two identical 409s prove nothing when a 200 was expected.

**It does not launder spam past moderation.** `updateUgcPostBody` never writes `status`, so an edited
`SPAM` post is still `SPAM`, still out of every public read, and still `SPAM` in the moderator's
queue — asserted, because that is the task's risk note.

**AC5, said rather than assumed:** this closes the content oracle. A spam post reaches the same answer
by a different path and may take a different amount of time; timing is a separate question and
nothing here claims to have closed it.

**Filed, not folded in: #1104.** `toOwnDTO` renders the author's own-posts list and calls the mask
**without** a config, because that list pages across many entries and each entry's content type
carries its own — an exact mask there is one join and a signature change through three callers. Under
`auto` the config-less fallback to `PENDING` is the announcement this task removed from the edit
path, so it is a real gap; it is written into the code as a 🔴 note beside the fallback, and owned by
an issue rather than by a comment.

### §12.25 — W8.25 · a total counts what the page shows (#900 · #916)

#### #900 — and the twin the survey found

`listOwnPosts` resolved the list contract's filter, handed it to the page and then called an
**unfiltered** `countUgcPostsForUser`. A narrowed request got three rows and a total of thirty, and a
client paging on that total walks off the end of the set.

**The repair is a shape, not a line.** The obvious fix — pass the same `where` to the count — leaves
the next caller free to pass it to one of the two. So the repository returns the page **and its
total** from one call, built from one `where`: there is nothing left to pair wrongly. That shape was
already in the tree, in `listUserNotificationsPage`, which had reached the same answer from #531.

**AC4's rule was written after measuring, and the measurement changed it.** The survey found **38**
list/count pairs, in two shapes:

| shape                                                             | count    | why it is or is not safe                                               |
| ----------------------------------------------------------------- | -------- | ---------------------------------------------------------------------- |
| `prisma.X.findMany({ where })` beside `prisma.X.count({ where })` | ~30      | safe — the sharing is _visible_, the same identifier twice             |
| two **named** repository calls                                    | the rest | the filters are invisible at the pairing site. Both defects lived here |

So the rule has a clause per shape rather than one clause fitting neither, and `test/endpoint/_meta/
total-matches-page.test.ts` carries both.

**🔴 It found a second instance nobody had reported.** `listEntryVersionsForAdmin` passed the list
contract's filter to `listVersions` and paired it with an unfiltered `countVersions` — #900 exactly,
in the version history. Fixed here with the same shape, and it is the reason the rule was worth
writing rather than the fix being worth copying.

**The risk note asked for a distinction, and the answer is that no exemptions were needed.** A count
that legitimately describes a different set — "3 unread of 40" — is not a page's total, and the tree
already separates them structurally: in `me-dashboard.service.ts` the list returns its own `total`
and `countUnreadNotifications` is a differently-named number beside it. That list carries no filter,
so clause 1 never looks at it. Recording this because the alternative was a rule with an allow-list,
and an allow-list is where a rule goes to die.

**🔴 A predicate artefact, caught by reading the flagged code instead of fixing it.** The first
version reported `activity-feed.service.ts`. It was wrong twice over: a regex truncated
`where: { userId, createdAt: {…} }` at the first comma, and the clause compared _every_ count in a
block against the _first_ list — and that block holds two correct pairs, login attempts and audit
rows. Fixed by pairing per model and reading the `where` with a brace-balanced scanner. The rule then
passed with no offenders, which is why the file also carries a positive control that pins the
population rather than only the verdict.

**AC1/AC2's fixture is three numbers that must all differ.** Thirty posts, ten inside the filter,
four to a page — so the total (10) differs from the unfiltered count (30) _and_ from the page's own
length (4). The skipped scenario this replaced had ten-of-ten-on-one-page, which calls both the
defect's answer and `items.length` correct.

#### #916 — a bound that is declared

The tour spine is read with the shared entry lister and **no page size**, so `take: params.take ?? 20`
silently truncated a tour at twenty steps: a new operator finished a walkthrough that stopped five
steps short and was told nothing, because `totalCount` counted the truncated list and so agreed with
itself.

**AC5 asks which defect was chosen, and the answer is a bound.** `TOUR_MAX_STEPS = 100`, declared at
the read. An unbounded read of a content type anybody can author is a page-size hole, and this read
has no pagination to fall back on; a hundred is far above any walkthrough a person would write, so
reaching it is an authoring problem an author can see rather than a reader silently getting less than
was written. The scenario uses twenty-five — just over the default — so it can only fail against 20.

#### What the registries caught, and one thing they should not have had to

Moving the bounded read into a helper **blinded the parent-scope registry**, which looks for the
parent key in the function that queries. The first version handed `pageOf` an assembled `where`; it
worked and the guard went quiet. Repaired in the code rather than by an exemption — `pageOf` takes
`entryId` and builds the narrowing itself, so the read says what it does again.

Two further failures were **carried from W8.22**, whose task had not run these registries: the field
widening's value migration writes a history-tracked model (`Entry.data`) and reads `EntryVersion`
across organisations. Both are right and both are now declared — a version per entry for a type-level
migration would stamp thousands of entries with a change their author did not make, and narrowing the
migration would convert one tenant's values and leave the rest holding the old shape.

### §12.26 — W8.26 · an unpublished form is unpublished on every surface (#926)

`findFormBySlug` was a bare `findUnique` that never looked at `Form.status`. Four callers remembered
to compare the status themselves; `getCaseFormFields` did not, so an unpublished form's fields were
public through any case type it was attached to while `/forms/{slug}` refused the same form. One
surface's draft was another surface's live form.

**AC3 asks whether this is one repair or a class, and the answer is a class — settled by a required
argument rather than a rule.** `findFormBySlug(slug, audience)` takes `"public" | "admin"`, and
`"public"` narrows to `status: "PUBLISHED"` in the query. A `_meta` rule policing "did you remember
to compare `status`" is a test that can be wrong about which callers are public; a required parameter
is a thing the next caller cannot forget, and the compiler names every site the day it lands. Same
argument as W8.20's `FilterAudience.fieldKeys`.

**It immediately found two call sites the grep had missed**, in `content-field-admin.service.ts` and
`content-type-admin.service.ts` — both admin paths that nonetheless want `"public"`, because the
question they ask is not "does this form exist" but "may the surface that will render it see it". An
album's lead form and a case type's form are both served to anonymous readers.

| caller                                                  | audience | why                                                                      |
| ------------------------------------------------------- | -------- | ------------------------------------------------------------------------ |
| `getPublishedForm`, `submitForm`, `uploadFormFieldFile` | `public` | the public form surface                                                  |
| `getCaseFormFields`                                     | `public` | the defect — a public case surface                                       |
| `assertAlbumLeadForm`, the case-type config validator   | `public` | admin writes, but they validate a reference a public surface will render |
| `formFieldMetadata`, `listSubmissionsForAdmin`          | `admin`  | the panel, which must see a draft to administer it                       |

That table is also AC4: the two `admin` rows are the preview paths, and the scenario reads
`/admin/field-metadata/form/{slug}` on a DRAFT form and asserts 200, so the repair cannot have made
drafts unadministrable without failing.

**🔴 The repair had to be split, and a registry is what said so.** The first version raised the 404
inside `getCaseFormFields`. That tripped #859's rule — _a function that builds field errors must not
have the status of one of its refusals decided by a lookup helper_ — because `validateCaseData` calls
it. The helper has two callers with two right answers: the public view owes the 404 `/forms/{slug}`
gives, and the validator owes something a validator may raise. So the helper **reports** and each
caller decides, with three answers rather than two:

- `[]` — the type attaches no form;
- `null` — it attaches one the public may not see;
- the fields.

`getCaseFormView` turns `null` into the matching 404; `validateCaseData` turns it into a **409**,
`case.case_form_not_available`, because a case whose form was unpublished mid-flight must not be
fillable and must not quietly persist an empty `data`. That is the task's own risk note, and the
409 is declared on `POST /me/cases` rather than left to arrive undeclared.

**Both scenarios compare the two surfaces** instead of pinning a status on one of them — the claim is
that they agree, and only a comparison can see a disagreement. The published case asserts the same
field keys in the same order, so the surfaces agree on what the form _is_, not merely on whether it
exists.

### §12.27 — W8.27 · a reply past the configured depth is refused (#960)

`POST /admin/ugc/{id}/reply` had **no depth check at all**, while the public authoring path had one.
An official reply past the type's `maxDepth` was accepted, answered 201, stored `APPROVED` and
`isOfficial: true` — and `nestThread` silently declined to render it. The moderator was told they had
answered a customer; the customer never saw it, and the parent's author was emailed about a reply
nobody can see.

**§6.15 answer A: refused at the write, naming the depth.** B — accept and raise the render limit —
changes what the configuration means for every existing thread. C — accept and skip the email — is
today's behaviour minus the notification, which leaves the operator's reply invisible and
unexplained. A is the only one where the moderator learns at once that the thread is at its limit.

**AC4 is the half that matters, and the two limits were never the same value.** The writer compared
`depthOf(parent) + 1 > config.maxDepth`; the renderer recursed `while (depth < maxDepth)`. They agree
— but by **arithmetic coincidence**, in two files, in two spellings of one off-by-one, and a third
site read neither. `thread-depth.ts` now holds one predicate, `acceptsReplyAt(parentDepth, maxDepth)`,
which all three call, plus `ROOT_DEPTH` and the off-by-one written out in prose: a top-level post is
depth 1, so `maxDepth: 3` holds a root, a reply, and a reply to that reply, and the third may not be
replied to. Every bug in this area has been an argument about whether the root counts.

**AC3 needs no guard of its own, and that is the point of answering at the write.** The refusal sits
above the create, so the notification below it is unreachable for a reply that will not render — the
email and the visibility agree by construction rather than by a second condition. Asserted with
`expect(notify).not.toHaveBeenCalled()` and a row count, because "no email" and "no reply" are two
claims.

**AC2's default is a named constant reached by a fallback, not a repeated literal.** A type with no
`ugc` block resolves `null` from `resolveUgcConfig`, and `maxDepthForEntry` falls back to
`DEFAULT_MAX_DEPTH = 3` — `defaultUgcConfig()`'s own number. The scenario uses a content type with no
UGC configuration at all, so it exercises the fallback rather than a configured 3 that happens to
match.

`maxDepthForEntry` deliberately does **not** use `assertUgcEnabled`: that would newly 404 an official
reply on a thread whose type was disabled after the thread existed, and a moderator's ability to
answer what is already published is not what this task is about.

**AC5 is asserted by reading the reply back out of the public thread**, not by its 201. The whole
defect was a write the renderer disagreed with, so a scenario that stops at the status code cannot
tell the fix from the bug.

**The risk note, decided and recorded.** Lowering `maxDepth` after the fact stops rendering the
levels below it — the configuration is a render limit as well as a write limit — and the rows stay,
so raising it back brings them out again. Deleting or re-parenting them would make a configuration
change destructive. The scenario lowers the depth, asserts the third level is gone from the response
**and** that the row count is unchanged, then raises it and asserts the level returns.

Two caller pins gained `thread-depth.ts`: it reads an entry to get one number out of its type's
config, and walks a post's parent chain to count depth. Both return numbers rather than rows, and
both start from something the caller above already resolved through the acting organisation's reach.

### §12.28 — W8.28 · an export's columns are the union of what was answered (#849)

The submissions export resolved its columns from the form's **current** fields, so detaching a field
erased every answer anybody had ever given it from the file. The rows were safe and the export was
not — and an export is what a regulator or a customer is shown, so the loss was invisible at the
moment it happened. That is why the issue is `high`.

**§6.16 answer A: the union, current first.** B — a second "orphaned answers" file — is defensible and
doubles the artefacts an operator has to keep together. C — document the loss — is refused for the
reason the issue is `high`.

#### 🔴 AC4: the frozen fixture did not change, and that is the finding

§6.16 said the frozen fixture was the real subject of this decision and that unfreezing it was the
owner's call. **Measured: nothing to unfreeze.** `test/fixtures/exports/form-submissions.csv` is
byte-identical and `submissions-export-migration.test.ts` passes untouched, because the corpus's form
has no detached fields — so the union equals the current set and the file is the same file.

The diff is therefore **empty**, reviewed as such: `git status test/fixtures/` reports nothing, and
the migration suite's nine assertions are unchanged. That is the strongest possible answer to AC5 —
the migration test exists so an old file stays readable, and the old file still _is_ the file.

A union only widens a form that has lost a field. A fixture whose form never lost one cannot move,
and noticing that before regenerating is what kept the freeze meaningful.

#### AC2 · AC3 · AC6, and what the risk note turned out to be

**Order.** Current fields in their `sortOrder`, then the removed ones by **key**, compared by
codepoint rather than `localeCompare` — collation is a property of the machine and AC2 asks for
determinism. The scenario removes two fields whose key order is the reverse of their display order,
so a reader that kept `sortOrder` for the tail produces the other sequence and fails.

**A rename is one column.** `valuesJson` is keyed, not positional, so one key is one column whatever
it has been called. `DISTINCT ON (key) … ORDER BY key, created_at DESC` picks the most recent stored
label. That is also the answer to the risk note's _"two removed fields that shared a key"_ — they were
one key, so they are one column, and the newest label names it.

**🔴 A removed column can be renamed by its own removal, and that is correct.** A field's per-form
label **override** lives on the assignment row, so detaching the field deletes it: the corpus's
`m42_full_name` exports as `Name, as written` while attached and `Full name` once removed. The label
an answer was stored with is the only one that still exists, and it is the honest one — it is what
the field was called to the person who answered it.

**AC6 is a distinct query, and the scenario measures the consequence rather than the implementation.**
`DISTINCT ON` over `jsonb_array_elements(values_json)`, narrowed with `sqlForOrg` exactly as the row
read is. The test adds **1200** submissions all answering one removed key and asserts the header is
still eight columns — building the union by unioning each row's keys in memory would put the
unbounded read back precisely where this exporter was created to remove it.

The remaining risk — _a form with hundreds of historical fields producing a very wide file_ — is
accepted and stated: the historical set is bounded by how many fields have ever been attached to one
form, which is an authoring number, and a wide file is recoverable where a silently missing column is
not.

### §12.29 — W8.29 · a case moved backwards can be answered (#888)

An operator moves a case to a _"needs more information"_ status to ask the applicant a question.
`submittedAt` stays stamped, editability was derived from it, and the applicant could not answer the
question they had just been asked.

**Editability is its own property now, derived from the configured status.** `customerMayEdit(config,
status)` is true for the initial status — which is what a draft is — and for any status the type
lists in `awaitsCustomerStatuses`. Clearing `submittedAt` instead would have lost when the case was
first submitted, a fact the timeline and every downstream report are entitled to.

**§6.17 answer A, spelled the way this config already spells a per-status property.** `statuses` is a
`string[]` and `terminalStatuses` is already "a subset of it with a property", so
`awaitsCustomerStatuses?: string[]` is the same shape, validated by the same rule — a status not in
`statuses` is refused, because a status nobody declared is one no transition can reach and the flag
would silently never apply. B (a convention on the status key) is invisible from the admin screen;
C (any backwards move re-opens) is wrong for a backwards move between two internal statuses, which is
ordinary triage and must not hand the case back to the applicant.

**Two consequences the ACs did not name, both found by the scenario rather than by reading.**

`statusAfterSubmit` was relative to `initialStatus`. A re-submit from `needs_info` would have gone to
`submitted` — _behind_ where the case already was, past a review it had already had, and through a
transition the type's own map forbids. It takes the current status now, defaulting to the initial one
so a draft submits exactly where it always did.

`setCaseStatus(id, next, new Date())` would have overwritten `submittedAt` on every re-submission,
making _"when did this applicant first submit"_ unanswerable — silently, and only for cases that went
round twice. The stamp is written once; the timeline carries the second move, under a `resubmitted`
event distinct from `submitted`.

**AC5 is one predicate and two readers, both declared.** `editableByCustomer` is on the customer's
detail and the admin's, from the same call — an operator looking at a case can see whether the
applicant is able to type into it, which is the question they are actually asking when they move it
backwards. Both had to be added to their response schemas, or Fastify strips them; the scenario
caught that by reading the field back rather than trusting the service's return.

**AC3 is asserted by removing the configuration**, not by observing that `needs_info` works: the
scenario empties `awaitsCustomerStatuses` and asserts the same status stops re-opening the case and
that both readers follow. Nothing about that status is special to the code.

**🔒 AC4 asserts both halves.** A stranger is refused on a case that _is_ editable, so the ownership
check is doing work rather than being masked by the status check; and the owner is refused once the
case is back in a forward status.

The seeded immigration flow declares `awaitsCustomerStatuses: ["needs_info"]`, which is the
configuration this feature exists for — without it the seeded type has the defect the issue reports.

A last detail worth its line: `getUserCase` resolves the config with the **pure** resolver rather than
the throwing wrapper. Catching the throw would have worked and left `GET /me/cases/{id}` declaring a
409 it cannot produce — the status-coverage rule reads the handler chain, not the `.catch`, and a
contract padded with unreachable statuses is worth less than one that is exact.

### §12.30 — W8.30 · a single-use grant is spent when the file is served (#927)

`resolveAlbumDownload` ran the access gate first — verify, then the atomic `consumeGrant` UPDATE —
and only then read the asset row. So a single-use download link was burned on the way to a 404, and
the customer was left with neither the file nor the link and nothing they could do about it. The
atomicity was right; the ordering was wrong.

**Verification and spending are two things, and only the second moved.** Everything that can _refuse_
— a missing token, a forged one, an expired one, a foreign IP, an exhausted link — still happens in
the gate, because refusing before doing work is right and none of it is destructive. `assertUsable`
returns a `GrantSpend` thunk; `resolveAlbumDownload` hands it back with the asset; the controller
calls it after `getObject` has produced something to send.

The two failure points that used to arrive with the link already burned are now both upstream of the
spend: `findAssetById` returning null, and — in the controller — a refused scan verdict or a storage
object that is not there.

**AC3 is the assertion that makes this a reordering rather than a worse bug.** The concurrency
guarantee never lived in the ordering; it lives in `consumeGrant`, which is one conditional UPDATE.
Two requests that both pass verification still race there and exactly one wins. The scenario is
**concurrent, not sequential** — wave 3's rule, _volume is not discrimination_: both requests are in
flight before either resolves, and the assertion is `[200, 410]` with one grant row spent once. A
sequential pair cannot tell an atomic spend from a read-then-write.

**AC1 asserts both halves, because an unspent row is only half the claim.** A grant can be unspent and
still refused for some other reason the first attempt introduced. So the scenario breaks the storage
key, requires the failure, requires `usedAt` to be null — and then **repairs the key and downloads
successfully**, which is the thing the customer actually needed.

**AC4, stated rather than left implicit.** A failure _after_ the spend — a socket dropped mid-stream,
a storage read that dies partway — leaves the grant spent, deliberately. Un-spending would mean
deciding, from the server's side of a broken connection, whether the customer got the file; and a
link that comes back to life after a partial download is an unlimited link to anyone who can hang up.
A support-issued replacement grant is the answer to that case, not an automatic one.

**AC5's sweep found exactly two consumers and no third.** `spendGrant` — now `assertUsable` — had two
callers, `consumeLeadGrant` and `consumeOrderGrant` (now `verifyLeadGrant` / `verifyOrderGrant`), and
both are reached only from `resolveAlbumDownload`. So the reordering covers every single-use grant in
the system rather than one of several. The risk note anticipated a consumer where spending first is
correct; there is none, because there is no other consumer.

### §12.31 — W8.31 · the two assist actions that could not be accepted, and the gate in front of the gate (#1000 · #1001)

#### #1000 — one writer, six actions, three destinations

`acceptSuggestion` wrote every action's answer into `entry.data[outputField]`. That is right for four
of the six and silently wrong for the other two: an SEO suggestion filled `data.seo` while the `seo`
**column** the storefront's meta tags read stayed null, and a term suggestion became a
comma-separated string called `data.terms` rather than a term assignment. Both answered **200**, which
is the worse of the two failures — a 422 would at least have told somebody.

`outputField` is the name of the thing; `outputTarget` is the place it goes, and conflating them was
the defect. Each destination goes through its own ordinary validated write — `updateEntryForAdmin`
for the entry's columns, `setEntryTermsDirect` for the join — so a model's output is validated
exactly as a typed one is.

**Two details the ACs did not name.** The `seo` object is **merged**, not replaced: it also carries
`ogImage` and whatever else M6 put there, and an acceptance that silently cleared them would be this
same defect pointing the other way. And the keys written are `metaTitle`/`metaDescription` — the
canonical ones `resolveSeo` reads — not `title`/`description`, which are its _legacy_ fallback and
would have worked today and stopped silently the day the fallback goes.

**The risk note's partial application is refused, not managed.** A term suggestion naming two terms
where one does not exist resolves **all-or-nothing**: assigning what matched would leave the entry
holding one of the two the operator accepted, with a 200 and no way to tell which. The refusal names
the missing term.

**AC2's completeness check is what stops this recurring.** The accept table has one row per action
and a scenario asserting its keys equal the registry's, so a seventh action cannot be added without
one. A table of the actions somebody remembered to cover would have had exactly the hole #1000
reports.

#### #1001 — the blanket gate in front of the per-action check

`content.*.edit` sat on `onRequest` for run and accept, and `content.*.view` on the catalogue, in
front of the per-action capability check in the controller — so the two **media** actions were
unreachable by media operators, who hold `media:manage` and no editorial right. The route file's own
comment already claimed the per-action check was the gate. The route said otherwise, and the route
won.

Both handlers resolve the action, 404 an unknown key and refuse a capability the action declares.
That check is the gate; removing the blanket ones is what lets it be reached.

**The catalogue is a filter, not a gate, and the difference is the repair.** It answers with the
actions this operator may run. "Nothing you may run" and "you may not look" are different answers,
and only the first is true of somebody holding rights the catalogue happens not to cover — so an
operator with neither capability now gets `200 []` rather than a 403.

**AC3 and AC4 are asserted in both directions, per action**, because the actions differ in which
right they need and a one-directional test cannot tell a working gate from an absent one: a media
operator runs `propose_alt_text` and is refused `draft_description`; an editor the reverse.

**🔴 Removing the hooks introduced a regression, caught before it shipped.** `discard` carried the
same hook and has **no** per-action check — it takes a `usageId`, not an action key — so removing it
there would have left a ledger write open to any authenticated administrator. The hook stays on that
one route, the asymmetry is written beside it, and its consequence is filed as **#1105**: a media
operator can run and accept `describe_image` and cannot record a "no" on it. The repair shape is in
the issue — the ledger row knows which action produced it, so the gate can be per-action one lookup
later.

### §12.32 — W8.32 · the content-TYPE config rejection carries its field (#1099)

Wave 7's **#833** moved four per-FIELD config surfaces to `422 VALIDATION_FAILED` carrying
`details.fields`, and recorded the per-TYPE config as deliberately left. This is that half. Two files
hold it, because the refusal is in two halves that had nothing to do with each other: the SHAPE of a
`config` is normalised in `src/models/content/content-relations.config.ts` (57 throws), and whether
its keys name rows that exist is checked by `assertRelationConfigRefs` in the admin service that has
the database (6 throws). An operator mistyping `inheritsFrom.fieldKey` hits one or the other
depending on whether they mistyped the shape or the name, and got the same unattached banner either
way.

**AC4 was answered before the repair, which is what the AC asked.** The rule wave 7 left behind —
`CONFIG_VALIDATORS` in `test/endpoint/_meta/named-reference-answers.test.ts` — is a **hardcoded list
of four files**, with a comment saying it is "listed rather than derived" on purpose: a derivation
over "files that validate configs" would have to decide what counts, and the answer would drift. So
the honest finding is that it does **not** cover a fifth surface and cannot: a fifth surface owes a
**row**. A row is not an exemption, and the difference is which direction it points — an exemption
would have excused the old shape, a row obliges the new one.

**The list being per-FILE and not per-refusal earned its keep immediately.** Adding
`content-type-admin.service.ts` brought in one more pointer-less 400 that has nothing to do with
`config`: `POST /admin/content-types/{id}/fields` with a `fieldId` naming no row. Same defect, same
operator, and a rule keyed on the refusal rather than on the file would have left it sitting there.
It now answers 422 naming `fieldId` — beside the AJV 400 that names `fieldId` when the property is
absent, which is the two-layer split `test/helpers/contract.ts` describes, visible in one scenario.

**AC3's collector is per SECTION, and the bound is deliberate.** Each top-level section of
`normalizeContentTypeConfig` validates independently and its refusal is collected rather than thrown;
within a section the first failure still stops that section, because a section's members are usually
interdependent — a `transitions` map is checked against the `statuses` it names — and continuing past
a broken one reports consequences rather than faults.

**A single offender keeps its own sentence.** The first version merged unconditionally into
`validation.failed` — "Some fields need your attention" — which is strictly less than "Reverse
relation `x` names no field", for the case that is by far the most common. A lone failure is now
re-thrown unchanged, message, params and all; only a genuine plural falls back. `details.fields`
carries the paths either way, which is the half a panel renders from.

**🔴 The repair blinded a registry, and the registry could not say so.**
`test/endpoint/_meta/message-params-bound.test.ts` reads throw sites textually, keyed on a literal
`messageKey:` property. Funnelling 57 throws through a local `refuse(path, messageKey, params)` took
all 57 out of its population in one commit, and its floor — `checked > 100` — stayed true throughout.
Three modules were already in that state before this task, `config-validation.ts` among them: the
#833 repair did the same thing to the same rule in wave 7 and nobody noticed. The rule now recognises
a keyed helper from its DECLARATION — second parameter named `messageKey` — and scans its call sites,
and the modules that have one are pinned by name so a rename is visible rather than silent.

**The carried W8.1 debt is folded in.** `buildStoredConfig` in `channel-admin.service.ts` collected
every offending field name and then threw the knowledge away, joining the names into one sentence
behind a 400 with no `details.fields` — twenty lines below the rebind refusal W8.1 had just written
as a 422 with the map. One request to one endpoint answered a bad config two ways depending on which
half caught it. It now carries a reason per field, and the reasons are the placeholder-free
`validation.*` keys **because they have to be**: the error handler localises a `details.fields` value
with the ERROR's params, so `validation.type` would have rendered "Must be of type {type}", brace and
all, in the map a panel puts next to the input. The rendered guard in `test/helpers/contract.ts` now
checks the field map as well as the message, so the next one is caught by the suite rather than by
reading.

**The required sweep had to stop overwriting.** It runs after the per-field loop and asks a weaker
question — is the merged value empty — which is true of every field the loop already rejected,
because a rejected value is never merged. A plain assignment rewrote "Invalid value" as "This field
is required" for exactly the operator who knows what they typed. `??=`, and a scenario submitting one
fault of each kind.

**What the new guard found the moment it existed.** Extending the rendered check to `details.fields`
turned up **six** sites already shipping a brace to the panel, `currency.not_found` on four separate
writes among them — `Currency "{code}" was not found.`, verbatim, in the map beside the input. Two
more were collector-style refusals whose field values could never bind: `field.not_on_surface` on a
profile write and `inventory.option_not_declared` on a variant write, both now **rendered** at
collection the way `fieldErrors` already renders the field engine's own rejections. All eight are
fixed here rather than filed: they are the same defect as the task's, one layer out, and the guard
that found them is part of the same commit.

**🔴 And the sweep that found them had a blind spot of its own.**
`src/services/inventory/options.ts` wrote a NUL separator as the raw byte, which makes `file` report
the source as `data` and `grep` skip it in silence — so the CLI sweep for exactly this defect passed
over the file twice and reported clean. Node reads it, so the `_meta` registries never lost it; the
tools a person reaches for and the suite disagreed, and nothing reconciled them. The byte is now the
escape, and a rule refuses any source carrying a control character other than tab, newline or
carriage return. `grep -rIL ''` says the repo has no other.
