# Wave 6 — V · Write-path validation (task breakdown)

> **Status:** ✅ **complete 2026-09-18 — 27 tasks, 30 issues, 32 commits on `wave6/write-path`,
> gate 10 of 10 (14 468 tests passing, 55 skipped, 1 094 files). Merge request !284 is open;
> merging is the owner's call.**
> **Source:** family **V** of `docs/milestones/issue-triage-2026-09-14.md`.
>
> 🔴 **The twelve decisions in §6 were delegated, not answered.** The owner's instruction was to take
> them myself on product and technical grounds and get to the end of the wave. §6 keeps the options
> and my recommendation; **§9 records what was actually decided, and the option that lost** — written
> as each task lands, so a reader finds the decision beside the code rather than in a chat log.

## 1. Recap

The system accepts what it cannot honour: impossible ranges, unknown ids, partial reorders.
**Twenty-nine issues**, verified `opened` + `status::ready` on 2026-09-17 against the live project —
the triage's table is a 2026-09-14 snapshot and the live query is the population, which here agrees
with it exactly, for the second wave running.

This is the sixth wave document and the triage's sixth family by consequence. The numbering note
still applies: **the triage plans by family, this repository numbers wave documents by EXECUTION
order**, so the triage's "wave 4 = M+V" is wave 5 plus this one. Nothing is missing; the two schemes
count differently.

Money was the family where a defect is a figure somebody files. This one is quieter and, in three
places, worse: a write that is **accepted, echoed back, and does nothing**. Four issues here describe
an operator making a configuration the product reports as saved and then ignores — an uncapped
coupon, an unreachable shipping zone, a field order nobody authored, a delivery question never asked.
The failure mode of the family is not an error; it is a 200.

Base: `main` at **`c6f89ba9`** (the wave-5 merge). 28 of the 29 already have scenarios written in
`test/`, most of them skipped with the issue linked — so the wave's exit is largely **un-skipping what
a previous lane already wrote**, which is a materially different starting position from wave 5's.

## 2. The census — what batches, and what does not

### 2.1 🔴 The reorder family is SIX surfaces, not four — and its exemplar is itself wrong

#975 files the shape and names four: content-type fields (#843), taxonomy terms (#881), spec groups
and keys (#903), menu items (#936). It names `assertSameSet` in
`src/repositories/content/entry-layout.repository.ts` as the correct sibling.

Both halves of that framing need correcting, and the corrections change W6.1.

**First: a derived census finds eight endpoints over six distinct operations.**

```
grep -rn '"/.*reorder' src/routes/    →  8 routes
```

| operation           | site                                                  | rejects a foreign id | total | no duplicate |
| ------------------- | ----------------------------------------------------- | -------------------- | ----- | ------------ |
| entry rows          | `entry-layout.repository.ts::reorderRows`             | ✅                   | ✅    | ✅           |
| block arrangement   | `entry-layout.repository.ts::arrangeBlocks`           | ✅                   | ✅    | ✅           |
| entry blocks        | `entry-block.repository.ts::reorderBlocks`            | ✅                   | ✅    | 🔴 **no**    |
| content-type fields | `content-type.repository.ts::reorderFields`           | 🔴 no                | no    | no           |
| taxonomy terms      | `taxonomy-admin.service.ts` + repo                    | ✅                   | no    | no           |
| spec groups / keys  | `spec-admin.service.ts` + repo                        | ✅                   | no    | no           |
| menu items          | `menu-item-admin.service.ts` + repo                   | ✅                   | no    | no           |
| **geo divisions**   | `division-admin.service.ts::reorderDivisionsForAdmin` | ✅                   | no    | no           |

**`reorderDivisionsForAdmin` is a sixth site and no issue in this wave names it.** Its check is the
same one-directional loop the other four have:

```ts
const siblings = await findSiblingIds(parentId);
for (const id of orderedIds) {
  if (!siblings.has(id)) throw new BadRequestError({ messageKey: "geo.reorder_siblings" });
}
```

**Second, and the part that matters more: the two "correct" siblings are not the same guard, and the
one three issues tell you to copy is the weaker one.**

#881, #903 and #936 each cite `reorderBlocks` and each states that _"size plus membership catches a
subset, a superset and a duplicate in one expression"_. Measured, it does not:

```ts
// entry-block.repository.ts — TWO conditions
existingIds.size === requested.size && [...requested].every((id) => existingIds.has(id));

// entry-layout.repository.ts — THREE
have.size === want.size && want.size === requested.length && [...want].every((id) => have.has(id));
```

Against three existing rows `{a,b,c}`, the request `[a,a,b,c]` — **exactly the duplicate shape #843
and #936 measured** — passes the two-condition version and is refused by the three-condition one. A
duplicate is only caught when it shrinks the request's set below the existing size; `[a,a,b]` is
caught, `[a,a,b,c]` is not, and the second is the one an off-by-one drag produces.

So copying the exemplar three of the four issues name would reproduce the defect for the duplicate
case on four new surfaces, and leave `reorderBlocks` itself uncorrected. Only #975 has this right —
it names all three conditions and says the middle one is load-bearing, with a sabotage to prove it.

**And nothing is caught by a schema.** None of the five reorder body schemas declares `uniqueItems`
or `maxItems`; the repository has seven `uniqueItems` in total and not one is on a reorder.

### 2.2 The second shared shape inside the same family: a create that assigns no position

Three of the four also break the ordering **before** any reorder happens, in three different ways:

| surface            | create-time position                              | consequence                                    |
| ------------------ | ------------------------------------------------- | ---------------------------------------------- |
| taxonomy terms     | never assigned; column default `0`                | every sibling of a fresh vocabulary ties       |
| menu items         | written only if the caller sends one; default `0` | the tie is the **starting** state              |
| spec groups / keys | `prisma.specGroup.count({ where: { formId } })`   | collides with an existing row after any delete |
| geo divisions      | written only if the caller sends one              | same as menus                                  |

`count()` is the number of siblings, not one past the highest index; the two agree only while nothing
has ever been deleted. `max(sortOrder) + 1` is the same one-line change in two repository functions,
and appending at the end is the same change in three more.

This is why W6.1 is a task and not a paragraph in W6.2: **a total reorder over a set that starts
degenerate still produces an order nobody authored the first time anybody drags anything.**

### 2.3 🔴 The coupon rule census: 7 of 20 have no `validate`, and the 13 that do are not the safe half

#828 says the handlers _"mostly do not define one"_. Derived from
`src/services/coupon/rules/{gates,effects}.ts`: **20 registered rule types, 7 with no `validate`
at all** — `SCOPE`, `AUDIENCE`, `VIP_ONLY`, `ONE_PER_CUSTOMER`, `CURRENCY`, `COUNTRY`,
`FREE_SHIPPING`.

The number is the smaller finding. The larger one is that **declaring a `validate` is not the same as
validating the config**, and the issue's own table proves it: `USAGE_LIMIT` has one, and it checks
`scope` and nothing else —

```ts
validate: (c) => {
  const raw = c.scope;
  if (raw !== undefined && raw !== "code" && raw !== "rulebook") return 'scope must be "code" or "rulebook".';
  return null;
},
```

— so `{"maxTotal": "5"}` and `{"maxTotall": 5}` both pass a handler that has one. A registry rule of
the shape "every registered type declares a `validate`" would therefore go green over the exact
configuration the issue opens with. **The guard has to be that every declared config KEY is
recognised and typed**, which is a different rule and a larger task, and it is why W6.16 is `L`.

### 2.4 The third grouping: a declaration moves and the stored data does not

Six issues, one sentence: something a value is addressed by changes, and the value is left behind.

| issue | what moves                                                           | what is left                                                                         |
| ----- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| #825  | a content field's `key` or `type`                                    | `entries.data` under the old key — destroyed by the next save                        |
| #827  | the same, _plus_ a sub-field removal in one request                  | the destructive guard counts under the NEW key, so it counts 0                       |
| #844  | a field is detached from a type                                      | `entries.data` addressed by no declaration                                           |
| #902  | a SELECT key's option set shrinks                                    | a `SpecValue` naming a retired option; the entry is unsavable                        |
| #885  | a spec form/group/key is deleted                                     | stale ids in `EntrySpec`'s disable lists; the read hands back what the write refuses |
| #869  | (the other direction) the disable lists are never consulted on write | a required key an entry disabled makes it unsavable                                  |

#825 and #827 are the same subject from the top-level key and the sub-field key, and #827's own text
says they should land together. #869 and #885 are the same two columns from opposite ends, and #885's
own text says a repair that gives them an owner should answer both. **Four tasks for six issues**,
and one shared decision (§6.1) governs the posture for #825, #827 and #902.

### 2.5 🔴 What is NOT a shared shape, measured rather than assumed

- **The `body.x ?? existing.x` fallback.** #819 names three sibling services beyond its own. Grepped:
  `content-field-admin.service.ts` has it twice, `settings.service.ts` three times,
  `profile-fields/definitions.service.ts` once. **But they are not all the same bug** — some of those
  sites feed a validator where reading `null` as "unchanged" is harmless, and only the ones that feed
  a _write_ lose the caller's intent. The task has to classify them, not replace them.
- **The shipping writes.** #851 (rate currency) and #852 (empty zone) touch one file and read as one
  task; they are two decisions with different blast radii — one is money at the point of sale, the
  other is a configuration that does nothing — so they stay separate and adjacent.
- **#911's "all three reference columns".** Partly stale: `createShippingMethod` now calls
  `assertTaxClassKnown`, landed by **wave 5's W5.11 (#904)**. Two of the three remain (`formId`,
  `mediaAssetId`), and the issue's argument is unaffected — but its table is not what it was.

### 2.6 What each cluster is worth, at a glance

| cluster                                    | issues                             | tasks | needs a decision            |
| ------------------------------------------ | ---------------------------------- | ----- | --------------------------- |
| the permutation guard and the create index | #975 #843 #881 #903 #936           | 5     | one, small (§6.1 is not it) |
| a declaration moves, the data does not     | #825 #827 #844 #902 #869 #885      | 4     | §6.1 · §6.2 · §6.3          |
| writes that accept what they cannot honour | #832 #868 #860 #871 #819           | 5     | none                        |
| commerce configuration that decides money  | #830 #828 #851 #852 #879 #905 #911 | 7     | §6.4 – §6.9                 |
| an asset, an evidence trail, an identity   | #821 #910 #1022 #1030 #938 #1039   | 6     | §6.10 – §6.12               |

## 3. What the issues left open, and the measurements that close it

### 3.1 #975 — "four endpoints" is the number to check, not to carry

Answered in §2.1: six operations, eight routes, and one of the two exemplars is a caller rather than
a model. W6.1's acceptance criteria are written against the derived census, not against the table in
the issue, and a `_meta` registry pins the population so a seventh cannot arrive unnoticed.

### 3.2 #828 — how many rules, and is "has a `validate`" the property?

Answered in §2.3: 20 types, 7 with none, and the property is the wrong one. Measured before the task
was sized, which is why W6.16 is `L` and carries a registry with a different rule than the issue's.

### 3.3 #860 — does the create literal drop anything else?

Checked, because "one key short" invites the question. `createEntry`'s literal omits `isTemplate`,
`scheduledPublishAt` and `scheduledUnpublishAt` relative to the shared `toScalarWrite` — but
`createEntryBodySchema` accepts only `isTemplate` of the three, so **the other two cannot be sent and
are not a defect**. One key, as filed. Worth the two minutes: the opposite conclusion would have
widened a `S` task into a schema change.

### 3.4 One thing to carry into W6.1 rather than discover in it

Every one of the four broken reorders is guarded in the **service** and renumbered in the
**repository**, while both correct ones guard in the repository inside the transaction that writes.
Lifting the helper to a shared module and calling it from the services would keep the check outside
the transaction that depends on it — a check-then-act the repo has a whole memory about. **The helper
belongs where the write is**, which for four of the six means the guard moves layers, not just files.

## 4. The shape of the wave

Six phases. **Phases 1, 2 and 4 need no decision and can start immediately** — fourteen of the
twenty-seven tasks. Phase 3 needs §6.1–§6.3, phase 5 needs §6.4–§6.9, phase 6 needs §6.10–§6.12.

**Most of this wave turns a 200 into a 4xx**, which is a contract change on every surface it touches.
The wave will carry `breaking-change` and owes `docs/api-versioning.md` rows **before** the label, per
the owner's 2026-09-07 rule. Counting the tasks whose own issue says so: #843, #828, #852, #851,
#844 (the 404 half), #832, #868, #911, #1030 and the four reorder surfaces — so the row is the norm
here, not the exception, and each task's DoD carries it individually rather than leaving one sweep at
the end.

**One migration is expected** (#1022, a `Claim` → `Asset` relation) and one more is possible (#910, if
the upload is stamped with its form). Both are called out as decisions; nothing else in the wave
changes the schema.

**🔔 Notifications sweep.** This is a family of refusals, so the honest answer for most of it is _no
notification_ — a write that is refused tells its caller synchronously and that is the whole
mechanism. Three exceptions are recorded rather than assumed: **#905** a credential withdrawal is a
security event and gets an **audit entry** (not a notification — it already lands in the feed an
operator reads); **#1022** persisted evidence reaches the inspector through the claim DTO, not through
a new message; **#911** a dangling `formId` discovered at checkout is an **ops alert** in the shape
`commerce.exchange_rate.stale` already uses — proposed as IDEA-6.3 rather than folded in, because it
is a new alert channel rather than a repair.

## 5. The plan

**Twenty-seven tasks for twenty-nine issues.** Two pairs merge because their own issues say they must:
#825 + #827 (the same rename, seen from the top-level key and the sub-field key) and #869 + #885 (the
same two columns, from opposite ends). W6.1 additionally repairs a sixth reorder surface that carries
no issue — the same relationship W5.8 had to #1059.

### Phase 1 — the guard the next four tasks all need

#### W6.1 — #975 one permutation guard, and the census that finds the sixth site `effort:M` · deps: none · **blocks W6.2–W6.5**

**Goal / why:** four endpoints accept a request that cannot be a permutation of what it reorders, and
a partially renumbered page is a corrupted one that reports 200. The correct check exists, is eleven
lines, and is already shared by two endpoints — so the task is to lift it, not to invent it. The
census (§2.1) is what makes this a task rather than four copy-pastes: there are **six** operations,
not four, and the sibling three of the issues tell you to copy is **weaker than the one #975 names**.

**Personas:** 🧱 data · 🔌 api · 🧪 qa · 🎛️ admin-experience

**Current state:**

- `entry-layout.repository.ts::assertSameSet` — three conditions, correct, called twice.
- `entry-block.repository.ts::reorderBlocks` — an inline two-condition copy; accepts `[a,a,b,c]`.
- `content-type.repository.ts::reorderFields` — no check at all.
- `taxonomy`, `spec`, `menu`, `geo` — a one-directional membership loop in the **service**.
- No reorder body schema declares `uniqueItems` or `maxItems`.

**Target state:** one exported guard with the three conditions; every reorder operation calls it, in
the repository, inside the transaction that renumbers (§3.4); every reorder body schema bounds and
de-duplicates its array; a `_meta` registry pins the population in both directions.

**Affected files (likely):** a new `src/repositories/_shared/ordering.ts` (or nearest existing
shared module) · `entry-layout.repository.ts` · `entry-block.repository.ts` ·
`content-type.repository.ts` · `taxonomy.repository.ts` · `spec.repository.ts` ·
`menu.repository.ts` · `division.repository.ts` · the five body schemas ·
`test/endpoint/_meta/reorder-sites.test.ts` (new)

**Sub-tasks:**

- [ ] Lift `assertSameSet`, keeping its doc comment's argument ("partial is worse than refused")
- [ ] Convert the four service-layer loops into repository-layer calls, so the check and the write
      are in one transaction
- [ ] Make `reorderBlocks` a caller rather than a second implementation
- [ ] Add `uniqueItems: true` and a `maxItems` to all five reorder body schemas
- [ ] A refusal that reaches the caller as a 400 with the offending condition named, not an `Error`
- [ ] The `_meta` registry, keyed `<file>::<function>`

**Acceptance Criteria (AC):**

1. Given three rows `{a,b,c}`, when any of the six reorder operations receives `[a,a,b,c]`, then it
   is refused **before any write** — the case that passes `reorderBlocks` today.
2. Given `{a,b,c}`, when a reorder receives a subset `[a]`, a superset `[a,b,c,d]`, an empty list, or
   an id belonging to another parent, then each is refused and the stored positions are unchanged.
3. After any accepted reorder, the persisted positions are exactly `0..n-1`, each once — asserted by
   reading the rows back, not by trusting the response.
4. `reorderBlocks` and the two entry-layout callers go through the same exported function; grep finds
   one implementation of the three conditions in `src/`.
5. The refusal is a `400` in the standard envelope with a message an operator can act on, on all six
   surfaces, and the `Error` throws the repository uses today no longer reach a route.
6. `reorderDivisionsForAdmin` — which no issue names — is repaired with the rest, and has its own
   endpoint scenario.
7. Each reorder body schema refuses a duplicate at the schema layer too (`uniqueItems`), so a caller
   gets `REQUEST_VALIDATION` with the field named before the service is reached.
8. 🔴 `test/endpoint/_meta/reorder-sites.test.ts` fails in **both** directions: a new `/reorder` route
   whose handler does not reach the shared guard fails, and a row naming a site that has gone fails.
9. Sabotage: reducing the guard to `[...want].every((id) => have.has(id))` reddens at least one
   scenario on every one of the six surfaces — the measurement #975 made for two of them, extended.

**Definition of Done (DoD):**

- [ ] all ACs verified by tests
- [ ] the check runs inside the same transaction as the renumbering, on all six
- [ ] `docs/api-versioning.md` row: five endpoints turn 200s into 400s
- [ ] scenario docs updated for all six endpoints
- [ ] green gate · no AI trace

**Test notes:** endpoint scenarios per surface (the four have them written and skipped); one shared
unit test for the guard's three conditions with a truth table; the `_meta` registry.

**Risks / edge cases:** moving the guard from service to repository changes which error type a
service catches — check every caller. A `maxItems` that is too small breaks a large taxonomy; derive
it from the largest plausible sibling set, not from a round number.

### Phase 2 — the four surfaces, each with its own second defect

#### W6.2 — #843 the field reorder becomes total `effort:S` · deps: W6.1

**Goal / why:** the only one of the four with **no** check at all — a field belonging to another
content type shifts this type's entire order by one, because the scoped `updateMany` correctly
refuses to write it and still consumes an index.

**Current state:** `reorderTypeFields` validates that the type exists and hands the array through;
`reorderFields` writes `sortOrder = index` scoped by `contentTypeId`.

**Target state:** the shared guard, and the repository's doc comment corrected — it records
"ids not belonging to the type are ignored" as intended behaviour, which is right about cross-type
**writes** and wrong about totality.

**Acceptance Criteria (AC):**

1. Each of the five rows in #843's measured table is refused with 400 and leaves positions unchanged.
2. A valid total reorder still produces `0,1,2` and both the response and
   `GET /admin/content-types/{id}` reflect it.
3. The repository doc comment no longer describes the foreign-id behaviour as intended.
4. The skipped scenarios in `test/endpoint/admin/content-types.test.ts` are un-skipped and pass.

**DoD:** all ACs · `docs/api-versioning.md` row · scenario doc · green gate

#### W6.3 — #881 a term's position is assigned, kept and permuted `effort:M` · deps: W6.1

**Goal / why:** the reorder is only the third of three holes. `createTerm` never computes an index and
`reparentTerm` carries the old one into a new sibling set, so the state **before** the first drag is
undefined and the reparent case re-creates it.

**Current state:** membership checked one-directionally in `taxonomy-admin.service.ts`; create writes
no `sortOrder`; `reparentTerm` rewrites `path` and `depth` only.

**Target state:** the shared guard; `createTerm` appends after its last sibling; `reparentTerm` places
the term at the end of its new siblings.

**Acceptance Criteria (AC):**

1. Three terms created in order hold distinct positions `0,1,2` with no reorder call.
2. A reparented term arrives at the end of its new parent's children, not at its old index.
3. A subset and a duplicate are each refused; the measured `[a,b]`-leaves-`a,c,b` sequence cannot
   happen.
4. The public term tree's order is the authored one, asserted through `GET /taxonomies/{key}` rather
   than through the rows.
5. Existing terms with tied positions are not rewritten by this task — the decision about them is
   recorded on the endpoint (there is no data loss either way, and a silent renumber of a live
   vocabulary is a bigger act than this task).

**DoD:** all ACs · `docs/api-versioning.md` row · scenario doc · green gate

#### W6.4 — #903 the spec create index stops colliding `effort:M` · deps: W6.1

**Goal / why:** `count()` is the number of siblings, not one past the highest index; they agree only
until the first delete. Two repository functions, one line each — and the reorder half is the shared
guard.

**Current state:** `createGroup` and `createKey` both compute `sortOrder` with
`prisma.specGroup.count(...)` / `prisma.specKey.count(...)`.

**Target state:** `max(sortOrder) + 1`, and the shared guard on both reorders.

**Acceptance Criteria (AC):**

1. Create three, delete the middle one, create a fourth → positions are distinct.
2. The same for keys within a group.
3. Both reorders refuse a subset and a duplicate; the refusals that already work (a group from another
   form, a key from another group, an unknown id, an empty list) are unchanged — asserted, because
   this task must not weaken them.
4. Concurrency: two creates racing do not produce the same index, or the collision is refused by a
   constraint rather than stored. **State which**, and test it.

**DoD:** all ACs · `docs/api-versioning.md` row · scenario doc · green gate

**Risks:** `max + 1` read-then-write is itself a check-then-act. Either take it under the row lock the
create already has, or add a unique index on `(formId, sortOrder)` — decide in the task and say so.

#### W6.5 — #936 a menu item is created with a position `effort:S` · deps: W6.1

**Goal / why:** the surface where the tie is the **default**: three links created through the API all
hold `sortOrder: 0`, so an editor who drags one is reordering a set that already collides.

**Current state:** `createItemForAdmin` writes `sortOrder` only when the caller sends one; the column
defaults to `0`. Membership is checked per parent, one-directionally.

**Target state:** a new item is appended after its last sibling **under its parent**; the reorder uses
the shared guard.

**Acceptance Criteria (AC):**

1. Three items created in sequence hold `0,1,2`; three created under a parent hold `0,1,2` within
   that parent and do not disturb the root ordering.
2. A subset and a duplicate are refused; the existing foreign-id 400 is unchanged.
3. The public menu renders in the authored order, asserted through `GET /menus/{slug}`.
4. An item moved to another parent is placed at the end of its new siblings (the #881 rule, same
   product question, answered the same way).
5. 🔴 **The registry that closes this family lands here**, because this is the last of the three
   create-index tasks and the first point at which every row in it can be green.
   `test/endpoint/_meta/sort-order-assignment.test.ts`, keyed `<file>::<function>`, over the models a
   reorder endpoint renumbers — `ContentTypeField`, `Term`, `SpecGroup`, `SpecKey`, `MenuItem`,
   `Division`, `EntryBlock`, `EntryRow`, `EntryColumn`. Every create of one of those either reaches
   `nextSortOrder` or carries a written reason why its position is total by construction; a write that
   is in neither map fails. Checked in **both** directions, like every registry in this repo: a row
   naming a function that no longer exists fails too. `ContentTypeField`'s row is the open one — see
   #1088, which is not in this wave — so it is classified with that issue as its reason, which is the
   difference between a known gap and an unclassified one.
6. `sortOrder` is not an accepted input on the menu-item create or update, for the reason in
   [§12.3](#123-w63--881--a-position-with-one-authored-writer-and-two-assigning-ones).

**DoD:** all ACs · `docs/api-versioning.md` row · scenario doc · green gate

### Phase 3 — a declaration moves and the stored data does not

#### W6.6 — #825 · #827 a rename over stored content is refused or migrated, and cannot be smuggled `effort:L` · deps: §6.1 answered

**Goal / why:** an entry's content lives in one JSON column addressed by the field definition's
**`key`**. Renaming a key is a schema migration performed by a text input, and the loss is delayed by
one save: the rename returns 200, the values sit under an address nothing claims, and the next entry
save that carries `data` writes them away. #827 is the same act one layer down — a rename in the
**same** PATCH makes the existing item-field destructive guard count under the new key, find zero, and
step aside with its audit entry.

**Personas:** 🧱 data · 🔒 security · 🧪 qa · 🎛️ admin-experience

**Current state:** `editContentFieldDef` passes `key` and `type` straight to `updateContentField`;
`assertItemFieldsRemovable` is called with `body.key ?? existing.key` — the **new** key — and
`countEntriesHoldingItemField` therefore counts against an address no entry uses.

**Target state:** §6.1's posture, applied to both the top-level key and the sub-field guard, with the
count always taken under `existing.key`.

**Affected files (likely):** `src/services/content/content-field-admin.service.ts` ·
`src/repositories/content/content-field.repository.ts` · the audit vocabulary ·
`test/endpoint/admin/content-fields.test.ts` (S6–S8, skipped) ·
`test/endpoint/admin/item-field-admin.test.ts`

**Acceptance Criteria (AC):**

1. Given a field whose key holds values on live entries, when `PATCH` changes `key`, then §6.1's
   answer happens — and whichever it is, `entries.data` and the declaration agree afterwards.
2. A `type` change over stored values is **refused** whatever §6.1 says about renames: there is no
   safe migration from prose to a number, and the issue's own text separates the two.
3. 🔴 `PATCH { key: "questions", config: { subFields: [q] } }` is refused exactly as
   `PATCH { config: { subFields: [q] } }` is — the count runs under `existing.key`.
4. The `force` path still audits, including when the request also renames. Asserted by reading the
   audit row, not by asserting the 200.
5. The control beside it still passes: the identical removal without a rename (S9) is unchanged.
6. A title-only save (`{ title }`, no `data`) still leaves `entries.data` alone — the behaviour that
   makes the loss delayed must not become a new write path.
7. No path through this endpoint can change an address without either refusing or moving the values;
   a test enumerates `key`, `type` and `config.subFields` and asserts each is covered.

**DoD:** all ACs · `docs/api-versioning.md` row (200s become 409s) · the audit action documented ·
scenario doc · green gate

**Risks / edge cases:** `editContentFieldDef` is also on the **import** path — a bulk import that
renames must not start failing silently in a worker. Check that caller explicitly. A migrate answer
has to rewrite `entries.data` for every entry of every type the field is attached to, inside one
transaction, and that is the reason this is `L` rather than `M`.

#### W6.7 — #844 a detach says what it did to the values `effort:M` · deps: §6.2 answered

**Goal / why:** same family, different decision — here the operator **asked** for the removal, so
refusing outright may be wrong; the question is whether they are told. Plus a cheap second half: a
detach of a field that is not attached returns 200, because `deleteMany` matching nothing succeeds.

**Current state:** `detachFieldFromType` guards one unrelated thing (a sibling's `visibleWhen`
naming the departing field, 409) and never consults `entries.data`. `detachField` is a `deleteMany`.

**Target state:** §6.2's answer, recorded on the endpoint; and a 404 when the field is not attached.

**Acceptance Criteria (AC):**

1. Detaching a field whose key holds values on this type's entries follows §6.2's rule, and the rule
   is written in the route description — not only in this document.
2. `DELETE` for a field that is not attached to this type returns **404**, distinguishable from the
   success case by status alone.
3. The existing `visibleWhen` 409 is unchanged — asserted, so this task cannot weaken it.
4. If §6.2 is "detach and say so", the response carries the count of entries whose values are now
   unreferenced, and a scenario asserts the count is right rather than merely present.

**DoD:** all ACs · `docs/api-versioning.md` row (a 200 becomes a 404) · scenario doc · green gate

#### W6.8 — #902 a SELECT option set cannot be shrunk under stored values `effort:M` · deps: §6.1 answered

**Goal / why:** the storefront consequence makes this the sharpest of the six. A retired option keeps
rendering on the **public** spec sheet — `localizeSpecValue` falls back to the raw value when the
label map has no entry, which is correct for an untranslated option and indistinguishable from a
removed one — and the entry becomes unsavable, because the read returns a value its own write refuses
with 422.

**Current state:** `buildKeyWrite` treats `options` as a scalar to overwrite; its only rule is that an
optioned key ends with at least one option. Nothing reads `SpecValue`.

**Target state:** §6.1's posture, applied to the option set.

**Acceptance Criteria (AC):**

1. Removing an option that at least one `SpecValue` holds follows §6.1's answer, naming the count if
   it refuses.
2. 🔴 After the write, `GET /content/{typeKey}/{slug}/specs` never renders a value the vocabulary does
   not contain — asserted on the **public** read, because that is the surface the defect reaches.
3. `GET /admin/entries/{id}/specs` → `PUT` of that exact body is a 200, for every entry of the type,
   after any accepted option change. The read/write round trip is the invariant, not the option list.
4. Adding an option, renaming a label, and reordering options are all still 200 — this task must not
   make an ordinary vocabulary edit expensive.
5. `key` and `type` remain absent from `updateKeyBodySchema` (they are already protected); a test pins
   that, because the obvious repair is to start accepting them.

**DoD:** all ACs · `docs/api-versioning.md` row · scenario doc · green gate

#### W6.9 — #869 · #885 the per-entry disable lists get an owner `effort:M` · deps: §6.3 answered

**Goal / why:** two `String[]` columns that no foreign key can prune and no writer consults. From one
side (#869) a required key an entry has disabled makes that entry permanently unsavable — there is no
order of requests that escapes it. From the other (#885) deleting a form leaves ids that the read
returns and the write refuses, so the panel would have to strip ids it never added.

**Current state:** `putEntrySpecForAdmin` builds `resolvedKeys` from the assembled active form and
validates all of them, with the disable lists nowhere in the expression; `validateSpecValues` iterates
the **keys**, so a key absent from the body is still checked. `deleteSpecFormForAdmin` deletes and
busts the cache.

**Target state:** the validated key set is the active keys **minus** the entry's disabled keys and the
keys of its disabled groups; and §6.3's answer for the stale ids.

**Acceptance Criteria (AC):**

1. `PUT` with `{ values: {ram}, disabledKeyIds: [weight] }` on a form where `weight` is required is a
   **200** — the request that is a 422 today.
2. A value **and** a disable for the same key in one request resolves per §6.3 (rejected naming the
   key, or the value dropped), and the stored state never holds both.
3. After deleting a form, a group or a key, `GET /admin/entries/{id}/specs` → `PUT` of that exact body
   is a 200 — the round trip, asserted from all **three** delete endpoints, not just the form one.
4. The membership refusals that work today (`spec.disabled_group_unknown`, `spec.disabled_key_unknown`)
   are not weakened for a genuinely unknown id sent by a client — §6.3's cheap option would weaken
   exactly this, which is why it is a decision.
5. The read continues to honour the lists; a test asserts read and write agree by construction (one
   function computes the effective key set, both call it).

**DoD:** all ACs · `docs/api-versioning.md` row if a status moves · scenario docs for the three
deletes · green gate

**Risks:** pruning on delete touches every `EntrySpec` row of the type — bound it, and say what
happens if the update fails after the delete has committed.

### Phase 4 — writes that accept what they cannot honour (no decision needed)

#### W6.10 — #832 an impossible range is refused at definition time `effort:S` · deps: none

**Goal / why:** the acceptance criterion's own example. `min: 100, max: 1` is stored happily and no
value can ever be saved into the field; the author sees an error about **their** value, days later
and a layer away. `config-validation.ts` states the posture and does not enforce it: _"Enforced at
WRITE time: by value time the definition is stored and the author has gone."_

**Current state:** AJV checks each bound alone; the NUMBER branch copies `min`/`max` through verbatim;
`minLength`/`maxLength` are columns and never reach `config-validation.ts`.

**Acceptance Criteria (AC):**

1. `POST` and `PATCH /admin/content-fields` each return **400** for `min > max` and for
   `minLength > maxLength`, with `details.fields` naming the offending bound.
2. `min === max` is accepted — a single-value range is a legitimate configuration.
3. Equality and absence cases: one bound alone, both absent, and `null` for either are all accepted.
4. A SELECT option's `value` must be a non-empty string and duplicate option values are refused —
   the "related, not filed separately" half of the issue, included because it is the same branch and
   the same request.
5. Existing fields already stored with an impossible range are not rewritten; the read still returns
   them (this task closes the door, it does not audit the house).

**DoD:** all ACs · `docs/api-versioning.md` row (201s become 400s) · scenario doc · green gate

#### W6.11 — #868 a price list is resolved like the currency beside it `effort:S` · deps: none

**Goal / why:** every other reference on this endpoint is resolved before use — `currencyCode` goes
through `getCurrency`, which is deliberately the existence **and** active check. `priceListId` goes
straight into the write, so an unknown id is a **500 from inside the transaction** and a real list in
another currency is a 200 that produces a price no resolver will ever select.

**Current state:** `saveEntryPriceForAdmin` resolves the currency and passes `body.priceListId ?? null`
untouched into `saveEntryPrice`.

**Acceptance Criteria (AC):**

1. An unknown `priceListId` → **404** in the standard envelope. No path from a well-formed admin
   request to a 500 — asserted by the status, and by the absence of an unmapped Prisma error in the log.
2. A price list whose `currencyCode` differs from the body's → **422** with `priceListId` in
   `details.fields`.
3. The currency's own 404s (`ZZZ` unknown, `GBP` inactive) are unchanged.
4. The history bar the write is transactionally bound to (M55 T55.1b AC12) is still written on the
   success path, and **not** written on either refusal.

**DoD:** all ACs · `docs/api-versioning.md` row (a 500 becomes a 404) · scenario doc · green gate

#### W6.12 — #860 the entry create writes the column its update writes `effort:S` · deps: none

**Goal / why:** `isTemplate` is declared on the request schema, defaulted by the service, carried in
the repository's input type — and absent from `createEntry`'s hand-built `data` literal. The update
path goes through the shared `toScalarWrite` and is correct. A 201 with `isTemplate: false` in the
body is the only signal, and nothing reads it.

**Current state:** verified — `toScalarWrite` spreads `isTemplate`, `createEntry`'s literal does not.
`scheduledPublishAt`/`scheduledUnpublishAt` are also absent from the literal but **cannot be sent**
(§3.3), so this is one key, as filed.

**Acceptance Criteria (AC):**

1. `POST /admin/entries { isTemplate: true }` → the row carries it, the response reflects it, and
   `GET /admin/entries?isTemplate=true` finds it.
2. `POST` without the key still creates a non-template.
3. 🔴 The template rules that assumed templates could only arrive by update are re-checked against a
   create that can now produce one: `entries_template_never_published` and `publishEntry`'s refusal.
   A scenario creates a published-status template directly and asserts the documented outcome.
4. A test asserts the create and the update agree on this column — the shape that would have caught
   it, rather than one more assertion about one key.

**DoD:** all ACs · scenario docs (`POST_admin_entries.md`, `GET_admin_entries.md`) · green gate

#### W6.13 — #871 a removed term busts its own taxonomy `effort:S` · deps: none

**Goal / why:** the busted set is derived from the **new** term ids, so a removal busts nothing — and
when the new set is empty, which is the total-removal case a stale listing hurts most, nothing is
busted at all. The public category page keeps listing a de-categorised entry for up to an hour, with
a tree count that does not match the list beneath it. The correct version is three functions up in the
same file, for a different reason.

**Current state:** `setEntryTermsDirect` computes `toAdd`/`toRemove` correctly and then derives
`affectedKeys` from `unique` only. `resolveTermTaxonomyKeys` is already imported.

**Acceptance Criteria (AC):**

1. Removing the last term busts that term's taxonomy; `GET /taxonomies/{key}/terms/{slug}` no longer
   lists the entry, without waiting for the TTL.
2. Moving an entry from taxonomy A to taxonomy B busts **both**.
3. 🔴 `{ termIds: [""] }` is a `400 REQUEST_VALIDATION` rather than a silent clear-everything —
   `minLength: 1` on the schema's `items`, so it fails where a non-string already fails.
4. The sibling `syncEntryTerms` path is unchanged, and a test asserts the two agree on the busted set
   for the same transition.

**DoD:** all ACs · `docs/api-versioning.md` row for the `[""]` status change · scenario doc ·
green gate

#### W6.14 — #819 `config: null` clears a config, on the writes where it means that `effort:M` · deps: none

**Goal / why:** `??` falls back on `null` as well as `undefined`, so an explicit `null` — the caller
asking to clear — is read as "the caller said nothing". The stored policy stays attached, the endpoint
says it was saved, and a FILE field carrying a policy can then never change type: there is **no**
payload that succeeds, because the cleared config resolves back to the stale one and the non-FILE
guard refuses it.

**Current state:** `form-admin.service.ts::editField` uses
`body.config ?? (existing.config as FormFieldConfig | null)`. Grepped, the same spelling appears in
`content-field-admin.service.ts` (×2), `settings.service.ts` (×3) and
`profile-fields/definitions.service.ts` (×1) — **and they are not all the same bug** (§2.5).

**Acceptance Criteria (AC):**

1. `PATCH /admin/form-fields/{id} { config: null }` clears the stored config and the row round-trips
   as `null`.
2. `PATCH { type: "TEXT", config: null }` over a FILE field with a policy succeeds — the dead end is
   gone, asserted as a sequence rather than as a single request.
3. Clearing a policy makes it unreferenced: `assertPolicyUnreferenced` then permits deleting a policy
   nothing uses. Asserted end to end, because this is the consequence the issue is really about.
4. 🔴 Each of the six sibling sites is **classified in a comment**: does reading `null` as "unchanged"
   lose a caller's intent here, or is this a validator where it cannot? The ones that lose intent are
   repaired; the ones that cannot are annotated with why. A test enumerates them so a seventh cannot
   arrive unclassified.
5. Every other optional column on the same writes still treats `undefined` as "leave alone".

**DoD:** all ACs · `docs/api-versioning.md` row · scenario doc · green gate

**Risks:** widening `?? ` to an explicit `!== undefined` on a settings write changes what a partial
PATCH does to a column that is currently never cleared — check each of the six against its own
callers before changing it, which is what makes this `M`.

### Phase 5 — commerce configuration that decides money

#### W6.15 — #830 a coupon edit reaches the redemption, or says it did not `effort:M` · deps: §6.4 answered

**Goal / why:** the wave's one `priority::critical`. `PATCH /admin/coupons/{id}` writes `Coupon.rules`,
answers 200, echoes the new rules, and `GET` reports them — and once the coupon's rulebook has a
published version, `resolveRules` prefers that version and the edit reaches **nothing**. Measured:
halving a discount from 50% to 5% leaves every cart discounted 50%, indefinitely. It is also
**undiagnosable from the coupons API alone** — the DTO carries no `rulebookId` and no published-version
marker, so two coupons that look identical behave differently.

**Personas:** 💰 finance · 🎛️ admin-experience · 🔌 api · 🧪 qa

**Current state:** `updateCouponForAdmin` writes `Coupon.rules` and nothing else.
`coupon-cart.service.ts::resolveRules` prefers the frozen version, then the rulebook's current
published version, and falls back to `Coupon.rules` only when there is no published version.
`prisma/schema.prisma` says the column is "read by NOTHING", which is false and is the sentence that
makes the endpoint look harmless.

**Acceptance Criteria (AC):**

1. 🔴 A reproducing test exists **first**: publish the rulebook, PATCH the rules, evaluate a cart, and
   assert the discount. It fails before the repair and passes after.
2. §6.4's answer is implemented, and whichever it is, **no request answers 200 while echoing a value
   that decides nothing**.
3. The control still passes: on a coupon whose rulebook was never published, the PATCH still moves the
   discount.
4. An operator can tell the two regimes apart from the coupons API — the DTO carries enough to do so,
   and a scenario asserts a rulebook-backed coupon is distinguishable from a legacy one.
5. The `Coupon.rules` schema comment is corrected to name `resolveRules` as its reader.
6. A regression guard that does not depend on this endpoint: a test asserts the set of readers of
   `Coupon.rules`, so a future "the column is dead, drop it" is a failing test rather than an outage.

**DoD:** all ACs · `docs/api-versioning.md` row · 🔒 financial impact stated in the MR · scenario doc ·
green gate

#### W6.16 — #828 every coupon rule config is validated at write time `effort:L` · deps: §6.5 answered

**Goal / why:** a mistyped gate does not fail — it **silently removes the restriction**. The readers in
`rules/config.ts` return `null` for a wrong-typed value and every gate treats `null` as _not
configured_. `USAGE_LIMIT {"maxTotal": "5"}` — which is what an HTML form produces without coercion —
is an **unlimited** coupon. `SCOPE {"includeProducts": "p1"}` is 10% off the whole cart.

**Current state (measured, §2.3):** 20 registered rule types; **7 declare no `validate`**; and of the
13 that do, at least `USAGE_LIMIT` validates one key and ignores the two that matter. `POST
/admin/campaigns` already refuses an inverted window with `campaign.window_inverted`; the coupon side
accepts it — two promotion mechanisms disagreeing about the same rule.

**Acceptance Criteria (AC):**

1. Every row of #828's measured table is a **400** naming the rule index and the offending key.
2. 🔴 An **unrecognised config key** is an error, not ignored — `{"maxTotall": 5}` must fail, and it is
   the row a per-key type check alone would miss.
3. Every one of the 20 registered types declares a `validate` **and** that `validate` accounts for
   every key its own reader reads. A `_meta` registry asserts the second, not only the first:
   "declares a `validate`" goes green over the issue's opening example (§2.3).
4. `WINDOW` refuses an inverted window with the same message shape the campaign side uses — the two
   mechanisms stop disagreeing, asserted by comparing the two refusals.
5. `TIERED` refuses a percent above 100, as `PERCENTAGE` already does.
6. §6.5's migration answer is implemented for rules already stored in a broken shape, and a scenario
   drives a stored-broken coupon through a redemption to prove what happens.
7. Sabotage: deleting any one `validate` reddens a scenario naming that rule type.

**DoD:** all ACs · `docs/api-versioning.md` row (201s become 400s) · 🔒 financial impact stated ·
scenario docs · green gate

**Risks:** an over-strict key check breaks a coupon an instance already has — which is precisely why
§6.5 exists and why the registry test must list the recognised keys per type rather than infer them.

#### W6.17 — #851 a shipping rate's currency is resolved at write time `effort:M` · deps: §6.6 answered

**Goal / why:** money at the point of sale, in whichever direction the two currencies differ. Any
three-letter string is accepted; at quote time the converter finds no rate, **keeps the number**, and
flags it `approximate: true` — so `5 000 000` authored in IRR is quoted as **€50 000**. Both writes
returned 201. The quote-time fallback is honest and should stay; it is a last resort for a rate that
became unconvertible, not a substitute for validating one that never could be.

**Current state:** `createShippingRate` checks the method and the zone exist and nothing else;
`updateShippingRate` checks only that the rate exists; the schema bounds `currencyCode` to three
characters. `POST /admin/campaigns` calls `getCurrency(code)` in its `validate` — the sibling that
already does this.

**Acceptance Criteria (AC):**

1. 🔴 A reproducing test first: author a rate in an unknown currency, read `GET /shipping/offers`, and
   assert the quoted figure. It fails before and passes after.
2. Create and update each refuse a currency that does not exist, is inactive, or has no exchange rate
   to the shop's default — with the field named.
3. The default currency itself is always accepted (there is nothing to convert).
4. The quote-time `approximate: true` fallback is **unchanged**, asserted — this task closes the door
   upstream and must not alter the behaviour behind it.
5. §6.6's answer for rates already stored unconvertible is implemented and visible to an operator.

**DoD:** all ACs · `docs/api-versioning.md` row · 🔒 financial impact stated · scenario doc · green gate

**Note:** #851's own closing note is right and worth keeping — the criterion's "or referencing an
unknown tax class" half is `ShippingMethod.taxClassKey`, which **wave 5's W5.11 (#904) already
landed**. Nothing is owed here.

#### W6.18 — #852 a shipping zone that can never match is refused `effort:S` · deps: §6.6 answered

**Goal / why:** a zone with no country codes, no region codes, no postcode patterns, no division ids
and `matchesUnion: false` is accepted with 201 and can never match any destination. Every rate
attached to it is unreachable and the operator has no signal — the zone lists normally, the rate lists
normally, and the offer simply never appears. `POST /admin/campaigns` already refuses the analogous
configuration with `campaign.targets_required`, with the reasoning recorded: _"a targeted campaign with
no targets would silently apply to nothing."_ The two endpoints disagree.

**Current state:** `createShippingZone` is a direct pass-through to `createZone`; `updateShippingZone`
checks only existence. `matchLevel` tests exactly the five dimensions.

**Acceptance Criteria (AC):**

1. A create with no match dimension is refused, naming the fields, in the campaign endpoint's shape.
2. A `PATCH` that would **clear** the last dimension of a working zone is refused the same way — the
   path the issue notes and the one a test is most likely to miss.
3. `matchesUnion: true` alone is a valid zone (it is a dimension).
4. The refusal enumerates the five dimensions the matcher actually tests, derived from `matchLevel`
   rather than restated — so a sixth dimension cannot be added without this refusal learning about it.
5. §6.6's answer for zones already stored empty.

**DoD:** all ACs · `docs/api-versioning.md` row (201s become 4xx) · scenario doc · green gate

#### W6.19 — #879 one answer to "which zone is this address in" `effort:M` · deps: §6.7 answered

**Goal / why:** two implementations of one question, in one product, disagreeing — and only one of them
wrote the rule down. The tax resolver gates on country first and says why: _"A zone that names
countries only applies inside them, whatever else matches."_ The shipping matcher tests the postcode
with no country test in front of it, and **postcode is the highest rank on the ladder** — so a zone
`{countryCodes: ["FR"], postcodePatterns: ["75***"]}` also matches an Italian destination whose zip is
`75100` (Matera) and beats the correct Italy zone. Finding 1 is what makes it reachable from customer
input: `POST /me/addresses` validates the country and nothing about the postcode.

**Current state:** `zone-match.ts::matchLevel` — no country test before the postcode branch;
`commerce/tax/zone-resolver.ts` — the opposite, with the comment. `address.schemas.ts` bounds `zip` to
1–20 characters. `S8` in `test/endpoint/account/addresses.test.ts` **pins** the current address
behaviour with this issue referenced, so building validation turns that test red by design.

**Acceptance Criteria (AC):**

1. §6.7's answer is implemented **in one place**, and a test asserts the shipping matcher and the tax
   resolver now answer the same question the same way for a shared corpus of destinations.
2. The Matera case: a `75100` Italian address does not match the Paris zone.
3. A zone with **no** country codes still matches a postcode across countries — the deliberate case
   `test/integration/shipping-zone-division.test.ts` already relies on for its division zone.
4. `S8` is revisited rather than deleted: it is rewritten to assert the new behaviour, with the issue
   reference removed.
5. If §6.7 also builds postcode/country validation, it is per-country and `details.fields` names `zip`;
   if it does not, the endpoint says in its description that a postcode is free text.

**DoD:** all ACs · `docs/api-versioning.md` row if the address write gains a refusal · 🔒 financial
impact stated (rate selection is money) · scenario doc · green gate

#### W6.20 — #905 a credential can be withdrawn `effort:M` · deps: §6.8 answered

**Goal / why:** a secret written by mistake cannot be taken back. `mergeCredentials` only ever adds or
overwrites; the empty string is documented as "leave as-is", so the obvious guess does the **opposite**
of what a person expects; and `null` is refused by the schema. A credential is write-only, so the
operator cannot even read what is there to correct it — the only signal is the field **name** in
`credentialFields`, which every actor holding `shipping.view` can read. "Which secrets does this
instance still hold" has no answer an operator can act on, and a white-labelled product gets asked.

**Current state:** `carrier.service.ts::mergeCredentials`; `credentials` values typed as `string` in
`carrierWriteProps`, so `null` cannot reach the service.

**Acceptance Criteria (AC):**

1. §6.8's spelling removes a credential field: the name leaves `credentialFields` and the ciphertext
   leaves the row. Asserted on the stored row, not only on the DTO.
2. The empty-string convention ("leave as-is") is unchanged and documented where it is used — two
   spellings that differ by one character must each say what they do.
3. 🔴 A removal is **audited**: withdrawing a credential is a security event, and the audit row names
   the carrier and the field but never the value.
4. T29.23's write-only guarantee is re-asserted: credentials round-trip encrypted, are returned as
   field names only, on create, read and list. A scenario proves the removal path does not become a
   read path.
5. Removing a field that was never set is not an error (or is a 404 — decide and pin it).

**DoD:** all ACs · the audit action documented · `docs/api-versioning.md` row if the schema widens ·
🔒 assessed against T29.23 · scenario doc · green gate

#### W6.21 — #911 a method's references resolve, or the method says they do not `effort:M` · deps: §6.9 answered

**Goal / why:** a shipping method whose form is deleted **silently stops asking its required checkout
questions** — a door code, an access instruction, a customs declaration. The order is accepted and
looks complete; nothing in the response, the order record or the admin DTO says a question was
skipped. And the **same function** already decided the opposite way for the sibling case: a method that
`requiresSlot` with no window config is a 400 `checkout.delivery_window_missing`, with a comment saying
a misconfiguration should fail loudly. Two operator misconfigurations, opposite answers, four blocks
apart.

**Current state:** `ShippingMethod.formId` is a plain `String?` with no relation and no write-time
check; `delivery-window.service.ts::resolveDeliverySelection` treats a missing form as "no questions".
`mediaAssetId` is unchecked too; `taxClassKey` **is** checked as of W5.11 (§2.5).

**Acceptance Criteria (AC):**

1. `POST`/`PATCH /admin/shipping/methods` refuse an unknown `formId` and an unknown `mediaAssetId` with
   the field named, in the shape an unknown rule type already uses.
2. §6.9's answer for a method whose `formId` cannot be resolved at checkout, and a scenario that drives
   it: create a method with a required question, prove the 422, delete the form, check out again.
3. Whichever §6.9 chooses, an operator can **see** it on the admin method read — a dangling reference
   is visible before a customer is not asked.
4. The `requiresSlot` refusal is unchanged, and a test puts the two side by side so the pair cannot
   drift apart again.
5. The `taxClassResolved` flag W5.11 added is the precedent for (3); follow it rather than invent a
   second shape.

**DoD:** all ACs · `docs/api-versioning.md` row · scenario docs · green gate

### Phase 6 — an asset, an evidence trail, an identity

#### W6.22 — #821 a FILE field's upload policy governs its upload `effort:S` · deps: none

**Goal / why:** every per-field upload rule on a form is decorative. An operator restricting a passport
field to PDFs under 1 MB gets a field that accepts any image the instance-wide `form_file` policy
allows, at that policy's cap, on an **unauthenticated** endpoint — and the admin API reports the
restriction as saved. `uploadFormFile`'s own doc comment describes the behaviour that does not happen:
_"the types and the cap are the `form_file` policy's, unless the field names another."_

**Current state:** two links, either of which alone would break it —
`form-submission.service.ts::uploadFormFieldFile` calls `uploadFormFile` with no `policyKey`, and
`form/mappers.ts::toPublicFormDTO` does not carry `config`, so the key is not reachable from where the
decision is made even if step one asked for it.

**Acceptance Criteria (AC):**

1. 🔴 The discriminating case: a policy allowing only `RAW`/`application/pdf` at 1 KB, named by the
   field, against a 100-byte PNG → **refused**. The same upload with no field policy → accepted under
   `form_file`. Both halves, because only the pair proves the key is read.
2. The fallback to `form_file` holds when the field names no policy.
3. The public DTO carries only what the upload decision needs — adding `config` wholesale would put a
   field's whole configuration on an unauthenticated read; a scenario asserts nothing else leaked.
4. `upload-policy-selection.test.ts` keeps proving the definition half; this task adds the enforcement
   half beside it, and a comment in that file says which test proves which.

**DoD:** all ACs · 🔒 assessed (an unauthenticated endpoint's limits) · scenario doc · green gate

#### W6.23 — #910 a submission may only reference an asset it is entitled to `effort:M` · deps: §6.10 answered

**Goal / why:** `findAssetsByIds` is an unscoped `findMany` over every asset in the instance, and
existence is the only check. An unauthenticated submission may reference any asset id it knows — a case
document, a data export, another visitor's CV — and the operator reading the lead is shown a file the
submitter had no right to attach, with the submission now asserting a relationship that does not exist.
Ids are cuids, so this is a targeted attach rather than a sweep, which is why it is `medium` and not
higher.

**Current state:** the FILE branch of the submit path checks `found.has(c.value)` and nothing about
who uploaded it, which form it was for, or whether it is private.

**Acceptance Criteria (AC):**

1. The S7 scenario in `test/endpoint/forms/public-forms.test.ts` (skipped) passes: an asset uploaded
   for form A cannot be submitted with form B.
2. An asset uploaded for **this** form and field is accepted, and re-uploading works — the happy path
   must not become fragile.
3. An asset already referenced by another submission is refused, or is not — decide, pin it, and say
   why in the route description.
4. §6.10 decides whether the check is a shared "may this actor reference this asset" helper covering
   the UGC path (#898, outside this family) or scoped to forms. If shared, #898's two unowned sides are
   covered and that issue is updated; if scoped, the route description says so.
5. A guest submission still works for its own upload — the endpoint is unauthenticated by design and
   this task must not make it require an account.

**DoD:** all ACs · 🔒 assessed · `docs/api-versioning.md` row (a 201 becomes a refusal) · scenario doc ·
green gate · #898 updated either way

#### W6.24 — #1022 a return's evidence is stored, resolved and owned `effort:L` · deps: §6.11 answered

**Goal / why:** three of the five return reasons require evidence, and the requirement is enforced by
**counting the ids**. That is the only place `evidenceAssetIds` is read: never resolved to an `Asset`,
never checked against the caller, never stored. Forty characters of `x` is accepted. The customer
believes their photographs are with the return; the inspector opens an authenticity claim — the reason
that exists _because_ provenance is in question — and has nothing to look at; and the rule reads as
enforced in every review of the file, because `requiresEvidence` is a column, is seeded on three
reasons, is checked, and refuses.

**Current state:** `claim.service.ts::raiseClaim` — `if (reason.requiresEvidence && (input.evidenceAssetIds ?? []).length === 0) throw`. The `Claim` model has no evidence column and no asset relation.

**Acceptance Criteria (AC):**

1. §6.11's answer. If persist: a `Claim` → `Asset` relation (migration), resolution at raise time, and
   the ids on the claim DTO so the inspector's screen can show them.
2. 🔴 An id that does not resolve **or does not belong to the claimant** is refused — the check that is
   missing rather than merely unstored, and the one that makes "forty characters of `x`" fail.
3. The empty-array refusal that works today is unchanged, asserted beside the new ones.
4. A reason with `requiresEvidence: false` still accepts a claim with no ids, and still stores any ids
   that are sent — or refuses them; decide and pin it.
5. If §6.11 is "remove the requirement", then `requiresEvidence` leaves the seed, the model and the
   check together, and a test asserts no half of it survives.
6. The existing pinning test (`claims.test.ts`, "accepts any string as evidence") is rewritten rather
   than deleted — it is the before-picture and its replacement is the after.

**DoD:** all ACs · migration with a comment saying why nothing is backfilled · `docs/api-versioning.md`
row · 🔒 assessed (asset ownership) · scenario doc · green gate

#### W6.25 — #1030 an operator can withdraw a return, or is told they cannot `effort:S` · deps: §6.12 answered

**Goal / why:** the refusal asks for something the request has no way to send. `guard.customer_confirmed`
demands `ctx.input.confirm === true`; `confirm` reaches it from the **customer's** cancel route, whose
schema requires it; the admin transition body is `additionalProperties: false` over
`toStateKey`/`note`/`notifyUser`, so sending it is a 400 `Unknown field.` and omitting it is the 422.
There is no third option. And `allowAdmin` is not stated on the row at all — the seed applies
`?? true`, so "admins may cancel" is a **default**, not a decision anyone recorded.

**Current state:** `claim/effects.ts::guard.customer_confirmed`; `prisma/seed/claims.ts`;
`claimTransitionBodySchema`.

**Acceptance Criteria (AC):**

1. §6.12's answer: either `allowAdmin: false` on the row — making the refusal a clean 403 naming the
   reason — or the operator's route gains its own confirmation.
2. The customer's own cancel is unchanged, asserted, including its one-click refusal.
3. Whichever is chosen, the seeded row **states** `allowAdmin` explicitly rather than relying on the
   `?? true` default, so the next reader finds a decision instead of an omission.
4. The pinning test that holds both halves (the 422 and the 400) is rewritten to the new behaviour.
5. Sequenced with #1028 if that lands first — this becomes the only move an operator still cannot make,
   and the misleading refusal would read as a second bug.

**DoD:** all ACs · `docs/api-versioning.md` row · scenario doc · green gate

#### W6.26 — #938 the menus read is bounded `effort:S` · deps: none

**Goal / why:** `GET /menus?slugs=` accepts a list of any length and resolves every entry concurrently
— one Redis `GET` per slug, plus a lookup and a `listItems` on a miss — with no cap anywhere. 1 200
slugs is a 200. The route is `public-unauthenticated`: 100 requests a minute, per address, no
credential, so it is roughly a hundred-thousand-fold multiplier on one address's budget against a pool
a worktree sizes at five. Amplification rather than a usable denial of service, which is why it is
`medium` — and the cap is one line, with the pattern already established next door.

**Current state:** `menusQuerySchema` declares `slugs: { type: "string" }` with no `maxLength`;
`getPublicMenus` maps the unique slugs through `Promise.all`.
`GET /content/{typeKey}/specs/compare` caps at five and checks the count **before the first database
read**.

**Acceptance Criteria (AC):**

1. A list above the cap is refused **before** any lookup, in the sibling's shape
   (`BadRequestError` with the max in `params`). A test asserts no query ran, not only the status.
2. The cap admits the real use — a storefront fetching its header and footer — and the seed's four
   menus; eight to ten, stated in the schema description.
3. `maxLength` on `slugs` as well, so the bound exists at the schema layer too: one bounds characters,
   the other bounds work, and the issue is right that neither alone is enough.
4. The two smaller things in the same handler are answered rather than left: `GET /menus/` with no
   `slugs` returns `{}` and the route description says so; and the collection read gains the ETag its
   single-menu sibling already carries, or an explicit note saying why not.

**DoD:** all ACs · `docs/api-versioning.md` row · scenario doc · green gate

#### W6.27 — #1039 a signed-in customer is recorded as themselves `effort:S` · deps: none

**Goal / why:** two handlers read `request.user?.userId ?? null` on routes that register **no**
`onRequest` hook, so `request.user` is never populated and every waitlist entry and warranty
registration is anonymous. The columns have relations and are never set from the only path a customer
uses. It is `low` because the one consumer today works around it — `export-records.ts` matches on
`OR: [{ userId }, { email }]` and says why — so GDPR export is unaffected. What is affected is the next
feature that assumes the column means something, and the cost meanwhile is that **the code reads as
though the linkage works**.

**Current state:** `routes/inventory/verification.routes.ts` — two `request.user?.userId ?? null`
reads, no hook. Every other public route with an optional identity registers
`fastify.authenticateOptional` (`catalog`, `content`, `checkout`, `seo`, `ugc-content`).

**Acceptance Criteria (AC):**

1. A signed-in customer joining a waitlist produces a row carrying their `userId`; a guest produces
   `null`. Both, because only the pair proves the hook is doing something.
2. The same for warranty registration.
3. The verification and unsubscribe routes in the same file are **not** given the hook — they do not
   read it, and adding it would widen what reaches two more public handlers for nothing.
4. A signed-in user's body `email` is **not** overridden by their account address — they stay
   independent, because somebody may register a warranty for a gift. Pinned by a scenario so the next
   reader finds the decision.
5. An invalid or expired token on these routes still behaves as a guest rather than a 401 — that is
   what `authenticateOptional` means, and it is the regression this change could introduce.

**DoD:** all ACs · 🔒 assessed (an auth hook on two public endpoints) · scenario doc · green gate

## 6. Decisions the owner owns

Twelve. Each names the options, what each costs, and what I would choose. **Phases 1, 2 and 4 —
fourteen tasks — need none of them**, so the wave can start on the day it is approved.

### 6.1 🟠 #825 · #827 · #902 — when a declaration moves over stored data: refuse, or migrate?

One posture for three surfaces: a content field's `key`, a content field's `type`, and a spec key's
option set. The options:

- **Refuse with a count and a `force` escape, audited.** The shape M35 T35.2c already built
  (`assertItemFieldsRemovable`), so the pattern, the messages and the audit vocabulary exist.
- **Migrate inside the same transaction** — rewrite `entries.data` from the old key to the new. Correct
  for a rename; **not available** for a type change (prose does not become a number) and awkward for an
  option set (to what value?).
- **Per kind:** migrate a rename, refuse a type change, refuse an option removal.

**What it costs:** refusing makes a legitimate typo fix a two-step act. Migrating makes one PATCH
rewrite every entry of every type the field is attached to — a long transaction on a live instance, and
the reason W6.6 is `L`.

**I would take the third**, and say so on each endpoint: a rename is the only one of the three with a
safe mechanical answer, and pretending the other two do has to invent a value. It also keeps one
familiar refusal shape for the cases that refuse.

### 6.2 🟡 #844 — what does detaching a field do to the values it orphans?

Three defensible answers, and the product has vocabulary for all three: **refuse with a count and a
`force`**; **detach and report** the number of entries whose values are now unreferenced; or
**deliberately preserve** them for a re-attach.

**What it costs:** refusing is the safest and the most annoying — the operator explicitly asked. The
third is free and is what happens today; the difference is that it would be **written down**, and today
the behaviour is indistinguishable from nobody having considered it.

**I would take "detach and report"**: the operator asked, so refusing is paternalistic, and a count in
the response is the cheapest thing that makes the consequence visible at the moment it happens. The
404 half of that issue is not a decision and is in the task regardless.

### 6.3 🟡 #869 · #885 — who owns the per-entry disable lists?

- **Prune on delete** (the issue's preference): a form, group or key delete removes its id from every
  `EntrySpec` list. Keeps the stored state meaningful; one `UPDATE` on an already-rare operation.
- **Ignore unknown ids on write.** Cheaper, leaves rows accumulating dead ids forever, and **weakens a
  check that today catches a genuine client mistake**.

Plus a smaller half: when a request carries both a value and a disable for the same key, is it rejected
naming the key, or is the value dropped?

**I would prune on delete, and reject the contradiction naming the key.** A write that silently drops
part of what it was sent is the shape this whole wave is about.

### 6.4 🔴 #830 — what does `PATCH /admin/coupons/{id} {rules}` mean on a rulebook-backed coupon?

- **409 naming the rulebook**, sending the operator to the endpoint that works.
- **Edit the rulebook's draft**, answering that a publish is still required.
- **At minimum**, stop reporting a value that decides nothing.

**What it costs:** the 409 is the smallest change and leaves the operator to find an endpoint the
coupons API never discloses — so it is only honest if the DTO also exposes the rulebook. Editing the
draft is the kindest and the largest, and it silently changes what `PATCH` means.

**I would take the 409 plus the DTO exposure**, together as one task: "answering 200 and echoing the
ignored value is the one option that cannot be right" is the issue's own sentence, and a refusal that
names where to go is a complete answer where a refusal alone is not.

### 6.5 🟠 #828 — what happens to coupon rules already stored in a shape the new validation refuses?

An instance may hold a `USAGE_LIMIT {"maxTotal": "5"}` today. After W6.16 that config is invalid.

- **Leave them and refuse only new writes.** The gate keeps behaving as it does now (no cap) until
  somebody edits the coupon — the defect survives in exactly the rows it already harmed.
- **Refuse at read time too**, so the coupon stops applying until fixed. Safe, and it can switch off a
  live promotion without warning.
- **A one-off report** naming every stored rule the new validation would refuse, and leave the fixing
  to an operator.

**I would take the report plus new-writes-only**, and say in the MR that the report is the migration.
Switching off a live promotion at read time is a bigger act than the bug, and silently keeping them is
what the issue is about.

### 6.6 🟡 #851 · #852 — what does an operator see for shipping rows already stored unusable?

Rates in an unconvertible currency, and zones with no match dimension. The same question twice, so one
answer: **nothing** (close the door, leave the house), a **flag on the admin read** (the
`taxClassResolved` precedent from W5.11), or a **refusal to serve** them.

**I would take the flag**, for both, on the precedent this repository set three weeks ago — it is the
answer that makes the condition visible without changing what a customer is quoted today, and it is
already a shape the panel knows.

### 6.7 🟠 #879 — is a postcode pattern scoped by its zone's countries?

- **Scope it**, matching the tax resolver and its comment. One condition; every existing shipping test
  passes a country that agrees, and a zone that genuinely wants cross-country postcode matching leaves
  `countryCodes` empty — which one integration test already does deliberately.
- **Declare the dimensions an OR across countries** and add the case to the tests so it stops looking
  like an oversight.

And separately: **is per-country postcode validation built**, or is a postcode declared free text?

**I would scope it** — one product should not hold two answers to "which zone is this address in", and
the half that wrote its rule down is the half to keep. On the second question I would **declare it free
text for now**: per-country postcode formats are a reference-data project, and the first question closes
the money path without it.

### 6.8 🟡 #905 — how does an operator spell "remove this credential"?

`null`, an explicit removal list, or a dedicated sub-route. The empty string is taken and documented as
"leave as-is".

**I would take `null`** and widen the schema: it is the spelling every other nullable column in this API
uses, the empty-string convention is already documented next to it, and a sub-route for one field is a
surface nobody will find. The audit entry is not optional either way.

### 6.9 🟠 #911 — a method whose `formId` resolves to nothing: refuse, block, or show?

- **Refuse the checkout**, as the sibling `requiresSlot` branch already does for the same class of
  misconfiguration.
- **Block the delete** so the reference stays resolvable.
- **Show it** on the admin read and keep accepting orders.

**What it costs:** refusing turns an operator's mistake into a customer's failed checkout, which is what
the current comment argues against — but the adjacent branch already made that call, and a customs
declaration is not less load-bearing than a delivery slot. Blocking the delete is the strongest and
couples two resources that have no relation today.

**I would refuse at checkout AND show it on the admin read** — the sibling's precedent for the first,
and the second so the operator finds out before a customer does. Blocking the delete is the one I would
not take: `formId` has no relation, and adding one is a migration this wave does not otherwise need.

### 6.10 ✅ #910 — scope the asset-ownership check to forms, or build the shared one?

#898 (the UGC attachment path, outside this family) has the check and skips both unowned sides. The
issue calls them "two doors into the same room".

**I would build the shared check** and cover both, and update #898 to point at it. The wave-5 lesson is
the argument: a per-issue fix on one of two doors is how three places end up agreeing pairwise and
disagreeing globally.

**Taken: the shared check.** Both doors go through `assetReferenceRefusal`, #898 is closed by it, and
the census the shared version required found **two more doors nobody had reported** — the offline
payment receipt (#1091) and the profile avatar (#1092). See §12.23.

### 6.11 ✅ #1022 — persist the return evidence, or remove the requirement?

**Persist** needs a migration (a `Claim` → `Asset` relation), resolution at raise time with an owner
check, and the ids on the DTO. **Remove** takes `requiresEvidence` out of the seed, the model and the
check together.

**I would persist.** The column is seeded on three reasons including authenticity, which exists
precisely because provenance is in question; removing it deletes a product rule the owner chose. And
the issue is right that the half-enforced version is the worst of the three, because it is the version
people plan around.

**Taken: persist — plus the upload door neither option mentioned.** There is no customer-facing
endpoint that accepts an upload, so persisting and owner-checking alone would have refused every
evidence-bearing claim. No migration for a relation was needed: `Attachment` (M36 T36.2a) is the
polymorphic index this is for. See §12.24.

### 6.12 ✅ #1030 — may an operator withdraw a return at all?

`allowAdmin: false` (a clean 403 naming the reason) or an operator confirmation on the admin route.
Note that today's "admins may cancel" is the seed's `?? true` default rather than a recorded decision.

**I would give the operator their own confirmation.** An operator who cannot withdraw a return has to
ask a customer to do it, and the guard being a _customer_ protection — "a one-click cancel is refused"
— is an argument about the customer's door, not about every door. Either way the seeded row states
`allowAdmin` explicitly afterwards.

**Taken: the operator's own confirmation.** `confirm` joins the admin transition body, the seeded row
states `allowAdmin: true`, and the guard keeps refusing an unconfirmed withdrawal from either door.
See §12.25.

## 7. Entry and exit criteria

### Entry

- `main` at `c6f89ba9` or later, gate green (`spec:diff`'s 32 rows merged with wave 5).
- The twelve decisions in §6 answered, **or** the wave starts on phases 1, 2 and 4 while they are
  pending — fourteen of the twenty-seven tasks depend on none of them.
- Nothing else in flight on these files: wave 5 touched `shipping-admin.service.ts` (#904) and
  `price.service.ts` (#980), both merged.

### Exit — the milestone DoD, expanded

- [ ] All 29 issues closed by their own commit's `Closes` line, verified by **diffing** the refs
      against the commit vector rather than counting them.
- [ ] 28 of the 29 already have scenarios in `test/` — **every skipped one referencing a wave-6 issue
      is un-skipped and passing**, or is explicitly re-pinned to a decision that deferred it. A script
      over `grep -rn "it.skip" test/` proves the count moved.
- [ ] `docs/api-versioning.md` carries a row for every status change, **written before** the
      `breaking-change` label is applied.
- [ ] Gate 9 or 10 of 10 (`spec:diff` red only on rows this wave argues for).
- [ ] `test/endpoint/_meta/reorder-sites.test.ts` and the coupon-rule registry both fail in **both**
      directions, proved by sabotage.
- [ ] Every scenario document for a touched endpoint updated; every generated artefact regenerated
      (`gen:inventory` → `gen:bundles` → `gen:collection`), never hand-edited.
- [ ] `docs/milestones/wave6-write-path.md` §9 records every decision taken, with the option that lost.
- [ ] No AI trace anywhere.

## 8. Risks and open questions

1. **🔴 The wave is mostly 200 → 4xx.** More surfaces change their contract here than in any wave so
   far. The mitigation is per-task rather than per-wave: each DoD carries its own
   `docs/api-versioning.md` row, so the argument is made beside the change instead of reconstructed at
   the end from a diff.
2. **Moving a guard from the service to the repository (W6.1) changes what callers catch.** Four
   services currently throw `BadRequestError` themselves; afterwards the repository refuses. Every
   caller of those four services has to be checked, and the refusal has to reach a route as a 400
   rather than as the bare `Error` the two correct repositories throw today.
3. **A `max(sortOrder) + 1` at create is itself a check-then-act** (W6.4). Either take it under the
   lock the create already holds or add a unique index; the repo has a memory about exactly this shape
   and a wave that repairs ordering must not add a race to it.
4. **W6.6's migrate path is a long transaction on live content.** If §6.1 chooses migrate for renames,
   the task needs a bound — how many entries is too many, and what does the operator see then.
5. **W6.16's key-level validation can refuse a coupon an instance already has.** §6.5 is the mitigation
   and it must be answered before the task starts, not during it.
6. **#1028 sequencing.** W6.25 (#1030) reads differently depending on whether #1028 has landed. It is
   not in this family; check its state before starting phase 6, and if it is still open, say in the MR
   that this task assumed it.
7. **The two skipped-scenario counts may not match.** 28 issues have test references; only 10 have a
   `it.skip` the grep could tie to them directly. The rest are referenced in prose or pin current
   behaviour. Before the wave starts, **classify all 28** — a scenario that _pins_ today's behaviour
   (like #879's `S8`) has to be rewritten, not un-skipped, and mistaking one for the other produces a
   green suite that asserts the old contract.

## 9. Candidate ideas (pending owner approval — NOT in scope)

- **IDEA-6.1: a `_meta` rule for "a create that assigns a position".** §2.2 found four surfaces where a
  create leaves `sortOrder` at the column default or derives it from `count()`. W6.1's registry pins the
  _reorder_ sites; the create side is the same defect one step earlier and the census is already done.
  _Effort: S, after W6.1._
- **IDEA-6.2: a `_meta` rule for "an unscoped `findMany` by id list".** #910's `findAssetsByIds` is an
  unscoped lookup over every asset in the instance, reached from an unauthenticated route. There are
  almost certainly others, and the population is derivable. _Effort: M._
- **IDEA-6.3: an ops alert for dangling configuration references.** #911's `formId`, #851's
  unconvertible rates, #852's unmatched zones and #885's stale disable ids are all "the operator
  configured something that quietly stopped meaning anything". The alert channel already exists
  (`commerce.exchange_rate.stale` carries an age in days), and one sweep could cover all four rather
  than four flags on four reads. _Effort: M._
- **IDEA-6.4: per-country postcode formats as reference data.** §6.7 defers this deliberately. If it is
  ever wanted, it belongs beside the ISO country table rather than in the address schema. _Effort: L._
- **IDEA-6.5: a bound on every list-valued request input.** W6.26 caps one; the wave's schemas showed
  reorder arrays with no `maxItems` and `slugs` with no `maxLength`. The conformance ratchet already
  catches new ones (it caught two in wave 5) — this would retire the existing ones deliberately rather
  than one at a time. _Effort: M._

## 10. Effort roll-up

| phase                         | tasks  | S      | M      | L     | needs a decision   |
| ----------------------------- | ------ | ------ | ------ | ----- | ------------------ |
| 1 — the shared guard          | 1      | —      | 1      | —     | no                 |
| 2 — the four surfaces         | 4      | 2      | 2      | —     | no                 |
| 3 — a declaration moves       | 4      | —      | 3      | 1     | §6.1 · §6.2 · §6.3 |
| 4 — writes that cannot honour | 5      | 4      | 1      | —     | no                 |
| 5 — commerce configuration    | 7      | 1      | 5      | 1     | §6.4 – §6.9        |
| 6 — asset, evidence, identity | 6      | 4      | 1      | 1     | §6.10 – §6.12      |
| **total**                     | **27** | **11** | **13** | **3** | **12 decisions**   |

Comparable to wave 5 in count (19 tasks) and larger in spread. The three `L` tasks are the three that
change data rather than refuse a write: W6.6 (a rename that may migrate `entries.data`), W6.16 (every
coupon rule's config, with a migration story) and W6.24 (a claim-to-asset relation).

## 11. Task dependency order

```
W6.1 ─┬─ W6.2   (#843)
      ├─ W6.3   (#881)
      ├─ W6.4   (#903)
      └─ W6.5   (#936)

§6.1 ─┬─ W6.6   (#825 · #827)      §6.4 ── W6.15  (#830)
      └─ W6.8   (#902)             §6.5 ── W6.16  (#828)
§6.2 ─── W6.7   (#844)             §6.6 ─┬─ W6.17  (#851)
§6.3 ─── W6.9   (#869 · #885)            └─ W6.18  (#852)
                                   §6.7 ── W6.19  (#879)
no deps: W6.10 (#832)              §6.8 ── W6.20  (#905)
         W6.11 (#868)              §6.9 ── W6.21  (#911)
         W6.12 (#860)
         W6.13 (#871)              §6.10 ── W6.23 (#910)
         W6.14 (#819)              §6.11 ── W6.24 (#1022)
         W6.22 (#821)              §6.12 ── W6.25 (#1030)
         W6.26 (#938)
         W6.27 (#1039)
```

W6.1 is the only hard blocker inside the wave. Everything else waits on a decision or on nothing.

## 12. The decisions as taken

### 12.1 W6.1 / #975 — one guard, six surfaces, and two things the issues had backwards

**Both corrections held under measurement, and both changed the task.**

The census: `grep -rn '"/.*reorder' src/routes/` finds **eight routes over six operations**.
`division-admin.service.ts::reorderDivisionsForAdmin` has the same one-directional membership loop as
the four #975 names, and **no issue names it** — the same relationship W5.8 had to #1059, a task-shaped
finding produced by counting rather than by a report.

And the exemplar: #881, #903 and #936 each say to copy `reorderBlocks`, and each states that _"size
plus membership catches a subset, a superset and a duplicate in one expression"_. It does not.
`[a,a,b,c]` over `{a,b,c}` — the duplicate shape #843 and #936 **measured** — passes it, because the
duplicate collapses in the Set and the sizes still agree. Copying it would have spread the hole to
four new surfaces and left `reorderBlocks` uncorrected. It is a caller now.

**🔴 The decision that reversed itself mid-task: `uniqueItems` on the request bodies.**

Adding `uniqueItems: true` to the five reorder bodies is the obvious second belt — it refuses a
duplicate earlier, names the field, and costs nothing. It was written, and then taken back out,
because it makes `want.size === requested.length` **unreachable from any route**. The one condition
the whole task exists to add would have become dead code that every endpoint test passes without
exercising, protected by nothing, and the next refactor would delete it with the suite green. A guard
whose failure cannot be reached is not a guard.

The second reason is the operator's: "the ids are a permutation of what is here" is **one** property
and one mistake. Splitting it across two layers answers the same mistake with
`REQUEST_VALIDATION` for one third of it and `BAD_REQUEST` for the other two.

What the schemas do carry is `maxItems` and a per-item `maxLength` — bounds on work and on input
size, which are not part of the property and belong there. `minItems: 1` stayed only where it already
was; adding it to the two bodies that lacked it turned two unrelated 404 scenarios into 400s, which
is the schema layer answering a question the entity check owns.

**The guard moved layers, not just files.** Four of the six checked in the SERVICE and wrote in the
repository — a check-then-act, against a sibling set another request can grow between the read and
the write. Totality is the whole point of the check, so it is taken where the write is: each
repository now reads its own sibling set inside the transaction that renumbers. `reorderTerms` and
`reorderItems` gained a `parentId` argument for it, because siblings are per parent.

**And a catch-all went with it.** `reorderEntryBlocks` was `try { … } catch { throw BadRequestError }`
— it reported a genuine database failure to the editor as their own bad input. The refusal is typed
(`BadRequestError` from the shared guard), so nothing is left to convert.

**The registry is broad-plus-classified, after two narrower matchers were wrong.** `sortOrder: index`
alone catches eight writes that are not reorders (`addRow` numbers columns from a shape, an invoice
numbers its lines, a dashboard layout is deleted and rewritten whole). Narrowing it to
`ordered*`/`*Ids` lists dropped some of those and kept `copyRowIntoLevel`, whose `ordered` is built
locally and is total by construction. So the matcher stays broad and **every site it finds is
classified** — `SITES` (nine reorders, each of which must reach the guard) or `NOT_A_REORDER` (eight,
each with the reason it has no prior set). A new write lands in neither and fails.

**Method note, paid for in this task:** `npx tsc --noEmit -p tsconfig.json` is **not** the gate's
typecheck. Two repository-level integration tests called `reorderItems(menuId, ids)` with the old
two-argument signature and the array landed in the `parentId` slot; only `npm run typecheck`, which
runs all four tsconfigs, sees `test/`. The M64 lesson, re-learned.

### 12.2 W6.2 / #843 — the field reorder becomes total, and a comment that was true and wrong

The repair itself landed in W6.1: `reorderFields` is one of the six surfaces, and the shared
`assertPermutation` now runs inside its transaction. What was left for this task was the part #843
asks for that no code change produces — **the four skipped scenarios become live, a fifth row is
added, and the repository stops recording the defect as intent.**

**The fifth row: `{ fieldIds: [] }`.** #843's table measures four requests; the empty list is the
fifth and was not in it. It answered 200 and left every position untouched — a request that says
"this is the new order" and describes no order, acknowledged as applied. It is now refused, and
**deliberately not by `minItems: 1`**: an empty list is a subset of the attached set like any other,
it earns the same message the other four earn, and putting it in the schema would split one property
across two layers and two error codes — the same reasoning that took `uniqueItems` back out in
[§12.1](#121-w61--975--one-guard-six-surfaces-and-two-things-the-issues-had-backwards). The one
exception is a type with **no** attached fields, where `[]` is the permutation and is accepted; that
is the definition working, not a hole.

**The comment was the finding.** `reorderFields` ended with _"Ids not belonging to the type are
ignored by the scoped `updateMany`"_ — every word of it true, and the whole of it wrong. It described
the scoping accurately and recorded the **consequence** as intended behaviour, which is what a reader
checking whether the foreign-id case was known would have found: yes, known, and fine. It was not
fine. The foreign id was refused the write and still **consumed an index**, so naming somebody else's
field shifted this type's whole order by one; the guard against the cross-type write was what produced
the cross-type effect. The comment now says so in those terms, and says the scoping stays — it is the
wall behind the check, not a substitute for it.

**And the pointer that closing #843 orphaned — filed as #1088.** Both scenario docs said the
"positions are `0..n-1`, each exactly once" rule "belongs on #843". It does not: `POST
/admin/content-types/{id}/fields` writes `sortOrder: body.sortOrder ?? type.fields.length`, so an
explicit `7` is persisted verbatim and the default collides after a detach — `length` is the number of
siblings, not one past the highest index, which is the `count()`-versus-`max+1` shape
[§2.2](#22-the-second-shared-shape-inside-the-same-family-a-create-that-assigns-no-position) records
for spec groups and does not record here. It is **not** in this task: the permutation guard asks about
membership, not contiguity, so it is sound over a degenerate set, and the fix needs a decision about
whether an explicit `sortOrder` belongs in the schema at all. Closing an issue whose number three
other documents use as a placeholder is how a known defect becomes an unknown one.

**Sabotage, both directions.** Removing the guard fails five scenarios (S4, S5, S6, S7, S7b) and
nothing else. Wrapping it in `if (orderedFieldIds.length > 0)` — the plausible "an empty list is a
no-op" reading — fails **exactly S7b**, which is the evidence that the new row measures something the
other four do not. A row that cannot fail alone is a row that was already covered.

### 12.3 W6.3 / #881 — a position with one authored writer and two assigning ones

**The decision this task needed and the issue did not ask: `sortOrder` stops being an input.**

Four things could set a term's position — the create, the update, the reparent and the reorder — and
#881 names three of them as broken. The fix that closes three holes and leaves the fourth is not a
fix: an operator-supplied index is a position that is a permutation of nothing, it is the only writer
with no check in front of it, and it reproduces the exact state this task exists to end (ten terms
created with `sortOrder: 0` is the old default, spelled out, with no error). So the property is gone
from `createTermBodySchema` and `updateTermBodySchema`, from `CreateTermInput`, and from
`TermScalarData` — structurally, so that `toTermWrite` cannot carry one past the computed value even
by accident.

The option that lost was **accept and ignore it**, which is the additive one. It keeps every client
working and tells them a write succeeded while doing something else, which is the failure this whole
wave is about. A removed property fails loudly, at the edge, naming the field. `docs/api-versioning.md`
carries the row and the argument.

**One authored writer, two assigning ones, no supplied ones.** The reorder is the only thing that
takes an order from an operator, and since #975 it is total. The create and the reparent each compute
their own index. The update writes the column not at all.

**`nextSortOrder` is a published operand, not a copied predicate.** `max(sortOrder) + 1` over the full
sibling scope, `0` when the scope is empty, inside the transaction that creates. It sits in
`src/utils/ordering.ts` beside `assertPermutation` because #903 and #936 are the same arithmetic on
two more surfaces, and the census in
[§2.2](#22-the-second-shared-shape-inside-the-same-family-a-create-that-assigns-no-position) found
**three different wrong versions** of it — `count()`, a caller-supplied value, and nothing at all.

🔴 **`count()` and `max + 1` agree until something is deleted**, which is why S14b exists and why S14
is not enough. Create three, delete the first, create a fourth: the survivors are at `1,2`, the count
is `2`, and a count-based index writes a duplicate. Sabotaging the create to `tx.term.count(...)` fails
**exactly S14b** and leaves S14 green — the evidence that the new scenario measures the arithmetic
rather than restating the appending.

**The reparent appends the moved term and leaves its subtree alone.** Its descendants are still each
other's siblings and their order was authored; re-appending them would be a second defect wearing the
first one's repair. S4c is the scenario that separates those, and sabotaging the reparent fails both
S4b and S4c, which is the right pair.

**What is deliberately not done: existing rows are not renumbered.** AC5 asked for the decision to be
recorded rather than taken silently. A vocabulary whose terms all sit at `0` keeps them and keeps its
`createdAt` fallback until somebody reorders it. There is no data loss either way, and rewriting the
stored positions of a live vocabulary in a migration is a bigger act than the change that makes new
ones correct.

**What was not promised when this task landed, and is promised now.** The helper's doc comment
originally said two creates racing under one parent could both read the same maximum and both write
it, and called that an honest caveat. **W6.4 measured it and closed it** — see
[§12.4](#124-w64--903--the-arithmetic-was-half-the-defect). The caveat was right about the race and
wrong to stop there: it is one `pg_advisory_xact_lock` inside a transaction the create already opens.
An accepted caveat is a decision, and a decision that was never measured is a guess.

**A method note, and a sighting.** `spec:diff` files a withdrawn request property under "Additive /
informational" while its own message says a strict schema will now reject it. That is documented in
`scripts/spec-diff/lib.ts` as a deliberate choice, one word from `breaking`, left to be promoted **if
it proves to be a source of escapes**. This sighting is not one — the line was printed, read, and the
versioning row was written before the comparator ran — so the sighting is logged beside the rule
instead of the severity being flipped on a single instance. A decision with a stated condition for
reversal is reversed when the condition is met, not when it is next encountered.

### 12.4 W6.4 / #903 — the arithmetic was half the defect

**AC4 asked for one of two answers and the right one was neither, so it was measured first.**

The criterion said: two creates racing either do not produce the same index, or the collision is
refused by a constraint — _state which, and test it_. W6.3 had already answered "neither" in prose,
calling the tie an honest caveat. That answer was a guess, and the first thing this task did was stop
guessing: six creates fired in parallel at one form, through the endpoint, produced

```
[0,0,0,0,4,5]
```

Four groups at position 0. Every aggregate that ran before the first insert committed saw the same
maximum. **`max + 1` is a check-then-act, and the wave that exists to end check-then-act writes had
just added one.**

**The lock is on the scope, not on a parent row.** `pg_advisory_xact_lock(hashtext(<scope>))` inside
the transaction the create already opens — the idiom `wallet.repository.ts` and
`dashboard-widget.repository.ts` already use. `SELECT … FOR UPDATE` on the parent was the obvious
alternative and fails on two of the surfaces this helper serves: a root term and a root menu item both
have `parentId: null`, and locking a row that does not exist locks nothing while looking exactly like
locking something.

**The key is derived from the `where`, not passed beside it.** A caller that spells its scope twice
can spell it differently the second time, and a lock on the wrong scope is indistinguishable from a
lock. `scopeKey` sorts the keys, because object-literal order is a property of the call site and not
of the scope. Two unrelated models whose scopes hash alike only wait for each other, which costs
concurrency and cannot cost correctness — the failure mode is in the safe direction, which is the
whole argument for deriving it.

**The option that lost: a unique index on `(parent, sortOrder)`.** It is the stronger guarantee and it
is unavailable twice over. It would refuse the total reorder, which renumbers row by row and collides
with itself half way through — a deferrable constraint would fix that and Prisma cannot declare one
without permanent migration drift. And it cannot be added at all over the rows that already tie, which
is every vocabulary and every form created before this wave, whose renumbering §12.3 deliberately
declined.

**So the lock went into `nextSortOrder` rather than into the two spec creates**, and W6.3's taxonomy
callers were moved onto it in the same change. A guarantee that each caller has to remember is a
discipline; this one is a mechanism, and the surfaces W6.5, #903 and #936 add cannot opt out of it by
forgetting.

**What the scope buys, stated because a test cannot see it.** A key's siblings are its GROUP's keys,
so the lock is keyed on `groupId` and two groups of one form accept keys concurrently. S9b fires six
creates into each of two groups and asserts both come out distinct — which a form-wide lock would also
pass, while quietly serialising the whole template. The scope is therefore written into the scenario
document, where a reader can check it, rather than left to be inferred from a green test.

**Sabotage:** removing the lock fails exactly the three parallel-create scenarios (groups, keys,
terms) and nothing else; reverting the arithmetic to `count()` fails exactly the delete-then-create
ones. Two defects, two independent sets of failures — which is the evidence that the second repair is
not the first one restated.

### 12.5 W6.5 / #936 — the registry, and the two surfaces that were right and unlocked

**The tie was the STARTING state here**, which is what made menus the sharpest of the four: three
links added the ordinary way all sat at `0`, so the first drag reordered a set that had already
collided. The repair is the same as #881 — appended per `(menu, parent)`, moved to the end of its new
siblings, and `sortOrder` withdrawn from both request bodies.

**One place writes the parent.** The scalar update no longer carries `parentId`; a move goes through
`moveMenuItem`, which writes the new parent and the position it earns under it in one statement. Two
writers of a parent that disagree about which siblings an item has is how a move ends up half applied.

**The registry is the point of this task, and it found two more.**
`test/endpoint/_meta/sort-order-assignment.test.ts` derives the FAMILY from the code — a model is
ordered when some function renumbers it from an array index — and then requires every create of one to
reach `nextSortOrder` or be classified. It produced eleven create sites over eight models, and two of
them were not in any issue:

- `entry-block.repository.ts::addBlock` and `entry-layout.repository.ts::addRow` **had the right
  arithmetic**, hand-rolled as `findFirst … orderBy desc`, and no transaction. So they were immune to
  the `count()` defect and wide open to the racing one that W6.4 measured. 🔴 **A correct copy of a
  shared function is the hardest kind of duplicate to find, because nothing about it is wrong until
  the original changes.** They are callers now, and "there is ONE implementation" is a test.
- `createDivision` wrote no position at all, on the surface that was already the sixth reorder site
  nobody had reported. `division.schemas.ts` had reached HALF the #881 decision years earlier — it
  keeps `sortOrder` out of both bodies, saying a create that took one "would let one caller renumber a
  set another was ordering". Correct, and not enough: leaving the property out stops a caller supplying
  a position, it does not produce one. **A rule that removes the wrong answer is not a rule that
  supplies the right one.**

**`GET /admin/divisions` is where that showed.** Its default sort is `["sortOrder", "name"]` and every
sibling held `0`, so the first key never did anything: a list that looked alphabetical by design was
alphabetical by accident. Its scenario asserted the alphabetical answer and passed — one of the
scenarios §8.7 warned would need **rewriting** rather than un-skipping. It now asserts both keys in
sequence, forcing the tie directly in the database for the second half, because no endpoint can
produce one any more.

**Three maps, not two, and the third one is the honest part.** `NO_APPEND_NEEDED` holds creates whose
position is total by construction (a copy, a row numbered from its shape, the implicit row a block
gets). `PENDING` holds creates that should append and do not — exactly one row, `attachField`, with
#1088 as its reason. A known gap and an unclassified one look identical in a green suite; a registry
that can only express "fine" quietly turns the second into the first. The test asserts every PENDING
row names an issue and that there are at most two, because an exception list that grows is a rule
being negotiated away one row at a time.

**What the registry cannot see, stated where a reader will look:** whether the SCOPE is right.
`nextSortOrder(tx, tx.term, { taxonomyId })` without `parentId` compiles, appends after the deepest
sibling anywhere in the vocabulary, and produces **gaps rather than ties** — which no ordering
assertion notices, because a gap still sorts correctly. Each surface's scenario document states its
scope; the helper's unit tests pin that the lock is keyed on the same object the aggregate filters by.

### 12.6 W6.6 / #825 · #827 — §6.1 answered, and the repair that hid the other bug

**§6.1 asked: refuse, or migrate? The answer is both, split by which act has a safe mechanism — and
the split is not the one §6.1 proposed.**

§6.1 recommended per kind: _migrate a rename, refuse a type change, refuse an option removal_. What
shipped keeps the per-kind shape and moves where the migration sits: **a rename is refused with the
count, and `force` migrates**. Migrating by default would make a PATCH rewrite every entry of every
type the field is attached to — a bulk write triggered by a text input, which is #825's own complaint
answered by making it _work_ rather than by making it _visible_. Refusing first tells the operator the
number and then does the safe thing when they say yes.

**So `force` means two different things on one endpoint, deliberately.** Removing a sub-field is a
declaration **going away**: nothing can be moved anywhere, so `force` means _discard these_. A rename
is a declaration **moving**: the values are the same values and only their address changes, so `force`
means _bring them along_. The rule underneath is that an escape hatch should do the safe thing wherever
a safe thing exists, and the destructive thing only where none does.

**The type change gets no escape**, which is the one place this is stricter than §6.1's sketch.
`force` on a type change would have to invent a value or leave the same delayed loss chosen on
purpose. 🔴 That also refuses **lossless** widenings, and the lossless table is filed as **#1089**
rather than folded in: a table wrong in one row corrupts silently in exactly the way this guard
prevents, and adding it inside the change whose purpose is to stop that is the wrong order. A refusal
is reversible by a person; a wrong widening is reversible by nobody.

**Version snapshots move with the values.** The arguable half, argued: rewriting a snapshot normally
falsifies a record, and here it does not — the values are untouched and only the address moves. A
version exists so an editor can restore content, and one addressed under a key nothing declares
restores nothing; leaving it would re-orphan the values the rename just rescued, one rollback later.

## 🔴 The finding: repairing #825 made #827's scenario pass for the wrong reason

S8 sends `{ key: "questions", config: { subFields: [q] } }` and asserts `409 CONFLICT`. Once the
rename guard landed, that request is refused **either way** — by the item-field guard if it counts
correctly, and by the rename guard if it does not. The sabotage that restores the #827 bug
(`body.key ?? existing.key`) therefore **changed nothing observable**, and the first run of it passed.

Two guards, one status, and a scenario that only read the status. It is the
[[lane-contract]] shape exactly, produced this time by a repair rather than by an omission: the
scenario was written correctly against the code as it was, and a change elsewhere in the same function
quietly took its discrimination away.

S8 now asserts the **message** — that it names the item field and its count — and carries a second
case where the item-field guard has nothing to say, so the rename guard answers with a different
message at the same status. **When two guards produce the same status, the status is not a
measurement.**

**The risk this task listed was checked and is not real.** W6.6's risks name the **import** path as a
second caller of `editContentFieldDef` that must not start failing silently in a worker.
`grep -rn "editContentFieldDef" src/` finds exactly one caller, the controller. Recorded because a
risk that was checked and a risk that was forgotten look identical in a finished task.

**Method note:** this is an argument for sabotaging every repair in a function that already had one,
not just the repair that is new. The four sabotages here are: drop the rename guard (S6, S7, S8b, S8d
fail), count under the new key (S8 fails), drop the version `UPDATE` (S8d fails), and each fails a
different set — which is what says the four repairs are four and not one restated.

### 12.7 W6.7 / #844 — §6.2 answered: report, and scope the number to the act

**The operator asked for this one, which is the whole difference from §12.6.** A rename is a label
change that turns out to be a schema migration; a detach is somebody removing a field from a type on
purpose. Refusing an act for having the consequence it obviously has is paternalistic, and the values
are not destroyed — they are **unreferenced**, and a re-attach reaches them again.

So what was missing was never a guard. It was the **sentence**: the behaviour was indistinguishable
from nobody having considered it, and that is the only thing that made it a defect. The response
carries `orphanedValues`, counted before the delete because afterwards the assignment is gone and the
key it addressed would have to be remembered from somewhere else.

🔴 **The count is scoped to the type, and that is the decision inside the decision.** A field
definition is shared. Detaching it from one type changes nothing for any other type that uses it, so a
count over every entry holding that key would report a consequence this act does not have — **worse
than no count**, because an operator told "400 entries" when twelve are theirs has been told something
false and will act on it. The obvious implementation is the unscoped one, `countEntriesHoldingField`,
which #825 had just added two files away and which would have typechecked, run, and returned a
plausible number. S4b is the scenario that separates them, and the sabotage that removes the
`content_type_id` predicate fails it alone.

**Reported as `0` rather than omitted.** A count that appears only when it is interesting is one a
client has to branch on and a reader has to guess about.

**The 404 half is not a decision and it is the more embarrassing one.** `detachField` is a
`deleteMany`, which succeeds having matched nothing — so a caller with the wrong field id got a 200
carrying a content type that never held it. The type half of the pair always 404'd, which is exactly
why nobody noticed: the endpoint had a 404, it simply was not the one that could be wrong. The
assignment is looked up before the dependant check now, which also removes a quieter oddity — with no
assignment the dependant list was empty **by construction**, so the one guard this endpoint had could
not have fired for a request it should never have accepted.

**The rule is written in the route description**, per AC1, not only here: a document nobody reads at
the point of use is not where a contract lives.

### 12.8 W6.8 / #902 — §6.1's third surface, and why this one has no `force`

**Refused, with the count, and no escape hatch.** The same answer a **type** change gets in §12.6, for
the same reason: there is nothing to migrate to. §6.1 called an option removal "awkward (to what
value?)", and the awkwardness is the answer — every candidate is a loss chosen for the operator rather
than by them.

🔴 **The neighbouring surface DOES offer a `force`, and copying it would have been wrong.** A field set
refuses a member removal that would orphan values and takes `force` to proceed. There a declaration is
**going away** and the values go with it, so the choice really is discard-or-not and an operator can
own it. Here the declaration **stays** and only a member of its vocabulary leaves: the values are not
orphaned, they are made **illegal**, and a flag cannot consent to that on an entry's behalf — the
entry is still live, still edited, and now unsavable. Two guards that look alike, one of which should
have a `force` and one of which should not.

**Why this was the sharpest of the family.** The consequence is split across two surfaces and neither
shows it. `GET /admin/entries/{id}/specs` returns the stored value and `PUT` of that same body is a
422 — **the read returns a body its own write refuses** — so an editor who touches anything on that
entry cannot save it, and nothing says why. And `localizeSpecValue` falls back to the raw value when
the label map has no entry for it, which is correct for an untranslated option and indistinguishable
from a removed one, so the retired option keeps rendering on the storefront looking like a working
vocabulary entry. A screenshot cannot tell you. Neither can a reader.

**The measurement had to be membership, not text.** The first version of AC2's scenario asserted that
the public sheet "contains" the live vocabulary. It does not — the sheet carries **values**, not the
option list, which is exactly why the defect is invisible there. The assertion that works is the
membership itself: every value the public sheet renders is still one the key offers.

🔴 **Two storage shapes, one column, one predicate.** A `SELECT` stores the bare string; a
`MULTISELECT` stores an array of them. A count handling only the scalar answers `0` for every
multi-valued key and reads as a clean bill of health — the same shape of wrong answer as §12.7's
unscoped count, arrived at from the other direction. S8c is the scenario that separates them, and the
sabotage that removes the `@>` branch fails it alone.

**Only the removed set is consulted**, so adding, reordering and re-labelling cost one set difference
and no queries. AC4 is not a nicety: a guard that made every vocabulary edit expensive would be argued
away the first time somebody noticed, and then the wave's repair would be gone with it.

### 12.9 W6.9 / #869 · #885 — §6.3 answered, and the fixtures that had been hiding it

**Both halves of §6.3 taken as recommended: prune on delete, and reject the contradiction naming the
key.** The cheap alternative — ignore unknown ids on write — would have left rows accumulating dead
ids forever AND weakened a check that catches a genuine client mistake, which is two costs for one
convenience.

**The pruning is transactional, which is the whole answer to the task's risk note.** "What happens if
the update fails after the delete has committed" has no answer worth writing, because it cannot: the
prune and the delete commit together. 🔴 And the ids are read **before** the delete — the cascade
removes the very rows the query would have found, so reading afterwards prunes nothing and looks
exactly like working.

🔴 **A group delete reaches both lists.** The obvious repair prunes `disabledGroupIds` and stops, and
an entry may have turned off one _key_ of a group somebody later deleted whole — leaving that key's id
behind with the visible half of the fix in place. S6b separates them; the sabotage that prunes only
the group id fails it alone.

**One predicate, three surfaces.** The write, the public sheet and the compare matrix each read the
two `String[]` columns, and they agreed by coincidence rather than by construction — which is the only
reason it took a report to notice the write did not read them at all. `specDisableFilter` is the
published operand, and `test/endpoint/_meta/spec-disable-lists.test.ts` keeps a fourth reader from
appearing with its own interpretation.

🔴 **That registry's population is "reaches the lists", not "names the columns".** The compare matrix
hands a whole `EntrySpec` row to the helper and never spells either column, so a matcher keyed on the
names would not see it — and would then be covering two surfaces while claiming three. The same shape
as [§12.1](#121-w61--975--one-guard-six-surfaces-and-two-things-the-issues-had-backwards)'s matcher
problem, one abstraction layer up.

## 🔴 Two fixtures were disabling the group holding the key they set

`S7 persists both disable lists` and the form-delete `S8` both sent a value for a key **and** disabled
its group, and both passed. Neither was asserting that on purpose — the scaffold has one group, so any
value plus any group disable overlaps by construction. They were fixtures that happened to exercise
the contradiction, and they are the reason this decision had to be made twice: once on the merits, and
once again when two green tests appeared to argue for the permissive answer.

The rule held and the fixtures were rewritten with a second group. **A test that fails when you add a
rule is evidence about the test as often as about the rule**, and the way to tell is whether its own
description mentions what broke. Neither of these did.

## 🔴 And one place where the AC asked for more than the contract should give

AC3 wants the read/write round trip to be a 200 after all three deletes. After a **form** delete there
is no form, so the write refuses — and the first repair made an empty write a no-op to satisfy the AC.
That broke three existing scenarios that deliberately assert `PUT` is a 400 when no form applies, and
it was the wrong trade: a documented refusal changed to satisfy a round trip that has nothing to round
trip.

The honest version is that the claim is different after a form delete. The read says `formKey: null`
and the write refuses **for the form reason**, which the read stated in the same breath — rather than
naming a stale id the read had just handed over, which is the whole of what #885 reported. S8 asserts
that distinction, including that the refusal message no longer names either list.

### 12.10 W6.10 / #832 — the envelope this task was asked for, and did not take

**The repair is four lines and the decision is about the shape of the refusal.**

`min > max` and `minLength > maxLength` are refused where the definition is written. Each bound was
valid **alone**, which is all AJV can ask — the config validator copied `min`/`max` through verbatim
and never saw `minLength`/`maxLength` at all, because those are columns. The file header had stated
the posture for years, _"enforced at WRITE time: by value time the definition is stored and the author
has gone"_, and did not enforce it for the one config that can contradict itself.

🔴 **AC1 asked for `details.fields` naming the offending bound, and it was not given.** The scenario
was written that way too. Giving it would have introduced a **third envelope** for one kind of
refusal on one endpoint: `REQUEST_VALIDATION` + `details.fields` for schema failures,
`BAD_REQUEST` without them for config rejections (pinned by S5 against **#833**, which is the open
issue about whether _that_ is right), and now a fourth variant for cross-field bounds. A cross-field
bound is semantic — AJV cannot express it either — so it takes the shape its neighbours already have,
and #833 moves them all together or not at all.

The criterion's intent was that a reviewer can see which bound offended. That is served by naming
**both** bounds in the message, which is better than naming one field: the operator may have mistyped
either, and "the range is impossible" is not actionable without the numbers.

**What the guard does NOT refuse, and why each is deliberate.** `min === max` is a single-value range
and a legitimate configuration; one bound alone constrains nothing on the other side; `null` is how a
bound is cleared. S7b is the control, and the sabotage that changes `>` to `>=` fails it alone — a
one-sided guard that also refused the equal case would have passed every other scenario here.

**The PATCH checks the merged result, not the payload.** Lowering only `maxLength` under a stored
`minLength` is the request a payload check cannot see, and it is the same posture the icon-choice
check on that endpoint already takes. The sabotage that checks the body alone fails S7c alone.

**The option half was in the issue as "related, not filed separately", and it belongs.** Same branch,
same request, and the same shape of defect: an option's `value` is what goes into `entries.data` and
what every later read matches on, so an empty one is an address nothing can hold and two options
sharing a value are one option with two labels — the second unselectable, the stored value unable to
say which was meant. Two options sharing a **label** stay legal, because the guard is about the value
and a picker may legitimately repeat a word.

### 12.11 W6.11 / #868 — the second surface the issue did not name, and the refusal that is not one

**Both references on this body are resolved now, and the resolution is the check.** The currency's
line already said so in a comment; `priceListId` went straight into the write. An unknown id reached
the foreign key and came back as an unmapped `P2003` raised **inside** the transaction that also owes
the price its history bar — a 500 from a write with an outstanding obligation — and a real list in
another currency was a 200.

🔴 **The 200 is the worse half and it is the one nobody would have reported.** A 500 gets a ticket.
An EUR trade list quietly holding a USD row does not: the FK is satisfied, the write succeeded, and
the resolver — which picks a list by `(group, currency)` — will never select it. A price that was
authored, saved, confirmed and will never be charged.

**Refuse or report?** #844 answered _report_ for a detach, and this one answers _refuse_, for a
reason worth keeping: a detach's orphans are recoverable — the definition is still there, the values
are still legible, and re-attaching restores them. A currency mismatch has no state anywhere that
rescues it. Deleting the row or changing the currency of a list that other rows depend on are the
only repairs, so the write is refused at the point where the operator still has the intent in their
head.

**What is NOT refused: an inactive list, and one whose window opens tomorrow.** Those prices are not
selectable today either — and refusing them would make staging a sale impossible, which is what
`isActive`, `validFrom` and `validTo` are for. The line the guard draws is between unreachable _for
now, by design_ and unreachable _for good_. S13b is the control, and the sabotage that also refuses an
inactive list fails S13b **alone** — without it, a guard that refused every list would have passed
every other row in the table.

**The census found the second surface.** The price importer validated that a named list **exists**
and never that it holds the row's currency, so a CSV creates the same unreachable row — in the one
place a hundred of them arrive at once, and behind a preview that reported no problem. It is fixed in
the same commit. The rule is published once, as the operand rather than the predicate
(`priceListHoldsCurrency` in `price-validation.ts`): the endpoint throws a 422 naming `priceListId`,
the importer files a cell error against the `priceList` column and carries on collecting the rest of
the row's problems. What must not differ between two surfaces is the rule, not the dialect.

**AC1 asked for the log to be asserted too, and the status is the stronger measurement.** An unmapped
`P2003` cannot produce a `404 NOT_FOUND` in the standard envelope — the two outcomes are mutually
exclusive, so a log assertion beside the status would restate it rather than add to it, and it would
bind the test to the error handler's logging shape. What the scenario adds instead is the part the
status does **not** prove: that no row and no history bar survive either refusal, which is the claim
"before the transaction" actually makes.

**The residual is stated, not implied.** The list is read before the transaction, symmetrically with
the currency, so a `DELETE` of that list landing between the read and the write still reaches the
foreign key. Closing that window means holding a `FOR KEY SHARE` lock on a price-list row for the
duration of every price write, against an operator deleting a list at the instant another authors
into it. The deterministic case — a stale or mistyped id, a 500 on **every** request — is what this
task removes, and the scenario doc says so rather than implying the race is gone.

### 12.12 W6.12 / #860 — the key was one line; the repair is the agreement

**`createEntry` writes `isTemplate` now.** Every layer above it already did: the request schema
declared it with a paragraph of reasoning, the service defaulted it, the repository's own input type
carried it, and the hand-built `data` literal was one key short. The 201 answered `isTemplate: false`
to a caller who had sent `true`, and nothing reads a response back to notice.

🔴 **Fixing the key would have closed the issue and left the defect.** The literal is written key by
key on purpose — it is what keeps a create from persisting anything the contract does not declare —
and the cost of that technique is that every new column is one forgettable line away from being
ignored, beside an update path that spreads and never forgets. So the deliverable is
`test/endpoint/_meta/entry-scalar-writes.test.ts`: both column sets are derived from the code, and a
property that BOTH request schemas accept must be persisted by BOTH write paths.

**The classification is machine-checked, which is the part that keeps a registry honest.**
`scheduledPublishAt` and `scheduledUnpublishAt` are written by the update and not by the create, and
their rows excuse them **only while the create request schema does not declare them**. The sabotage
that adds `scheduledPublishAt` to `createEntryBodySchema` fails that test alone — a prose-only
exception list would have shrugged.

**AC3 asked for a scenario creating a published-status template, and it cannot be written.** `status`
is not a property of the create request and the schema is strict, so the state
`entries_template_never_published` refuses is unreachable from this endpoint **by construction**
rather than by a guard — which is a stronger answer than a refusal, and S10b asserts the 400 that
makes it true. The reachable order is the other one: create the template, then try to publish it, and
`publishEntry`'s refusal still stands. The rules do not depend on how the template arrived.

🔴 **The same re-check found a second writer of `status: "PUBLISHED"`.** `publishEntry` documents
itself as _the ONE place_ it is written; the entries importer is a second, and it knows nothing about
templates. Measured rather than argued: the floor holds — `entries_template_never_published` refuses
the write and the template is untouched — but only the importer's **best-effort** mode reports it as a
row failure. The **preview** and the **all-or-nothing** mode call the definition's `apply` with no
per-row catch, so the same file throws instead of reporting, and the mode whose whole promise is
"nothing was written" announces that by throwing. Filed as **#1090** with the shape of the fix (a
savepoint per row, because a Postgres error aborts the surrounding transaction and a bare catch would
report every later row as a failure too). Not repaired here: it is engine-level, it touches every
importer, and it is not what #860 is about.

### 12.13 W6.13 / #871 — a bust derived from what remains cannot see a removal

**The busted set comes from what CHANGED now, added and removed alike.** `setEntryTermsDirect`
derived it from the **new** ids, so a removal busted nothing — and when the new set is empty, which
is the total-removal case a stale listing hurts most, nothing was busted at all. The database was
always right; the public term page kept listing a de-categorised entry for up to an hour, with a tree
count that did not match the list beneath it.

🔴 **The correct version was three functions up in the same file, and it was correct for a different
reason.** `syncEntryTerms` busts every taxonomy its TAXONOMY **fields** name — and a field stays
declared when its value empties, so the removal case falls out of that rule for free. Copying it was
not available: the direct setter has no fields to read from. What both needed was the rule stated
once, over the terms that actually moved, which is `bustForTermChanges`.

🔴 **And stating it once found the same defect on the correct path.** A field-derived set says nothing
about a taxonomy whose field has been **detached** — which is precisely the moment the next save
unassigns every term it held. The reconciler keeps its `byField` rule (a superset, and the one that
covers an emptied field) and now adds the moved terms' taxonomies on top. AC4 asked for a test that
the two agree on the same transition; the transition worth testing turned out to be that one, because
it is the only one where they disagreed in both directions.

🔴 **The AC4 scenario was written in a file that stubs Redis, and passed with the repair removed.**
`taxonomy-field.test.ts` mocks `createRedisConnection` to `null`, so `bustTaxonomy` returns
immediately and nothing is ever cached: "the public page dropped the entry" was true before the write,
after it, and with the busting deleted. Moved to
`entry-prices-specs-terms-translations.test.ts` (S11d), which mocks the queues and not the
connection, where the same sabotage fails it alone. The row-level half stayed behind, because that is
what the stubbed file can actually prove. Written up as lane-contract **§4a-quaterdecies**.

**`{ termIds: [""] }` is a 400 now, in the schema.** The service filtered empty strings out before the
existence check, so "assign this one term" and "assign nothing" were the same request — while
`["cmzzz…"]` was a 400. The fix is `minLength: 1` on the items rather than a check in the service, on
the layer rule this repo already keeps: the shape of a request belongs to the schema and the meaning
of one belongs to the service. It fails where a non-string already failed, with the same code.

**What `spec:diff` made of it, recorded rather than repaired:** the tightened `items.minLength` comes
back as **`unclassified` — review by hand**, not as breaking. That is the comparator having no rule
for "a request property's value constraint got stricter", and it is a weaker gap than the
`request-property-removed` one already logged in `scripts/spec-diff/lib.ts`: it surfaces the endpoint
for a human instead of calling it additive, which is the workflow working. The `docs/api-versioning.md`
row was written before the comparator ran, as the owner's rule requires.

### 12.14 W6.14 / #819 — `??` is the right spelling almost everywhere, which is why five services had it

**`patchedValue(sent, stored)` in `src/utils/patch.ts` is the whole repair, and it is four words
long.** `??` falls back on `null` as well as on `undefined`, so an explicit `null` — the caller asking
to clear — was read as "the caller said nothing": the stored value survived and the endpoint answered
200, which is the shape of an ignored write nobody can see.

🔴 **The form-field case was not a lost write, it was a dead end, and the cost is one layer further
out.** A FILE field naming an upload policy could not become any other type: `config: null` resolved
back to the stored policy and the non-FILE guard refused it, so **no payload succeeded**. And a policy
a field still names cannot be deleted — so an unclearable config pinned an upload policy in place
forever. S15 asserts that end to end, because a scenario that stopped at "the config reads back null"
would be asserting the mechanism rather than the consequence.

**Why a registry and not five repairs (AC4).** `?? existing.` is **correct** almost everywhere it
appears: on an enum, a boolean or a required string the request cannot carry a `null` at all, so `??`
and "undefined means unchanged" agree on every input. The defect is the intersection of that spelling
with a property the request CAN null — and that intersection is invisible at the call site, which is
exactly why five services had it and one was reported.
`test/endpoint/_meta/patch-null-clears.test.ts` sweeps every `?? existing.<column>` in `src/` and
requires each survivor to say why a `null` cannot reach it; the repaired sites are not listed at all,
because `patchedValue` leaves nothing to excuse. The sabotage that adds a sixth unclassified fallback
fails it alone.

> 🔴 **Corrected by wave 7 (W7.26, #831): "every" was not every.** The sweep matched
> `?? existing.<column>` and missed `?? existing?.<column>` — one optional chain, written where the
> stored row is a parameter the create path does not supply. `campaign-admin.service.ts` carried
> seven such fallbacks, one of them a reported bug, while this registry was green. It now matches the
> four names this codebase gives a stored row, with or without the `?.`, which added 21 sites and two
> more real defects. The paragraph above is left as written: it is the claim, and what it was worth
> is the finding. See `docs/milestones/wave7-api-contract.md` §12.26.

**The census found eight sites, not the six the breakdown estimated** — `content-field-admin.service.ts`
carries three, not two. Five lose intent and are repaired; three are creates or already guarded by an
explicit `!== undefined` and cannot.

🔴 **Two of the five are correctness-only today, and that is said rather than dressed up.** The
`settings` and `profile-fields` sites feed a VALIDATOR, not the write — both persist paths were
already guarded by `!== undefined`. On settings that still changes an observable: the value is now
checked against the config the write LEAVES BEHIND, so clearing a SELECT's options while keeping a
value only those options made legal is a 422 instead of a 200 that wrote a row its own editor could
not re-save. On profile fields it changes nothing measurable — every profile field type declares a
permissive `configSchema`, so the stale config it used to validate passes anyway. The scenario says
so, with the measurement, instead of asserting a difference that is not there.

**`undefined` still means "leave it alone"** on all four surfaces, each with its own control scenario
(S16, S7e's first half, the profile pair's second, and every pre-existing partial-PATCH test). A
repair that read both as "clear" would have passed every positive scenario above and emptied every
partial PATCH in the product.

### 12.15 W6.15 / #830 — §6.4 answered: the 409, with the disclosure that makes it honest

**This was the wave's one `priority::critical`, and it is a money defect.** `resolveRules` prefers the
rulebook's published version and reads `Coupon.rules` only in its absence, so
`PATCH /admin/coupons/{id} { rules }` wrote a column nothing evaluates, answered 200 and echoed the
new terms back. Measured before the repair: halving a discount from 50% to 5% left every cart
discounted **50%, indefinitely**.

**§6.4's three options, and why the 409.** _Edit the rulebook's draft_ is the kindest and the largest,
and it changes what `PATCH` means without saying so: a draft still needs publishing, so the operator
leaves believing the rate has changed and is wrong in a quieter way than before. _At minimum, stop
echoing a value that decides nothing_ is a half-measure that leaves the operator with no route to the
thing that does decide. The 409 is the smallest answer that cannot be misread — and "answering 200
while echoing an ignored value is the one option that cannot be right" is the issue's own sentence.

🔴 **A refusal alone would have been a second dead end, which is why the DTO change is part of the
same task and not a follow-up.** The 409 says "edit rulebook X" — and until now this API never
disclosed that a rulebook existed, let alone its id. `rulebookId` and `rulebookPublishedVersionId` are
on every coupon response now, through an `include` rather than a second query so the list does not
become N+1 to answer it. `rulebookPublishedVersionId: null` is the only state in which `rules` is what
the cart evaluates.

**Two scenarios were pinning the defect and had to be REWRITTEN, not un-skipped** (§8.7's trap, and
both of them said so themselves). `S5` asserted `not.toContain("rulebookId")` with a note predicting
it would be what failed when the bug was fixed, and the list's key-set assertion enumerated the DTO
without the two new fields. A green suite after un-skipping S11 alone would have meant the old
contract was still pinned in two places.

**AC6 is the part that outlives the task.** The column's schema comment said _"read by NOTHING"_ — the
sentence that made this endpoint look harmless from the other side — and it is corrected to name
`resolveRules`. `test/endpoint/_meta/coupon-rules-readers.test.ts` lists every reader of
`Coupon.rules` with what it does, including the engine's same-named argument classified as **not** the
column. A future "the column is dead, drop it" now fails in the change that proposes it.

**The control is the half that makes the refusal a measurement.** A coupon whose rulebook was never
published — which is every coupon made through `POST /admin/coupons` until somebody publishes — still
takes a `rules` edit and the cart still moves. The sabotage that refuses every edit fails S11b alone.

### 12.16 W6.16 / #828 — §6.5 answered: a report, and only new writes refuse

**The census disagreed with the issue twice, and both corrections mattered.** The issue said twenty
rule types and seven with no `validate`; the registry holds **twenty-two**, and **ten** had none. A
fix written against the issue's list would have left two types undeclared and four unguarded, and
nothing would have said so — which is why `CouponRuleHandler.config` is a **required** field rather
than an optional one. A new rule type cannot be registered without declaring what it reads; the
compiler asks the question the issue's list could not.

**The spec is the declaration; `validate` is what a declaration cannot say.** `validateAgainstSpec`
checks, in this order: an undeclared key, a missing required key, then each value's type and range.
`validate` survives for the refinements that are about two keys at once — an inverted `WINDOW`, a
`USAGE_LIMIT` naming neither cap, a `SCOPE` naming neither an include nor an exclude list. Both halves
are needed and neither subsumes the other.

🔴 **The undeclared key is the row a per-key type check cannot reach, and it is the commonest defect.**
Every type check ever written for `maxTotal` passes `{"maxTotall": 5}` — the key it checks is absent,
and absent is legal for an optional key. `{"maxTotal": "5"}` is what an HTML form produces without
coercion and `{"maxTotall": 5}` is what a human produces; both were 201s and both were an **uncapped**
coupon. So the unknown-key refusal runs **first**, before any value is looked at (AC2).

**An explicit `null` is a value, and the wrong one** — the opposite convention to W6.14's patch
bodies, decided the other way for a reason. There, `null` is the caller saying _clear this_; here the
whole config is supplied on every write, so a `null` inside one can only be a client that failed to
fill a field in. `{"count": null}` is refused rather than read as "not configured".

**§6.5's three options.** _Refuse at read time_ is the safe-sounding one and it switches off a live
promotion at midnight with no warning — a bigger act than the bug, which has been applying the wrong
terms for weeks already. _Rewrite the stored rules_ is a guess about money: nothing in
`{"maxTotal": "5"}` says whether the operator meant five or had abandoned the field. **Report, and
refuse only new writes** was taken: `scripts/audit/coupon-rule-configs.ts` (`npm run audit:coupon-rules`)
lists every stored rule set the new validation would refuse — the coupon column, every rulebook draft,
every rulebook version — and changes nothing. **That script is the migration**; §6.5 asked for one and
this is what a correct one does.

**The one place it does reach something stored is the publish**, and that is deliberate. A rulebook
draft is a scratchpad by an earlier decision (AC4 of the rulebook task: a half-written draft saves, the
vocabulary is checked at publish), so the config check went to the same gate. A draft written before
this change now publishes to a 400 until it is corrected. The audit reads drafts for exactly that
reason: an operator should find it before the publish does.

**The audit was made to find something before it was trusted to find nothing.** Run against an empty
database it prints "No stored coupon rule would be refused", which is the answer a script with the
three queries transposed would also print. So one broken rule set was planted in each of the three
places it reads — the coupon column, a draft, a published version — and all three came back named,
with the offending key in each sentence; the rows were removed again and the counts checked back to
zero. A report nobody has seen find anything says "clean" either way.

**S19 asserts §6.5 instead of describing it.** A `USAGE_LIMIT {"maxTotal": "5"}` written straight into
the database still applies **uncapped** through a real cart evaluation, and the identical payload
through the API is a 400. A decision about stored data that only appears in prose is a decision nothing
re-checks.

**Three of the four sabotages redden S17 alone, and each names its own row** — the assertion carries
`${type} ${JSON.stringify(config)}`, so the failure says which rule type lost its guard (AC7). The
fourth, deleting `USAGE_LIMIT`'s `maxTotal` declaration, reddens six: S17, S18, S19, the two
concurrency scenarios that author a capped coupon, and the registry test's _declares every key a
reader reads_ direction. A declaration that is load-bearing in the cart is the one worth removing to
check.

**S14, S15 and S16 were skipped against this issue and are un-skipped**, not replaced: they are the
issue's own table, and the new S17 is the census's. S16 is the one that closes a disagreement rather
than a gap — an inverted window has been `campaign.window_inverted` on `POST /admin/campaigns` since
T29.11 and a 201 here; two promotion mechanisms disagreeing about one rule, with the coupon side
permissive.

### 12.17 W6.17 / #851 — §6.6 answered: the flag, on the precedent one model over

**The measurement first, because it is what makes the break worth taking.** Nothing checked a shipping
rate's `currencyCode`, and the quote-time converter answers a missing exchange rate by **keeping the
number** and flagging it `approximate: true`. So the raw integer reached the storefront as the order
currency's minor unit: on a EUR shop, `5000 "XYZ"` was **€50** of shipping from a code that means
nothing, and `5000000 "IRR"` was **€50 000**. Both writes answered 201, and the only signal was a
boolean on a customer-facing response that no operator screen displayed.

**§6.6's three options, and why the flag.** The question was the same for #851's rates and #852's
zones, so it got one answer. _Nothing_ — close the door, leave the house — is what the issue is about.
_Refuse to serve them_ takes a delivery option away from a live shop at the moment somebody fixes an
unrelated thing, and the operator finds out from a customer. **The flag** publishes the disagreement
where an operator already looks, beside the field it is about, and changes nothing a customer is quoted
today. It is also not a new invention: #904 did exactly this three weeks ago with `taxClassResolved`,
one model over on the same subsystem, and a second shape for the same idea would be worse than either.

**Named `currencyQuotable`, not `currencyResolved`.** A currency can resolve perfectly well — exist,
be active, be spelled right — and still have no exchange rate to the shop's default, which is both the
commoner failure and the expensive one. The flag is named for the question an operator is actually
asking: will this rate be quoted correctly?

🔴 **The anchor is the shop's DEFAULT currency, not the order's**, which makes the guard deliberately
narrower than the quote. The order's currency is not knowable while a rate is being authored, and every
active currency is quotable in principle. A rate convertible to the default and not to some third
currency a customer picked still reaches the `approximate: true` fallback — and **AC4 is asserted, not
promised**: S8b deletes the exchange rate out from under a rate that was convertible when it was
written and pins the old behaviour exactly. That fallback is the honest last resort for a rate that
went bad after it was authored; inventing a conversion would be worse, and failing the quote would lose
the sale.

🔴 **A shop with no default currency at all is left exactly as it was.** `quoteShipping` answers such a
shop by falling back to EUR rather than failing a customer's quote, so there is no anchor here to
validate against either. The first draft of the guard did not have this exception and turned a shop
that had not finished its setup into one that could not price delivery — caught by an integration suite
that configures no currency, which is precisely the state a fresh instance is in.

🔴 **Beyond the issue: an omitted currency was a hardcoded EUR.** `createRate` wrote
`data.currencyCode ?? "EUR"` — in the one subsystem whose own service opens by saying it never falls
back to a hardcoded currency, "because silently pricing in the wrong currency is worse than a failed
request". On a shop whose default is IRR, omitting the field stored a **EUR** rate that then had to be
converted, from an operator who had typed no currency at all. The service resolves the default before
the repository is reached; the constant survives in the repository for the no-registry case, which is
now the only path that can reach it, with a comment saying so.

**`422` is declared on both rate writes.** The status was going to be reachable and undeclared, which
is exactly the standing complaint **#914** makes about the method writes next door. Repeating a defect
one file over while fixing another is the cheapest kind of avoidable.

**Five sabotages, four discriminating and one that found a hole.** Removing the create's guard reddens
S9 and S10; removing only the convertibility branch reddens S9 alone; pinning the flag to `true`
reddens S8b alone; restoring the repository's EUR fallback reddens S12 alone. The fifth — removing the
**PATCH**'s guard — reddened **nothing**, because the update half was still `it.skip`. The guard was
written and the scenario that proves it was not, which is the whole argument for running the sabotage
against every call site rather than the one the issue's reproduction uses. S7 is un-skipped and the
sabotage reddens it now.

### 12.18 W6.18 / #852 — the same answer as #851, and the guard that is about a transition

**The defect is the other half of W6.17's sentence.** `matchLevel` tests five dimensions and returns
`null` when none match, so a zone with all five empty — which is exactly what `POST {"name": "empty"}`
produced — could never match any destination. The zone listed normally, every rate attached to it
listed normally, and the offer simply never appeared. `POST /admin/campaigns` has refused the
analogous configuration since T29.11 with the reasoning written beside it, so the two endpoints
disagreed about one sentence and the shipping side was the silent one.

**AC4 is the part worth having.** The refusal enumerates the five dimensions from
`ZONE_MATCH_DIMENSIONS`, declared beside `matchLevel` and built into `details.fields` rather than
restated in prose. A hand-written list goes stale exactly when the matcher grows, and the failure mode
is the nasty direction: a zone refused for having no places while naming the only kind of place it has.
`test/endpoint/_meta/zone-match-dimensions.test.ts` reads the matcher's body and checks both
directions, plus a guard on the guard and a per-dimension exercise of the predicate — because two set
comparisons would both pass a `zoneCanMatch` that only ever looked at `countryCodes`.

🔴 **The sweep was wrong first, in the way this repository has a name for.** Reading `matchLevel` alone
reported that the matcher never touches `divisionIds` — it does, through `divisionDepthOf(zone, dest)`.
A registry inspecting nodes cannot see a delegation in an edge; the sweep resolves one level of
same-module delegation now, and says so.

🔴 **The guard refuses a TRANSITION, not a state — and the first draft did not.** Judging the merged
zone outright refused a plain **rename** of a zone that was already matching nothing, which traps the
operator: the only way out would be deleting the zone and every rate on it. S9 caught it. What is
refused is taking away the **last** dimension; an edit to a zone that already matches nothing is still
a 200 and reports `matchable: false`. This is §6.6's reasoning applied to the write path rather than
the read, and it is the sentence #904 already wrote: somebody should be able to fix a name without
also having to fix a boundary.

**Judged on what the request would LEAVE, which is why the pre-read is back.** This PATCH is partial,
so `{ countryCodes: [] }` on a country-only zone is the request that empties it — and a guard reading
only the body sees four absent dimensions and a fifth being cleared, indistinguishable from a harmless
rename. The read #842 removed is therefore back, and the catch that answers the race is untouched: a
zone deleted between the two statements still comes back as `P2025` → 404, not the 500 that issue was
about.

**Two controls, because a refusal alone measures nothing.** `matchesUnion: true` with nothing else is a
valid zone — it is the complimentary EU zone, and the row a careless "at least one non-empty array"
check refuses (S10 exercises all five dimensions alone). And narrowing "the US, and these postcodes" to
"these postcodes" stays a 200 (S8).

**A `sortOrder` is not a place**, so a zone carrying only one is refused. It is excluded from the sweep
by name, with that reason, rather than by a pattern that would quietly swallow a sixth real dimension.

**`422` is declared on both zone writes**, as it now is on the rate writes — #914's complaint, not
repeated.

### 12.19 W6.19 / #879 — §6.7 answered: scope the zone, and say so in both files

**Two implementations of "which zone is this address in", in one product, disagreeing — and only one
of them had written the rule down.** That, not either behaviour, was the defect. The tax resolver has
scoped a zone by its countries since M56, with the sentence beside the line; the shipping matcher
tested postcode patterns with no country test in front of them, and `postcode` is the **top** of its
ladder. So `{ countryCodes: ["FR"], postcodePatterns: ["75***"] }` matched an Italian destination
whose zip is `75100` — Matera — and **beat** the correct Italy zone. The customer was quoted French
shipping while their VAT came from the Italian zone. One address, two countries, in one order, and a
customer reaches it from ordinary input because the address write validates the country and nothing
about the postcode.

**§6.7 taken: scope it, matching the tax resolver.** The alternative — declaring the dimensions an OR
across countries and documenting it — keeps two answers and writes the second one down, which is the
smaller half of the problem. One condition, in the pure matcher, covers every route in.

**The second half of §6.7: postcode FORMAT stays free text**, and the route's `description` now says so
rather than leaving it to be discovered. Per-country formats are reference data this instance does not
carry, and a table wrong in one row refuses real addresses — a worse failure than the one it prevents.
The money path closed at the matcher, where one condition covers every surface that accepts an
address, rather than at each of them.

**AC1 is a corpus, not a claim.** `test/unit/zone-answer-parity.test.ts` runs seven destinations
through **both** resolvers and asserts they agree about whether the zone applies. The two models are
not the same shape and are not forced to be — tax carries `priority` and a catch-all, shipping carries
divisions and the union flag — so the corpus is written in the shared subset, and each case carries
both spellings of one postcode intent (tax matches by prefix, shipping by glob). The tax candidate is
built with `isDefault: false` on purpose: a catch-all zone answers "default" for everything and would
make every case agree, which is agreement reached by refusing to measure.

🔴 **A fixture nearly made AC3 green for the wrong reason.** The scenario for "a zone with no country
codes still matches across countries" used the suite's `makeZone` helper, which defaults to
`countryCodes: ["US"]` — so the zone under test was US-scoped, the US half of the loop passed for the
wrong reason and the Italian half failed for the right one. `countryCodes: []` is now explicit, with
that note. A fixture chosen for the feature is not chosen for the sabotage.

**Two sabotages.** Removing the country scope reddens the Matera case in the unit corpus AND the
end-to-end quote scenario; scoping _every_ zone, empty country list included, reddens only the
unscoped-zone case that an integration test already depended on.

**S8 in `addresses.test.ts` was rewritten, not deleted** (AC4). It pinned the 201 against this issue;
the 201 stands, and it is a decision with its reasoning beside it now instead of a gap.

### 12.20 W6.20 / #905 — §6.8 answered: `null`, and the audit row that makes it a security act

**§6.8's three spellings.** A dedicated sub-route is a surface nobody finds for a field nobody can
read. An explicit removal list (`removeCredentials: ["token"]`) is a second vocabulary for one write.
**`null`** is what every other nullable column in this API uses, and the empty-string convention was
already documented right beside it — so the widening costs one character in the schema and no new
concept.

🔴 **The empty string could not simply change meaning**, which is the half that makes this a decision
rather than a typo fix. The panel renders a set credential as an **empty box** and posts the form back
untouched, so `""` meaning _clear_ would have every unedited save clear every secret it displayed. The
two spellings differ by one character and now each says what it does, in the schema, in `CarrierInput`
and in `mergeCredentials`.

🔒 **What the defect actually was.** Not "a missing feature": the merge only ever added or overwrote,
the obvious guess (`""`) did the OPPOSITE of what a person expects, and `null` was refused by the
schema. A credential is write-only, so the operator could not read the field to correct it either —
the only signal is the NAME. At revocation time they could disable the carrier or delete it, and the
encrypted blob survived in a row that still looked configured. "Which secrets does this instance still
hold" had no answer anybody could act on, and a white-labelled product gets asked.

**The removal is its own audit action** (`shipping.credential_remove`), beside the update's row,
naming the carrier and the field and never the value. Not a shape of `shipping.update`: "which
credentials did we stop holding, and who said so" is asked on its own, and a filter that has to read
metadata to answer it is a filter nobody writes. `AuditAction` is a typed registry with a `_meta`
rule behind it, so the new member is declared with its milestone rather than written as a literal.

**The names travel out of the service; the audit does not travel in.** `updateCarrierAdmin` returns
`{ carrier, removedCredentialFields }` because the actor is the controller's to know — and because a
value never leaves that module, only names.

**Removing a field that was never set is a 200 recording nothing** (AC5, decided and pinned): a panel
posting its whole form sends `null` for every box the operator never filled in, and a 404 would make
the ordinary save fail on the absence it is asking for. The audit says nothing because nothing was
withdrawn — an audit row that listed every field in the request would say nothing about what happened.

**The assertion is on the ROW, not the DTO** (AC1, AC4). `credentialFields` is derived from the
column's keys, so a response that looked right would look exactly as right with the ciphertext still
in place. S3 reads the row, and the write-only guarantee is re-asserted on the same answer.

### 12.21 W6.21 / #911 — §6.9 answered: the sibling's own answer, plus the flag that gets there first

**The defect is a disagreement inside one function.** `resolveDeliverySelection` refuses a method that
`requiresSlot` with no window config — _fail loudly rather than silently letting the order through_ —
and, four blocks later, treated a dangling `formId` as "no questions". Two operator misconfigurations,
opposite answers, and the silent one drops a **required** checkout answer: a door code, an access
instruction, a customs declaration. The order was accepted and looked complete.

**§6.9's three options.** _Show it and keep accepting orders_ leaves the order accepted without the
answer, which is the defect with a label on it. _Block the form delete_ is the strongest and couples
two resources that have no relation today — a migration this wave does not otherwise need, to prevent
a state the checkout can simply refuse. **Refuse at checkout AND show it on the admin read** was
taken: the sibling's precedent for the first, and the second so the operator finds out before a
customer does.

**Both halves are load-bearing, and neither is sufficient.** A refusal alone converts a silent data
loss into a customer who cannot pay, with the operator still unaware. A flag alone leaves the order
going through without the answer. The pair is the answer: the checkout stops, and the screen the
operator already opens says which method is broken and why.

**AC1's refusal names both fields at once.** An operator fixing one reference should not have to submit
again to be told about the other — the same reason W6.16's config spec reports every bad key rather
than the first.

**AC4 is a scenario, not a promise.** The two misconfigurations are asserted side by side, because
that is exactly how they came to disagree: two branches of one function, four blocks apart, each
written by somebody looking at only one of them.

🔴 **Two existing scenarios had to be REWRITTEN, not un-skipped.** The method list's S4 asserted
`not.toHaveProperty("formResolved")` — it pinned the absence of this fix — and the PATCH's S2 built its
fixture with `formId: "some-form"`, a reference that names nothing, because nothing checked it. A
guard whose own scenario asserts its absence is a guard that goes green by not existing, and a fixture
that relies on the old permissiveness fails for a reason the scenario is not about.

**The flags are computed per DISTINCT reference on a page**, not per row: a shop's methods share a
handful of forms and images between them, so the cost is the number of references and not the page
size — the same shape `taxClassResolved` used, arrived at for the same reason.

**Four sabotages.** Removing the create's guard reddens S7 and S8; removing the update's reddens S6;
restoring "a dangling form is no questions" reddens the checkout scenario alone; pinning
`formResolved` to `true` reddens S6b alone — the flag, the refusal and the two doors are separable.

### 12.22 W6.22 / #821 — the second link the issue named was the one not to join

**No decision was owed here** (`deps: none`), and one was taken anyway, because the issue's own cause
analysis prescribed a repair with a second contract change inside it.

**The defect.** Every per-field upload rule on a form was decorative. A passport field restricted to
PDFs under 1 MB accepted any image the instance-wide `form_file` policy allows, at that policy's cap,
on an **unauthenticated** endpoint — while the admin API reported the restriction as saved.
`uploadFormFile`'s doc comment described the behaviour that did not happen: _"the types and the cap
are the `form_file` policy's, unless the field names another."_ No caller had ever passed a
`policyKey`, so the second half of that sentence described nothing.

**The issue named two links, either alone sufficient**: `uploadFormFieldFile` passes no `policyKey`,
and `toPublicFormDTO` — the DTO the function resolves its field through — does not carry `config`.
The obvious reading is to join both. **Only the first was joined.** The policy is resolved from the
stored field DEFINITION, which the function already holds; the public descriptor keeps deciding
_which_ field may be uploaded to and learns nothing new. Two questions, two lookups over the same
four fields.

**What lost: widening the public DTO.** It is one line, and it would have put a field's upload
configuration on an unauthenticated read to carry a value the server was already holding — a second,
quieter contract change made in service of the first. `GET /admin/form-fields/{id}`'s scenario
document had already written down why the asymmetry is correct (_"a visitor has no business knowing
which upload policy governs a field"_) and had pinned the admin half **specifically so that a fix for
#821 which widened the public DTO could not quietly drop it**. The right answer was recorded before
the task started, by somebody who could not fix it.

🔴 **The fallback is the real decision, and reaching for the shared one would have opened a wider
hole than it closed.** `policyKeyFrom`'s module-wide fallback is `FALLBACK_POLICY_KEY` = `default`,
which admits SVG and video and caps an image at 15 MB. `form_file` admits images and PDFs at 10 MB,
and is what every unconfigured form field has always been judged by. Routing the form path through
the shared reader as-is — the natural "use the one mechanism" move — would have fixed the CONFIGURED
case by loosening every UNCONFIGURED one, on the same unauthenticated endpoint. The fallback is now
an argument to `policyKeyFrom`, supplied by the caller that knows its context; what is never
per-context is the reading, and an unknown key is still a refusal everywhere. S6 is the scenario that
says so, and two separate sabotages (the call site, then the reader) prove both ends of the argument
are live.

🔴 **A scenario recording the LIVE defect had to be rewritten, not un-skipped.** Beside the skipped
S3 sat `S4 201 — today the instance-wide form_file policy is what actually judges the bytes (#821)`,
written so the defect was reproducible from the repository rather than only from the issue. That is a
good practice with a due date: **it goes green by the fix not existing.** S4 is now the accepting half
of the pair S3 measures against — the same bytes, 422 against 201 — which is the shape the recording
scenario was always one edit away from. This is the third time this wave (#819, #911, #821); the test
file's header now says that any skip written with a live-behaviour twin owes the rewrite on the day
it is fixed.

🔴 **A leak sabotage that reddened nothing.** Widening `toPublicFormDTO` alone left S8 green: the
Fastify response schema strips any property it does not declare, so the DTO and `publicFieldSchema`
must BOTH be widened before anything leaks. S8 guards the surface — which is what it claims — and a
reviewer must not read it as a guard on the mapper. An assertion made against a serialized response
cannot see a widened DTO.

**Five sabotages, five distinct signatures.** Dropping the field's key reddens S3, S6 and S7;
pointing the call site at the module fallback reddens S4 and S6; making `policyKeyFrom` ignore its
fallback argument reddens the same two from the other end; publishing the key through the DTO **and**
the schema reddens S8 alone; making a vanished policy fall back instead of refusing reddens S7 alone.

🔴 **`git checkout --` deleted the task, again.** Restoring the first sabotage with
`git checkout -- <file>` reverted the whole uncommitted fix, not the sabotage — the M54 hazard, which
is in the memory and was still reached for. The remaining four sabotages were restored by exact
reverse string replacement with a sha256 before/after check, which also proves the restore rather
than assuming it.

### 12.23 W6.23 / #910 · #898 — §6.10 answered: the shared check, and the two doors it found

**Taken: the shared rule**, on the argument §6.10 already carried — a per-issue fix on one of two
doors is how three places end up agreeing pairwise and disagreeing globally. What the decision
actually bought was not tidiness. **Building the shared version required a census of every read of
an asset by id, and the census found two more doors of the same shape that no issue names**: a
customer's offline payment receipt (#1091, filed) and a member's profile avatar (#1092, filed).
Neither would have been visible from inside #910.

**Existence is not a permission.** The form door checked that the referenced row existed and asked
nothing else. The UGC door checked ownership with an expression whose two operands were both
conditional — `actor.userId && asset.createdById && …` — so a guest skipped it entirely and a
guest's upload could be claimed by any member. The member-to-member case WAS enforced, and its
scenario was green the whole time: the one shape the expression could see is the one it was tested
with.

🔴 **Ownership cannot express the rule, and that is why there is a new column.** `createdById` is
null for every guest upload, so it separates no two guests, and identical for every upload by one
member, so it does not stop that member attaching their own case document to a form. The first
design attempt was an ownership check and it fails both of #910's own examples. **What an upload was
FOR is a fact only the upload holds** — `assets.upload_intent`, written when the bytes are accepted.

**The intent carries the FIELD, not just the form**, and this is where the wave's own tasks meet:
W6.22 made a FILE field's upload policy real, and a per-field policy is worth exactly what the
binding between the upload and the field it is submitted as is worth. Without the field in the
intent, a visitor uploads a PNG to an unrestricted `photo` field and submits it as the `passport`
value, and the policy that refused the PNG a moment ago never sees it. S7b is that scenario.

🔴 **The dedupe key had to change, and finding out why took the design through three shapes.**
`Asset` is deduped on `[checksum, uploadPolicyId, organizationId]` — identical bytes under one
policy are ONE row. An intent is a property of the UPLOAD, not of the bytes, so the obvious design
(two columns on `Asset`) is **wrong**: a visitor attaching one document to two questions gets the
row stamped for the first field back from the second upload, their second reference is refused, and
**re-uploading cannot clear it**, because the same bytes dedupe to the same row every time. A
permanent trap for an ordinary action, which is the shape W6.18's rename trap already taught this
wave to look for.

The three candidates, and why the middle one won:

- **A per-upload-event table** (`AssetUploadIntent`, one row per upload, the asset shared). Strictly
  the most correct: it models exactly what is true. Rejected for cost — a new Prisma model owes up
  to nine registries and seven classification decisions, for an `effort:M` task — and the
  correctness it buys over the option taken is limited to two people uploading BYTE-IDENTICAL files
  for the same field, which is the one case that remains.
- **The intent in the uniqueness** (taken): `[checksum, uploadPolicyId, organizationId,
uploadIntent]`. Every realistic flow gets its own row; every path that declares no intent dedupes
  exactly as before. 🔴 The member is `TEXT NOT NULL DEFAULT ''` and not nullable **because Postgres
  treats NULLs in a unique index as DISTINCT** — a nullable member would have silently ended the
  dedupe for every media-library upload, which is the behaviour #739 exists to provide, and nothing
  would have said so except storage growth.
- **Re-stamping the row on a dedupe hit.** Cheapest, and it invalidates the first uploader's pending
  reference to fix the second's. A repair that moves the failure to somebody else.

**Single-use, decided (AC3).** Two anonymous visitors of one form are both `createdById: null`, so
no ownership rule can tell them apart. Spending the intent shrinks "any guest may reference any
guest's upload to this field" to "…in the window before the uploader submits", which is as far as an
unauthenticated surface goes without giving the visitor an identity. It is spent AFTER the record is
written, so a submission refused by a later rule does not cost the visitor their upload — the
alternative strands them, because the re-upload dedupes back to the spent row.

🔴 **One message for every refusal, which makes the endpoint scenarios weaker and the design
stronger.** "That file is not yours" and "no such file" would together make an unauthenticated
endpoint an oracle for which asset ids exist. But a surface that cannot tell four reasons apart
means a scenario cannot say WHICH one refused it — so S7…S7d each change exactly ONE thing from
S14's happy path, and the four reasons are asserted directly on the pure rule in
`test/unit/asset-reference-rule.test.ts`. The UGC door keeps its own 403/400, because its scenarios
pin them; the rule is shared and the phrasing is the caller's.

🔴 **The registry's first attribution silently measured two thirds of the instance.**
`asset-reference-guard.test.ts` sweeps every `findAssetById`/`findAssetsByIds` call outside the
repository and classifies each as `guarded`, `unguarded` (with an issue) or `internal` (with the
reason the id is trusted). The first version attributed call sites to their enclosing function with
a brace-depth walk — because "the nearest declaration above" is obviously wrong for a helper
declared further down — and it returned `null` for **seven of twenty** sites, including
`resolveAttachment`, which is one of the two the registry exists to guard. Every one was skipped
silently and the suite passed. The crude backward scan was right for all twenty, checked one by one;
an unattributed site is now a FAILURE rather than a skip, and a second read inside an
already-classified function fails on the count.

**Six sabotages, six distinct signatures.** Dropping the intent comparison reddens the two
cross-form/cross-field scenarios, the media-library one and the UGC cross-entry one; dropping the
spend reddens the two single-use ones; restoring the OLD conditional ownership expression reddens
exactly the four unowned-side scenarios and leaves the member-to-member one green — which is the
defect reproduced; un-stamping the form upload reddens the happy path; not spending on submit
reddens single-use; and dropping the intent from the dedupe READ reddens the identical-bytes
scenario alone, which is what makes the migration load-bearing rather than tidy.

### 12.24 W6.24 / #1022 — §6.11 answered: persist, and build the door the issue assumed existed

**Taken: persist.** Removing `requiresEvidence` would delete a product rule the owner chose, on three
reasons including authenticity — which exists precisely because provenance is in question. And the
half-enforced version is the worst of the three, because it is the one people plan around.

🔴 **The issue's central premise is false, and it changes the shape of the task.** #1022 says _"the
ids already come from the media pipeline, so the asset rows exist — this is a relation, not a new
upload path."_ `grep -rn "receipt\|upload" src/routes/` says otherwise: the only upload endpoints in
this system are a form FILE field, a UGC attachment, an operator's media library and an operator's
import. **A customer cannot create an asset at all.** So the evidence requirement has never been
satisfiable with real evidence, and adding the resolution and the owner check alone would have turned
"accepts a fake" into "refuses everything" — breaking three of the five return reasons for every
customer. The door and the check land together, which is the same ordering constraint W6.23 recorded
on #1091 and #1092 and declined to fix for exactly this reason.

**No migration for a relation, because the relation already exists.** `Attachment` (M36 T36.2a) is
"every record that uses this asset, in one queryable place", with a declared owner-type/group
registry and a boot guard. The evidence is one entry — `claim` / `evidence` — rather than a `Claim` →
`Asset` join table, a column, or a JSON array. The wave plan's AC1 assumed a migration for the
relation; the only migration needed is the seeded upload policy.

**Why the owner type is `claim` and not the `claim_item` that was already declared.** M40 T40.1c
declared `claim_item` with `evidence` and `inspection`, and nothing has ever written either. The
REQUEST carries one list for the whole return, which is how a customer thinks about it; writing that
list onto every claimed line would assert that each photograph shows that line, which the customer
never said, and would show an inspector the same four photographs three times on a three-line claim.
`claim_item.evidence` keeps its meaning for a per-line inspection flow, and its registry entry now
says which is which so the next reader is not left to guess.

**🔒 A new private policy, `claim_evidence`.** Neither existing candidate fits: `form_file` admits the
right types and is PUBLIC, and a damage photograph is of somebody's purchase and usually of their
home; `ugc_attachment` is private and admits documents only, so it refuses the photographs this is
for. The MIME list is derived from `FORM_FILE_MIME` rather than retyped — "what a member of the
public may send us" is one answer — and `min_bytes` is 1, so an empty file is refused at the gate
rather than becoming "there is nothing to look at" when an inspector opens the claim.

**Single-use, one message, and the ownership rule are all W6.23's**, which is the payoff of having
taken §6.10 as the shared rule one task earlier: a third door was wiring rather than design, and the
registry that classifies every asset read failed closed on the new call site the moment it appeared
— twice, because the privacy export's read tripped it too.

🔴 **Four existing fixtures used `evidenceAssetIds: ["asset-1"]`** — a string that worked because
nothing checked it. Each is now a real upload (through the endpoint in the endpoint suite, through a
fixture helper that writes the same four columns in the service suites). A fixture chosen for a rule
that did not exist is not a fixture for the rule that does.

🔴 **The pinning test was REWRITTEN, not deleted** (AC6). "accepts any string as evidence, stores none
of it, and keeps no link to an asset" was the before-picture, and it goes green by the fix not
existing — the fourth time this wave (#819, #911, #821, #1022). E2 is the same request with the
opposite assertion, and the empty-list refusal that always worked is asserted beside it so the repair
cannot quietly trade one for the other.

🔴 **The suite timed out rather than failing, and that is its own finding.** The endpoint suite had no
`@aws-sdk/client-s3` mock, because until this task nothing in it uploaded anything. Ten scenarios hit
the 15-second timeout and the first read of the log looked like a hung service; it was a real bucket
being dialled. A missing double does not fail, it WAITS. And `expectValidationError` asserts **400**
while a service-thrown `ValidationError` is **422** — the same trap this wave has now hit three
times, so the local helper is named for what it checks.

**The subject-access export names the evidence** (`export-records.ts`). A person asking what is held
about them is entitled to know the system keeps photographs they sent; before this there was nothing
to name. By ORIGINAL NAME and date rather than by link, unlike a case document: "files travel by
reference" assumes a route that guards the file for its owner, and a customer has no read of their
own evidence yet.

**Five sabotages.** Dropping the citation check reddens the four refusal scenarios; not filing the
attachments reddens the three that read them back; un-stamping the upload reddens every scenario that
cites one; dropping the order-ownership check on the upload door reddens U2 alone; and flipping the
policy to public reddens U1 alone.

### 12.25 W6.25 / #1030 — §6.12 answered: the operator gets their own confirmation

**Taken: the operator's own confirmation**, not `allowAdmin: false`. The guard's own description is
the argument — _"a one-click cancel is refused"_ — and that is a statement about how a door is opened,
not about who is standing at it. An operator who cannot withdraw a return has to ask the customer to
do it for them, which is worse for both and invents a support conversation out of a missing field.

**What was wrong was not the guard.** `cancel_claim` demands `confirm === true`; `confirm` arrived
only from the customer's cancel route, whose schema requires it; the admin transition body is
`additionalProperties: false` over `toStateKey`/`note`/`notifyUser`. So sending the field was a 400
`Unknown field.` and omitting it was a 422 asking for it. **The refusal named something the request
had no way to carry**, which is a worse failure than a plain refusal: it reads as a caller mistake.

**`confirm` is optional on the body, not required.** One transition guards on it. A body-level
`required` would make every other move ask for a confirmation nothing reads, which is how a schema
starts describing a workflow it does not own.

🔴 **`allowAdmin` was a DEFAULT that could not be exercised.** The seed applies `allowAdmin ?? true`,
so the row said nothing and the default said yes — while the guard made the yes unusable. It is
stated on the row now (AC3), and the interesting part is the test: **the database cannot tell a row
that says `true` from a row that says nothing**, because both arrive as `true`. An assertion against
the ROW would have passed before the change and after it, measuring nothing. The assertion is against
the DECLARATION in `prisma/seed/claims.ts` — the only place the difference exists — with the row
checked beside it so the declaration is not a comment about a value nothing writes.

🔴 **The pinning test was REWRITTEN, not un-skipped** — the fifth time this wave (#819, #911, #821,
#1022, #1030). "gives an operator no way to withdraw a return at all" held BOTH halves, the 422 and
the 400, precisely so the pair could not be mistaken for one fixable validation error. That was the
right thing to write and it goes green by the fix not existing. It is now the same two requests with
the opposite answers.

**The guard's KEY is left alone and its description is corrected.** `guard.customer_confirmed` is
seeded onto transition rows, and the ORDER workflow has a guard of the same name; renaming it would
need a data migration over seeded rows in two registries to improve an internal identifier. The
description — which is what a reader acts on — now says the refusal applies to either door.

**The customer's door is asserted, not assumed** (AC2). The change is to the guard's other caller, and
nothing else in the suite would have noticed if it had leaked.

🔴 **A sabotage restore failed, and the helper caught it.** The reverse swap for the body-schema
sabotage used a generic closing fragment as its anchor — `},\n  additionalProperties: false,\n} as
const;` — which occurs nine times in that file. The helper refuses a non-unique replacement, so it
left the file sabotaged rather than corrupting a different schema, and the file was restored by an
anchor unique in both directions with a sha256 check that it matched the pre-sabotage hash exactly.
**An anchor that is unique in one direction is not an anchor.**

**Four sabotages.** Removing `confirm` from the body schema reddens the new 200 half alone; dropping
the controller's pass-through reddens the same one from the other end; taking `allowAdmin` back off
the seed row reddens the declaration test alone; and emptying `guardKeys` reddens five, including the
customer's door — which is the check that the guard is still doing its job for the caller it was
written for.

### 12.26 W6.26 / #938 — two bounds, and the one that fires first

**No decision was owed** (`deps: none`). What the task turned up is an interaction between its own two
halves.

**The cap is ten DISTINCT slugs, checked before the first lookup.** The sibling
`GET /content/{typeKey}/specs/compare` was copied for the ORDER as much as for the number: a bound
applied after the fan-out reports the problem instead of preventing it. Counted after
de-duplication, because the work is what the request costs — twenty copies of `header` is one menu.

🔴 **A status code cannot tell a cap that runs first from one that runs after the work.** Both answer
400, so the endpoint scenario is blind to the property AC1 actually asks for. It is asserted in
`test/integration/menu-slug-cap.test.ts`, which doubles the cache and the repository and counts the
calls — with a control at exactly the cap, because "nothing was looked up" is also true of a service
that refuses everything. The sabotage that moves the check below the `Promise.all` reddens that file
and nothing else, which is the measurement working.

🔴 **The two bounds overlap, and the cheaper one wins — which broke the first version of the test.**
The character bound (`maxLength` = 10 × 121, derived from a menu slug's own `maxLength`) and the count
bound are not substitutes: one bounds the bytes the parser handles before any code of ours runs, the
other bounds the handler's work. But a 1,200-slug list is eleven thousand characters, so it is refused
by the SCHEMA with `REQUEST_VALIDATION` and never reaches the count check. The rewritten S4 sends
ELEVEN short slugs; the long list moved to S4c, where it exercises the guard it actually reaches. **A
fixture inherited from the recording scenario measured a different guard than the one its name
claimed.**

🔴 **Two recording scenarios REWRITTEN, not un-skipped** — S4 asserted "1,200 slugs are accepted and
every one is resolved" and S7 asserted the ETag was `undefined`. Both were right to write and both go
green by the fix not existing. That is now six times this wave (#819, #911, #821, #1022, #1030, #938),
and the pattern is stable enough to be a rule: **a scenario that records a defect owes its rewrite on
the day the defect is fixed, and the fix is not done until it is written.**

**The two smaller things are answered rather than left** (AC4). The bare collection URL answers `{}`
and the route description says so, because the URL reads as if it should mean "every menu". And the
collection gained the ETag its single-menu sibling always had — S7 asserts a real 304 against it and
that a different set of menus produces a different validator, because a header that never changes is
not a validator.

**Five sabotages.** Raising the cap reddens the endpoint scenario and the integration control; moving
the check after the fan-out reddens the integration test alone; removing `maxLength` reddens the
character scenario alone; dropping the ETag reddens S7 alone; and counting non-distinct slugs reddens
the two distinctness scenarios.

### 12.27 W6.27 / #1039 — the hook was half the repair, and the other half was invisible

**No decision was owed** (`deps: none`), and the task still had a trap in it.

**The reported defect.** Two handlers read `request.user?.userId ?? null` on routes that register no
`onRequest` hook, so `request.user` was never populated and the line was dead: every waitlist entry
and every warranty registration was anonymous, while the columns, their relations and the code all
read as though the linkage worked. The obvious repair is `onRequest: fastify.authenticateOptional` on
the two routes, per-route rather than file-wide (AC3) — `verify` and `unsubscribe` read no identity,
and a file-level hook decodes a session on two more public endpoints for nothing.

🔴 **That repair is wrong on its own, and its own tests would have passed.** `authenticateOptional`
does not populate `request.user` — it populates **`request.authUserId`**, and the two are not the same
value. `request.user` is whatever `jwtVerify()` decoded; `authUserId` is what the guard DECIDED, which
excludes a 2FA challenge token and, more importantly, a deactivated or deleted account that the guard
deliberately downgrades to a guest. Adding the hook and keeping the payload read would have linked a
waitlist entry to a user the system had switched off — and it would have looked exactly like the fix
working.

**Found by a sabotage, not by reading.** The first sabotage attempt (`request.user?.email` overriding
the body address) reddened NOTHING, which sent me to the plugin to find out what `request.user`
actually holds. A sabotage that fails to discriminate is a question, and the answer here was a second
defect inside the repair.

**S2d is the scenario that separates them**: a DEACTIVATED account's valid token joins as a guest.
Every other scenario in both files is green under either read, which is precisely why it had to be
written — and it had to be written TWICE, once per handler: the sabotage that reverts only the
waitlist handler reddens the structural test alone until the waitlist has its own S2d.

**Two more decisions pinned rather than left** (AC4, AC5): the account does not overwrite the address
the caller typed — somebody registers a warranty for a gift — and an expired or rotten token is a
guest rather than a 401, which is what `authenticateOptional` means and the regression this change
could otherwise have introduced.

**Five sabotages.** Removing either hook reddens that route's identity scenarios and the structural
test; moving the hook to the whole file reddens the structural test alone; and reverting either
handler to the raw JWT payload reddens that route's S2d — which is the assertion that exists because
the payload read is invisible to everything else.

## 13. What the gate found that twenty-seven task suites could not

Every task ran its own suites green. The first full gate after the last task failed **eight tests in
seven files**, and not one of them belonged to the task that caused it. They are worth reading as a
set, because they are all the same shape: **a change is correct locally and is observed somewhere
the local suite does not run.**

### Three fixtures that were the old contract, written down

`spec-public.test.ts` and `specs-e2e.test.ts` both authored an entry that **answers a key and turns
it off in the same request**. W6.9 made that a refusal — either precedence is a guess about which
half the operator meant — so the `PUT` started returning `400`, the disable lists were never stored,
and the assertions failed three steps later on a sheet that showed everything. Neither fixture
checked the status of the write it depended on.

`ugc-authoring.test.ts` built its attachment with `prisma.asset.create`, which W6.23 made
insufficient: an asset must now carry the intent it was uploaded for. The fixture is repaired by
**satisfying the other precondition**, not by weakening the guard — a test that names one property
has to be arranged so nothing else can refuse it, and the intent itself is covered where it belongs.

🔴 All three were integration tests. A wave that edits services and runs endpoint suites will not see
them, and the gate is the only thing that will.

### A ratchet that fell, which is the direction it is allowed to move

The unbounded-input baseline went `313 → 297`: ten endpoints improved (the reorder bodies gained
`maxItems`, and the withdrawn `sortOrder` took an unbounded number with it) and **none got worse**.
The per-endpoint assertion had already proved that before the total one failed, which is what makes
regenerating the baseline safe rather than a way of silencing it.

### Four registries that caught callers no issue mentioned

`exchange-rate-readers` caught `shipping-admin.service.ts::rateToDefaultExists` — a stored-rate read
that **converts nothing**, the only row in that registry with no figure attached, which is worth a
sentence of its own rather than an inferred one.

`organization-scope-parent-reads` caught `listAttachmentsForOwners`. Its bound is the owner ids, one
level up — and, unlike its single-owner sibling, **only as good as the list**, so the row names both
callers and says a third would need its own narrowing.

`organization-scope-reads` caught **four** caller-pin drifts: `findFormById` and `findAssetById` each
gained `shipping-admin.service.ts` (W6.21), `findOrderById` gained `claim-evidence.service.ts` and
`findAssetsByIds` gained two (W6.24). Three were the exemption's own sentence, still true. One was
not, and is now **#1093**: a shipping method is instance-wide and a `Form` is organisation-scoped, so
the reference between them crosses the boundary by construction — an operator can attach another
organisation's form to a method and `formResolved` will agree. Not narrowed here: narrowing one read
would read as though the surface were scoped, when nothing else in it is.

🔴 **And the registry that caught them reported one at a time.** Its assertion sat inside its loop, so
four drifts cost four runs, each ending in a green tick that meant only "the row you just fixed is
fixed". That is the failure this family of files exists to prevent, reproduced in one of them. Fixed
by collecting and asserting once — verified by breaking **two** pins in a single edit and watching one
failure name both — and the census it implied (47 loop sites in 22 guard files) is **#1094**. Written
up in `docs/milestones/lane-contract.md`.
