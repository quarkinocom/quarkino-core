# Milestone M61 — Translation & AI Economics (task breakdown)

**Status:** ✅ **APPROVED by the owner, 2026-09-04.** Ready to dispatch. No feature code written yet.
**Round:** post-M42 programme, round C. Milestone id 462.
**Standing rules:** `docs/milestones/lane-contract.md`.

---

## Recap

**From:** M45 built the spend side and built it well. `invokeProvider` (`automation/invoke.ts:81`)
gates on a feature flag, resolves a provider, checks rate limits, calls, and records a `ModelUsage`
row on **every** outcome — including failures, _"because a failed call still cost the vendor's time"_
— with the error's **class** rather than the provider's words, so a credential cannot come back
inside an error string. `USAGE_OUTCOMES` is `OK | FAILED | REFUSED`; cost is minor units, never a
float.

**To:** the three things that ledger cannot yet answer.

1. **What did we avoid paying?** Nothing reuses a translation. The same string is bought again every
   time it appears.
2. **Was it any good?** `OK` means the provider answered. It does not mean anybody kept the answer.
3. **What happens when the provider is down?** `resolveProviderFor(purpose)` returns **one**
   provider. M41 gave notifications ordered fallbacks and a circuit breaker; automation got neither.

Plus the two i18n items that make the machinery usable: a glossary that survives translation, and a
slug generator that does not currently work at all in a non-Latin script.

**Effort:** L — 8 tasks, roughly 2 S · 5 M · 1 L.

**Depends on:** M45 (the ledger, the provider registry, `invokeProvider`), M41 T41.2a–c (ordered
fallback routes and the classified-outage breaker — the shape T61.3 must **reuse**, not parallel),
M28 (translations), M16 (the content workflow T61.7 routes through), M47 (`Redirect`, which T61.5
needs), M42 (the bulk registry).

---

## The thesis

**The ledger measures cost precisely and value not at all.** Every task here either removes a cost
that did not need to be paid (T61.1, T61.2, T61.6), or makes the value measurable (T61.4, T61.7), or
stops a cost being paid twice for nothing (T61.3). That framing matters because of a standing
constraint: **the owner's metered-provider policy deliberately has no hard spend ceiling**, with the
risk stated and accepted. A policy without a ceiling rests entirely on the metered surface being
**limited and visible** — so in this milestone, an unmeasured spend is a defect and a fallback that
can multiply a spend is a security-adjacent change, not a convenience.

---

## Entry criteria

- [ ] Worktree provisioned; database and Redis allocated; harness green and naming this lane's
      database.
- [ ] Rebased onto `origin/main`; `prisma generate` + `migrate deploy` re-run.
- [ ] **Owner answers Q61.1** (the transliteration standard). It blocks T61.5 only.
- [x] Owner approval of this breakdown — **given 2026-09-04**.

---

## Exit criteria (the milestone DoD)

1. Every task's ACs covered by tests; every new guard verified against broken code, the break recorded
   in `docs/mr/<branch>.md`.
2. The **ten-command gate** green locally, each command unpiped with its own exit code read.
3. 🔴 **Every spend and every avoided spend is in the ledger.** A translation served from memory
   writes a row saying so. Exit criterion, not a task's AC: the milestone's central claim is a cost
   reduction, and a reduction nobody can measure is a belief.
4. 🔴 **No second provider mechanism.** T61.3 reuses M41's ordered-route and breaker shape or states,
   per capability, what it could not reuse and why. #460 says so in its own words: _"same problem,
   same solution, and it should reuse rather than parallel it."_
5. Every new model has walked the full registry checklist, including a **row factory** in
   `organization-leakage-matrix.test.ts` where `scopingColumns()` yields it.
6. 🔒 No provider response text, prompt, or glossary entry reaches a log or an error message. M45's
   rule — record the error **class**, never the provider's words — extends to everything added here.
7. `en` and `fa` catalogues carry every new message key; every new endpoint declares a rate-limit
   tier, and anything that can cause a provider call is `metered` with a one-line reason.

---

## Research consulted before deciding

| finding                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | what it changed here                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A translation memory stores **translation units** — source and target segments. An **exact (100%) match** is a segment identical to one already stored; a **fuzzy match** is a partial one, and reusing it requires a similarity index, a threshold, and per-difference penalties for numbers, dates and tags. Fuzzy-match performance degrades as the memory grows. ([Phrase, translation memory](https://phrase.com/blog/posts/translation-memory/), [Smartling, using TM](https://help.smartling.com/hc/en-us/articles/115003176934-Using-Translation-Memory-in-the-CAT-Tool), [TM-Town, the fuzziness of fuzzy matches](https://www.tm-town.com/blog/the-fuzziness-of-fuzzy-matches)) | **D61.1 — exact matches only.** The issue calls TM _"the largest single cost reduction available"_, and exact matching delivers that. Fuzzy buys a threshold, a penalty table and an index, and silently lowers quality without a human in the loop. |
| **There is no single romanization of Persian.** Competing schemes exist, _"each with its own set of ideological goals"_, and they split into transliteration (mirrors spelling) and transcription (mirrors pronunciation). Node ships no transliterator; the ecosystem answer is a library (`transliteration`, `@sindresorhus/transliterate`, `limax`, `arabic-transliterate`). ([Romanization of Persian](https://en.wikipedia.org/wiki/Romanization_of_Persian), [transliteration on npm](https://www.npmjs.com/package/transliteration), [@sindresorhus/transliterate](https://www.npmjs.com/package/@sindresorhus/transliterate))                                                     | **Q61.1.** There is no correct answer to pick on the lane's behalf — only a per-instance choice, and a rule that a published slug never changes silently once chosen.                                                                                |

---

## 🔴 Found while reading the tree: `slugify` is broken for every non-ASCII title, today

`src/services/content/entry-admin.service.ts:96` is the only slug generator, used by
`createEntry` (`:287`), `updateEntry` (`:391`), `entry-duplicate.service.ts` and
`entry-translation.service.ts:106`:

```ts
input
  .toLowerCase()
  .trim()
  .replace(/[^a-z0-9]+/g, "-")
  .replace(/^-+|-+$/g, "");
```

Run against real titles:

| title             | result                                                          |
| ----------------- | --------------------------------------------------------------- |
| `Borsa in pelle`  | `borsa-in-pelle` ✅                                             |
| `Café Crème`      | **`caf-cr-me`** — accented Latin is mangled, not transliterated |
| `کیف چرم دست‌دوز` | **`""`** → throws `entry.slug_needs_alnum`                      |
| `中文标题`        | **`""`** → throws                                               |

Two consequences, and they are different in severity:

- **On a Persian instance an author cannot create an entry from a Persian title at all** without
  hand-typing a Latin slug. That is a hard block on the white-label direction, not a nicety.
- **`Café Crème` → `caf-cr-me` is a live defect on the current client's own content.** It needs no
  second locale and no Persian instance to reproduce. #459 is labelled `priority::medium`; this half
  of it is not.

---

## D61.5 — the transliteration mechanism (Q61.1, answered)

**Two stages, and the first one is not a decision at all.**

**Stage 1 — normalise.** `input.normalize("NFD").replace(/\p{M}/gu, "")` before the existing filter.
`é` decomposes to `e` plus a combining acute, the mark is dropped, `e` survives. This is what every
slug library does first, it needs no dependency and no setting, and **it is the fix for the live
defect** — so it is filed separately and may ship on its own.

**Stage 2 — transliterate what is left.** The real standard here is ICU's transliteration
(`Any-Latin; Latin-ASCII`), which Node does not expose, so this stage is a library:
`@sindresorhus/transliterate` or `transliteration`, chosen at implementation with licence, size and
maintenance state recorded in the merge request. The romanization _scheme_ is an instance setting
with a general-purpose default — **a slug is an identifier, not a citation**, so a scholarly scheme
that renders `ʿ` and `š` is the wrong kind of correct here.

**The rule matters more than the library, and it is what makes a per-instance setting safe:**

- 🔴 **A published slug never changes silently.** A change on a published entry mints a `Redirect`
  (M47). **D61.4.**
- 🔴 **No migration ever re-slugs existing rows.** Existing slugs are data. A bulk "fix" breaks every
  inbound link that already exists, and there is no way afterwards to learn which ones mattered.

With those two, an instance that changes standard mid-life carries two vintages of slug. That is
correct, and it must not be tidied.

## Task dependency order

```
T61.5 slug transliteration (#459)     ── independent; contains a LIVE defect → do FIRST
T61.3 provider fallback (#460)        ── independent; must land BEFORE T61.6 (bulk multiplies failure)
T61.1 translation memory (#451)       ──┬─> T61.6 bulk translate (#454)
T61.2 glossary & do-not-translate (#452) ┘   (a glossary change invalidates memory — see T61.2 AC 5)
T61.4 suggestion quality (#457)       ── independent; feeds T61.7
T61.7 human review workflow (#453)    ── depends on T61.4's vocabulary
T61.8 alt text from the image (#455)  ── independent, and the only new capability here
```

**Effort roll-up:** T61.1 M · T61.2 M · T61.3 M · T61.4 S · T61.5 M · T61.6 S · T61.7 M · T61.8 L.

---

## Decisions taken in this breakdown

- **D61.1 — the memory does exact matches only.** See the research table. Fuzzy is IDEA-61.1.
- **D61.2 — a memory hit writes a ledger row.** Purpose `translation`, provider recorded as the
  memory rather than a vendor, `costMinor: 0`, and a distinct outcome so _"served from memory"_ is
  never confused with _"the provider answered for free"_. Without this the milestone's own
  justification — the issue says the ledger _"is what would prove it"_ — cannot be evaluated.
- **D61.3 — fallback is per error class, and refusals do not fail over.** A `rate_limited` or a
  content refusal handed to a second provider pays twice for the same answer. Only classes that mean
  _this provider is unavailable_ fail over.
- **D61.4 — a published slug never changes silently.** When transliteration changes a slug that has
  been published, a `Redirect` (M47) is minted. The alternative is breaking every inbound link on the
  day the setting changes.

---

### T61.5 — A slug generator that works in more than one script (#459) `effort:M` · deps: Q61.1

**Goal / why:** the only slug generator in the system strips every character outside `[a-z0-9]`. It
mangles accented Latin today and it hard-blocks Persian and CJK entirely. #459's framing —
_"T45.2b decides transliterate-or-leave; doing it well per script is its own piece of work"_ — is
right, and the work turns out to include a live defect.

**Personas:** 🌍 i18n · 🎨 Product · 🔍 SEO · 🏷️ White-label

**Current state:** `slugify` (`entry-admin.service.ts:96`), four call sites, one regex.

**Target state:** normalise, transliterate per the instance's declared standard, then slugify;
non-Latin titles produce usable slugs; **accented Latin stops being mangled**; and a slug that
changes on a published entry mints a redirect.

**Sub-tasks:**

- [ ] Unicode normalisation (NFD + combining-mark strip) before anything else — this alone fixes
      `Café` and needs no dependency.
- [ ] Transliteration per Q61.1's answer, behind one function.
- [ ] An instance setting naming the standard, with a default.
- [ ] The collision rule, unchanged from today's, applied to the new output.
- [ ] A `Redirect` on a slug change to a published entry.
- [ ] The empty-result fallback: what a title of only emoji produces.

**Acceptance Criteria:**

1. **Given** `Café Crème`, **then** the slug is `cafe-creme`. Asserted as a stored fixture, because
   this is a **behaviour change on existing content** and it must be visible in review.
2. **Given** a Persian title, **then** a non-empty, URL-safe slug is produced and
   `entry.slug_needs_alnum` is not thrown.
3. **Given** a CJK title, **then** the same. If the chosen standard cannot romanise it, the fallback
   is defined and tested — not an exception.
4. **Given** a title that produces nothing at all (emoji only), **then** the failure is the existing
   one and the message is unchanged, so a caller's handling still works.
5. 🔍 **Given** a published entry whose slug changes, **then** a `Redirect` from the old slug is
   created — and a test walks the old URL to the new one. **D61.4.**
6. **Given** an existing entry, **then** nothing is re-slugged automatically. Existing slugs are data;
   a migration that "fixes" them silently breaks every link that already exists.
7. **Given** two titles that transliterate to the same slug, **then** the existing collision suffix
   applies unchanged.
8. **Given** the setting changed, **then** already-stored slugs are untouched (AC 6) and only new
   ones use the new standard — with the merge request stating that an instance switching standards
   mid-life has two vintages of slug, which is correct and must not be "tidied".
9. 🔒 **Given** a hostile title (100 kB, mixed scripts, RTL override marks), **then** the output is
   bounded in length and contains no bidirectional control characters.

**Definition of Done:**

- [ ] All ACs verified by tests
- [ ] AC 1 and AC 6 together — the fix applies forward and never rewrites history
- [ ] If a dependency is added, its licence, size and maintenance state recorded
- [ ] Green gate; no AI trace

**Test notes:** AC 1 is a change to current behaviour on the current client's content. Lead the merge
request with it.

**Risks / edge cases:** AC 9's RTL override marks in a URL are a spoofing vector, not a cosmetic
issue.

---

### T61.3 — Provider fallback, reusing M41's shape (#460) `effort:M` · deps: none

**Goal / why:** `resolveProviderFor(purpose)` returns one provider. If it is down, translation and
every assist action are down. M41 solved exactly this for notification channels — ordered routes with
position 0 as the primary (`notifications/event-admin.service.ts:37`) and a breaker on consecutive
classified outages (`notifications/limits.ts:97`). #460's own words: **reuse rather than parallel.**

**Personas:** ⚙️ DevOps · 💳 Finance · 🏗️ Architecture

**Current state:** one provider per purpose. `invokeProvider` already classifies every failure into an
`errorClass` and records it — **the input a fallback decision needs already exists.**

**Target state:** an ordered provider list per purpose, a breaker per provider, and a **failover rule
keyed on the error class**.

**Sub-tasks:**

- [ ] The ordered list, on M41's route shape.
- [ ] The breaker, on M41's counter.
- [ ] The failover classification table — one row per `errorClass`, each saying fail over or do not.
- [ ] Ledger rows for **every** attempt, so a failover's true cost is visible.
- [ ] An ops alert when the primary opens its breaker.

**Acceptance Criteria:**

1. **Given** a primary that fails with an availability class, **then** the secondary is tried and the
   call succeeds.
2. 🔴 **Given** a primary that refuses (rate-limited, content refused, quota exhausted), **then** the
   secondary is **not** tried — the refusal is the answer, and failing over pays twice for it. Each
   non-failover class is named in a test. **D61.3.**
3. 🔴 **Given** any failover, **then** **both** attempts are in `ModelUsage` — the failed one with its
   class and the successful one with its cost. A failover that hides a doubled spend is exactly the
   defect the no-ceiling policy cannot tolerate.
4. **Given** consecutive classified outages past the threshold, **then** the provider's breaker opens,
   subsequent calls skip it without paying, and it half-opens on the documented schedule.
5. **Given** the breaker opening, **then** an ops alert fires once, not per call.
6. **Given** every provider in the list unavailable, **then** the error is the same shape as today's
   single-provider failure — a caller's handling does not change because a fallback exists.
7. **Given** the fallback machinery, **then** it is M41's — asserted structurally, or the merge request
   names each capability that could not be shared and why.
8. 🔒 **Given** a failure, **then** no provider's own error text reaches a log, an alert or a ledger
   row. M45's rule, re-asserted here because a fallback path is a new place to leak it.

**Definition of Done:**

- [ ] All ACs verified by tests
- [ ] AC 2's classification table in the merge request, one row per `errorClass`
- [ ] AC 3 sabotage-verified — remove the losing attempt's row and watch a test name the missing spend
- [ ] Green gate; no AI trace

**Risks / edge cases:** fallback is a spend multiplier. AC 2 and AC 3 are the only things that keep it
from being one silently.

---

### T61.1 — Translation memory (#451) `effort:M` · deps: none

**Goal / why:** the largest single cost reduction available. The same string — a size label, a
material name, a shipping note — is bought from the provider every time it appears.

**Personas:** 💳 Finance · 🌍 i18n · 🗄️ Data

**Current state:** nothing reuses anything. `runTranslationJob` (`translate-job.service.ts:257`)
calls the provider per field, with `MAX_PROVIDER_ATTEMPTS = 3`.

**Target state:** a store of approved source→target units; an exact match is served from it, recorded
as such, and never sent to a provider.

**Sub-tasks:**

- [ ] The model, its registries, and its retention.
- [ ] The lookup key — see AC 2; this is the whole design.
- [ ] Population from approved translations, not from every machine output.
- [ ] The ledger row (D61.2).
- [ ] Invalidation, including on a glossary change (T61.2 AC 5).
- [ ] An operator read: what the memory holds and what it has saved.

**Acceptance Criteria:**

1. **Given** a segment already in memory for this source and target locale, **then** the provider is
   **not called** — asserted by counting provider calls, not by inspecting the returned string.
2. 🔴 **Given** the lookup key, **then** it includes source locale, target locale, the **normalised**
   source text, and a **context discriminator**. Without context a memory is wrong: the same source
   word translates differently in different fields, and a shared memory would propagate one field's
   choice into every other. The discriminator's granularity is stated and defended.
3. 🔴 **Given** a memory hit, **then** a `ModelUsage` row is written with `costMinor: 0` and an outcome
   that distinguishes _served from memory_ from _the provider answered_. **D61.2.**
4. **Given** the operator read, **then** it reports what was avoided over a window, in money, derived
   from the ledger and not from a counter maintained beside it.
5. **Given** a translation edited by a human after being machine-produced, **then** the **edited**
   version is what enters memory. A memory populated with unreviewed output propagates errors at
   scale, which is the failure mode that makes translation memories distrusted.
6. **Given** a stored unit whose source has since changed, **then** it is not served — invalidation is
   by key, so a changed source is a different key and no explicit invalidation is needed. Asserted,
   because it is the property that makes the design safe.
7. 🔒 **Given** a memory shared across organisations, **then** either it is scoped per organisation, or
   the decision to share is explicit and recorded. **A shared memory leaks one tenant's copy into
   another tenant's page** — this is the security question of the task, and the default must be
   scoped.
8. **Given** a very large memory, **then** lookup is indexed and bounded; a hash of the normalised
   source is the key, never a scan.

**Definition of Done:**

- [ ] All ACs verified by tests
- [ ] AC 1 asserted by call count
- [ ] 🔒 AC 7 answered explicitly, defaulting to scoped
- [ ] AC 3 and AC 4 present — without them the milestone cannot show it worked
- [ ] Green gate; no AI trace

**Risks / edge cases:** AC 2 is the task. A context-free memory is cheap, feels correct in testing,
and produces its first wrong translation only once two surfaces share a word.

---

### T61.2 — Glossary and do-not-translate terms (#452) `effort:M` · deps: none

**Goal / why:** brand names, material names and model designations must survive translation intact.
The issue estimates S; it is M, because the interaction with T61.1 (AC 5) and with providers that
have no glossary feature is where the work is.

**Personas:** 🎨 Product · 🌍 i18n · 🏷️ White-label

**Target state:** a per-instance glossary — terms that must not be translated, and terms with a fixed
target per locale — applied on the way out and **verified on the way back**.

**Sub-tasks:**

- [ ] The model, its registries, and a per-organisation scope decision.
- [ ] Application: the provider's own glossary feature where it has one; protected placeholders where
      it does not.
- [ ] Verification of the returned text.
- [ ] Interaction with T61.1's memory.
- [ ] Admin CRUD, and import from a file.

**Acceptance Criteria:**

1. **Given** a do-not-translate term in the source, **then** it is present, unchanged, in the output —
   asserted on the **returned** text, not on the request. A provider that ignores a glossary hint is
   the case this AC exists for.
2. **Given** a provider with no glossary feature, **then** the term is protected by substitution and
   restored afterwards, and the restoration is exact — including when the provider moved it,
   duplicated it, or changed the surrounding punctuation.
3. **Given** a term the provider mangled anyway, **then** the outcome is recorded and surfaced; the
   translation is not silently accepted as correct.
4. **Given** a glossary term with a fixed target, **then** that target appears.
5. 🔴 **Given** the glossary changes, **then** memory units (T61.1) produced under the old glossary are
   invalidated or marked stale — otherwise the memory serves pre-glossary text forever and the
   glossary appears not to work.
6. 🔒 **Given** a glossary, **then** it is scoped per organisation by default; a shared glossary is a
   tenant's brand vocabulary leaking into another's content.
7. **Given** overlapping terms (`Quark` and `Quarkino`), **then** the longest match wins and the rule
   is tested.
8. **Given** a term containing regex metacharacters or RTL marks, **then** substitution is safe.

**Definition of Done:**

- [ ] All ACs verified by tests
- [ ] AC 1 and AC 2 asserted on returned text
- [ ] 🔒 AC 6 answered, defaulting to scoped
- [ ] Green gate; no AI trace

**Risks / edge cases:** AC 5 is the interaction nobody plans for and it makes the glossary look
broken.

---

### T61.4 — Suggestion quality, as data (#457) `effort:S` · deps: none

**Goal / why:** `USAGE_OUTCOMES` says whether the **call** succeeded. Nothing says whether the
**answer** was kept. The issue is right that accepted / edited / discarded is _"the only honest
measure of whether an action is worth its cost"_ — and it is the missing half of a ledger that
already knows the cost exactly.

**Personas:** 💳 Finance · 🎨 Product · 📊 Data

**Current state:** `ModelUsage` carries purpose, provider, action, target, units, cost, outcome. The
outcome is about the transport.

**Target state:** a verdict recorded against the usage row when the operator acts — **accepted**,
**edited**, **discarded** — plus an edit distance where an edit happened.

**Acceptance Criteria:**

1. **Given** a suggestion accepted unchanged, edited, or discarded, **then** the verdict is recorded
   against the originating `ModelUsage` row.
2. 🔴 **Given** the verdict, **then** it is a **separate axis** from `outcome` — a call that succeeded
   and produced a discarded answer is `OK` **and** `discarded`, and neither collapses into the other.
   Reusing `outcome` would destroy the cost data the ledger already holds.
3. **Given** a suggestion nobody acts on, **then** the verdict is absent and reported as _unknown_ —
   never inferred as accepted. Most suggestions will be unknown and that is the honest answer.
4. **Given** an edit, **then** a similarity measure is recorded, so _"accepted after a comma change"_
   and _"rewritten entirely"_ are distinguishable.
5. **Given** the report, **then** cost per accepted suggestion is derivable per action key — the
   number the milestone exists to produce.
6. 🔒 **Given** the record, **then** it stores the **measure**, not the text. Storing the operator's
   edit stores content that may be personal data and it is not needed for the measure.
7. **Given** a verdict arriving twice, **then** the last one wins and the transition is idempotent.

**Definition of Done:**

- [ ] All ACs verified by tests
- [ ] 🔒 AC 6 present, with the classification recorded in `personal-data.ts`
- [ ] AC 5 demonstrated with a worked figure in the merge request
- [ ] Green gate; no AI trace

**Risks / edge cases:** AC 3 is the honesty of the whole measure. A system that counts silence as
acceptance reports whatever its authors hoped.

---

### T61.6 — Bulk translate from a listing (#454) `effort:S` · deps: T61.1, T61.3

**Goal / why:** twenty entries into three locales as one job. Genuinely small — the bulk registry and
the job machinery exist — **provided it lands after the memory and the fallback**, because bulk is
what turns a per-call weakness into a bill.

**Personas:** 🎨 Product · 💳 Finance

**Acceptance Criteria:**

1. **Given** a selection and target locales, **then** one job is created and its progress is readable.
2. 🔴 **Given** the job, **then** its **estimated cost is shown before it starts** and the operator
   confirms. Sixty translations is the first action in this product that can spend real money in one
   click.
3. **Given** memory hits within the selection, **then** they are served from memory and the estimate
   accounts for them.
4. **Given** a partial failure, **then** the job reports `PARTIAL` using the existing `statusFor`
   vocabulary (`translate-job.service.ts:236`), and successful items are not rolled back.
5. **Given** the same bulk request twice, **then** already-translated targets are not re-bought.
6. 🔒 **Given** the endpoint, **then** it is rate-limited as `metered` and bounded in selection size,
   with the ceiling from a `Setting`.
7. **Given** a provider breaker open (T61.3), **then** the job refuses to start rather than failing
   sixty times.

**Definition of Done:**

- [ ] All ACs verified by tests
- [ ] AC 2 present — this is the task where the absence of a spend ceiling is most visible
- [ ] Green gate; no AI trace

---

### T61.7 — Human review for machine translations (#453) `effort:M` · deps: T61.4

**Goal / why:** M16's content workflow already models review. Routing machine drafts through it is the
natural fit — and it is what makes T61.1 AC 5 (only approved text enters memory) true rather than
aspirational.

**Personas:** 🎨 Product · 🌍 i18n · 🔒 Security

**Acceptance Criteria:**

1. **Given** a machine translation, **then** it enters the existing workflow in a review state — the
   existing one, asserted structurally, not a parallel status field.
2. **Given** review, **then** approving or rejecting produces the T61.4 verdict without the reviewer
   doing anything extra.
3. 🔴 **Given** an unreviewed machine translation, **then** it does **not** enter the memory (T61.1
   AC 5) and does **not** publish — the two properties that make machine translation safe at scale.
4. **Given** an instance that does not want review, **then** it can turn it off, and turning it off is
   a recorded setting rather than an absent feature.
5. **Given** a reviewer, **then** they can see the source, the machine output, and their own edit —
   but the stored record is the measure, not the diff (T61.4 AC 6).
6. 🔒 **Given** review permissions, **then** approving a translation is a distinct grant from
   requesting one — the person who spends is not automatically the person who approves.

**Definition of Done:**

- [ ] All ACs verified by tests
- [ ] AC 1 asserted structurally against M16's workflow
- [ ] 🔒 AC 6 present, and the capability registered per the #691 rule — a permission no grant expands
      to is a gate nobody can pass
- [ ] Green gate; no AI trace

---

### T61.8 — Alt text from the image itself (#455) `effort:L` · deps: none

**Goal / why:** the issue is precise that this is _"a different capability and a different cost
class"_ from alt text derived from surrounding context. It is the only genuinely new provider
capability in this milestone, and it is L because of what sending an image to a vendor means.

**Personas:** 🔒 Security · ♿ Accessibility · 💳 Finance

**Acceptance Criteria:**

1. **Given** an image, **then** alt text is produced in the instance's locale and stored as a
   suggestion, never applied silently over an author's own text.
2. 🔴 **Given** a **private** asset (`Asset.isPrivate`, or a private `UploadPolicy`), **then** it is
   **never** sent to a provider. A case document or an identity photograph leaving the instance is a
   disclosure, and this is the task that could do it by default.
3. 🔒 **Given** any image sent, **then** what was sent is recorded — asset id, provider, and the
   ledger row — so _"which of our images has this vendor seen"_ is answerable.
4. **Given** the cost, **then** it is per-image and per-provider in the ledger, distinguishable from
   text translation, because it is a different unit and a different price.
5. **Given** an unreviewed suggestion, **then** T61.7's rule applies — it does not publish.
6. **Given** the feature, **then** it is behind its own flag, off by default, and enabling it is an
   explicit act with the disclosure implication in the setting's description.
7. ♿ **Given** generated alt text, **then** it is marked as machine-generated in the record, so an
   accessibility audit can tell it from human-written text.
8. **Given** a decorative image, **then** empty alt text is a valid, expressible outcome — not every
   image should get a description.

**Definition of Done:**

- [ ] All ACs verified by tests
- [ ] 🔒 AC 2 is the security property and is **sabotage-verified**: remove the private check and watch
      a test name the asset that left
- [ ] AC 3's record reviewed as a disclosure log
- [ ] Green gate; no AI trace

**Risks / edge cases:** AC 2 is the whole risk of this task and the reason it is L. Every other AC is
ordinary work.

---

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-61.1 — Fuzzy matching in the memory.** Only once exact matching is in production and the
  ledger shows what it saved, so the marginal value of fuzzy is measurable rather than assumed. Needs
  a similarity index, a threshold and a penalty table. · effort L
- **IDEA-61.2 — A memory shared across instances, by consent.** Powerful for a white-label operator
  with many similar shops, and directly opposed to T61.1 AC 7. It is a product decision, not a
  feature. · effort M
- **IDEA-61.3 — Per-provider quality scoring.** Once T61.4 exists, "which provider's suggestions get
  kept" is answerable, and T61.3's ordering could follow it rather than a fixed list. · effort M
- **IDEA-61.4 — Glossary from the catalogue.** Brand and material names largely already exist as
  taxonomy terms; deriving a first glossary from them beats typing one. · effort S
- **IDEA-61.5 — Retranslate on source change.** The memory knows the source of every unit; a changed
  source could enqueue a retranslation instead of silently leaving a stale translation published.
  · effort M

---

## Risks & open questions

1. ✅ **Q61.1 — answered 2026-09-04.** Recorded as **D61.5** below: two stages, and only the second
   one needs a choice.
2. ✅ **Split out and filed.** The accented-Latin half is now its own `priority::high` bug, because it
   needs no standard, no dependency and no setting — NFD normalisation fixes it — and it is live on
   the current client's Italian content. It can ship whether or not this milestone runs. T61.5 keeps
   the per-script work.
3. 🟡 **T61.1 AC 7 and T61.2 AC 6 are the same question twice**: is a tenant's language data theirs?
   The recommended default is yes — scoped — and the owner should confirm it once for both, because
   reversing it later means migrating data that has already mixed.
4. 🟡 **T61.3 makes spend multiplicative** in a system with a deliberate absence of a hard ceiling.
   AC 2 and AC 3 are what keep that visible. If either is cut, the fallback should be cut with it.
5. **T61.8 sends customer images to a third party.** It is off by default and behind its own flag, and
   that should stay true even if every other automation feature is on by default in some instance.
6. **The panel is the consumer for T61.4 and T61.7** and does not exist yet (M31/M32). Both are
   designed to be complete at the API — a verdict that can only be recorded by a screen nobody has
   built is a measure that stays empty.
