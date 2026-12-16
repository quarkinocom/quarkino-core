## Summary

M46 turns the page composer from a flat ordered list into rows containing blocks with widths,
nested one level, saveable as templates, and served as one cached payload whose invalidation covers
every input it embeds.

**All twelve engineering tasks are done.**

Every decision in `## Decisions taken` (D46.1–D46.4) is implemented. Two of them turned out to be
incomplete against the real code, and both are written up below rather than quietly patched.

| Task       |     | What landed                                                                                  |
| ---------- | --- | -------------------------------------------------------------------------------------------- |
| T46.0a     | ✅  | Decided upstream (D46.1); implemented as the closed shape list, the cap, the per-type opt-in |
| T46.1a     | ✅  | Rows, columns, the twelve-column grid, the styling boundary, the copy-behaviour registry     |
| T46.1b     | ✅  | Nesting to a cap of one, with the depth stored rather than walked                            |
| T46.1c     | ✅  | The migration proved invisible against a payload captured before the schema changed          |
| T46.1d     | ✅  | Atomic reorder and move, with optimistic concurrency                                         |
| T46.2a/b/c | ✅  | Templates, capture, seeded presets                                                           |
| T46.3a     | ✅  | The payload carries the composition, in bounded queries                                      |
| T46.3b     | ✅  | Invalidation derived at assembly, with scoped stale-while-revalidate                         |
| T46.3c     | ✅  | Preview: full composition, revocable, audited, `no-store` + `noindex`                        |
| T46.3d     | ✅  | Contract snapshots for four page shapes, a payload-size budget, SWR asserted                 |

---

## The four things worth reviewing carefully

### 1. A row takes a SHAPE from a closed list, and its columns are derived from it

Twelve columns, eight permitted shapes (`12`, `6-6`, `4-4-4`, `3-3-3-3`, `8-4`, `4-8`, `9-3`,
`3-9`). An editor picks `6-6`; they cannot compose `5-7` — and `5-7` is refused **even though it
sums to twelve**, because what is closed is the list of shapes rather than the arithmetic.

The consequence worth noticing is structural: because columns are DERIVED from the shape, there is
no code path that writes a `6-6` row with three columns. An unresolvable row is not refused, it is
unrepresentable. `assertRowResolves` still runs on every read-modify-write, and that is deliberate
belt-and-braces — a row that became unresolvable by some route nobody thought of should be named,
not rendered.

Widths are **responsive intent**: grid units out of twelve, a desktop shape the storefront may
collapse. No pixel, breakpoint or media query is stored server-side, and the OpenAPI description
says so in as many words, because a client reading `width: 4` as "a third of the screen, always" is
relying on a promise this payload does not make.

### 2. Stale-while-revalidate had to be scoped, and the existing suite is what said so

T46.3b AC4 asks for a bust to be served stale while revalidating rather than blocking. Implementing
that for **every** bust broke a UGC test: a moderator unapproving a review found it still on the
page, because the page was answered from the stale body. That is not a latency trade — it is
moderation not working.

So the mode is a declared property of each input, beside the reason the payload depends on it:

- **Wide** inputs — a term, a setting, a content type — mark stale. One term rename can name every
  page in a section, and rebuilding them all the moment the next visitors arrive is the stampede
  AC4 exists to prevent.
- **Narrow** inputs — an entry, a block, an asset — drop the body, which is what every invalidation
  in this codebase has always meant. There is no stampede to avoid for one page, and an unpublish
  must not be served once more from a body somebody deliberately took down.

A stale body is refused past a thirty-second grace, so a page nobody requests for a week is rebuilt
rather than answered from a week-old copy.

**This is a deviation from the AC as written.** The coordinator has reviewed and kept it; T46.3b
AC4 in the breakdown is amended in this branch to say what was built and why, and the reasoning
sits above the declaration so the next reader does not simplify it back into one mode.

### 3. Invalidation is derived at assembly, so a future input cannot be forgotten

A hook per input is a list that goes stale the first time somebody adds a field to the payload —
silently, because nothing fails and the pages are merely wrong. Instead the assembler records what
it read, the recorded set is written to a Redis reverse index in the same call as the body, and a
write asks the index which pages named it. One entry point, no per-input hook, nothing branching on
the kind.

That is what makes AC5 assertable rather than aspirational: the test files a dependency nobody has
ever heard of and busts by it — no registry entry, no switch arm, no hook. Two calls are the whole
integration surface.

### 4. Preview revocation is a column, because a deny-list fails OPEN

A preview token is a stateless HMAC — cheap, and with nothing to delete when one leaks. A URL
pasted into a chat window kept working until it expired, and "wait fifteen minutes" is not a
revocation story.

The mint now stamps the entry's preview **generation** into the signed body; the read compares it
against the row. Bumping it invalidates every outstanding link for that entry on the next request,
and for that entry only — rotating the shared secret would have revoked every link in the instance
to take back one.

A Redis deny-list was the obvious alternative and it **fails open**: if Redis is unreachable the
lookup misses, the revoked token verifies, and the link somebody revoked starts working again with
nothing logged. A control whose entire job is to take access away must not fail silently
ineffective. The generation lives inside the signed body, so a holder cannot lower their own to
walk past a revocation — the test forges exactly that.

Minting is **audited as a delegation of access**, not as a read: it hands whoever ends up holding
the URL the ability to read unpublished content. The audit row never carries the token; that would
be a second place the credential lives, readable by a wider circle than the people who may mint one.

Revocation is gated on the **same** permission as minting — any narrower rule produces the state
where a link has leaked and the person who leaked it cannot stop it. The mint's own permission is
left as M16 chose it; re-gating an existing endpoint would change behaviour for roles this
milestone never considered.

---

## 📸 Accepting a snapshot is a reviewable act

`test/contract/__snapshots__/page-payload.contract.test.ts.snap` is the storefront's contract in
four shapes: flat, multi-row, nested, and a page carrying every block type.

**A failing snapshot here means the payload shape changed.** Regenerating one with `-u` because it
was red, without reading the diff, is worse than having no snapshot at all — it manufactures
confidence. If the diff is not something you would describe in a merge request, it is not something
to accept. Renaming one payload key fails three of the four.

---

## Guards verified against the broken code

A test that has only ever been seen green is not known to guard anything. Every guard below was
broken deliberately, watched fail with a message naming the problem, and restored.

| Break                                            | Fails                                      |
| ------------------------------------------------ | ------------------------------------------ |
| Add `backgroundColour` to `EntryRow`             | the schema styling sweep, naming the field |
| Remove `EntryColumn` from the copy registry      | the D46.3 test, naming `EntryColumn`       |
| Change shape `8-4` to `[8,5]`                    | the grid sum assertion, reporting 13       |
| Raise `MAX_NESTING_DEPTH` to 99                  | the cap refusal                            |
| Drop the container declaration check             | "not a container"                          |
| Read the layout tree per level                   | the query-count assertion                  |
| Drop `WHERE column_id IS NULL` from the backfill | idempotency, with a duplicate-key error    |
| Make the backfill write `data`                   | the checksum comparison                    |
| Run a rearrangement outside a transaction        | one-transaction AND mid-failure atomicity  |
| Remove the version claim                         | both concurrency assertions                |
| Default template `mode` to `append`              | the D46.2 refusal                          |
| Validate template defaults on apply              | the save-time assertion                    |
| Check seed existence with `deletedAt: null`      | the deleted-preset tombstone               |
| Re-resolve each block during assembly            | the block-count independence assertion     |
| Emit `layout` for a type that never opted in     | AC4 **and** the pre-M46 payload fixture    |
| Stop filing the dependency index                 | six of nine invalidation assertions        |
| Make a stale body a cache miss                   | AC4 and the per-input sweep                |
| Make an unpublish bust softly                    | the hard-bust assertion                    |
| Skip the preview generation check                | revocation silently does nothing           |
| Drop the `noindex` header                        | the preview header contract                |
| Stop auditing the mint                           | the delegation-is-recorded assertion       |
| Read the generation from outside the signature   | revocation, via the forged token           |
| Rename one payload key                           | three of the four contract snapshots       |
| Add a block type                                 | the all-block-types snapshot               |
| Remove stale-while-revalidate                    | the zero-query stale-read assertion        |

---

## Nothing existing changed shape

`test/fixtures/page-payload-pre-m46.json` was captured by running the page endpoint against this
branch's parent, **before the schema change landed**. T46.1c rebuilds the same composition and
asserts the payload equals it — a comparison against what the storefront actually used to receive,
not against what this branch believes it used to receive. It has since caught two regressions that
no other test noticed.

The migration wraps every existing block in a full-width row at its existing ordinal without
reading or writing `data`. Checksums over that column are compared before and after.

Layout is **opt-in per content type, default off**: a type nobody turned it on for has no `layout`
key at all and cannot reach any of the editing surface.

The preview header change is a **per-route override**: the test asserts the published page next
door is still publicly cacheable, so the storefront does not quietly lose its caching.

---

## Registries and generated artefacts

- **`prisma/schema.prisma`** — six models appended in one banner-delimited block, plus one column on
  `entries`. The banners are load-bearing: `copy-behaviour.ts` parses the range to decide which
  models must declare a copy behaviour, and bounding it stops a later milestone's models being
  attributed to M46.
- **Four migrations**, all referencing only tables that exist on `main`.
- **`personal-data.ts`, `scoped-tables.ts`, `retention/policy.ts`** — all six models classified.
  `scoped-tables.test.ts` caught a real mistake here: the template's children cannot inherit an
  organisation from an instance-scoped parent, so the whole template tree is instance-wide.
- **`authz/catalog.ts`** — one new resource, `layout_templates`. It rides the `content:manage`
  legacy alias rather than becoming a twenty-first coarse capability: the alias layer already
  conflates editing a page with configuring content types, and a role that wants them apart grants
  the fine permissions directly.
- **`audit.service.ts`** — three actions: `layout.replaced`, `entry.preview_token_minted`,
  `entry.preview_tokens_revoked`.
- **i18n** — one new domain file per locale (`layout.ts`), plus one key in `content.ts`. en/fa
  parity green.
- **Endpoints 478 → 492; bundles 71 → 74.** Three bundles appended as phase 3 (T30.79, T30.80,
  T30.81) — never inserted, so no bundle id renumbers.

### Pinned counts

**None of the counts that matter changed.** `notificationEvents` is still 59; `system-roles`
developer/super_admin are still 23/21 (a new _resource_ is not a new _capability_); the
input-bounds baseline is untouched, because `columnId` was given a `maxLength` rather than
baselined.

Two allow-lists grew, both with per-entry reasons:

- `list-pagination-contract.test.ts`'s `EXEMPT` map: **+4 entries**.
- `bundle-map.test.ts`'s under-floor list: **6 → 7**, gaining `T30.81`. The preview-link surface is
  two endpoints, and the revoke endpoint took T30.31 over the ten-endpoint cap, so it had to move
  out. T30.79 also passed through this list and back out again — added when it had four endpoints,
  removed when T46.1d took it to six — so the net change is exactly the one entry.

---

## Two things deliberately not done

**`docs/performance-budget.md`** does not exist on `main`, and two DoD lines in the breakdown
reference it. Creating it would be M46 inventing the performance programme's artefact with one
section in it, so the three numbers are named constants beside the code that enforces them, and are
tabulated under T46.3d in the milestone document: stale grace **30 s**, fan-out reporting threshold
**200 pages**, nested-payload budget **64 KiB**.

**T46.3d AC3 is asserted as a query count, not as wall-clock.** A millisecond assertion inside
vitest passes on a quiet machine and flakes on a loaded one; the property that actually makes a
stale answer fast is that it does no database work before returning, which is deterministic. The
wall-clock number belongs to `npm run perf:bench` — serial, and the main session's to run. It is
not claimed here.

**The ops alert** in the notifications sweep ("invalidation fan-out exceeds its bound") is a logged,
returned and asserted number rather than a notification event, so the pinned `notificationEvents`
count stays at 59 for the coordinator to stack M38's changes onto.

**T46.2a AC6** ("the apply uses M45's copier") is **met by substitution**, not literally. M45 does
not exist on `main`, so this milestone wrote the copier _and_ the D46.3 registry that T45.1b is
meant to read. The ordering is safe in both directions: if M46 lands first, M45 finds the
declarations waiting; if M45 had landed first, M46 could not merge without adding them, because its
own test says so.

**IDEA-46.9** (a structural change recorded as a before/after tree in the change history) is why a
rearrangement writes no field diff: layout structure is not a tracked field on `Entry` in M37's
registry. The rearrangement is still one history batch and can never write one per block, which is
the property AC1 protects, and that is asserted.

---

## Gate

```
typecheck ✅  lint ✅  format:check ✅  gen:inventory:check ✅  gen:bundles:check ✅
vitest: 465 files, 3943 tests, EXIT=0   (baseline on main: 453 files, 3853 tests)
```

+12 test files, +90 tests.
