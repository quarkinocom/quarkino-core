# Milestone M45 — Content Automation & AI (task breakdown)

> Status: **BUILT, 2026-08-31.** All fifteen sub-tasks are implemented on
> `feat/m45-content-automation-ai`; see `docs/mr/feat-m45-content-automation-ai.md`. T45.0a was
> answered by the owner during the build and is recorded as **D45.4**, which changed the shape of
> T45.2a and T45.3d: there is no hard spend ceiling, and the controls are the kill switch, the rate
> limits, the usage ledger and two alerts.
>
> The one thing NOT built: the domestic provider itself. D45.4 leaves it as a known-open item, and
> the design's whole point is that it lands as an `AutomationProvider` row with no code change.
>
> The rules the milestone leaves behind are in `docs/content-automation.md`; this document is the
> plan it was built to.
>
> Issues #100–#103 are the **product scope** and stay as written. This is the **engineering cut**,
> numbered `T45.<n><letter>`, where `<n>` matches the product-scope task it expands.

## Recap — goal (from → to)

- **From:** a multilingual foundation that makes translation _possible_ rather than _easy_. Sisters
  are linked by `translationGroupId` through
  [src/services/content/entry-translation.service.ts](../../src/services/content/entry-translation.service.ts),
  `src/services/i18n/coverage.service.ts` reports coverage, and every translation is typed by a
  person. There is no plain "duplicate this entry", even though the translation path already clones
  blocks, spec values, references, terms, URL keys and versions. And there is no generation capability
  anywhere.
- **To:** duplication as a first-class operation that carries everything; translation into missing
  locales as a background job producing reviewable drafts; and a small, closed set of assist actions
  that suggest and never write.

**Effort:** L. **Deps:** M28 multilingual content (done), M35 T35.1 (copy and translatability
behaviour belong on the shared field registry, not in a copier's switch statement).
**Related:** M44 T44.5 — a duplicated entry with children is a question this milestone must answer.

## What the Quark precedent actually shows

Two modules, and both are more useful as warnings than as models.

### `PostReplicationService` — the right idea with the wrong extensibility

It exists, it is transactional, and it does the job: `copier($sourcePost, $count, $only)` and
`syncAllLocales($sourcePost, $force, $only)`, the latter dispatching translation jobs when
auto-translation is enabled. That much confirms T45.1 and T45.2's shape — a copier and a locale sync,
both wrapped in a transaction, with the translation dispatched as a job behind a feature flag.

But **`fillFeaturesData` delegates to a private method per feature**: `imageFeature`,
`headerImageFeature`, `customFieldFeature`, `albumsFeature`, `ShortLinkFeature`, `categoriesFeature`,
`tagsFeature`, `specsFeature`, `relationPostsFeature`, `marketTaggingFeature` — ten hardcoded methods
in one service.

🔴 **This is the exact failure #100 predicts.** Adding a feature means editing this service, and
_forgetting_ to means every duplicate silently drops it, with no error and no test that would notice.
T45.1b's registry-declared copy behaviour with a boot-time guard is the counter-design, and the
precedent is the evidence that it is needed rather than fastidious.

Worth taking from it: `$force` (overwrite existing translations or not) and `$only` (limit to specific
locales) are both real parameters that a caller genuinely needs, and the whole replication running
inside one `DB::transaction` is the right shape.

### `Modules/AiAssistant` — what "bolted on late" looks like

The entire module is one table: `threads(uuid, session_id, thread_id, user_id, message_count)` where
`thread_id` is commented **"OpenAI thread ID"**. `Jobs/` is empty. `Config/config.php` is empty. There
is no usage record, no cost field, no per-action definition, no audit, no kill switch.

🔴 **Two refusals.** It is a **free-form chat thread** — precisely the "unbounded surface with
unbounded cost and unbounded output" #102 rules out, and the reason T45.3a builds a closed registry of
declared actions instead. And the schema names one vendor's concept, so the provider is not behind a
seam; it is in the table. T45.2a and T45.3a both put the provider behind an interface, as the payment
and shipping providers already are here.

The absence is also informative: a module for calling a model, with **no record of what it cost**. A
metered external dependency with no usage accounting is how a bill arrives unexplained.

## Entry criteria

- [ ] **Owner gate T45.0a** — the provider, the cost ceiling, and whether generated content may ever
      publish without review. #103 names all three, and the third is a product-integrity decision.
- [ ] M28 multilingual content (done).
- [ ] M35 T35.1 merged — copy and translatability are field-type properties and belong on the shared
      registry. Without it, T45.1b and T45.2b become a switch statement, which is the precedent's
      mistake.
- [ ] Owner approves this breakdown.

## Exit criteria — the milestone DoD

1. Duplicating an entry reproduces every field, block, relation, term, spec value and attachment —
   and a field type with no declared copy behaviour **fails at boot** rather than being silently
   dropped.
2. There is **one** copier. The translation path is refactored onto it.
3. An entry can be translated into its missing locales as a background job, per field, retryable,
   with no partial write.
4. Machine-produced content is always marked, always lands as a draft, and **never publishes itself**.
5. Every model invocation is bounded by a cost ceiling, rate-limited, killable and audited with its
   usage.
6. No assist action sends a field it did not declare — asserted per action.
7. Green gate on every commit; no AI trace.

## Task dependency order

```
T45.0a (owner gate: provider, ceiling, publish policy)
   │
T45.1a  the duplication service + copy-scope contract
   ├── T45.1b  copy behaviour per field type, guarded at boot
   │      └── T45.1c  refactor the translation path onto one copier
   └── T45.1d  provenance + the endpoint and bulk surfaces
   │
T45.2a  the translation provider seam + cost ceiling
   ├── T45.2b  declared translatability per field type
   │      └── T45.2c  the translation job
   │             ├── T45.2d  marking, source revision, draft-only
   │             └── T45.2e  staleness + coverage
   │
T45.3a  the assist-action registry
   ├── T45.3b  explicit input construction + the leak guard
   ├── T45.3c  suggestion-only delivery + marking
   ├── T45.3d  ceiling, rate limits, kill switch, audit
   └── T45.3e  brand voice as configuration
```

## Effort roll-up

| Task   | Effort       | Task   | Effort |
| ------ | ------------ | ------ | ------ |
| T45.0a | S (decision) | T45.2c | L      |
| T45.1a | L            | T45.2d | M      |
| T45.1b | M            | T45.2e | M      |
| T45.1c | M            | T45.3a | M      |
| T45.1d | S            | T45.3b | M      |
| T45.2a | M            | T45.3c | M      |
| T45.2b | M            | T45.3d | M      |
|        |              | T45.3e | S      |

**2 L + 10 M + 3 S.** T45.1 is useful on its own and has no external dependency — it should ship
first and separately.

---

### T45.0a — Owner gate: provider, ceiling and publish policy `effort:S` · deps: none

**Goal / why:** #103's own entry criterion, and the third part of it is not a scheduling question.
"May machine-produced content ever publish without review" decides whether this milestone can put
anything in front of a customer.

**Personas:** 📊 Product · 🔒 Security · 💰 Finance

**Current state:** no provider, no spend, no policy. Payment and shipping providers are already behind
registries with secret-boxed credentials, which is the established shape for an external vendor here.

**Target state:** a written decision naming the translation provider and the generation provider (they
may differ), the monthly cost ceiling and what happens at it, and the publish policy — with the
recommendation being **never publish without review**, since a mistranslated product description on a
luxury storefront is a brand incident and a mistranslated legal note is worse.

**Affected files (likely):** `docs/milestones/commerce-decisions.md`, this document.

**Sub-tasks:**

- [ ] Name the provider(s) and confirm the data-processing position — content leaves the system.
- [ ] Cost ceiling, and the behaviour at it: refuse, or warn and continue.
- [ ] Publish policy for machine output.
- [ ] Which content is **never** sent to a provider — #103 already excludes tax notes and legal copy.
- [ ] Whether assistive generation (T45.3) is in scope at all, or only translation.

**Acceptance Criteria (AC):**

1. Given the decision, then T45.2a's and T45.3d's ceilings are written against a real figure.
2. Given the publish policy, then T45.2d's draft-only behaviour is either confirmed or explicitly
   overridden — and if overridden, the override is bounded to named content types.
3. Given the never-send list, then T45.2b's translatability declarations mark those fields
   non-translatable at the registry level.
4. Given T45.3 out of scope, then it is recorded as deferred rather than left ambiguous.
5. Machine-produced content NEVER publishes without a human action attributed to a named user
   (D45.1); there is no setting that relaxes this, because a setting that exists is eventually on.
6. Given machine output, then it lands in draft or pending-review and its only exit is a human
   transition — asserted as a state-machine test that enumerates every transition, not as a policy note.
7. Given an attempt to publish machine output programmatically, then it is refused with a keyed error
   naming the state, at the service rather than only at the route.

**Definition of Done (DoD):**

- [ ] The owner has decided, in writing
- [ ] T45.2 and T45.3 rewritten against it
- [ ] No code written under this task

**Test notes:** none — this task's output is a decision.

**Risks / edge cases:** sending content to an external provider is a data-processing decision with a
legal dimension, not only a technical one. It belongs in the same document as the other commerce
decisions.

---

### T45.1a — The duplication service and its copy-scope contract `effort:L` · deps: none

**Goal / why:** most of the machinery already exists and is reachable only through translation.
Exposing it properly is the cheapest genuinely useful thing in this milestone.

**Personas:** 📊 Product · 🗄️ Data · 👨‍💻 DX

**Current state:** `entry-translation.service.ts` creates a sister entry, optionally cloning the source
as a starting draft, and already handles blocks (`listBlocksByEntry`, `addBlock`), spec values
(`replaceEntrySpecValues`), references (`syncEntryReferences`), terms (`syncEntryTerms`), URL keys and
versioning. There is no plain duplicate — copying a piece within the same locale means recreating it
by hand.

**Target state:** a first-class duplication service callable from an endpoint, a bulk action, a job or
a script, with the **copy scope declared per concern** — fields, blocks, terms, specs, attachments,
references, prices — so a caller can copy a piece without its commerce data when that is what they
mean. Always a draft, never published. The whole copy in one transaction, as the precedent does.

**Affected files (likely):** new `src/services/content/entry-duplicate.service.ts`,
`src/services/content/entry-translation.service.ts`, `src/services/content/content-admin.service.ts`,
`src/routes/admin/content-entries.routes.ts`.

**Sub-tasks:**

- [ ] Duplication service with a declared copy-scope input.
- [ ] Whole copy in one transaction — a partial copy is worse than no copy.
- [ ] Fresh slug and URL key; the collision rule documented.
- [ ] Always a draft, regardless of the source's status.
- [ ] Decide and document what happens to a duplicated entry's **children** (M44 T44.5) — subtree or
      not.
- [ ] `count` and `only`-style parameters where they genuinely help, as the precedent has.

**Acceptance Criteria (AC):**

1. Given an entry with fields, blocks, terms, specs, attachments and references, then the duplicate
   carries all of them — asserted per concern, not in aggregate.
2. Given a copy scope excluding prices, then the duplicate has no price rows and everything else is
   present.
3. Given a duplication that fails partway, then **no** partial entry exists — asserted with an
   injected failure after the blocks are copied.
4. Given a published source, then the duplicate is a draft.
5. Given a slug collision, then the documented rule applies and the result is deterministic.
6. Given an attachment, then it is shared rather than duplicated in storage — asserted by asset count.
7. Given an entry with children, then the documented rule applies and is stated in the response.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** AC1 must enumerate the concerns. "The duplicate looks right" is how the precedent's
missing-feature bug hides.

**Risks / edge cases:** AC6 matters at scale — duplicating a gallery-heavy entry by copying its files
multiplies storage for no benefit.

---

### T45.1b — Copy behaviour per field type, guarded at boot `effort:M` · deps: T45.1a, M35 T35.1

**Goal / why:** the counter-design to the precedent's ten hardcoded feature methods.

**Personas:** 👨‍💻 DX · 🗄️ Data

**Current state:** the translation path handles each concern explicitly, in code. The precedent does
the same thing at larger scale and demonstrates the consequence: a feature added without a
corresponding method is silently absent from every copy.

**Target state:** each field type in the M35 shared registry declares its copy behaviour — copy the
value, regenerate (a slug), point at the same target (a reference), remap, or share (an attachment).
A field type **without** a declared behaviour fails at boot.

**Affected files (likely):** M35's field registry (`define.ts`), `src/services/content/entry-duplicate.service.ts`,
`src/services/content/content-fields.service.ts`.

**Sub-tasks:**

- [ ] `copyBehaviour` on the field-type declaration, with a closed vocabulary.
- [ ] Boot-time guard: every registered field type declares one.
- [ ] The duplication service dispatches on the declaration, never on a type switch.
- [ ] Reference remapping rule — same target, or remapped when the target is itself being copied.

**Acceptance Criteria (AC):**

1. Given a field type registered without a copy behaviour, then **boot fails** — the precedent's
   silent-drop failure is impossible.
2. Given each declared behaviour, then the duplication service produces the declared result —
   asserted per behaviour.
3. Given a new field type added in a test with a declared behaviour, then it copies correctly with
   **no** change to the duplication service.
4. Given a reference whose target is also being copied in the same operation, then the documented
   remapping applies.
5. Given the duplication service, then it contains no per-field-type branch — stated in the MR.
6. A duplicate CARRIES its children (D45.2); a copy that silently drops them is the failure shape this
   AC exists to prevent, because the result looks complete.
7. Given any model, then what a copy does with it is DECLARED by the milestone that owns the model —
   the copier reads declarations and contains no per-model branch.
8. Given a model added without a declaration, then the test fails NAMING it, so a future milestone
   cannot forget by omission.
9. Given a tree deeper than the bound, then the duplicate is REFUSED naming the depth; it is never
   truncated silently.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs updated; no AI trace

**Test notes:** AC3 is the structural promise; AC5 is what stops the switch statement reappearing.

**Risks / edge cases:** without M35 T35.1 this task has nowhere to put the declaration and degrades
into the precedent's design. That is why it is an entry criterion rather than a preference.

---

### T45.1c — One copier: refactor the translation path `effort:M` · deps: T45.1b

**Goal / why:** two copiers drift, and one of them is already written.

**Personas:** 🗄️ Data · 🧪 QA

**Current state:** `entry-translation.service.ts` clones as part of creating a sister. After T45.1a
there would be two implementations of the same operation.

**Target state:** the translation path calls the duplication service with a translation-shaped copy
scope. One copier, one set of behaviours, one place a new field type is honoured.

**Affected files (likely):** `src/services/content/entry-translation.service.ts`,
`src/services/content/entry-duplicate.service.ts`.

**Sub-tasks:**

- [ ] Translation creates its sister through the duplication service.
- [ ] Locale-specific handling stays in the translation path; copying does not.
- [ ] The existing translation tests pass unmodified.
- [ ] The old cloning code removed, not deprecated.

**Acceptance Criteria (AC):**

1. Given the existing translation tests, then they pass **unmodified**.
2. Given a sister created through the refactored path, then it is identical to one created before —
   asserted field by field against a pre-change fixture.
3. Given the codebase after this task, then exactly one copier exists — stated in the MR.
4. Given a new field type, then adding its copy behaviour serves both duplication and translation.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, AC1 with the suite unmodified
- [ ] Green gate; 🔒 security cleared; docs updated; no AI trace

**Test notes:** capture the fixture for AC2 before the refactor.

**Risks / edge cases:** the translation path is load-bearing for the multilingual product. This
refactor should land alone, with the unmodified suite as its evidence.

---

### T45.1d — Provenance and the surfaces `effort:S` · deps: T45.1a

**Goal / why:** where a duplicate came from, and how an editor actually invokes it.

**Personas:** 📊 Product · 🎨 Admin experience

**Current state:** neither exists.

**Target state:** the copy records its origin entry and the actor; and duplication is reachable from
an endpoint, from the existing bulk-action registry (`src/services/admin-bulk/entries.bulk.ts`), and
programmatically.

**Affected files (likely):** `prisma/schema.prisma` + migration,
`src/services/admin-bulk/entries.bulk.ts`, `src/routes/admin/content-entries.routes.ts`,
`src/services/history/` (M37).

**Sub-tasks:**

- [ ] Origin entry and actor recorded on the copy.
- [ ] Endpoint with the copy scope as its body.
- [ ] Bulk duplication through the existing registry.
- [ ] Change history on the created entry naming its origin.

**Acceptance Criteria (AC):**

1. Given a duplicate, then its origin entry and the acting operator are recorded and readable.
2. Given a bulk duplication of ten entries, then it is one request and each copy records its own
   origin.
3. Given the origin entry later deleted, then the copy survives with its provenance recorded rather
   than dangling.
4. Given a duplication, then change history records it.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** AC3 decides whether provenance is a foreign key or a recorded value; it is the latter.

**Risks / edge cases:** none large.

---

### T45.2a — The translation provider seam and the cost ceiling `effort:M` · deps: T45.0a

**Goal / why:** an external, metered vendor goes behind an interface with a budget — the shape payment
and shipping providers already use here, and the shape the precedent's AI module does **not**.

**Personas:** 🌍 i18n · 🔒 Security · 💰 Finance

**Current state:** no provider integration of any kind.
`src/services/payments/providers/registry.ts` and the shipping carrier seam are the established
patterns, including secret-boxed credentials never returned by any endpoint.

**Target state:** a translation provider interface with at least one implementation; credentials
secret-boxed; a cost ceiling per period and a per-run budget; a kill switch that stops everything
immediately; and usage recorded per call — because a metered dependency with no usage accounting is
how a bill arrives unexplained.

**Affected files (likely):** new `src/services/i18n/providers/{registry,types}.ts` and an
implementation, `prisma/schema.prisma` + migration (usage), `src/services/settings/`,
`src/services/features/`.

**Sub-tasks:**

- [ ] Provider interface: translate a batch of strings with a source and target locale, returning
      per-string results and a usage figure.
- [ ] Credentials secret-boxed, never returned.
- [ ] Usage record per call: actor or job, characters or tokens, cost class, provider.
- [ ] Period ceiling and per-run budget, with the behaviour at the ceiling from T45.0a.
- [ ] Kill switch through the existing feature system.

**Acceptance Criteria (AC):**

1. Given credentials, then they are secret-boxed and no endpoint returns them — asserted by a payload
   scan.
2. Given a call, then a usage record exists with the actor, the volume and the provider.
3. Given the period ceiling reached, then the documented behaviour applies and is asserted.
4. Given the kill switch on, then no call reaches the provider — asserted by invocation count.
5. Given a provider error, then it is classified and no secret appears in the message or the log.
6. Given a second provider registered, then it is selectable with no change to the calling code.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, the provider faked at the HTTP boundary
- [ ] Green gate; 🔒 **security cleared**; docs updated; no AI trace

**Test notes:** never call a real provider in a test.

**Risks / edge cases:** the ceiling must be enforced **before** the call, not after it returns a usage
figure, or the last call always overshoots.

---

### T45.2b — Declared translatability per field type `effort:M` · deps: T45.2a, M35 T35.1

**Goal / why:** #101 says it plainly: translatability is **declared, not guessed**. A slug, a
reference and a numeric field each need a different answer, and a field marked non-translatable must
never reach a provider at all.

**Personas:** 🌍 i18n · 🔒 Security · 🗄️ Data

**Current state:** `src/services/i18n/translation-store.ts` handles mapping-style translations for
non-entry strings behind a **registry allow-list**, which is exactly the right instinct and the
precedent to extend. Entry fields have no such declaration.

**Target state:** `translatability` on each field type in the M35 registry — translate as text,
translate preserving structure (rich text), transliterate, copy verbatim, or **never send**. Sits
beside `copyBehaviour` from T45.1b, with the same boot-time guard.

**Affected files (likely):** M35's field registry, `src/services/i18n/`,
`src/services/content/content-fields.service.ts`.

**Sub-tasks:**

- [ ] `translatability` on the field-type declaration, closed vocabulary, boot-guarded.
- [ ] Rich text translated with its structure preserved — blocks and marks survive.
- [ ] Slug handling: transliterate or leave, per configuration.
- [ ] `never_send` honoured absolutely, including for the field types T45.0a's list names.
- [ ] Per-entry override where a content type needs one, without weakening the never-send rule.

**Acceptance Criteria (AC):**

1. Given a field type with no declared translatability, then **boot fails**.
2. Given a `never_send` field, then its content is not included in any provider request — asserted by
   inspecting the outgoing payload, not by trusting the caller.
3. Given rich text translated, then its structure is preserved and no block is lost.
4. Given a reference or numeric field, then it is copied rather than translated.
5. Given a slug, then the configured behaviour applies and the result is a valid slug.
6. Given a per-entry override, then it can restrict but never widen a `never_send` declaration.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 **security cleared** — AC2 is a data-egress control
- [ ] Docs updated; no AI trace

**Test notes:** AC2 by inspecting the outgoing payload is the only assertion that actually proves it.

**Risks / edge cases:** rich text is where structure is lost. Translating the serialised form and
hoping is the shortcut; translating the text nodes and reassembling is the work.

---

### T45.2c — The translation job `effort:L` · deps: T45.2b

**Goal / why:** the operation itself — per field, retryable, and never leaving a sister half done.

**Personas:** 🌍 i18n · ⚙️ DevOps · 🗄️ Data

**Current state:** no automation. `entry-translation.service.ts` and
`src/services/i18n/admin-translate.service.ts` handle the validated write side, which is what the job
must write **through** rather than around.

**Target state:** given an entry and target locales, produce or update sister drafts through the
configured provider, field by field, respecting each field's declared translatability. Retry with
backoff for transient failures, a failure record per field, and **no partial write** that leaves a
sister half-translated.

**Affected files (likely):** new `src/services/i18n/translate-job.service.ts`,
`prisma/schema.prisma` + migration, `src/lib/queue/queues.ts`, `src/worker.ts`,
`src/services/i18n/admin-translate.service.ts`.

**Sub-tasks:**

- [ ] Job record: entry, source locale, targets, status, per-field results, usage.
- [ ] Batch fields into provider calls to keep cost and latency sane.
- [ ] Write through the existing validated write path, never directly.
- [ ] Retry with backoff for transient failures; terminal failures recorded per field.
- [ ] All-or-nothing per sister: a sister is written complete or not at all.
- [ ] `force` and `only` parameters, as the precedent has.

**Acceptance Criteria (AC):**

1. Given a job for three target locales, then three sister drafts are produced and each is complete.
2. Given a provider failure on one field, then that **sister** is not written partially — asserted by
   checking the sister does not exist or is unchanged.
3. Given a transient failure, then it is retried with backoff and succeeds without duplicating.
4. Given a terminal failure, then it is recorded per field with its reason and the job reports it.
5. Given `force` false and an existing sister, then it is not overwritten; with `force` true, it is.
6. Given the writes, then they go through the validated write path — asserted, so validation cannot
   be bypassed by the job.
7. Given a job run twice, then the outcome is the same and nothing duplicates.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** AC2 is the one that separates this from a loop that writes as it goes.

**Risks / edge cases:** batching fields into one provider call and then failing halfway is the natural
implementation of a partial write. The transaction boundary is per sister, deliberately.

---

### T45.2d — Marking, source revision and draft-only `effort:M` · deps: T45.2c, T45.0a

**Goal / why:** machine output must be identifiable, traceable to what it was made from, and unable to
publish itself.

**Personas:** 📊 Product · 🔒 Security · 🌍 i18n

**Current state:** nothing marks provenance on content.

**Target state:** every machine-translated field or entry marked as such, with the **source locale and
the source revision** recorded, landing as a draft. Publishing requires a human action, unless T45.0a
explicitly overrode it for named content types.

**Affected files (likely):** `prisma/schema.prisma` + migration,
`src/services/i18n/translate-job.service.ts`, `src/services/content/content-admin.service.ts`,
`src/services/content/content-workflow.service.ts`.

**Sub-tasks:**

- [ ] Machine-translated marker at the level T45.0a's policy requires — entry or field.
- [ ] Source locale and source revision recorded.
- [ ] Draft-only enforced in the **service**, not only in the job.
- [ ] The marker cleared or retained on human edit — decided and documented.
- [ ] The marker visible in the panel and in coverage reporting.

**Acceptance Criteria (AC):**

1. Given a machine-translated sister, then it is a draft and no path in the job can publish it —
   asserted by attempting it.
2. Given the sister, then the source locale and source revision are recorded.
3. Given a human editing a machine-translated field, then the documented marker behaviour applies.
4. Given T45.0a's override for a named type, then it is bounded to that type and audited.
5. Given the marker, then it is readable through the API and shown in coverage.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 **security cleared**; docs + OpenAPI updated; no AI trace

**Test notes:** AC1 must attempt publication through the job, not only observe that it does not.

**Risks / edge cases:** the source **revision** is the field that makes T45.2e possible; recording only
the locale makes staleness undetectable.

---

### T45.2e — Staleness detection and coverage `effort:M` · deps: T45.2d

**Goal / why:** a translation is correct until the source changes. Coverage that counts a stale sister
as covered is worse than no coverage.

**Personas:** 🌍 i18n · 📊 Product

**Current state:** `src/services/i18n/coverage.service.ts` reports coverage as presence — the sister
exists or it does not.

**Target state:** a sister whose source has changed since its recorded source revision is **stale**,
coverage distinguishes covered from stale from missing, and an editor can request a re-translation of
only the stale ones.

**Affected files (likely):** `src/services/i18n/coverage.service.ts`,
`src/services/i18n/translate-job.service.ts`, `src/routes/admin/i18n.routes.ts`.

**Sub-tasks:**

- [ ] Staleness derived from the source revision, per field where the marker is per field.
- [ ] Coverage reporting three states, not two.
- [ ] Re-translate only the stale, as a job parameter.
- [ ] A human-authored sister is never marked stale automatically — it is flagged for review, not
      overwritten.

**Acceptance Criteria (AC):**

1. Given a source entry edited after its sister was produced, then the sister reads as stale.
2. Given coverage, then it reports covered, stale and missing separately.
3. Given a re-translation of stale fields only, then untouched fields are not re-sent to the provider
   — asserted by the outgoing payload.
4. Given a **human-authored** sister whose source changed, then it is flagged for review and never
   automatically overwritten.
5. Given a sister brought up to date, then it is no longer stale.
6. The machine-translated marker is PER FIELD (D45.3), never per entry.
7. Given an entry-level answer, then it is DERIVED from the fields rather than stored, so the two can
   never disagree.
8. Given one field corrected by a human, then only that field loses the marker — the rest of the entry
   is still marked, which is the case the per-entry design gets wrong.
9. Given the editor, then "which fields on this page still need a human" is answerable from the
   payload without a second request.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** AC3's payload assertion is also a cost control.

**Risks / edge cases:** AC4 is the one that matters to a translator. Overwriting human work because a
comma changed in the source is the failure mode that gets a feature switched off.

---

### T45.3a — The assist-action registry `effort:M` · deps: T45.0a

**Goal / why:** the counter-design to the precedent's free-form chat thread. A closed set of declared
actions, each with a fixed purpose and a reviewed prompt.

**Personas:** 🎨 Admin experience · 🔒 Security · 👨‍💻 DX

**Current state:** nothing. The precedent's whole AI module is one `threads` table with an OpenAI
thread id and no config, no jobs and no usage record.

**Target state:** a registry — in the same `define`/`registry`/`types` shape used five times here —
where each action declares its key, its inputs, its output field, its permission, its cost class and
its reviewed prompt. The initial set: draft a description from structured fields, summarise a body
into an excerpt, propose alt text, propose SEO title and meta description, suggest taxonomy terms.
**There is no free-form prompt endpoint.**

**Affected files (likely):** new `src/services/assist/{define,registry,types}.ts` and action modules,
`src/authz/capabilities.ts`.

**Sub-tasks:**

- [ ] Definition contract with boot-time guards, mirroring the existing registries.
- [ ] The five initial actions, each with its reviewed prompt held in code.
- [ ] Cost class per action, feeding T45.3d.
- [ ] Provider behind an interface, as T45.2a does — not named in the schema.
- [ ] No endpoint accepts caller-supplied prompt text, at all.

**Acceptance Criteria (AC):**

1. Given the API surface, then there is **no** endpoint accepting a caller-supplied prompt — asserted
   by enumerating the routes.
2. Given an action with a duplicate key, an unknown capability or no declared output field, then boot
   fails.
3. Given each of the five actions, then it runs and returns a suggestion of the declared shape.
4. Given an unknown action key, then it is a 404.
5. Given the provider, then it is behind the interface and swappable without touching an action.
6. Given any generated field, then it carries its provenance and cannot reach a published entry
   without passing through a human-attributed transition (D45.1).

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 **security cleared**; docs + OpenAPI updated; no AI trace

**Test notes:** AC1 is the anti-precedent assertion and should be a route enumeration, not a claim.

**Risks / edge cases:** a "just for testing" free-form endpoint added during development is how the
closed set stops being closed. It should never exist, not even behind a flag.

---

### T45.3b — Explicit input construction and the leak guard `effort:M` · deps: T45.3a

**Goal / why:** an external model receives whatever the prompt includes. What it includes must be a
declaration, not a convenience.

**Personas:** 🔒 Security · 🗄️ Data

**Current state:** nothing. But the system holds customer data, internal remarks (M37), secrets and
private notes, all reachable from an entry's context.

**Target state:** each action declares **exactly** which fields it sends. Anything not declared is not
sent, enforced at construction rather than by review, so customer data, internal remarks and secrets
cannot be included by accident.

**Affected files (likely):** `src/services/assist/`, `src/services/history/` (M37 remarks),
`src/utils/secret-box.ts`.

**Sub-tasks:**

- [ ] Input built from the declared field list only — an allow-list, never a redaction pass.
- [ ] A field marked `never_send` (T45.2b) is refused as an action input at boot.
- [ ] Outgoing payload assertion in tests, per action.
- [ ] Payload size bounded per action.

**Acceptance Criteria (AC):**

1. Given each action, then its outgoing payload contains exactly its declared fields and nothing else
   — asserted **per action** against an entry populated with recognisable extra data.
2. Given an action declaring a `never_send` field as an input, then boot fails.
3. Given an entry carrying an internal remark, then no action's payload includes it.
4. Given an oversized input, then it is truncated per the documented rule or refused — never sent
   unbounded.
5. Given the construction, then it is an allow-list — stated in the MR, because a redaction pass fails
   open.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, AC1 enumerated per action
- [ ] Green gate; 🔒 **security cleared** — this is the milestone's egress boundary
- [ ] Docs updated; no AI trace

**Test notes:** populate the fixture entry with a recognisable secret-looking string and assert its
absence. It is the cheapest possible leak test.

**Risks / edge cases:** AC5's distinction is the whole task. An allow-list that forgets a field sends
less than intended; a redaction pass that forgets one sends a secret.

---

### T45.3c — Suggestion-only delivery and marking `effort:M` · deps: T45.3a

**Goal / why:** output is a starting point. The editor accepts, edits or discards — the system never
writes on its own.

**Personas:** 🎨 Admin experience · 📊 Product

**Current state:** nothing.

**Target state:** the action returns a suggestion to the editor and writes nothing. If accepted, the
value is written through the ordinary validated path and the field is marked machine-assisted.
Nothing published, ever, by this path.

**Affected files (likely):** `src/services/assist/`, `src/routes/admin/`,
`src/services/content/content-admin.service.ts`, `src/services/history/` (M37).

**Sub-tasks:**

- [ ] Suggestion response; no write.
- [ ] Acceptance as a separate, ordinary write through the validated path.
- [ ] Machine-assisted marker on the accepted field.
- [ ] Change history recording that a suggestion was accepted and by whom.
- [ ] Several suggestions per invocation where the action supports it.

**Acceptance Criteria (AC):**

1. Given an action invoked, then **nothing is written** — asserted against a row-count snapshot of
   every table the action could reach.
2. Given a suggestion accepted, then the value is written through the ordinary validated path and
   fails validation exactly as a typed value would.
3. Given an accepted suggestion, then the field is marked machine-assisted and change history records
   the acceptance.
4. Given any path in this feature, then nothing is published.
5. Given a discarded suggestion, then nothing remains beyond the audit and usage record.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; endpoint scenarios + round-trip verification
- [ ] Docs + OpenAPI updated; no AI trace

**Test notes:** AC1's broad snapshot is the same discipline as M42 T42.2b's preview.

**Risks / edge cases:** AC2 matters — a model's output that skips validation is how an invalid value
lands in a field that everything downstream trusts.

---

### T45.3d — Ceiling, rate limits, kill switch and audit `effort:M` · deps: T45.3a, T45.0a

**Goal / why:** the precedent has a module for calling a model and **no record of what it cost**. That
is the specific thing not to repeat.

**Personas:** 💰 Finance · 🔒 Security · ⚙️ DevOps

**Current state:** no spend controls of any kind, because there is no spend.

**Target state:** a cost ceiling shared with T45.2a's accounting, per-action rate limits, a kill switch
that stops every action immediately, and an audit entry per invocation recording the actor, the
action, the target and the usage.

**Affected files (likely):** `src/services/assist/`, `src/services/audit/audit.service.ts`,
`src/services/settings/`, `src/services/features/`, `src/services/dashboard/widgets/system.widgets.ts`.

**Sub-tasks:**

- [ ] Shared usage and cost accounting with T45.2a — one ledger, not two.
- [ ] Per-action rate limit by actor and by instance.
- [ ] Kill switch through the existing feature system.
- [ ] Audit entry per invocation, with usage.
- [ ] Ops alert as the ceiling approaches, and a spend widget.

**Acceptance Criteria (AC):**

1. Given every invocation, then an audit entry records actor, action, target and usage.
2. Given the ceiling reached, then further invocations are refused with a keyed error and an ops
   notification fires once.
3. Given the kill switch on, then no invocation reaches the provider — asserted by invocation count.
4. Given an actor exceeding the per-action rate limit, then they are refused and others are not.
5. Given translation and assist usage, then both are recorded in the **same** ledger so the ceiling
   covers total spend.
6. Given the spend widget, then it reflects the ledger.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 **security cleared**; docs updated; no AI trace

**Test notes:** AC5 is easy to miss and is the difference between one ceiling and two half-ceilings.

**Risks / edge cases:** a per-actor rate limit without an instance-wide one leaves the ceiling as the
only global control, which is a blunt instrument at the end of a month.

---

### T45.3e — Brand voice as configuration `effort:S` · deps: T45.3a

**Goal / why:** output that reads like a generic model is not usable on a brand-led storefront, and
the fix is configuration rather than a code change per instance.

**Personas:** 📊 Product · 🌍 i18n

**Current state:** nothing.

**Target state:** a per-instance voice configuration — tone, register, terminology preferences, things
never to say — composed into every action's reviewed prompt without the caller being able to supply
prompt text.

**Affected files (likely):** `src/services/assist/`, `src/services/settings/`.

**Sub-tasks:**

- [ ] Voice configuration as settings, per locale where it differs.
- [ ] Composed into the reviewed prompt server-side.
- [ ] Bounded in length; it is configuration, not a prompt-injection channel.
- [ ] A default that produces sensible output when unset.

**Acceptance Criteria (AC):**

1. Given a configured voice, then it is composed into every action's prompt.
2. Given voice configuration attempting to override the action's own instructions, then the action's
   instructions win — asserted, because this is a configuration field that reaches a model.
3. Given no voice configured, then the documented default applies.
4. Given a per-locale voice, then the correct one is used for the target locale.
5. Given the voice field, then it is length-bounded.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs updated; no AI trace

**Test notes:** AC2 is a prompt-injection test against an operator-editable field, and it belongs here
rather than being assumed away.

**Risks / edge cases:** an operator-editable string composed into a prompt is an injection surface,
even when the operator is trusted — a pasted value is not always what the paster thought it was.

---

## Notifications sweep (🔔)

| Trigger                    | To the editor                                    | To ops                         | Task   |
| -------------------------- | ------------------------------------------------ | ------------------------------ | ------ |
| Translation job completed  | Drafts ready for review, with the coverage delta | —                              | T45.2c |
| Translation job failed     | Failed, with per-field reasons                   | Failure detail                 | T45.2c |
| Sisters became stale       | Digest, not per edit — otherwise it is noise     | —                              | T45.2e |
| Cost ceiling approaching   | —                                                | Spend warning, once per period | T45.3d |
| Cost ceiling reached       | Your request was refused and why                 | Ceiling reached                | T45.3d |
| Kill switch engaged        | —                                                | Ops record                     | T45.3d |
| Bulk duplication completed | Completed, with the count                        | —                              | T45.1d |

**Explicit "no notification" decisions:** a single suggestion generated or discarded; a single entry
duplicated; a single field translated within a job.

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-45.1 — Translation memory:** reuse a previously approved translation for an identical string
  rather than paying for it again. The largest single cost reduction available, and the usage ledger
  from T45.2a is what would prove it · target M45 follow-up · effort M.
- **IDEA-45.2 — Glossary and do-not-translate terms:** brand names, material names and model
  designations must survive translation intact. A per-instance glossary passed to the provider ·
  target M45 follow-up · effort S.
- **IDEA-45.3 — Human review workflow for machine translations:** M16's content workflow already
  models review; routing machine drafts through it is the natural fit · target M16 follow-up ·
  effort M.
- **IDEA-45.4 — Bulk translate from a listing:** select twenty entries, translate into three locales,
  one job. The bulk registry and T45.2c make it small · target M45 follow-up · effort S.
- **IDEA-45.5 — Image alt text from the image itself:** T45.3a proposes alt text from context; from
  the image is a different capability and a different cost class · target M45 follow-up · effort M.
- **IDEA-45.6 — Customer-facing AI:** explicitly deferred by #103 — concierge, search assistance. Back
  office first, and the closed-action discipline would have to survive contact with a public
  surface · target — · effort XL.
- **IDEA-45.7 — Suggestion quality feedback:** record accepted, edited and discarded per action, which
  is the only honest measure of whether an action is worth its cost · target M45 follow-up · effort S.
- **IDEA-45.8 — Duplicate as template:** mark an entry as a template so duplication from it is a
  first-class editorial act rather than copying whichever entry looked closest · target M46 ·
  effort S.
- **IDEA-45.9 — Locale-aware slug transliteration:** T45.2b decides transliterate-or-leave; doing it
  well per script is its own piece of work · target M45 follow-up · effort M.
- **IDEA-45.10 — Provider fallback:** M41 T41.2b's classified-failure fallback applied to translation
  and assist providers. Same problem, same solution, and it should reuse rather than parallel it ·
  target M45 follow-up · effort M.

## Decisions taken, 2026-08-30

### D45.1 — Machine-produced content NEVER publishes without a human acting. No exception, no setting.

The document already recommends no, and the recommendation is taken as an absolute rather than a
default, which is the difference that matters: a default is a switch somebody flips at 2am to clear a
backlog.

A mistranslated description on a luxury storefront is a brand incident; #103 already excludes tax and
legal copy because a mistranslated legal note is worse. The asymmetry decides it — the cost of a
review that was not needed is a few seconds, and the cost of a publication that needed one is
unbounded and public.

So machine output lands in a **draft or a pending-review state and cannot leave it except through a
human action attributed to a named user**. There is no configuration to auto-approve, because a
setting that exists will eventually be on. The guard is a state-machine test, not a policy document.

**Folded into:** T45.0a AC5-AC7, T45.3a AC7.

### D45.2 — A duplicate carries its children, and the copy behaviour is DECLARED per model.

Answered together with M46 D46.3, which built the registry this reads. A duplicate that silently drops
children produces a page that looks complete and is not — the worst failure shape, because nothing
reports it.

So: children are carried, and **what a copy does with each model is declared by the milestone that
owns the model**, not decided by a switch statement in the copier. M46 already declares its layout
rows and its templates, and its test fails naming any model it adds without a declaration. M45's
copier reads the declarations; adding a model to the copier is not a change to the copier.

Depth is bounded and the bound is explicit: a duplicate that would exceed it is refused naming the
depth, never truncated silently.

**Folded into:** T45.1b AC7-AC10.

### D45.3 — The machine-translated marker is PER FIELD.

Per field is more useful and more work, and the extra work is the point of the feature. Per entry, one
human-corrected sentence marks the whole entry as reviewed while every other field is still machine
output — which makes the marker mean nothing exactly when somebody starts trusting it.

Per field also gives the editor the only view that helps: which fields on this page still need a human.
The entry-level answer is derived from the fields, never stored separately, so the two can never
disagree.

**Folded into:** T45.2e AC6-AC9.

### D45.4 — T45.0a, answered: multi-provider, no spend ceiling, and a never-send list derived from the erasure map.

Taken to the owner on 2026-08-31 through the coordinating session; parts were already on record.

**The provider is multi-provider, and that is policy rather than a workaround.** The owner's own
words: there are different providers for domestic (Iranian) and foreign services, the system must
be multi-provider for each, and a specific domestic provider's details will be handed over when the
time comes. So the design target is **at least two concrete implementations existing side by side
and selected per configuration row** — not one interface with one implementation behind it, which
is an interface nobody has ever had to satisfy twice. No test calls a real vendor.

**T45.3 is IN SCOPE, all five tasks.** The owner chose building it over deferring it, accepting that
the code sits dormant until a provider is named. The later answer is then configuration rather than
a milestone.

**There is NO hard spend ceiling.** The owner chose usage accounting and alerting over one, **with
the runaway-loop risk put in front of them in writing**. This is recorded that way deliberately: a
future reader who finds a metered external dependency with no spend ceiling will otherwise assume an
oversight and add one, which would be overriding the owner rather than fixing a bug.

**Two alerts, not one**, and the reason belongs here rather than only in a code comment. A
monthly-spend threshold notices a runaway loop **only after it has finished being expensive**; the
rate anomaly — an unusual number of calls in a short window — is the one that catches it while it is
happening. Both go through the notification engine, not a bespoke path. Remove either and the other
does not cover for it.

**The kill switch and the per-actor rate limits are NOT the ceiling under another name.** They are
separate controls that happen also to bound spend, and they must survive a later decision to add a
ceiling. The kill switch is immediate and global — one setting that stops every action at once — and
the rate limits are what actually stops a runaway loop.

**The never-send list is DERIVED, never re-enumerated.** Nothing in these categories leaves the
system: any column `src/services/privacy/personal-data.ts` classifies as a person's; secrets,
credentials, tokens and payment data; content from an organisation the operator cannot read or
restricted to roles they lack (the same both-axes source read T45.1d built, reused rather than
written twice); and whole-database or whole-collection context — an action's input is constructed
explicitly, never scraped. The guard **fails closed on an unclassified column**, so a person column
added by a later milestone is refused by default rather than sent by default — the same shape as
T45.1b's boot failure for a field type with no declared copy behaviour. If a column is person data
for erasure it is person data for egress, and a test asserts the two cannot drift.

**Publication is already settled by D45.1** — machine output never publishes without a human acting,
no exception and no setting. Nothing was reopened.

**Known open item, not a gap:** the specific domestic provider. Its details arrive later and land as
a configuration row; no code changes when they do. That is the whole point of the seam.

**Folded into:** T45.0a (met), T45.2a, T45.3a, T45.3b, T45.3d.

## Risks & open questions

1. **The precedent's copier has ten hardcoded feature methods.** Adding a feature without adding a
   method silently drops it from every duplicate, with no error and no failing test. T45.1b's
   boot-guarded registry declaration is the counter-design, and it is why M35 T35.1 is an entry
   criterion rather than a preference.
2. **The precedent's AI module records no cost.** A metered external dependency with no usage
   accounting is how a bill arrives unexplained. T45.2a's usage ledger is built before the first call,
   not after the first surprise.
3. **A free-form prompt endpoint is unbounded in surface, cost and output.** T45.3a builds a closed
   set of declared actions and T45.3a AC1 asserts no free-form endpoint exists — including one added
   "temporarily" during development.
4. **Content leaves the system.** T45.3b's allow-list construction is the egress boundary, and the
   distinction between an allow-list and a redaction pass is the difference between failing closed and
   failing open.
5. **Open question:** may machine-produced content ever publish without review? The recommendation is
   no. A mistranslated description on a luxury storefront is a brand incident; a mistranslated legal
   note is worse, which is why #103 already excludes tax and legal copy.
6. **Open question:** does a duplicate carry its children (M44 T44.5)? Both answers are defensible and
   only one can be the behaviour.
7. **Open question:** is the machine-translated marker per entry or per field? Per field is more
   useful and more work, and it decides T45.2e's granularity.
