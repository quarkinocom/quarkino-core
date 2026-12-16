# R6-C — M56, Operator Safety & Data Hygiene

**Read `docs/milestones/lane-contract.md` and `docs/milestones/R6-round.md` first.**

## What this milestone is

The safety devices around the two operations that cannot be undone — **deleting data** and
**disclosing it** — plus the reports that make waste and misuse visible.

| issue    |        |                                                                 |
| -------- | ------ | --------------------------------------------------------------- |
| **#231** | high   | Retention dry-run — what a purge _would_ delete, before it runs |
| **#212** | medium | Orphan asset report                                             |
| **#213** | medium | Policy simulation: "would this file be accepted, and why not"   |
| **#226** | medium | "Who changed this field" reverse lookup                         |
| **#379** | medium | Export quota per operator                                       |
| **#227** | low    | Label visibility per operator                                   |

Every one was verified absent from the tree before this brief was written. There is no `dryRun`
anywhere under `src/services/retention/`, no orphan report, no policy simulation, no export quota,
and no per-operator label visibility. `#226`'s data exists — `ChangeField` is populated by
`history/capture.ts` — and only the reverse read is missing, exactly as the issue claims.

## #231 first, and it is the one that would be embarrassing to explain

**There is a scheduled delete loop running over production data with no way to see what it will
take.** That is the whole finding. Everything else in this milestone is an improvement; this one is a
missing safety device on the single most irreversible thing the system does.

Build it as a **report over the retention registry**, not as a flag threaded through the purge:

- It must answer per policy and in total, and it must be **runnable by an operator on demand**, not
  only as a log line the job emits at 3am.
- It must read the **same predicate the purge reads**. Two implementations of "what is purgeable" is
  how a dry-run reassures somebody about a delete that behaves differently — which is worse than no
  dry-run at all. **One predicate, two callers**, and a test that proves the two agree on a seeded
  fixture set.
- 🔒 It is itself a disclosure surface: it names records about to be deleted. Capability-gated, and it
  reports **counts and identifiers**, not the personal data inside the rows.

## #379's shape is decided: a soft ceiling

**Past the threshold it alerts the admin inbox and records in the audit log. It does not block.**

The reasoning, so it is not re-argued: it is the same posture as the metered-provider policy, which
**deliberately has no hard spend ceiling** — the owner's explicit call, with the risk stated. **The
control is visibility, not refusal.** A hard cap's failure mode is locking an honest operator out
mid-migration with nobody able to unlock them; a soft one's failure mode is that somebody has to
read the alert, which is a problem you can solve with an alert that is worth reading.

So the alert must **name the operator, the entities, the row count and the period**, and be legible
without opening a dashboard. An alert that says "quota exceeded" and nothing else will be muted
within a week.

**#349 (provider cost reporting) is the same idea one subsystem over** and is already in M51's scope
for the same reason. Mention the symmetry in the MR; two visibility controls built to different
shapes is how one of them stops being read.

## Things that will bite

**#212's orphan report has a false-positive problem, not a query problem.** An asset with no
attachment is _either_ dead weight _or_ a bug — and M42's transfer engine now writes objects that are
not `Asset` rows at all (D42.5), so "orphan" has two meanings in this tree. Say which one you are
reporting, and do not offer a delete action in the same milestone as the first report; look at the
numbers before building a button that acts on them.

**#213's simulation must reuse the acceptance path, not restate it.** A simulator that says yes where
the real upload says no is worse than none — the operator now has a written promise the system
breaks. Same rule as #231's predicate: one implementation, two callers.

**#226 is a forensics tool and therefore a disclosure surface.** "Find every record where this field
was set to this value" is exactly the query an insider would want. 🔒 It needs its own capability,
results narrowed by the caller's existing scope, and **it must never become an oracle** — a search
that returns nothing must be indistinguishable from one the caller may not see.

**#227's `labels_admins` equivalent is only useful once several teams share an instance**, which is
why it is `low`. Build it if the milestone has room; drop it and say so if it does not.

## Registries and the shared-file warning

**You and M55 both touch `src/services/retention/policy.ts`.** M55 adds a retention class for its
price aggregate; your dry-run reads the whole registry. Appending is fine and conflicts loudly.
**But if the dry-run needs the registry's _shape_ to change — a new field on a policy, a different
signature — stop and tell the coordinator before you do it.** M55 is writing into that file at the
same time, and a shape change under it is the collision the lane contract's §1 is about.

Any new model takes the standing checklist, and note the seventh registry: classifying a model
`export: "full"` in `personal-data.ts` obliges `test/integration/export-bundle.test.ts` — and **the
map entry is half the work**, because the fail-closed test checks the declaration while the bundle
itself is hand-written.

**Rate-limit tiers are in force.** Your report endpoints derive automatically. **An export that reads
a whole table is a `metered` candidate** — if #379's work adds one, it goes in `METERED_ENDPOINTS`
with a one-line reason, and that file carries a **pinned count** to report with both values.

## Start

`/do-milestone M56` — breakdown into `docs/milestones/M56-operator-safety.md`, task ids `T56.n`.
Present it and wait for approval.
