# M61 — Translation & AI Economics

Branch `mhr/m61-translation-ai-economics-0a481d` · database `qc_r7c` / `qc_r7c_test` · Redis 6388 ·
migration block `20260905200000`–`20260905209999` · bundle ids `T30.165`–`T30.169`.

Breakdown: `docs/milestones/M61-translation-ai-economics.md` (approved 2026-09-04). Nine issues:
#702 (live slug defect) + #459 #460 #451 #452 #457 #454 #453 #455. Order: T61.5 → T61.3 → T61.1 →
T61.2 → T61.4 → T61.6 → T61.7 → T61.8.

## T61.5 resolved — the `keep` standard (#459, owner ruling 2026-09-05)

The open finding (Persian is the one script a character-map transliterator cannot do — Arabic
script writes no short vowels, so `تهران` → `thrn` is consonantal noise and no package fixes it)
was ruled on: the third option is **`keep`** — the script survives in the URL. Stored form is the
readable IRI in Unicode NFC (RFC 3987), percent-encoded at the wire (RFC 3986) — Wikipedia's
division. The ruling came with a Persian fold table; the coordinator then **corrected their own
prescribed pipeline** (their step 3, a global NFD + `\p{M}` strip, destroys Persian: `آب` → `اب`
loses the madda, and `ئ`'s canonical decomposition re-injects the Arabic yeh the fold just
removed — a hazard I had independently flagged before implementing). Final pipeline in
`entry-slug.ts` `slugifyKeep`:

NFC → `foldPersian` (Arabic kaf→keheh, Arabic yeh/alef-maksura→Farsi yeh, both digit forms→ASCII,
tatweel+tashkeel drop, ZWNJ→`-`) → **Latin-scoped** accent strip
(`NFD` + `(\p{Script=Latin})\p{M}+`→`$1` + `NFC`) → lowercase/trim → filter
`[^\p{L}\p{N}\p{M}]+`→`-` (**marks kept**) → 255-char cap → **encoded-form cap 255** (whole code
points) → refuse empty or letterless.

Verified row-for-row against the coordinator's measured reference corpus (17 vectors, 3 collision
pairs, the 17-char/92-encoded ratio) — all match.

**Two delegated decisions, taken with reasons:**

1. **`keep` is the DEFAULT.** It is the one value that never destroys information: byte-identical
   to `latin` for ASCII titles, and it differs only where `latin` is already lossy or refuses.
   D61.4 protects stored rows (no re-slug, redirects on change), and an instance seeded `latin`
   before the ruling keeps its recorded choice — the default governs absence, never overrides.
2. **The length bound is on the ENCODED form, 255.** A Persian letter is 2 UTF-8 bytes → 6 chars
   percent-encoded (3-byte scripts → 9), so the 255-character cap alone would admit a
   ~1,380–1,530-character URL. The things the cap protects — the unique index and the URL — both
   see the encoded size. 255 encoded ≈ 42 Persian letters, ampler than any deliberate slug.

**Three implementation findings beyond the prescribed list:**

- **A global mark strip corrupts Cyrillic too, not only Persian and Devanagari** — found by
  sabotage C, not by design. Russian **й** (U+0439) decomposes to и + combining breve, so the
  global strip renders `русский` as `русскии`. The Latin-scoped strip is therefore right for a
  broader reason than the ruling gave: **Latin is the only script in which stripping combining
  marks is correct**, because there the mark is an accent on a letter that survives without it.
  Everywhere else the mark is part of the letter.

- **Devanagari matras are `\p{M}` and mandatory** — a filter that drops marks shreds `हिन्दी` into
  `ह-न-द-...`. The keep filter therefore KEEPS `\p{M}`; Persian's optional marks never reach it
  (the fold drops tashkeel first), and a new letterless-slug refusal stops bare-mark titles.
- **A `Location` header is bytes** — Node refuses non-ASCII outright, so a Persian→Persian
  redirect resolved and then 500'd at the header. `errorHandler.plugin.ts` now encodes at the wire
  boundary (`encodeURI`), and ONLY when the stored target contains non-ASCII — an operator-stored
  pre-encoded ASCII target passes untouched, so nothing double-encodes. Pinned by the
  Persian-redirect-walk integration test.

**🔒 Bidi controls are removed, and the next person to widen the filter needs to know why.** The
corpus row `AC9 hostile ‮txet‬ mixed كلمة` carries a **right-to-left override** (U+202E). A bidi
control surviving into a URL is a display-spoofing vector — the trick that makes a path render
backwards to a reader while resolving to something else — not a formatting nuisance. The filter
drops it because U+202E is category `Cf`: neither `\p{L}`, `\p{N}` nor `\p{M}`, so it becomes a
hyphen and collapses. **That means the security property currently holds by side effect of the
character class**, which is fine as mechanism and dangerous as documentation: anyone widening the
allowed set past `\p{L}\p{N}\p{M}` — to admit `_`, say, or a punctuation range — must not admit
`Cf` with it. The corpus row is the pin; this paragraph is the reason it is there.

**Disclosed, not sabotaged:** the fold's ZWNJ→`-` rule is currently redundant — ZWNJ is category
`Cf`, so the keep filter would turn it into `-` anyway. It stays in the fold because that is where
the RULE lives (the fold is the statement of Persian orthography; the filter's behaviour is a
coincidence of Unicode categories), but a sabotage of that line alone would pass vacuously and is
not claimed. The real guards are sabotages C and D below.

## Position

- **#702 DONE** (`46333e4b`, sabotage-verified). **T61.5 DONE including the `keep` ruling** —
  pipeline, six call sites, setting, both pre-ruling sabotages observed as predicted; the keep
  commit closes #459 (22 unit + 9 integration tests on the slug pipeline, 51-row corpus with a
  `keep` column). **T61.3 DONE** (`23812b48`) + the pin follow-up (`c38c8d48`). **T61.1 DONE** (`c247cc66`).
  **T61.2 DONE** (`6a79c86e`). **T61.4 DONE** (`3655de08`, both sabotages exact, coordinator
  accepted). **T61.6 DONE** (`e2c1192e`, both sabotages exact, coordinator accepted).
  **T61.7 DONE** (`f01f3f72`, both sabotages exact). **T61.8 DONE** (`e6cf6ea9`, both sabotages exact, coordinator accepted; §4k took its ledger line at `e888eba3`). **All eight tasks complete
  including the `keep` ruling — push + MR permission GRANTED** (owner, 2026-09-05; the merge stays
  the owner's). Order: **M62a pushes first** (coordinator signals), then my rebase runs the
  checklist below and the gate becomes `npm run gate`.
- Devanagari note for MR: under `latin`/`strip`, matras are combining marks, so stage-1-first
  strips them (`hnd-shrssk`) — the breakdown mandates normalise-first; consonantal output, same as
  Arabic-script. Deliberate. Under `keep` (the default) they SURVIVE — the keep filter retains
  `\p{M}` and `हिन्दी-शीर्षक` stays whole.

## T61.3 — provider fallback on M41's shape (#460)

**Reuse table (AC 7), per capability:**

| M41 capability                                                         | reused?                         | how / why not                                                                                                                                                                                                                                          |
| ---------------------------------------------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| breaker state machine (open decision, probe recovery, transition-once) | **YES — the same code.**        | Extracted to `src/lib/breaker.ts`; `channel-health.service.ts` now delegates to it (its 5 tests green, unchanged), `provider-health.service.ts` consumes the same three functions. Asserted structurally by name in `test/unit/breaker-reuse.test.ts`. |
| route shape (position 0 = primary, fallbacks in order)                 | **YES — the same shape.**       | `AutomationProvider.position` (default 0, tie-break on `key` = the exact pre-fallback selection, so existing rows resolve unchanged).                                                                                                                  |
| health row (`NotificationChannelHealth`)                               | **shape, not table.**           | `AutomationProviderHealth` mirrors it minus `lastError`; a polymorphic table would couple two domains for a foreign key.                                                                                                                               |
| `lastError` redacted text column                                       | **deliberately NOT copied.** 🔒 | M45's rule is stricter than M41's: no provider text at rest. The row stores `lastErrorClass` only.                                                                                                                                                     |
| alert `reason: error.slice(0,200)` in the ops event                    | **deliberately NOT copied.** 🔒 | Same rule: `automation.provider_down` carries `providerKey` + `errorClass` and nothing the vendor said.                                                                                                                                                |
| breaker settings                                                       | **pattern, own keys.**          | `automation_breaker_threshold` / `automation_breaker_cooldown_seconds`, defaults 5/300 = M41's figures.                                                                                                                                                |

**Failover classification (D61.3), one row per `errorClass`** — the authoritative copy lives as a
doc table on `AUTOMATION_UNAVAILABLE_CLASSES` (`providers/types.ts`), ONE set consumed by both the
failover decision and the breaker's outage counting so the two cannot disagree:

| class                | fails over | why                                                                                                                                                          |
| -------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `transient`          | **YES**    | timeout/5xx — provider unreachable; the second provider answers a question the first never heard                                                             |
| `provider_error`     | **YES**    | the provider malfunctioned                                                                                                                                   |
| `rate_limited`       | no         | a refusal — up, and said "not now"; failing over pays a second vendor for a deferred answer (in-place retry covers it); vendor quota exhaustion lands here   |
| `unauthorised`       | no         | OUR credential is wrong — config fact, not availability; failover would hide a dead credential behind the secondary with no breaker and no alert ever firing |
| `invalid_request`    | no         | content refused; the refusal is the answer (D61.3)                                                                                                           |
| `unsupported_locale` | no         | capability refusal; capability routing is IDEA territory                                                                                                     |

**Removed: the sole-enabled-provider rule** (`assertSoleEnabled`, 409
`automation.provider_already_enabled`, en+fa keys dropped). Its stated reason — "which one runs"
must not need a tie-break — is answered by the ordered route; multiple enabled rows ARE the
feature now. The seam test's refusal case became the route-order case. No HTTP surface exists for
provider CRUD, so no API contract change.

**Breaker-skip ledger stance:** a skipped provider writes NO per-call row (the FAILED rows that
opened it + the one-shot alert already account for the outage); an invocation declined entirely
(every breaker open) writes one `REFUSED`/`breaker_open` row — same precedent as
`feature_disabled`/`not_configured` refusals — and throws `ProviderError("transient")`, a shape
callers already handle (AC 6).

## T61.1 — the translation memory (#451)

**The key (AC 2):** `(organizationId, sourceLocale, targetLocale, context, sourceHash)` —
`context` = `<contentType.key>:<root field key>` (field KIND: per-entry kills reuse, per-position
buys nothing; a block's `items[3].caption` keys as `type:items`), `sourceHash` = sha256/32 of the
NFC-normalised trimmed source (NOT lowercased, NOT whitespace-collapsed — case and spacing are
meaning). Exact matches only (D61.1); fuzzy is IDEA-61.1.

**Population is opt-in and fail-closed** — the one design event of the task. The plan was "capture
inside `clearMachineFieldsChangedBy`"; reading the callers showed **two MACHINE writers go through
`updateEntryForAdmin` with a NAMED operator as actor** (the translate job, the assist apply), so
neither call path nor actor can identify a human edit from below, and a capture-by-default would
have stored the machine's own output as an approval (e.g. any force re-run with unchanged source).
So: `updateEntryForAdmin(..., { humanEdit: true })` declared ONLY by the admin entry controller;
`clearMachineFieldsChangedBy` reads the MACHINE origin rows before deleting and hands them to
`captureUnitsFromHumanEdit` only under that flag + a named-actor check (the `assertHumanPublish`
rule). A machine writer that forgets the flag poisons nothing; a human surface that forgets it
misses an enrichment. Capture digest-verifies the CURRENT source against the origin row's
`sourceHash` (stale pair → not stored, AC 6) and is best-effort (never blocks a person's save).
Root string fields only; nested units arrive with T61.7's review path.

**Serving:** `lookupMemory` before `translateBatch` in `translateOneSister`; only misses go to the
vendor; zero misses = no provider call at all. Served fields are still machine-MARKED with
`providerKey: "memory"` (a serve is an approved translation, not an approval of this sister —
D45.1 publish gate intact). All-or-none sister rule unchanged: if the bought half fails, hits go
down with it and no MEMORY_HIT row is written (a serve that reached no sister saved nobody
anything — D61.2 as refined).

**Ledger:** outcome `MEMORY_HIT`, `providerKey: "memory"`, `costMinor: 0`,
`avoidedCostMinor` frozen at serve time at the primary's current price (`ModelUsage` gains the
column; kept apart from `costMinor` so spend can never sum a saving). All three counters
(`spendByCurrencySince`, `countUsageForActor`, `countUsageSince`) now exclude
`["REFUSED","MEMORY_HIT"]` — no vendor saw either. `memorySavings` derives from the ledger only.

**Endpoints (bundle T30.165, area `admin-translation-memory`):** GET `/admin/i18n/translation-memory/`
(own-org units, #531 paged, NO_FILTERS-declared) and `/savings` (ledger aggregate,
pagination-EXEMPT-declared) — own routes file so T30.63's claimed `i18n.routes.ts` stays another
lane's; `content.*.view`, derived `authenticated-read`, nothing metered.

**⚠️ Shared-registry event — bundle-id contiguity (for the coordinator):** claiming T30.165 with
the map ending at 157 trips `endpoint-bundles.test.ts`'s contiguity gate. Applied its own standing
protocol: **158–159 moved to `SKIPPED_BY_BLOCK_ALLOCATION`** ("M57's block, unused — needed three
of 155–159"; M57 has landed, and the first lane to number past a silent tail is the one that must
explain it) and **160–164 reserved whole in `RESERVED_BY_ANOTHER_LANE`** as the 2026-09-04 round's
other block (I don't know which lane holds it — the entry says so; the self-cleaning assertion
prunes it at that lane's merge). If 160–164 is allocated to nobody, the reservation should move to
the permanent list instead — coordinator to confirm.

**Coordinator confirmed (2026-09-04 ~18:10): 160–164 IS M62a's block.** Merge order is
R7-A → M62a → M61, so two obligations land in MY rebase, not the coordinator's: (1) **delete my
`RESERVED_BY_ANOTHER_LANE` 160–164 block** — by then main carries the real T30.160–164 entries and
the self-cleaning assertion fires on the stale reservation; (2) **keep main's copy of the 158–159
skip entries and drop mine** — M62a writes the identical pair independently, and a duplicated
object key survives a textual merge silently (the M55/M68 TS1117 incident shape).

## T61.2 — glossary & do-not-translate (#452)

**Model:** `GlossaryTerm` (org-scoped own column, `@@unique(org, term)`, `targets Json` =
locale→fixed target, `{}` = keep everywhere) + **`Organization.glossaryRevision Int`** — a counter,
not max(updatedAt), because a DELETE also invalidates and moves no timestamp. Every write
(create/update/delete/import) bumps it in the same transaction; an import bumps ONCE (one change
somebody made, not 500 the file contained). Migration `20260905200200_glossary` (probe-generated,
read: additive column + table only).

**Matching:** case-sensitive literal, regex-escaped (AC 8), `(?<![\p{L}\p{N}])…(?![\p{L}\p{N}])`
boundaries (NOT `\b` — ASCII-minded; `Quark` never fires inside `Quarks`), longest-first
alternation (AC 7, ties lexicographic for determinism).

**Application per ADAPTER, inside the invokeProvider callback** (failover can switch adapters
mid-flight): `supportsGlossary` adapters get `TranslateBatchInput.glossary` hints (matched terms
only); everyone else gets placeholder tokens `⟦n⟧` (n = compiled index, batch-stable so a MOVED
term restores). No adapter declares supportsGlossary today — `http_json`'s documented contract has
no glossary field and declaring it would trust every configured endpoint with a capability it
never promised; the seam + verification path are tested via a fake. **Both paths verify the
RETURNED text** (AC 1): restore is global per token (duplication/movement exact — AC 2); a dropped
token, alien residue, or a hint-ignoring vendor → per-field `glossary_violation`, sister fails
whole, recorded in job results (AC 3). Fixed targets substitute at restore (AC 4).

**AC 5 (🔴 the interaction):** units are STAMPED with the revision at capture
(`captureUnitsFromHumanEdit` reads it), the job loads glossary+revision once per run, and
`lookupMemory` filters `glossaryRevision: { gte: current }` — a glossary change strands old units
(stale, not deleted); a fresh approval under the new revision serves again. Integration-tested
end-to-end by provider call keys. ⚠️ The revision counter is monotonic across test resets (the
root org row survives `resetDatabase`) — revision assertions are RELATIVE (`base + n`), never
absolute; two tests wrote absolute values first and failed on order.

**Endpoints (bundle T30.166, area `admin-glossary`,** `/admin/i18n/glossary`): GET list
(alphabetical, #531, NO_FILTERS-declared), POST, PATCH `/:id`, DELETE `/:id` (404 cross-org — same
answer as a made-up id), POST `/import` (parsed rows as bounded JSON ≤500, upsert by term,
last-row-wins within a file; the M42 transfer framework was considered and rejected as
over-machinery for a vocabulary list). Reads `content.*.view`, writes `content.*.edit`; derived
tiers (read/write); nothing metered — no path here causes a provider call.

## T61.4 — suggestion quality, as data (#457)

**The verdict axis (AC 1/AC 2):** four additive `ModelUsage` columns — `verdict`
(accepted/edited/discarded, null = unknown), `verdictSimilarity`, `verdictAt`, `answerDigests`.
Migration `20260905200300_suggestion_verdicts` (probe-generated, read: additive only). `outcome`
untouched: a call that succeeded and produced a discarded answer is `OK` **and** `discarded`, both
asserted on one row.

**Derived, never claimed:** `recordAnswerVerdict` takes the ORIGINAL suggestion + kept value and
derives accepted-vs-edited itself. The original must sha256/16-match one of the `answerDigests` the
row recorded at call time (`invokeProvider` now returns `usageId` and threads the callback's
digests) — **a claimed original the machine never produced records NOTHING** (AC 3's direction: an
unmeasurable verdict stays unknown; recording "edited, similarity 12" against a fabricated text
would let the client write its own quality figure). Row lookup is `{id, actorId}` — another
operator's row answers as a made-up id does (404, `automation.usage_not_found`).

**The wiring:** the run response carries `usageId`; accept takes optional `usageId` + `suggestion`
provenance (best-effort try/catch AFTER the entry write and audit — a quality record must never
undo an operator's act); a discard is its own explicit act, `POST /admin/assist/suggestions/discard`
(4th route in the assist closed set — carries no prompt-shaped property, `assist-registry` green;
joins existing bundle **T30.84 "The assist actions", 3→4 endpoints; inventory 680→681**). Silence
stays silence: no endpoint infers.

**AC 4/AC 6 (🔒):** similarity = code-point Levenshtein normalised to 0–100 (null past 10k chars —
unmeasured, never truncated). Stored: the verdict word, the figure, the timestamp, the digests.
Never any text — `personal-data.ts`'s ModelUsage entry now records the classification.

**AC 5 worked figure** (from `test/integration/suggestion-quality.test.ts`, exact assertions): four
`draft_description` calls at 120 tokens × 2 000 000 minor/M = **240 minor each**; one accepted
unchanged (similarity 100), one edited ("A wool coat, lined." → "A wool coat, fully lined.",
similarity **76**), one discarded, one unacted. Report row: calls 4 · accepted 1 · edited 1 ·
discarded 1 · **unknown 1 (counted out loud)** · costMinorTotal 960 · **costMinorPerKept
⌈960/2⌉ = 480** · meanEditedSimilarity 76.

**Scope reading (risk note 6, "complete at the API"):** RECORDING is complete over HTTP
(accept provenance + discard). The AC 5 report is "derivable" — `suggestionQualityByAction()` is
the exported, tested derivation; no read endpoint was specified and none was invented here (the
panel's read surface is M31/M32's decision; T61.7 consumes the verdict vocabulary, not the report).

**One existing test updated** (`automation-alerts.test.ts` "never lets an alert failure break the
call it was describing"): it pinned `recordModelUsage`'s old `void` return via
`resolves.toBeUndefined()`, which was only ever a "does not throw". The pin now asserts the NEW
contract — the write survives an alert failure and still reports its row id, which T61.4 makes
load-bearing.

## T61.6 — bulk translation, the estimate before the spend (#454)

**Shape (AC 1/AC 4):** `BulkTranslationRun` (org-scoped own column) as a PARENT over ordinary
`TranslationJob` children — one per entry, through the existing `contentTranslationQueue`
(`TranslationJob.bulkRunId` additive, `SetNull`). No new queue, no bulk-shaped job runner: each
entry keeps its per-field report, its retries and the all-or-none sister rule, so one entry
failing never rolls back another. Run status is DERIVED from children at read time — `RUNNING`
while any child is queued/running, then `statusFor(fullyCompleted, total)` (the existing
vocabulary; a child ending `PARTIAL` leaves the run `PARTIAL`). Migration
`20260905200400_bulk_translation` (probe-generated, read: additive only).

**🔴 AC 2 — the estimate is a record, not copy:** `POST /estimate` prices the selection with the
JOB'S OWN arithmetic — same field collection, same `resolveTargets` sister-skip (now exported),
same `lookupMemory` split, units = SOURCE characters (the exact measure `recordMemoryServe`
prices) at the primary's `pricePerMillionMinor`. `POST /` (start) recomputes server-side and
**freezes the figures on the run row** — tested by changing the price after start and reading the
run. Confirmation is the two-call shape itself; there is no `confirm` flag to forge (a body
carrying one is 400 by #530).

**AC 3:** memory hits are priced APART (`memoryUnits`/`estimatedAvoidedCostMinor`) — tested end
to end: approve one unit, the estimate moves exactly that field's characters from buy to serve.

**AC 5:** `resolveTargets` skips existing sisters; a fully-translated entry gets NO child and is
recorded in `run.skipped` with `already_translated`; an all-skipped selection refuses with
`translation_bulk.nothing_to_do` — tested: repeat buys nothing, and a third fresh entry gets
exactly one job with the two done ones named.

**🔒 AC 6:** start is in `METERED_ENDPOINTS` (the estimate deliberately is NOT — no provider call,
and throttling it pushes operators into starting blind); selection ceiling =
`bulk_translate_max_entries` Setting (code default 50, `getAutomationLimits`), checked at request
time; schema bound 200 is shape only.

**🔴 AC 7:** start checks every enabled provider's breaker BEFORE writing anything: all open → one
400 `translation_bulk.providers_unavailable`, zero run rows, zero child jobs, zero queue entries —
tested with the breaker opened by five recorded failures. The estimate still answers under an
outage: pricing needs no provider to be up.

**Endpoints (bundle T30.167, area `admin-bulk-translate`,** `/admin/i18n/bulk-translate`):
POST `/estimate` (`content.*.view`), POST `/` (`content.*.create` — the single translate's own
precedent: a translation MAKES entries; metered), GET `/:id` (`content.*.view`). Inventory
681→684.

## T61.7 — human review for machine translations (#453)

**AC 1 — the review state is DERIVED, structurally:** a machine translation is a `DRAFT` carrying
MACHINE origin rows — that IS "awaiting review"; no new `EntryStatus` value (the enum is pinned
sorted in the test), no `reviewStatus` column to drift from the truth. The queue is a query over
what D45.3 already records; approving DELETES the rows — the whole-entry form of what a human edit
has always done.

**AC 2 — the verdict is derived on the paying call, the reviewer does nothing extra:**
`EntryFieldOrigin.usageId` (additive, plain id not a relation — survives ledger housekeeping) is
stamped by the translate job on bought marks; memory serves carry none. Approve gathers surviving
machine texts per usage row and hands them to T61.4's `recordAnswerVerdict` as a new
`{kind:"reviewed", keptTexts}` outcome — digest-matched server-side: all bought answers still
standing → `accepted` (similarity 100), some replaced → `edited` (similarity **null** — the
originals are gone by design, unmeasured never made up). Reject records `discarded` with
`viaReview: true`, which folds into the **id-only lookup** — reviewer ≠ requester, so the T61.4
`{id, actorId}` tenancy check would 404 the reviewer on the requester's row (caught while writing
the reject path: the best-effort catch would have swallowed it silently). Both writes stay
best-effort after the operator's act.

**🔴 AC 3 — the two releases happen at approval and nowhere else:** `assertHumanPublish` now
refuses a machine-marked entry with `entry.needs_review` even for a named human (the D45.1
anonymous floor stays first and unconditional); approve → `clearMachineFields` releases publish.
And only approve teaches the memory: every surviving field whose SOURCE still digest-matches
becomes a `TranslationUnit` with **`approvedVia: "review"`** — including nested paths, which the
human-edit capture deliberately skips; a stale pair (source moved since translation) is not a
lesson. Tested end-to-end: same source twice pays twice before approval, is served free after, and
the unreviewed text never appears in a unit.

**AC 4 — off is a recorded setting that only LOWERS this task's addition:**
`translation_review_required` (BOOLEAN, seeded **true**, instance-only — the gate either holds for
the installation or it is not a gate). Own module (`review-settings.ts`) to keep content ↔ i18n
import-cycle-free. Off restores exactly the pre-T61.7 bar: D45.1's named-human floor is asserted
unchanged in the same test.

**AC 5 — the sheet shows, the record measures:** GET `/:id` returns per machine field the source
text (recollected live from the source sister by the job's own `collectTranslatable`), the machine
output as it currently stands, the provider, and `sourceChanged` (live source digest vs the origin
row's `sourceHash` — T45.2e's per-field staleness). The read stores nothing; the reviewer's own
edit goes through the ordinary entry update (which is what makes `edited` derivable).

**🔒 AC 6 — approving is its own grant, proven in both directions:** capability
`translation_review:manage` → resource `translation_review` (group content, actions read+
**`process`** — "advance a workflow — approve"). `grantCovers` is segment-wise, so no `content.*`
wildcard reaches it (the `orders.reopen` precedent): the endpoint test holds a full
`content:manage` admin to a 403 on approve, then a minted-role `translation_review:manage` admin
to a 200 — the #691 rule's "an operator can actually HOLD it" shape. Reads are `content.*.view`
(and the verb grant alone reads nothing — asserted). `SUPER_ADMIN_CAPABILITIES` is a difference,
so the in-code spec picked it up with no pin moved — **and the full suite then caught the half I
had not met**: system-role grants are migration ROWS (#537), and `system-roles.test.ts` refuses a
spec the shipped migrations don't back. Grant migration
`20260905200600_grant_translation_review_capability` (developer + super_admin, the JOIN-guarded
`coupon_publish` form) — a registry that was not on my mental list, caught exactly as the
full-suite-per-task rule intends.

**Endpoints (bundle T30.168, area `admin-translation-review`,** `/admin/i18n/review`): GET `/`
(queue, oldest-first, #531 paged, NO_FILTERS-declared), GET `/:id` (sheet, pagination-EXEMPT — a
document, not a collection), POST `/:id/approve`, POST `/:id/reject` (no bodies — the verdict is
derived, a body claiming one has nothing to claim it with). Inventory 684→688. Nothing metered —
no path here causes a provider call. **One existing test updated deliberately** (the breakage IS
the feature): machine-origin's "lets a NAMED person publish it" became "routes a NAMED person
through review by default — approve, then publish", with the old bar preserved under the
setting-off test (AC 4).

**Full-suite record for this commit:** run 1 → 2 fails, both the `system-roles` grant snapshot
(fixed: the grant migration above). Run 2 → 712/713 files; the single fail is
`attachments.test.ts` AC 3, a **pre-existing latent flake unrelated to M61** — its
`SET LOCAL enable_seqscan = off` runs outside a transaction (documented no-op, and pooling doesn't
pin the next query to the same connection), so the plan assertion only holds while the planner's
default is the index; under full-suite load autovacuum analyzes the tiny table and a seq scan
correctly wins. Green in isolation (18/18), green in this evening's two earlier full runs.
**Filed as #709** (fix shape: wrap both raw calls in one `$transaction`) — not fixed in-lane, the
file is T36.2a's and M61's scope is closed.

## T61.8 — alt text from the image itself (#455)

**Shape:** `describe_image` joins the assist CLOSED SET as its sixth action — the one whose payload
is the picture. A new definition discriminant `media: "image"` (construction-enforced: such an
action declares NO entry fields — the allow-list would be dead code that looks load-bearing); the
existing run endpoint gains an optional `assetId` (required by the image action, refused by the
rest — strict both ways), so **no new endpoint, no bundle movement, no inventory change** (only
`openapi.json` moved, regenerated). Accept/discard/verdict ride T45.3c/T61.4 unchanged.

**The provider capability:** `VisionProvider` (image in, description out) in its own registry —
a vendor that can generate is not thereby one that can see — with `http_json` + `echo` adapters
key-paired exactly as generation's are. New ledger purpose **`vision`** with its own provider
route, breaker health and failover (T61.3's machinery, reused by purpose), and a new usage unit
**`images`** (AC 4: per-image, per-provider, never summable with characters or tokens — one image
at `pricePerMillionMinor` 5 000 000 books 5 minor units).

**🔴 AC 2 — the refusal this task exists for:** private — `Asset.isPrivate` OR the upload
policy's — answers `assist.private_asset` BEFORE the feature flag and before any byte is read:
the property is about the ASSET, not configuration, so it holds even where the feature is off.
Tested in both privacy shapes with "nothing left, nothing read, nothing billed" asserted
(provider call log, storage read log, ledger count all empty). Sabotage-verified below.

**🔒 AC 3 — the disclosure record is the ledger row itself:** purpose `vision`,
`targetType: "asset"`, `targetId`, provider and price — zero schema change, and "which of our
images has this vendor seen" is one query. The FAILED direction is asserted too: a send the
vendor errored on is still a send, and stays on the log. The audit row carries the operator's act
with the asset id in its metadata.

**AC 1/AC 5/AC 7/AC 8:** the run returns a SUGGESTION in the entry's locale and writes nothing;
accept machine-marks `alt` (AC 7's audit-visible record) and T61.7's gate then refuses publish
until review approves — tested end to end. Decorative is first-class: an empty `altText` is an
answer in the adapter contract (a missing string is the failure), and the run passes `[""]`
through cleanly. **One T61.7 interaction found and fixed here:** approve on an assist-marked
field would have learned a junk same-locale unit (the "source sister" is the entry itself) —
`approveTranslation` now skips rows whose `sourceLocale` equals the entry's locale: releasing is
review's job, teaching is not, there is no translation pair.

**AC 6:** feature flag `image_description` (content group, **off by default**,
`dependsOn: ["content_automation"]`, `media:manage`) with the disclosure said in its face:
"every image sent is a disclosure to that vendor, recorded in the usage ledger; private assets
are never sent."

**Two details the coordinator's review asked kept here:** `assetId` is in the run RESPONSE
because the AC 2 sabotage needed it — the failure diff prints the resolved suggestion, and its
`assetId` field is what names the asset that left. A field that exists because a test needed to
name the thing it caught is a field somebody will otherwise try to remove. And the FAILED-half
disclosure assertion (§4k, promoted at `e888eba3`) came from the fixture, not foresight: the fake
provider records the call BEFORE throwing, which made "what does the ledger say about this row"
unavoidable while writing the test.

## Lead finding — #702, a live defect on the current catalogue

`slugify` ran titles through `[^a-z0-9]` with **no normalisation**, so an accented Latin title got a
**corrupted** slug, not a degraded one: `Café Crème` → `caf-cr-me`, on the current client's own
Italian content. Fixed by NFD + combining-mark strip before the filter — no dependency, no setting.
`test/fixtures/slugify-corpus.json` pins the change: 14 ASCII rows byte-identical (before === after),
11 accented rows move, each visible in the diff. `ß`/`æ`/`ł` have no NFD decomposition and still
drop — deliberate, pinned by test, romanising them is T61.5's per-script work. **No migration
re-slugs anything (AC 4): existing slugs are data.**

## Commits

| commit     | task  | what                                                                                                                                                                                                                                    |
| ---------- | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `46333e4b` | #702  | NFD + mark-strip in `slugify`; corpus fixture; 8 unit tests                                                                                                                                                                             |
| `46ebcb74` | T61.5 | pipeline module, setting, six call sites, 13 unit + 7 integration tests, 2 sabotages — ⚠️ subject reads "ruling pending"; see the note below the table                                                                                  |
| `23812b48` | T61.3 | shared breaker extraction, ordered route, failover per class, per-attempt ledger rows, ops alert                                                                                                                                        |
| `c247cc66` | T61.1 | TranslationUnit + memory service, humanEdit capture flag, serve-before-buy, MEMORY_HIT + avoidedCostMinor, 2 endpoints, 14 tests                                                                                                        |
| `6a79c86e` | T61.2 | GlossaryTerm + revision counter, protect/restore/verify per adapter, AC 5 memory invalidation, 5 endpoints, 23 tests                                                                                                                    |
| `c38c8d48` | T61.3 | ⚠️ follow-up: the notification-event pin T61.3 moved (108→109) and missed — re-measured by execution at the rebase, still 109                                                                                                           |
| `3655de08` | T61.4 | verdict axis on ModelUsage, digest-verified derived verdicts, discard endpoint, per-action quality report, 18 tests                                                                                                                     |
| `e2c1192e` | T61.6 | BulkTranslationRun over child jobs, estimate-freeze, breaker refusal, metered start, ceiling setting, 9 tests                                                                                                                           |
| `992b329c` | —     | reserved∩skipped disjointness assertion in `endpoint-bundles.test.ts` (probe-verified) + the corrected rebase checklist                                                                                                                 |
| `f01f3f72` | T61.7 | review queue/sheet/approve/reject over derived state, publish tightening (default ON), review-taught memory units, own grant, 12 tests                                                                                                  |
| `e6cf6ea9` | T61.8 | describe_image sixth assist action, VisionProvider registry + 2 adapters, vision purpose + images unit, private-asset refusal, own flag, 9 tests                                                                                        |
| `9439e489` | —     | the two review-kept T61.8 details into this body + commits-table reconciliation                                                                                                                                                         |
| `4d3c613b` | T61.5 | **`keep`** (#459, ruling 2026-09-05): third standard as DEFAULT, `foldPersian`, Latin-scoped strip, encoded-255 bound, Location-header encoding, 17 Persian corpus rows, 9 keep unit tests + 2 keep integration tests — **Closes #459** |
| `07889771` | —     | the sabotage results, and the two things they taught that the predictions did not                                                                                                                                                       |
| `96de1cd3` | —     | the rebase resolution onto `a483e617` — regenerated, never hand-merged                                                                                                                                                                  |
| `cef504ec` | —     | regenerate the API collection — the gate named a third generated artefact                                                                                                                                                               |

**Reading the list top-down.** `46ebcb74`'s subject still says "(#459 — keep-option
ruling pending)". That was true when written: the owner's ruling had not landed and
the commit deliberately left the option set open rather than guessing. The ruling
arrived later in the same branch and `4d3c613b` implements it and closes #459.
Nothing was missed — the subject is a timestamp, not a status — and rewriting it
would cost another rebase for no correctness gain.

## Sabotage log

| guard                                                                                                                                                                                    | break                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | predicted failures                                                                                                                                                                                                                                                                                     | observed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #702 slug tests                                                                                                                                                                          | revert normalize+strip lines                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | **5 fail**: AC 1 (`caf-cr-me`), AC 2 Prêt (`pr-t-porter`), Größe (`gr-e` ≠ `gro-e` — first prediction wrongly said it stays green; corrected before the run), corpus row-for-row (accented rows), AC 6 collision (`caf-cr-me-copy`). **3 stay green**: ASCII byte-identical, corpus-reach, AC 5 error. | ✅ exactly the predicted 5, by name; restore `sha256sum -c` OK; re-run 8/8 green                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| T61.5 A — stage 2 never runs (`standard === "latin"` forced false in `slugify`)                                                                                                          | unit **6 fail**: corpus row-for-row (latin column), ß-under-latin (`gro-e` ≠ `grosse`), Persian AC 2 (throws), CJK AC 3 (throws), mixed-script, AC 6 (Persian base line throws); unit **6 green**: AC 1, ASCII byte-identical, corpus-reach, error, hostile AC 9, 255-cap. Integration **3 fail**: CJK default, redirect walk (CJK update throws), AC 8 flip; **4 green**: default accented, strip refusal, no-reslug, collision.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | —                                                                                                                                                                                                                                                                                                      | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| T61.3 AC 3 — hide the losing attempt (skip the FAILED `recordModelUsage` when the class fails over)                                                                                      | **2 fail, by name**: "fails over on an availability class, and BOTH attempts are in the ledger (AC 1, AC 3)" (length 2 → 1, missing FAILED row), "keeps the single-provider error shape when every provider fails (AC 6)" (FAILED count ≥4 → 0). **6 stay green** incl. the breaker/alert tests (health recording unaffected).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | —                                                                                                                                                                                                                                                                                                      | ✅ exactly the predicted 2, by name — `expected [1 row] to have a length of 2` names the missing spend. Restore `sha256sum -c` OK; re-run 8/8.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| T61.5 B — the setting never reaches the pipeline (`resolveSlugTransliteration` returns "latin" unconditionally)                                                                          | unit **all 12 green** (they pass the standard directly — expected, and why the integration half exists). Integration **2 fail**: strip refusal (both creates succeed), AC 8 flip (strip phase accepts); **5 green**: the rest. Disjoint from sabotage A's failing set on the integration side except AC 8 — A fails its latin phase, B fails its strip phase.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | —                                                                                                                                                                                                                                                                                                      | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| T61.1 A — the `humanEdit` flag ignored (`opts.humanEdit ? actorId : null` → `actorId` — capture-by-default, the rejected design)                                                         | **1 fails by name**: "stores nothing when a machine overwrites a machine field — the assist-apply shape". **Green with reasons**: the learn test's `[]` check sits after the FIRST translate where a fresh sister has no rows to capture (writing this prediction exposed that the flag had NO failing test — the assist-shape, anonymous-actor and failed-sister cases were added first, §4 "a sabotage that fails nothing"); the anonymous-actor test is the independent second gate.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | 1 fail / 10 green                                                                                                                                                                                                                                                                                      | ✅ exactly as predicted; restore `sha256sum -c` OK                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| T61.1 B — digest pin dropped (the stale-pair `continue` removed from `captureUnitsFromHumanEdit`)                                                                                        | **1 fails by name**: "refuses to pair a stale edit" (`[]` → 1 row pairing the moved source with a correction of the OLD translation). Happy-path capture green (digest matches there). This break is also the machine-origin-digest-drift detector — capture is silent on mismatch by design, so this test is the pin.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | 1 fail / 10 green                                                                                                                                                                                                                                                                                      | ✅ exactly as predicted; restore `sha256sum -c` OK                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| T61.1 C — serve row on the failure path (recordMemoryServe added inside `if (failed)`)                                                                                                   | **1 fails by name**: "writes no serve row when the sister fails — a serve that reached nobody saved nothing (D61.2)". Learn/counters/freeze green — their serves sit on successful sisters where the row is written once either way.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | 1 fail / 10 green                                                                                                                                                                                                                                                                                      | ✅ exactly as predicted; restore `sha256sum -c` OK                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| T61.2 A — verifier ignored at the consumer (restore branch returns the text whatever `violations` says)                                                                                  | **1 fails by name**: "fails the field — and so the sister — when the provider mangles the protection (AC 3)" (COMPLETED, results lack glossary_violation). **All unit tests green with reason**: restoreText still DETECTS — the break is the consumer discarding the verdict, the gap only the integration test sees. Hints test green (verifyText branch untouched).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | 1 fail / 22 green                                                                                                                                                                                                                                                                                      | ✅ exactly as predicted; restore `sha256sum -c` OK                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| T61.2 B — create stops bumping the revision (`bumpRevision` dropped from `createGlossaryTerm`'s transaction)                                                                             | **3 fail by name**: "🔴 a glossary change stops the memory serving pre-glossary units (AC 5)" (third translate still served — last call `["body"]`), "advances the revision on every write" (base+1 stays base), endpoint "full CRUD round-trip" (base+3 → base+2). **Green**: update/delete/import still bump; mechanics tests carry no revision.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | 3 fail / 20 green                                                                                                                                                                                                                                                                                      | ✅ exactly as predicted; restore `sha256sum -c` OK                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| T61.4 A — digest verification dropped (the `answerDigests.includes` refusal removed from `recordAnswerVerdict`)                                                                          | **1 fails by name**: integration "leaves an unacted suggestion unknown, and records nothing for a foreign original" — the claimed accept ("I never said this." → "My own words.") now records `edited`, so `expect(verdict).toBeNull()` reads `"edited"`. **Green with reasons**: accepted/edited tests pass GENUINE originals (digest matches, verdict identical either way); discard never reaches the check; endpoint file only discards; unit tests are pure.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | 1 fail / 17 green                                                                                                                                                                                                                                                                                      | ✅ exactly the predicted 1, by name — `expected 'edited' to be null` is the client writing its own figure. Restore `sha256sum -c` OK; re-run 18/18                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| T61.4 B — the verdict collapses into the outcome (`outcome: verdict` written alongside in the update — the AC 2 axis breach)                                                             | **3 fail by name**: integration "records discarded while the call's own outcome stays OK" (`outcome` reads `"discarded"`); integration "reports calls, verdict counts, spend and cost per kept answer by action" (the report filters `outcome: "OK"`, so all three verdicted rows VANISH — calls 4→1, the cost record destroyed exactly as AC 2 warns); endpoint "records the discard on the caller's own row" (same outcome assertion). **Green with reasons**: "reconsidered verdict" checks only the verdict; accepted/edited tests assert verdict+similarity; the 404/gate rows never write.                                                                                                                                                                                                                                                                                                                                                                                  | 3 fail / 15 green                                                                                                                                                                                                                                                                                      | ✅ exactly the predicted 3, by name — the AC 5 report's verdicted rows vanished from the `outcome: "OK"` filter, the destroyed-cost-record shape verbatim. Restore `sha256sum -c` OK; re-run 18/18                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| T61.6 A — the breaker check dropped (the availability block removed from `startBulkTranslation`)                                                                                         | **1 fails by name**: integration "refuses to start when every provider's breaker is open, writing nothing" — the start now resolves, so `rejects.toMatchObject` reports "promise resolved instead of rejecting" and the zero-rows assertions never even run. **Green with reasons**: every other test starts with the breaker closed; the estimate path never had the check (deliberately — it prices under an outage).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | 1 fail / 8 green                                                                                                                                                                                                                                                                                       | ✅ exactly the predicted 1, by name — `promise resolved instead of rejecting`: the start ran against the outage. Restore `sha256sum -c` OK; re-run 9/9                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| T61.6 B — the estimate stops consulting the memory (`lookupMemory` bypassed, everything counted as a buy)                                                                                | **1 fails by name**: integration "prices the selection before anything is spent, with the memory's share apart" — after the approved unit, `after.memoryUnits` reads 0 where 11 (`A_HEADLINE.length`) is expected; the estimate quotes a spend the job would not make, AC 3's exact lie. **Green with reasons**: the repeat/skip test rests on `resolveTargets`, not the memory; the freeze test approves no unit; the breaker and ceiling tests never read the split.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | 1 fail / 8 green                                                                                                                                                                                                                                                                                       | ✅ exactly the predicted 1, by name — `expected +0 to be 11`: the estimate quoted a buy the job would not make. Restore `sha256sum -c` OK; re-run 9/9                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| T61.7 A — the review refusal dropped from publish (the `translationReviewRequired()` block removed from `assertHumanPublish` — the pre-T61.7 gate restored)                              | **3 fail by name**: translation-review "refuses to publish an unreviewed machine translation, even for a named human" (first `rejects` → "promise resolved instead of rejecting"); translation-review "records discarded on a rejection, and releases nothing" (its closing publish-refusal resolves); machine-origin "routes a NAMED person through review by default — approve, then publish" (first `rejects` resolves). **Green with reasons**: AC 4's refusal is the D45.1 anonymous floor, untouched by this break; the memory test never publishes; the endpoint file never publishes.                                                                                                                                                                                                                                                                                                                                                                                     | 3 fail / 21 green                                                                                                                                                                                                                                                                                      | ✅ exactly the predicted 3, by name — all three `promise resolved instead of rejecting`: the publish ran against unreviewed machine text. Restore `sha256sum -c` OK; re-run 24/24                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| T61.7 B — the lesson dropped from approve (the `storeApprovedUnit` loop removed from `approveTranslation`)                                                                               | **1 fails by name**: translation-review "keeps unreviewed text out of the memory, and serves it after approval" — `expect(learned).toBe(2)` reads `expected +0 to be 2`, and the run never reaches the free third serve. **Green with reasons, two said out loud**: "flags a moved source" asserts learned **0** — vacuously satisfied by this break (its other side, that a MATCHING pair does teach, is exactly what the failing test pins); endpoint approve asserts `learned: 0` on a fieldless type — same vacuity; AC 1/AC 2 never read `learned`; the publish release is a separate call.                                                                                                                                                                                                                                                                                                                                                                                  | 1 fail / 23 green                                                                                                                                                                                                                                                                                      | ✅ exactly the predicted 1, by name — `expected +0 to be 2`: approval taught nothing, and the vacuously-green pair behaved as called. Restore `sha256sum -c` OK; re-run 24/24                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| T61.8 A — the private-asset refusal dropped (the `isPrivate \|\| uploadPolicy?.isPrivate` throw removed from `runDescribeImage`)                                                         | **1 fails by name**: describe-image "refuses to send a private asset, in both privacy shapes" — the first `rejects` reports "promise resolved instead of rejecting" under the custom message `asset <id> must be refused`, NAMING the asset that left (the DoD's exact demand). **Green with reasons**: every other test's assets are public; the foreign-org test refuses on scope, not privacy.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | 1 fail / rest green                                                                                                                                                                                                                                                                                    | ✅ exactly the predicted 1, by name — and the failure diff prints the resolved suggestion with `\"assetId\": \"cmtn8849g...\"`: the test NAMES the asset that left, via the response's own assetId field. Restore `sha256sum -c` OK                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| T61.5 C — the Latin-scoped strip widened back to global (`(\p{Script=Latin})\p{M}+`→`$1` replaced with `\p{M}+`→`""` in `slugifyKeep` — the coordinator's own corrected error, restored) | unit **3 fail by name**: "leaves the hamza and madda carriers whole — the Latin-scoped strip regression pin" (آب مسئول تأمین رأی مآخذ all change, and `includes("ي")` turns true — the Arabic yeh injected by `ئ`'s decomposition AFTER the fold ran), corpus row-for-row (`keep` column: the hamza/madda and Devanagari rows), "keeps other scripts whole too — CJK, and Devanagari with its matras attached" (matras are `\p{M}` → `हिन्दी-शीर्षक` collapses to `हनद-शरषक`; the CJK line above it passes). **Green with reasons**: latin-identity — Latin marks strip identically under either scope, ß has no decomposition; twins/digits/ZWNJ/optional-marks — the fold runs first and removes everything those tests turn on before the strip sees it; round-trip/bound — no combining marks in گوشی هوشمند گلکسی; bidi refusal — a global strip empties the bare-marks input, which still throws. Integration all green (no hamza carriers in its fixtures).                | 3 fail / 19 green; integration 9/9 green                                                                                                                                                                                                                                                               | ✅ exactly the predicted 3, by name, and the messages name the damage: `آب: expected 'اب' to be 'آب'` (the madda eaten — a different word) and `expected 'हनद-शरषक' to be 'हिन्दी-शीर्षक'` (matras stripped). **One thing the prediction did not name, and it matters:** the corpus row that reported first was **Cyrillic**, not Persian — `expected 'русскии-заголовок' to be 'русский-заголовок'`. Russian **й** (U+0439) decomposes to и + combining breve, so a global strip silently rewrites it too. The corpus loop stops at its first mismatch, so it reported the Cyrillic row and never reached the Persian ones I had named. The guard held; my map of WHY was too narrow. The rule is not "Persian needs protecting from the strip" — it is **Latin is the only script in which stripping marks is correct**, and the Latin-scoped strip is right for a broader reason than the ruling gave for it. Restore `git checkout --` + `sha256sum -c` OK; re-run 22/22. |
| T61.5 D — the fold dropped entirely (`foldPersian` returns its input)                                                                                                                    | unit **3 fail by name**: "folds the Arabic twins onto canonical Persian, so one word is one URL" (first assertion: `كتاب` ≠ `کتاب` — the digit assertions further down the same test never report), "drops the optional marks, so a vowelled and an unvowelled title meet at one slug" (the damma survives, the keep filter KEEPS marks by design, so `مُدرسة` forks from `مدرسة`; tatweel is `Lm` = `\p{L}`, so it survives too), corpus row-for-row (`keep` column: the twin/digit/tashkeel/tatweel rows). **Green, said out loud**: "turns ZWNJ into a word boundary" stays GREEN — ZWNJ is category `Cf`, the keep filter turns it into `-` without the fold's rule; the fold's ZWNJ line is the statement of Persian orthography, the filter its accidental enforcer (disclosed above, not claimed as a guard). Hamza pins, round-trip, latin-identity, CJK/Devanagari, bound, bidi: no folded characters, green. Integration all green (`دست‌دوز`'s ZWNJ rides the filter). | 3 fail / 19 green; integration 9/9 green                                                                                                                                                                                                                                                               | ✅ exactly the predicted 3, by name, and **the ZWNJ test stayed green exactly as disclosed** — the one prediction in this table whose value is the green, not the red. Messages name the duplicate-content damage directly: `expected 'كتاب' to be 'کتاب'` (Arabic kaf unfolded — two URLs for one word) and `expected 'مُدرسة' to be 'مدرسة'` (the damma survives, so a vowelled title forks from its unvowelled twin). The corpus reported at the hostile AC9 row, `ac9-hostile-txet-mixed-كلمة` vs `کلمة`. Restore `git checkout --` + `sha256sum -c` OK; re-run 22/22.                                                                                                                                                                                                                                                                                                                                                                                                    |
| T61.8 B — the own-flag gate dropped (the `isFeatureEnabled("image_description")` block removed)                                                                                          | **1 fails by name**: describe-image "refuses when image_description is off, even with automation on" — "promise resolved instead of rejecting": with the kill switch ON in the fixture, nothing else stands between an off feature and a paid send. **Green with reasons**: every other test runs with the flag on; the private test refuses earlier by design (its check precedes the flag's).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | 1 fail / rest green                                                                                                                                                                                                                                                                                    | ✅ exactly the predicted 1, by name — `promise resolved instead of rejecting`: the off flag stopped nothing. Restore `sha256sum -c` OK; re-run 8/8                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

## Registries touched

- `prisma/seed/settings.ts` — `slug_transliteration` (seo group; the overrides pin test derives from
  this file and stays at 35 overridable because the key is denied). Post-ruling: default `keep`,
  three options, labels stating that `keep` preserves every script and pinyin lives under `latin`.
- `src/services/settings/setting-overrides.ts` — `INSTANCE_ONLY_KEYS.slug_transliteration` + reason.
- `src/plugins/errorHandler.plugin.ts` — ⚠️ shared file, one hunk: the notFound redirect send now
  encodes a non-ASCII stored target at the wire (`encodeURI`, only when needed). Any lane touching
  the notFound handler conflicts here.
- No new model, no migration, no new message key (`entry.slug_needs_alnum` reused unchanged).
- **T61.3:** new model `AutomationProviderHealth` → `scoped-tables.ts` (`global_`),
  `personal-data.ts` (`NO`), `retention/policy.ts` (`retained`); no `entryId` (no `model-copy`), no
  org column (no leakage-matrix factory), not personal (no export bundle). Migration
  `20260905200000_automation_provider_fallback` (first of my block) — SQL generated against a probe
  DB built from the migrations alone, read before commit: additive column + new table only.
- **T61.3:** new notification event `automation.provider_down` (ops.events.ts). ⚠️ **CORRECTION —
  a pinned count WAS encountered and missed**: `registry.test.ts` pins the event total, T61.3
  moved it **108 → 109** and did not update the pin. An earlier version of this line said "no
  pinned count encountered"; that was wrong. Caught by the first FULL-suite run on this branch
  (T61.4's gate) — the per-task runs before it were targeted subsets that never included the
  co-located `src/**` test, so `23812b48`, `c247cc66` and `6a79c86e` do **not** individually pass
  the full suite; the branch is whole again from the pin-fix commit onward. New value measured by
  executing the registry (the pin's own rule), fixed in its own commit, **coordinator notified**:
  if M62a also adds events, both lanes write the same-looking number from different trees — the
  pin must be re-measured at my rebase. **Coordinator verified (2026-09-04 ~19:10): the bump is
  collision-free THIS round** — neither R7-A nor M62a touches the registry, this lane owns it;
  AND M62a's invoice-render lifecycle may still add an ops event (decision pending with the
  coordinator) — I land last, so the re-measure-at-rebase duty is mine either way. New settings keys
  `automation_breaker_threshold`/`automation_breaker_cooldown_seconds` (code defaults, not seeded —
  same as M41's breaker keys). Message keys REMOVED: `automation.provider_already_enabled` (en+fa).
- **New runtime dependency: `transliteration@2.6.1`** — merger must `npm ci`.
- **T61.2:** new model `GlossaryTerm` (own org column) → `scoped-tables.ts` (`scoped()`),
  `personal-data.ts` (`none`), `retention` (retained — configuration), **leakage-matrix factory**
  (same term, two tenants, different fixed targets); `Organization.glossaryRevision` additive
  column. Migration `20260905200200_glossary`. New adapter-contract fields
  (`GlossaryHint`, `TranslateBatchInput.glossary`, `TranslationProvider.supportsGlossary?`) —
  additive, no adapter changed. New en+fa catalog file `glossary.ts` (4 keys, parity). Bundle
  T30.166; NO_FILTERS declaration for the glossary list.

## Rebase checklist (coordinator-corrected 2026-09-04 evening — I land LAST, every resolution mine)

1. **`test/unit/endpoint-bundles.test.ts` — the judgement file.** The intent: M62a spent NONE of
   160–164 (its one route joined T30.92), so once its MR lands main carries **158–164 all in
   `SKIPPED_BY_BLOCK_ALLOCATION`**; then delete ALL FIVE of my 160–164 `RESERVED_BY_ANOTHER_LANE`
   entries **by hand** (those ids will never exist, so the reserved-id-now-exists assertion can
   never fire) and drop my 158–159 skip copy, keeping main's 158–164. TS1117 duplicate-object-key
   check explicitly. The **disjointness assertion added on this branch** ("ids claimed as reserved
   AND skipped") names a forgotten reservation directly; the contiguity progression also fails on
   it (probe-verified), but as an unreadable array diff.

   ⚠️ **VERIFY THE PREMISE BEFORE EXECUTING THE DELETION — it was not true when checked.** At
   `origin/main` = `9cbc0eab` (fetched 2026-09-05, _newer_ than the 6ee99f6a the checklist was
   written against), `RESERVED_BY_ANOTHER_LANE` is **empty** and `SKIPPED_BY_BLOCK_ALLOCATION`
   tops out at **154** — 158–164 are not there, because M62a's !125 is open and **unmerged** (the
   owner merges). Deleting my 160–164 reservations against that main would strip live reservations
   for a block still in flight and drop 158–159 skips main does not carry — a contiguity red I
   would have caused, in the file whose whole job is catching exactly that. So at rebase time,
   **re-read both maps out of the rebased tree and reconcile against what is actually there**,
   never against this paragraph:

   ```bash
   awk '/const RESERVED_BY_ANOTHER_LANE/,/^  };/' test/unit/endpoint-bundles.test.ts | grep -oE '^ *[0-9]+:'
   awk '/const SKIPPED_BY_BLOCK_ALLOCATION/,/^  };/' test/unit/endpoint-bundles.test.ts | grep -oE '^ *[0-9]+:' | sort -n
   ```

   My branch's entries sit at lines 251–255 (reserved 160–164) and 479–480 (skipped 158–159).

2. **Generated artifacts — never hand-merge**: `openapi.json`, `INVENTORY.md`,
   `endpoints.graph.{mmd,yaml}`, `RATE-LIMITS.md` → take either side, regenerate, let the
   `gen:*:check` steps arbitrate.
3. **Append-only registries — keep both sides, then verify by EXECUTING**: `scoped-tables.ts`,
   `personal-data.ts`, `retention/policy.ts`, `setting-overrides.ts`, `prisma/seed/settings.ts`,
   `prisma/schema.prisma` (adjacency conflicts, not disagreement). `M30-endpoint-qa-performance.md`
   is a two-sided doc addition.
4. **Pins: NO collision** (coordinator-diffed): my 108→109 (`notificationEvents`) and 19→20
   (`METERED_ENDPOINTS`) land alone — M62a moves neither. Still **re-measure the event pin by
   EXECUTING the registry** (never add my delta to the literal found); M62a's terminal-render
   decision is "deliberately not a notification event", so nothing moves it from that side.
5. `npm ci` + prisma migrate/generate per the incoming diff; then gate with **`npm run gate`**
   (R7-A's #698) instead of the hand-run ten.
6. **§2c pre-push verification (coordinator, 2026-09-05 — a replayed-foreign-commit defect bit
   M62a):** after the rebase and BEFORE the push, `git log --oneline origin/main..HEAD` must list
   exactly MY commits and `git diff --name-only origin/main...HEAD` exactly MY files — any foreign
   hash or file means the rebase replayed someone else's work and the push waits.
7. Reconcile this commits table against the actual `git log`; run the Closes-set audit
   (`scripts/gitlab/closes-audit.mjs`) — #699's tail-drop means every issue needs its own commit,
   verified by diffing the MR's refs against the closed set, never by counting. Note the script
   does **not** exist at this branch point; it arrives WITH the rebase (present on `origin/main`,
   absent here), so it is only runnable after step 5.

- **T61.1:** new model `TranslationUnit` (own org column) → `scoped-tables.ts` (`scoped()`),
  `personal-data.ts` (`none` — content text, approver is on the entry version), `retention` (asset,
  retained), **leakage-matrix row FACTORY** (same string, two tenants, two targets); no `entryId`
  (no model-copy; a unit deliberately outlives its teaching entry). `ModelUsage.avoidedCostMinor`
  additive column. Migration `20260905200100_translation_memory` (probe-DB generated, read: additive
  only). Endpoint-meta declarations: `NO_FILTERS` (list), pagination `EXEMPT` (savings),
  `DELIBERATELY_UNSCOPED` (`captureUnitsFromHumanEdit` — sisterhood never spans orgs;
  `whereForOrg("own_org", …)` on both TranslationUnit reads). Bundle map: T30.165 + under-floor pin
  - the 158–164 contiguity entries (⚠️ above). No new queue, no new message keys, no new
    permission (gate reuses `content.*.view`).

- **T61.4:** NO new model — four additive `ModelUsage` columns (verdict axis), migration
  `20260905200300_suggestion_verdicts`. `personal-data.ts` ModelUsage reason extended with the AC 6
  classification (verdict word + figure + digests, never the operator's text). New message key
  `automation.usage_not_found` in the M61 catalog file (en+fa parity; flat merge, no prefix↔file
  rule — verified against `message-catalog.test.ts`). Bundle map: no new bundle — the discard route
  joins T30.84 (3→4 endpoints, inventory 680→681, still 109 bundles); regen committed.
  `recordModelUsage` now RETURNS the row id (`Promise<string|null>`) and `InvocationResult` gains
  `usageId` — additive for every existing caller (checked: none read the old `void`).

- **T61.6:** new model `BulkTranslationRun` (own org column) → `scoped-tables.ts` (`scoped()` — the
  run outlives its children's entries; it is a spend record), `personal-data.ts` (`personal`,
  `requestedById` detach — the TranslationJob shape one level up), `retention` (retained — the
  confirmed estimate is evidence when a bill is questioned), **leakage-matrix factory** (different
  figures per side, so a leak shows as the wrong number). `TranslationJob.bulkRunId` additive
  column (SetNull). Migration `20260905200400_bulk_translation`. **Pinned count: METERED_ENDPOINTS
  19 → 20** (`rate-limit-policy.test.ts` — the start joins; the estimate deliberately does not,
  reason in the registry). Under-floor pin list gains `T30.167` (3 endpoints, order-is-the-design).
  New setting `bulk_translate_max_entries` (code default 50, not seeded — T61.3's pattern). New
  message keys ×4 (`translation_bulk.*`, en+fa). `resolveTargets` now exported (was private);
  `createTranslationJob` gains optional `bulkRunId`. Bundle T30.167; inventory 681→684; no new
  queue (children ride `contentTranslationQueue`).

- **T61.7:** NO new model — `EntryFieldOrigin.usageId` additive column (plain id, no relation),
  migration `20260905200500_translation_review` (probe-generated, read: one ALTER ADD COLUMN).
  **New permission**: capability `translation_review:manage` (capabilities.ts + legacy-aliases.ts),
  catalog resource `translation_review` (group content, READ + `process`); SUPER_ADMIN set is a
  difference so no pin moved (`permission-catalog` green, no count change) — **plus grant migration
  `20260905200600_grant_translation_review_capability`** (developer + super_admin, JOIN-guarded
  form): the `system-roles.test.ts` snapshot gate refuses a role spec the shipped migrations don't
  back, and only the full suite runs it. New audit actions
  `translation_review.approved`/`.rejected`. New setting `translation_review_required` (BOOLEAN,
  seeded true, `INSTANCE_ONLY_KEYS` + reason). New en+fa keys: `entry.needs_review`,
  `translation_review.nothing_to_review` (+ T61.4's `automation.usage_not_found`, T61.6's four,
  already listed). Endpoint-meta declarations: NO_FILTERS (queue — worked oldest-first),
  pagination-EXEMPT (`reviewDetailResponseSchema` — a document, not a collection). Bundle T30.168 +
  under-floor pin (authority is the scenario class); inventory 684→688. `recordAnswerVerdict`
  outcome union gains `reviewed` and `discarded.viaReview` (id-only lookup for both — reviewer ≠
  requester); `translateBatch` returns `answerDigests`, `translateOneSister` stamps `usageId` on
  bought marks. No new queue, nothing metered.

- **T61.8:** NO new model, NO migration — the disclosure record is `ModelUsage`'s existing
  `targetType`/`targetId`. **Two pinned action-key lists moved 5 → 6** (`assist-registry.test.ts`
  - `assist-actions.test.ts` — `describe_image` joins the closed set; both updated with the
    reason). New feature flag `image_description` (no full-list pin on the feature registry). New
    ledger purpose `vision` in `USAGE_PURPOSES` (no external pin) and usage unit `images` in
    `UsageUnit`. New provider files: `vision-registry.ts`, `http-json-vision.provider.ts`,
    `echo-vision.provider.ts` (key-paired `http_json`/`echo`, registered in the providers barrel).
    `AssistActionDefinition` gains `media?: "image"` (construction-enforced: image actions declare
    no entry fields); run body + suggestion response gain `assetId` (openapi regenerated — no
    endpoint/bundle/inventory movement, T30.84 stays 4). New en+fa keys ×7 (`assist.asset_required`,
    `asset_not_applicable`, `asset_not_image`, `private_asset`, `asset_too_large`,
    `image_description_disabled`, `provider_cannot_describe`). `runAssistAction` gains optional
    `assetId` 5th param. **T61.7 file touched**: `approveTranslation` skips same-locale rows
    (assist marks) — releasing without teaching; T61.7's own tests unaffected, new assertion in
    describe-image. Nothing metered beyond the already-metered run endpoint.

## Decisions relayed / taken

- Library for T61.5 stage 2: `transliteration@2.6.1` (MIT, zero deps, 3.6 MB unpacked, modified
  2026-01, covers CJK→pinyin + Arabic script) over `@sindresorhus/transliterate` (43 kB but no CJK,
  which AC 3 exercises). To record in MR.
- `slugify(input, standard)` — standard **required**, no default: a future call site cannot forget
  the setting; it must resolve or visibly choose. Proved worthwhile immediately (found call site 5
  and 6).
- `slug_transliteration` is **instance-only**: one public site, one URL shape; a per-tenant standard
  multiplies D61.4's two-vintages cost by tenant.
- **`keep` as default + encoded-255 bound** — the two decisions the owner delegated on the #459
  ruling; reasons recorded in the T61.5 section above. The setting's option labels say explicitly
  that `keep` preserves EVERY script (CJK, Cyrillic included) and that pinyin lives under `latin` —
  the coordinator's flag that `keep` must not read as "Persian mode".

## 🔴 This merge request must be labelled `breaking-change`

`spec:diff` reports three breaking changes, all one fact: T61.7's new capability
`translation_review:manage` appears as a value in the `admin.capabilities[]` response
enum on `POST /admin/auth/login`, `GET /admin/auth/me` and `PATCH /admin/auth/me`. The
same value on the two `/admin/roles` REQUEST enums is not breaking — a request valid
before is still valid.

It is deliberate and it cannot be made additive: `capabilities[]` is the answer to
"what may this operator do", and a second field listing extra capabilities would leave
two sources for one fact, failing silently in the permissive direction (an admin UI
reading only the old field hides a control the operator legitimately holds). The full
reasoning, the value, and what stops the enum vanishing while the label stays are
recorded in `docs/api-versioning.md` under _Breaks that were taken, with the label_,
per that document's own rule that the reasoning lives beside the rule that classified
it.

**The label is required for CI to pass.** `spec:diff` exits 1 locally by design; CI
passes `--allow-breaking` from the merge request's labels. A green pipeline here
depends on the label being set.

**Precedent, and the owner's approval.** !124 (R7-A, #691) widened the same
`admin.capabilities[]` enum by two values on the same three surfaces and merged with
the same label earlier today — this is the third value on that field. The owner was
shown this break and its reasoning before the merge request was opened, and approved
it; the label is set at creation rather than discovered on the page he is about to
merge.

The one `unclassified` line — `POST /admin/assist/actions/{action}/accept` — was
reviewed by hand as that document requires, and is **not** a break: the `required` set
is unchanged and two optional properties (`suggestion`, `usageId`) were added to a
closed request object, which only widens what is accepted. The comparator has no rule
for that shape, which is why it declined to classify rather than guessing.

## Gate receipt, and the two sanctioned reds

Run on the exact tree pushed, backgrounded, sha in the log's first line.

Eight of ten steps green: `typecheck`, `lint`, `build`, `format:check`,
`gen:inventory:check`, `gen:bundles:check`, `gen:collection:check`, `gen:index:check`.
Suite **7,461 passed**. Two reds, both sanctioned and both named:

1. **`spec:diff`** — the deliberate break above. Exits 0 in CI under the label.
2. **The invoice/PDF renderer tests** — 15 failures across four files, every one
   descending from `vendor/typst exists (run 'node scripts/vendor/renderer.mjs' if
this fails)`. Not this branch's code and not #709: `/vendor/` is gitignored and
   fetched by a pinned, sha256-verified script, and those tests arrived from `main`
   with the rebase (`16b12460`), so this worktree had never fetched the binary.
   Resolved by running that script — typst 0.15.1 and Noto Naskh Arabic v2.016,
   both checksum-verified — after which the tree is clean and the failures are gone.

**The first gate run found a third generated artefact this branch's own checklist did
not list.** `gen:collection:check` failed on `96de1cd3`: the Bruno collection under
`docs/endpoints/collection` had never been regenerated for this milestone's four new
endpoint groups or the assist discard route. The checklist enumerated `openapi.json`,
`INVENTORY.md`, `RATE-LIMITS.md` and the two endpoint graphs, and stopped.

The general form is worth more than the fix: **a list gives no signal about what is
not on it.** A checklist of generated artefacts that omits one reads exactly as
complete as one that does not — no red, no absence to notice, nothing missing from the
prose. #698's argument for `npm run gate` was that hand-copies disagree; this is the
stronger one, that a hand-maintained list cannot report its own incompleteness however
carefully it is written. The gate had been copied by hand into eleven places and every
copy was short; this lane had read all of that and made the twelfth the same day.

## Open questions

- (none)
