# Round 8 — the five parallel lanes

**Written 2026-09-05 by the coordinating session.** Base: `main` at the commit this file was
committed on. Five milestones run at once; every one of them was broken down, every question in
them is answered, and every task has an issue carrying its acceptance criteria and its definition
of done.

`/do-milestone <M>` is your operating instruction and it is complete on process. **This file is
what it cannot know** — what is true about _this_ round, _this_ machine and _your_ lane.

---

## The lane table

| wt  | milestone                              | branch                           | first issue | tasks |
| --- | -------------------------------------- | -------------------------------- | ----------- | ----- |
| 1   | **M62b** — Instance Readiness          | `feat/m62b-instance-readiness`   | #674        | 5     |
| 2   | **M60** — Media Depth & Direct Uploads | `feat/m60-media-depth`           | #727        | 11    |
| 3   | **M52** — Curated Collections          | `feat/m52-curated-collections`   | #713        | 9     |
| 4   | **M54** — Person & Place Data          | `feat/m54-person-and-place-data` | #719        | 9     |
| 5   | **M59** — Reporting Depth              | `feat/m59-reporting-depth`       | #726        | 8     |

Your worktree number is fixed by this table. It decides your databases, your Redis port and your
paths, and two lanes sharing one would truncate each other's tables mid-run.

---

## What the owner has granted, in his own words

- **You may push your branch, and you may open your merge request.** Both are authorised in
  advance for this round; you do not need to ask.
- **You may not merge.** The owner merges, one at a time, in dependency order. Not the coordinator
  and not you — this has been the rule every round and it is the one that keeps parallel work safe.
- **Ask the coordinating session about anything.** A question, an ambiguity, a decision that looks
  wrong, a defect that is not yours, a registry you are unsure about — raise it rather than ruling
  on it. A decision made inside a worktree is invisible to the other four lanes until it is already
  load-bearing, which is exactly how a codebase acquires its second way of doing something.

---

## Three things about this machine

1. **`TEST_WORKERS=3`, not the default 5.** Five lanes at five workers is twenty-five concurrent
   vitest processes against ~13 GB of available memory. The gate is slower at 3 and it finishes.
2. **The worktree script now accepts 1–5** and its Redis base moved from 6385 to 6390. At the old
   base, worktree 4 landed on 6389 — held by the neighbouring backend checkout's Redis — and the
   lane would have died at provisioning with an error naming nothing that explains it. Fixed and
   verified in both directions before this round.
3. 🔴 **Run `node scripts/vendor/renderer.mjs` in your worktree before your first gate.** `vendor/`
   is gitignored — it holds the Typst compiler and the Noto Naskh Arabic font — and nothing in
   `npm ci` or the provisioning fetches it. Without it, five tests in
   `test/integration/invoice-render.test.ts` and one in
   `test/endpoint/orders/order-document-pdf.test.ts` fail with an ENOENT inside a font parser, and
   it reads as a regression in whatever you last edited. Idempotent, about a minute. The general
   shape: **a gitignored, out-of-tree artefact presents as somebody else's broken feature** —
   `node_modules` after a dependency lands, the generated Prisma client after a schema change, and
   `vendor/`. When something fails in code you have not touched, ask whether what it needs lives
   outside git before you read the diff.
4. **An orphaned vitest run from a killed shell will wreck the next one.** `TaskStop` kills the
   shell, not the process tree. Several hundred failures all reading
   `Unique constraint failed on (organization_id, key)` inside `resetDatabase` is that, not your
   code. Check `pgrep -fa vitest` before you believe a mass failure.

---

## What the five of you share, and how not to collide

The registry protocol in the `parallel-milestones` skill governs this. Two facts measured for
_this_ round, so you do not have to assume them:

**No migration in this round references a table another lane creates.** Verified across all five:
`UploadGrant` (M60), `Collection`/`CollectionItem` (M52), `UserPhone`/`Division` (M54) and M62b's
progress record all reference only models already on `main`. So the timestamp ordering between your
migrations does not matter — which is the one thing about parallel migrations that normally does.

**The registries are fail-closed by enumeration, not by count.** `personal-data.ts`,
`scoped-tables.ts`, `retention/policy.ts`, `history/registry.ts` and the leakage matrix all fail
_naming_ the model you forgot. Four lanes add six models between them; insert alphabetically, give
every entry its reason, and you cannot collide on a number. **If you do find a pinned count you have
to move, report the old and new value — do not add your `+1` to somebody else's.**

Files more than one of you will touch, all mechanical, all append-only:

| file                                                         | lanes                                                              |
| ------------------------------------------------------------ | ------------------------------------------------------------------ |
| `prisma/schema.prisma`                                       | 1, 2, 3, 4 — append in one block with the milestone in the comment |
| `src/services/authz/catalog.ts` + `legacy-aliases.ts`        | 3 (`collections`), 4 (`divisions`)                                 |
| the five model registries                                    | 1, 2, 3, 4                                                         |
| `src/routes/admin/index.ts`, `src/plugins/swagger.plugin.ts` | 1, 2, 3, 4 — one import, one line                                  |
| generated artefacts (`INVENTORY.md`, bundles, graph)         | never hand-merged — take either side and                           |
| `npm run gen:inventory && npm run gen:bundles`               |

### Bundle ids — assigned, never chosen

`gen:bundles` refuses an endpoint that belongs to no bundle, so a lane adding routes must add a
bundle to `scripts/endpoint-inventory/bundle-map.ts`. **The ids are contiguous and the coordinator
assigns them.** Two lanes each taking "the next free number" collide, and inserting one later
renumbers every bundle after it and desyncs the issues cut from them.

`T30.169` was the last id allocated (M61's block ended there). This round's blocks:

| lane | block                 |
| ---- | --------------------- |
| M62b | **T30.170 – T30.174** |
| M60  | **T30.175 – T30.179** |
| M52  | **T30.180 – T30.184** |
| M54  | **T30.185 – T30.189** |
| M59  | **T30.190 – T30.194** |

Five each, which is more than any lane's honest estimate — **use only what you need and tell the
coordinator which ids you actually wrote.** Unused ids stay unused; a gap costs nothing and a
collision costs a renumber.

🔴 **The lane letter is NOT a cohort marker. `L8` was withdrawn on 2026-09-05 — the coordinator got
it wrong and two lanes caught it independently.** `LANES` (`scripts/endpoint-inventory/bundles.ts:26`)
is a map of **semantic ownership groups** — `L1 public-read`, `L2 storefront-commerce`,
`L3 identity`, `L4 member-services`, `L5 content-back-office`, `L6 commerce-back-office`,
`L7 platform-back-office`. There is no round dimension. M61 using `L7` was not a round-7 marker; its
bundles genuinely were platform back office.

**And the letter drives behaviour, which is why an invented one is worse than a compile error.**
`bundles.ts:219-221` derives the persona markers from it:

```ts
if (bundle.lane === "L3" || endpoints.some((e) => e.auth !== "public")) emoji.add("🔒");
if (bundle.lane === "L2" || bundle.lane === "L6") emoji.add("💰");
if (bundle.lane === "L5") emoji.add("🌍");
```

An `L8` would have compiled the moment somebody added it to the union, and then **silently opted every
bundle in this round out of the security, money and i18n lenses.** A green typecheck and five bundles
missing the review lens they most need.

**So: give each bundle the semantic lane that fits it, and put the reason in the comment above it.**

### Reserving your block in `test/unit/endpoint-bundles.test.ts`

The contiguity check trips on a **gap beneath** your ids, so whoever lands first carries reservations
for the blocks still in flight below theirs. Two maps, and the difference between them matters:

- **`RESERVED_BY_ANOTHER_LANE`** — "another lane holds this and will land it". Reserve the other
  lane's **whole block**, never the count you guess it will spend. Entries are deleted when that lane
  merges. Ids **above** your highest need no reservation: they break no run.
- **`SKIPPED_BY_BLOCK_ALLOCATION`** — permanent. An id a merged milestone never spent, which will
  therefore never exist. `169` (M61's unused tail) belongs here, not in the reservation map: a
  reservation for a lane that has already merged is a claim about the future the past already
  answered.

Both maps are keyed by id, so they conflict textually and merge mechanically — there is no count for
anyone to add a `+1` to.

**Append your block at the end of the file**, under a comment naming the milestone and saying the
block was coordinator-assigned — the shape `bundle-map.ts:2669` already uses for M61. Never insert
into the middle.

Your i18n messages go in **a new domain file per milestone**, never into a shared one. Two lanes
adding a whole file cannot conflict; two editing one file do.

---

## Lane 1 — M62b, Instance Readiness

**Your first task is the one the next wave is waiting on.** T62.1 (#674) moves every settings
reader onto `resolveSettingValue`. M64, M65 and M67 all want the per-organisation overlay, and if
they each invent their own resolver the round after this one produces three of them. Build it as
the answer, not as a local fix.

- **T62.6 (`dummy`) runs last.** Its value is that it exercises everything else in your milestone
  end to end; run first it exercises nothing.
- **ZarinPal, before you meet it in the code:** the sandbox is the same API on
  `sandbox.zarinpal.com` with any UUID as merchant id, so no account is needed.
  🔴 **`code: 101` means SUCCESS** — verify answers `100` once and `101` on every later call for the
  same transaction, and reading `101` as an error turns a double-click into a customer who paid and
  has nothing.
  🔴 **ZarinPal documents no refund** — a thirty-minute reverse (`-63`) and nothing else. What the
  **port** does when a provider cannot refund is a port decision to record, not a provider
  workaround to hide.

## Lane 2 — M60, Media Depth & Direct Uploads

**🔴 T60.10 (#211) is blocked and stays blocked.** It needs reusable field sets — that is #193, and
it is M58 T58.4, which is not in this round. Do not build against it and do not approximate it:
report it in your merge request as the one task deliberately not delivered. Its issue is already
labelled `status::blocked` and its test notes say why they cannot be written yet.

- The bucket is real: `quarkino-core-dev`, Contabo `eu2`, and its four CI variables are set,
  protected and masked. Three tests use it and skip **loudly** when it is absent.
- **Record which provider each AC was proven against.** An emulator that enforces a rule proves
  nothing about one that does not, and the reverse holds too.
- 🟡 One open deployment question, not a blocker: whether virus scanning is on for the client's
  instance. D60.3 proposes default-off. Build to the default and say in your report what the
  `FAILED` path would mean if it were switched on.
- Yours is the biggest lane at eleven tasks — ten deliverable. Pace it by task, not by day.

## Lane 3 — M52, Curated Collections

- **D52.1 and D52.2 are the two decisions everything else rests on.** The item stores an anchor
  entry with a real FK and the public read resolves the sister for the requested locale through
  `findSisterInLocale`; the unique `(collectionId, position)` is ordinary and immediate, and the
  reorder pays for that with a two-pass offset. Prisma cannot declare a deferrable constraint and
  `SET CONSTRAINTS` has an open bug — the doc comment carries the issue number so nobody "improves"
  the constraint away later.
- **Variants are deliberately out** (Q52.2, answered 2026-09-05). No `productUnitId` column. T52.2
  AC 12a requires the doc comment to say so, because three references must not read as an omission
  to whoever arrives next.
- You and lane 4 both add a resource to `catalog.ts`. Append, keep your diff to your lines, and put
  the reason it is its own resource in the comment beside it.

## Lane 4 — M54, Person & Place Data

- **🔴 #711 gates T54.9 and nothing else.** `country-state-city` is GPL-3.0, sits in `dependencies`,
  and this programme distributes instances. The owner has deferred the decision deliberately. If it
  is still open when you reach T54.9, **stop that task and report it** — extending a licensing
  exposure while it is under review is worse than either answer to it. Everything else in the
  milestone proceeds.
- **T54.8 retires `Province`, and it is cheap because it was measured.** Exactly three consumers:
  `reference.repository.ts:14`, `reference.service.ts:27` and the public route
  `reference.routes.ts:52`, plus the seed. Prove the public response shape is unchanged **before**
  you drop anything.
- **T54.3 is the task the milestone is judged on.** Every tree rule already exists in
  `term-validation.ts` and the taxonomy repository. One implementation, not one abstraction — a
  generic tree service both must bend to is worse than geography calling taxonomy's helpers.
- You touch `zone-match.ts` (lane nobody else does) and `coupon/types.ts`. `zone-match.ts` is
  **pure** and must stay so: resolve the division path upstream and inject it, the way
  `isUnionMember` already is.

## Lane 5 — M59, Reporting Depth

- **T59.1 first, and it is not bureaucracy.** It pins what a report costs to declare, and your own
  milestone then adds four reports. You own both sides of that measurement — if one of your reports
  needs a new **required** field on `ReportDefinition`, T59.1's test fails and your merge request
  argues for it. That is the mechanism working, not a problem.
- **No new model for annotations.** T59.4 is a `targetType` on `Remark`, which already has
  attribution, pinning and threading. The diff should contain no migration for it.
- **T59.2 AC 4 is the one that will be traded away under time pressure**, because answering "as at
  now" looks right in every manual test — the cache is warm and the data has not moved. It fails
  exactly when somebody is investigating something that moved, which is the only time anybody drills
  through.
- **Yours adds no model, and it touches `schema.prisma` exactly once.** T59.3 puts a nullable Json
  `anomalyRule` column on `ReportSchedule` — approved 2026-09-05, and the migration references only
  `report_schedules`, which is on `origin/main`. Two conditions on it: `scheduleSignature` must cover
  the rule **canonically**, or two schedules differing only in their band hash identically and the
  second is refused as a duplicate; and the rule is validated at write time **and again at every
  run**, which is the discipline `filters` already carries — _"a filter the report stops declaring
  must not keep being applied by a row nobody re-reads"_.
- Beyond that one column, if you find yourself editing `schema.prisma`, stop and ask. T59.4 in
  particular adds **no** migration.

---

## Finishing

The command's §6 is the procedure. Two things it is worth repeating:

- **`Closes #…` on its own commit, per issue.** GitLab drops the tail of a long list. On three
  measured merges the commit vector executed whole every time; the description's reach has never
  exceeded four.
- **Push, open the merge request, report, stop.** Do not poll CI. Your local gate is the
  verification you are responsible for, and the coordinator needs your worktree left in place for
  a possible rebase.
