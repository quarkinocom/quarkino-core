# Round 8 — the merge plan

**The owner merges. The coordinator prepares, verifies and hands over; the lane pushes and stops.**
Written before the first merge request arrived, so the order is a decision rather than whatever
lands first.

---

## 🧊 `main` is FROZEN at `e569ca38` until the merges

Declared 2026-09-06 03:25. Every coordinator commit puts five branches three commits further behind
and buys each of them another rebase — at 03:25 two lanes that had _just_ rebased were already three
behind, entirely because of me.

**So: nothing lands on `main` before the merges except a fix that unblocks a lane.** Documentation,
contract entries, register updates and round-9 notes all wait. The typecheck repair (`e2b5bea2`) is
the shape that still qualifies: `main` was red and every rebasing lane inherited it.

Rebase once onto `e569ca38` and it stays true.

## The order, and why it is this one

**Ascending by bundle block: M62b → M60 → M52 → M54 → M59.**

| #   | lane     | block       | what makes it safe here                                                                       |
| --- | -------- | ----------- | --------------------------------------------------------------------------------------------- |
| 1   | **M62b** | T30.170–174 | lowest block, so **it reserves nothing**; its own block sits directly above M61's merged tail |
| 2   | **M60**  | T30.175–179 | reserves 170–174, which #1 has just made real — the reservation comes **out** rather than in  |
| 3   | **M52**  | T30.180–184 | reserves 170–179, both now landed                                                             |
| 4   | **M54**  | T30.185–189 | reserves 170–184, all landed                                                                  |
| 5   | **M59**  | T30.190–194 | spends **no ids** so far; reserves whatever is still open beneath it                          |

`test/unit/endpoint-bundles.test.ts`'s contiguity check trips on a **gap beneath** a lane's ids.
Merging low-to-high means each merge **closes** the gap the next lane reserved, so every rebase
deletes reservations rather than adding them. Merging in any other order makes each later lane widen
a reservation it already wrote.

**Nothing in this round depends on another lane's code.** M62b's settings overlay is wanted by M64,
M65 and M67 — all next round — so it leads on ordering grounds alone, not because anything here needs
it. Verified: no migration in this round references a table another lane creates.

### 🔴 A duplicate key in those maps is NOT a textual conflict

Both reservation maps are `Record<number, string>` object literals, and several lanes will write the
**same** entries: every lane beneath the highest writes `169`, and each lane reserves the blocks under
its own, so `170–174` and `170–179` will be written more than once.

**Git merges duplicate keys cleanly. The runtime is happy. Only `tsc` objects, with TS1117.** So
nothing in the merge tells anybody, and a stale duplicate survives review by being invisible.

> **Whoever rebases second prunes, never appends.** The low-to-high merge order makes every one of
> these a **deletion** — which is the whole reason for that order.

### Reserve beneath, never above

A lane reserves the blocks **below** its own ids and nothing above them. Ids above a branch's highest
id break no run that branch can see, and reserving them makes the sorted union **non-contiguous rather
than whole** — the assertion then fails for the opposite reason. M52 got this right unprompted:
reserving 170–179 beneath `T30.181` and deliberately **not** 185–194.

### `T30.169` is a permanent skip, verified

M61's block was 165–169; `bundle-map.ts` shows it claimed **165, 166, 167 and 168**; the **M61 and
M62a milestones are both closed with zero open issues**. Nothing will ever claim 169, so it belongs in
`SKIPPED_BY_BLOCK_ALLOCATION` and not in the reservation map — _a reservation whose lane has landed is
a stale excuse._ It was invisible on `main` because a run that simply stops at 168 **is** contiguous;
M52's `T30.180` is the first bundle numbered above it.

### 🔴 Expect a red `endpoint-bundles.test.ts` after every merge but the first

Verified by reading the assertion rather than by trusting the description:

```js
const reserved = Object.keys(RESERVED_BY_ANOTHER_LANE).map(Number);
// A reserved id that now EXISTS means the other lane landed and the entry
// is stale. Fail loudly rather than quietly excusing a real gap later.
expect(numbers.filter((n) => reserved.includes(n))).toEqual([]);
```

**The reservation is self-cleaning by failing.** The moment a reserved id actually exists — which is
exactly the moment the lane holding it merges — this assertion goes red for every branch still
carrying the reservation. So on each rebase after a merge, the next lane **will** see
`endpoint-bundles.test.ts` fail, and **that failure is the mechanism working, not a regression.** The
fix is to delete the entry for the block that just landed, and nothing else.

Tell each lane this when it rebases. Left unsaid, a red contiguity test on a clean rebase reads as
somebody else's breakage, and the tempting repair — widening the reservation, or switching the check
off — is the failure the whole map exists to prevent.

`RESERVED_BY_ANOTHER_LANE` is **empty on `main` today** ("this is the mechanism, not the data"), and
there is a disjointness assertion between it and `SKIPPED_BY_BLOCK_ALLOCATION`: an id cannot be both
reserved for a lane in flight and permanently skipped, because those are contradictory claims.

---

## The one number that must be reconciled at merge

`src/services/notifications/events/registry.test.ts` — `notificationEvents`.

- On `main`: **109**.
- **M60** T60.6 adds the `INFECTED` ops event. Its tree says **110**.
- **M59** T59.3 adds the anomaly-alert event. Its tree says **110**.
- **Merged: 111.**

Both lanes were told to write **their own tree's number** and to say in the merge request that they
moved it. **Neither may write 111** — a guessed number is wrong in whichever merge order actually
happens, and it is worse than the honest 110 because it _looks_ reconciled.

> **At merge, re-run the count on the merged tree.** That is the only tree where the answer is real.
> The second of the two to land will fail this assertion on rebase; the fix is `111`, and only after
> checking that the first one really did land its `+1`.

---

## The merge surface, measured

Not predicted from the protocol — **counted from the five branches** at 01:55, as the number of lanes
touching each file.

| lanes | file                                                                                                                                                                                           | how to resolve                                                                                   |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| **5** | `docs/endpoints/openapi.json`, `INVENTORY.md`, `RATE-LIMITS.md`, `endpoints.graph.yaml`, `endpoints.graph.mmd`, and the generated sections of `docs/milestones/M30-endpoint-qa-performance.md` | 🔴 **GENERATED. Never hand-merge.** Take **either** side wholesale and regenerate.               |
| **5** | `scripts/endpoint-inventory/bundle-map.ts`                                                                                                                                                     | append-only, each block under its own comment; ids are assigned so there is nothing to arbitrate |
| **5** | `test/unit/endpoint-bundles.test.ts`                                                                                                                                                           | the reservation maps — **prune, never append**; a duplicate key does not conflict                |
| **5** | `prisma/schema.prisma`                                                                                                                                                                         | append; never reformat, never reorder                                                            |
| **4** | `src/services/privacy/personal-data.ts`, `authz/scoped-tables.ts`, `retention/policy.ts`                                                                                                       | insert alphabetically; the guards fail **naming** the model, so there is no count to collide on  |
| **4** | `src/i18n/messages/{en,fa}/index.ts`                                                                                                                                                           | one import and one array entry each — the domain **files** are per-milestone and cannot collide  |
| **4** | `test/endpoint/_meta/list-filter-contract.test.ts`, `bundle-map.test.ts`                                                                                                                       | declared entries keyed by route or id                                                            |
| **3** | `src/services/authz/catalog.ts`, `src/routes/index.ts`, `src/routes/admin/index.ts`                                                                                                            | append beside the neighbours                                                                     |

**The generated set is the one that will cost time if it is got wrong**, and it is the largest: six
files, every lane. After resolving in favour of either side, regenerate **in this order** and commit
the result with the merge:

```bash
export PATH="$HOME/.nvm/versions/node/v24.19.0/bin:$PATH"
npm run gen:inventory && npm run gen:bundles && npm run gen:collection && npm run gen:index
```

`gen:collection` renumbers `seq:` across ~95 `folder.bru` files whenever a swagger tag is added —
pure alphabetical churn, and four lanes add tags. Expect a large, meaningless diff there and do not
read it.

Each has a `:check` twin (`gen:inventory:check` and so on) that the gate runs; a failing check after
a merge means the artefacts were not regenerated, not that a lane broke something.

🔴 **The chain is four generators, but only THREE belong in a feature branch.** `gen:index` rewrites
`docs/ISSUES.md` **from the live tracker**, so running it in a lane drags every other lane's issue
closures into that lane's diff, conflicts with all four of them, and buys nothing — `gen:index:check`
is formatting-only and passes against the committed file. M62b caught this and reverted it rather than
committing it. **A generator whose input is the outside world does not belong in a feature branch;**
run `gen:index` on `main` after the merges, if at all.

Both M62b and M59 were caught by `gen:collection:check` for the same reason: the lane brief's
"regenerate" reflex names **inventory and bundles**, and the Bruno collection is a fourth generator
nobody remembers until a swagger tag or an endpoint is added.

**And the good news from the same measurement: no lane touches a file this session changed on `main`.**
All of tonight's coordinator commits are docs, `scripts/gitlab/issue-status.mjs`,
`scripts/worktree/new.sh` and that script's own test — verified as an empty intersection against all
five branches. Every rebase is clean of me.

---

## Before handing an MR to the owner

```bash
export PATH="$HOME/.nvm/versions/node/v24.19.0/bin:$PATH"

# 1. Declared vs parsed closing refs, both directions — before the merge, not after.
CLOSES_AUDIT_DIR=<durable-dir> node scripts/gitlab/closes-audit.mjs check <mr-iid>

# 2. Freeze the parsed set against the pushed head.
CLOSES_AUDIT_DIR=<durable-dir> node scripts/gitlab/closes-audit.mjs snapshot <mr-iid> --sha <sha>

# 3. Mergeability is computed asynchronously — a 422 right after `create` is not a conflict.
glab api "projects/689/merge_requests/<iid>" \
  | python3 -c "import sys,json;print(json.load(sys.stdin)['detailed_merge_status'])"
```

Also check, by reading rather than by trusting the report:

- Every task issue in the milestone carries a `Closes` line **on its own commit** (#699: the
  description's reach has never exceeded four; the commit vector has executed whole on three measured
  merges).
- **M54 has ten issues, not nine** — T54.9 carries `Closes #711`.
- **#553** is M52's umbrella and deliberately carries **no** `Closes`. It is closed by hand at merge.
- **#211** stays open — T60.10 is blocked on M58 T58.4, outside this round.
- The generated artefacts were regenerated **in the branch**, not promised.

---

## After the owner merges — the coordinator's obligations

Per `do-milestone.md` §9, which exists because one of these was silently skipped **42 times**.

```bash
# 1. Which closing references actually EXECUTED. Measured, never assumed.
#    `verify` reads each issue's state EVENT — not `state`, not `closed_by`.
CLOSES_AUDIT_DIR=<durable-dir> node scripts/gitlab/closes-audit.mjs verify <mr-iid>
```

2. **Hand-close whatever the tail-drop ate**, with a note saying the code is already on `main` — an
   issue closed by hand looks identical to one abandoned.
3. **Move the milestone to done.** This is the step that was skipped 42 times.
4. **Issues fixed on the branch but filed outside the milestone are not in that set** — move them one
   by one. This round that means at least **#738** (filed by the coordinator, M54's finding) and
   whatever each lane filed: **#730, #731, #734, #735** are all deliberately **not** closed by this
   round.
5. **Re-run `notificationEvents`** on the merged tree after M59 and M60 have both landed.
6. Update the `RESERVED_BY_ANOTHER_LANE` map: delete the entry for the block that just landed.
