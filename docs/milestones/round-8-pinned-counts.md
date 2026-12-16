# Round 8 — the pinned-count register

**The coordinator owns this file. A lane reports; it does not reconcile.**

A pinned count is a test asserting an exact number — how many notification events are registered,
how many settings a group has, how many types a surface accepts. Two lanes each adding one both
change the same number, **both are right locally, and the merge is silently wrong.** The number then
stops meaning anything, which is worse than never having pinned it.

The rule from the `parallel-milestones` skill: when you change a pinned count, report the old and
new value here — through the coordinator — and do **not** "fix" a count that fails after a rebase
without checking whether another lane raised it first. Adding your `+1` to somebody else's is the
whole failure mode.

---

## Live for this round

### `notificationEvents` — `src/services/notifications/events/registry.test.ts:181`

**On `main`: 109.** Its own comment already records that this pin was broken once and caught two
commits later by the first full-suite run, "which is its own lesson: a pin only guards the trees
that run it."

| lane    | task         | adds                     | reported                       |
| ------- | ------------ | ------------------------ | ------------------------------ |
| **M60** | T60.6 (#208) | the `INFECTED` ops event | 2026-09-05, by the lane        |
| **M59** | T59.3 (#403) | the anomaly-alert event  | its sub-task list requires one |

**Each lane will see 110 locally and each will be right.** The merged value is **111**.

**What each lane does:** write the number your own tree produces, and say in your merge request that
you moved it and by how much. **Do not** reconcile against the other lane's number — you cannot see
its tree, and a guessed 111 is wrong in whichever order the merges actually land. The coordinator
reconciles at merge time by re-running the count on the merged tree, which is the only tree where
the answer is real.

### the metered tier — `test/endpoint/_meta/rate-limit-policy.test.ts`

**On `main`: 20.**

| lane     | task         | adds                                                                                                                 | reported                                                          |
| -------- | ------------ | -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| **M62b** | T62.8 (#1)   | `POST /me/downloads/{id}/link` — **mints** an unforgeable token that opens a purchased file and outlives the request | 2026-09-05, by the lane                                           |
| **M60**  | T60.3 (#202) | grant issuance — its breakdown says `metered` in four places, and the quota is not optional                          | verified in `M60-media-depth-direct-uploads.md:82, 326, 357, 368` |

**Each lane will see 21 locally and each will be right. The merged value is 22.**

Same rule as `notificationEvents`: **write the number your own tree produces, say in the merge request
that you moved it, and do not reconcile.** The coordinator re-runs the count on the merged tree.

M62b's reason for its entry is worth keeping, because it widens what "metered" means here: it is the
first entry that **neither spends nor sends** — it mints a capability. The tier had been about cost and
outbound volume; a token that outlives its request is a third reason to meter.

### the under-floor bundle list — `test/endpoint/_meta/bundle-map.test.ts`

🔴 **Two lanes reported different numbers for the same list, so the coordinator measured it.**

**On `main`: 24.** Counted as entries in the expectation array — lines that are exactly a quoted id —
which is 24, plus **8 further ids that appear only inside the explanatory comments**. That gap is
almost certainly what the two reports disagreed about, and it is why a count of this list must be
taken with a parser and not by eye.

```bash
python3 - <<'EOF'
import re
s = open("test/endpoint/_meta/bundle-map.test.ts").read()
i = s.index("const under = sizeWarnings"); k = s.index("\n    ]);", i)
print(len(re.findall(r'^\s+"(T30\.\d+)",\s*$', s[i:k], re.M)))
EOF
```

| lane     | value on its tree                            |                               |
| -------- | -------------------------------------------- | ----------------------------- |
| **M60**  | 24 → **25**, +1 from `T30.175`               | ✅ measured                   |
| **M62b** | 24 → **26**, +2 from `T30.170` and `T30.171` | ✅ **corrected** (`7e8ba5d8`) |

**✅ Settled 2026-09-06.** M62b re-ran the snippet against **both** trees rather than taking
either report on trust: base `c57dd920` = 24, its branch = 26. **An arithmetic slip, not a
finding** — its original 22 was an eyeball count that missed some of the eight ids living only
inside that block's comments, and both bundles _are_ counted as under the floor.

The lesson belongs to the file rather than to either lane: **a list whose entries are interleaved
with explanatory prose containing the same tokens cannot be counted by reading it.**

Every lane adding a bundle below the five-endpoint floor moves this number: M52 has `T30.180` and
`T30.181`, M54 has `T30.185`, M60 has `T30.175`.

**Nobody reconciles.** M60's phrasing is the rule for all three counts on this page: _"Don't reconcile
from my number either — run it on the merged tree."_

---

## How to find one before you move it

```bash
grep -rn "toHaveLength\|toBe([0-9]" test/unit test/endpoint | grep -i "<the registry you touched>"
```

Run it **before** you change a registry, not after a rebase fails.

---

## Reported and cleared

_(nothing yet)_
