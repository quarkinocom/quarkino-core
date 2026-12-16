## Summary

Closes M60's last buildable task, hands #12 back most of the way, and leaves behind the guard #745
should have had. Five commits, one deliverable each.

M60 owed one task that could be built and one that could not. **T60.9 (#209)** is built: a policy may
now name which storage target its objects live in, so private documents and public images can sit in
different buckets with different retention — where before there was one bucket for everything and a
policy's `isPrivate` was enforced only by this application refusing to proxy. **T60.10 (#211)** stays
blocked, verified against the tree rather than assumed.

**#12** is not closed and could not be: it needs a `prisma migrate reset` against the owner's DEV
database. What a test could take over, a test has taken over.

## Scope

| Commit     | Ref              | What                                       |
| ---------- | ---------------- | ------------------------------------------ |
| `c367a343` | Closes #209      | M60 T60.9 — per-policy storage target      |
| `9c634a81` | #12 (partial)    | the four triggers a schema diff cannot see |
| `f1cd9303` | —                | M60 and M53 status lines, which were stale |
| `ffbddbbc` | #209             | two fixtures the new policy field owed     |
| `bf97362e` | #745, files #756 | the history-capture guard, column-accurate |
| `5c3baec7` | #209             | a storage fake must answer both accessors  |

Only `c367a343` carries a closing reference. Per #699 the description's reach is short, so an issue
closes from its own commit or not at all.

## Key changes

### A policy names where its objects live (#209)

A **target** is a second bucket configured from the environment, discovered by its `BUCKET` key so
adding one is a block of variables and nothing else. Environment rather than a `Setting`, for the
reason `MEDIA_STORAGE_MODE` already gives: a bucket is a fact about the deployment, and an operator
typing a bucket name into a form would be claiming infrastructure into existence. What an operator
_can_ answer, and now does, is which target a policy points at — a choice among places that already
exist, validated against the registry at write time (AC 2).

`PUBLIC` has no default, and that is the point. Whether a bucket answers a stranger with the bytes is
the one thing this process cannot discover, and a private policy pointed at one that does is a leak
that looks like a setting (AC 4). The pair is checked against the **result**, not the request: a
patch arrives as either half — pointing an already-private policy at a public target, or marking an
already-targeted policy private — and a request-only validator sees only the first.

Named targets are S3 only. The in-process driver exists because a white-label instance may have no
object storage at all (T60.7); "put these somewhere else" is a question an instance with a bucket
asks. An in-process instance names no target, resolves to the default, and nothing about it changes.

**The asset records its own target, and that is the load-bearing part.** `Asset.storageTarget` is
written at accept time rather than read back off the policy later, because a policy can be repointed
after an asset was accepted under it — and a delete path that trusted the policy would then look in a
bucket the object was never in: find nothing, report success, and leave the bytes behind for ever. A
deletion that succeeds having deleted nothing is worse than one that fails.

Two other places needed the same reasoning:

- `findStoredObjectByChecksum`, the cross-policy object reuse #739 added, now narrows by target. A
  key is content-addressed: it says what the bytes are and nothing about which bucket holds them, so
  an unnarrowed read would hand a policy writing to `docs` a key whose object is in the default
  bucket.
- `storageForTarget` **throws** on a name nothing is configured under rather than falling back.
  Reaching there means a target was removed while rows still point at it, and answering with the
  default would move a private document into a public bucket, quietly.

### AC 5, which T60.9's own DoD singles out

Ten call sites read or delete an asset's bytes, and every one predates targets — they wrote
`getMediaStorage()` when that was not a choice. All ten now resolve from the row.
`test/unit/storage-reader-targets.test.ts` derives the corpus from `src/` and asserts **both**
directions: nothing reaches for the default without a recorded reason, and the asset paths actually
resolve from the row — so a "fix" that satisfies the first by deleting the call fails the second.
Eleven files are exempt, each saying why; all handle objects this system generated under keys of its
own, which no policy ever accepted.

### The triggers a schema diff cannot see (#12, partial)

#12 asks for four raw-SQL triggers to be confirmed after a reset, and says exactly why: a reset that
loses one is a defect a schema diff will not show. True — and true of every migration run, not only
of the one somebody performs by hand. The harness already builds an empty database and migrates it
from nothing on every run, so `test/integration/schema-triggers.test.ts` makes the confirmation
continuous. It asserts existence, the **enabled flag** (`tgenabled = 'D'` is a trigger that is
present, listed and inert) and behaviour, because a later migration can replace a trigger's function
with one that does nothing and leave the catalogue entry intact.

### A writer of a tracked column records what it changed (#745 → #756)

The guard #745 needed and did not have. A file-level probe was written then and deliberately not
shipped: it reported fifteen files and could not be turned into a defect list, because a file writing
`Order.internalNote` owes no capture and a scanner blind to columns cannot tell it from one writing
`Order.totalCents`.

This reads the `data` object, takes its top-level keys and intersects them with the registry's
tracked fields. Two scanner bugs were found by testing it, and both mattered: scoping by a function
header regex picked inner arrows and **accused two files that capture four lines below the write** —
a register built on that would have been a list of false accusations, worse than the coarse probe
because each entry looks specific. And reading only `name: value` missed the shorthand
`data: { graceEndsAt }`, which is what `enterGrace` writes, in the file beside the one #745 was found
in.

Fifteen sites found and triaged, not dumped. Two are legitimate and sit in `CAPTURES_ELSEWHERE` with
their reasons. The rest are **#756**: an account's role, status and pending email; the nine money
columns an operator edits at the order desk; a soft-deleted entry; a role grant's expiry. Two of them
may be a _registry_ question instead — `stateKey` and `paymentStatus` are declared tracked while
`order_events` and the payment ledger already answer for them — and #756 says so, because the current
state is the worst of both.

## Testing & verification

Green gate, ten commands, Node 24: **823 test files, 8338 passed, 8 skipped, exit 0.** Five new test
files; `storage-target-per-policy` covers T60.9's five ACs.

Every guard here was sabotage-verified — the code was broken and the _right_ test watched to fail:

- Putting the album download back on the default bucket fails both directions of the AC 5 guard,
  naming the file.
- Disabling `entries_search_vector_trg` fails the trigger guard's catalogue check _and_, separately,
  its behaviour check.
- Removing the capture #745 added fails the history guard naming `renewal.service.ts` and all three
  columns; a debt entry for a site that already captures fails its ratchet.

One guard caught its own author: `media.service.ts` contained the literal string `getMediaStorage()`
inside a comment explaining why it no longer calls it, and the corpus scan does not read prose.
Reworded rather than exempted.

The first gate run on this branch was red twice, and both are worth a reviewer's minute. It failed
`typecheck` on two fixtures, because `npm run typecheck` runs FOUR tsconfigs and the one I had been
checking covers no test files. Then it failed three suites that faked storage by mocking
`getMediaStorage` alone — see `5c3baec7`. The split there is evidence rather than luck: twenty-six
suites mock that accessor and exactly three broke, and the other twenty-three are the same files the
AC 5 guard exempts by name. The tests agreed with the exemption list without being told to.

A third run was killed by the OOM killer at `exit 137` with no test result at all — an environment
failure, not a finding. Re-run at four workers.

## Behavior / compatibility

Null means the default everywhere — column, resolver and migration — so every existing policy and
every existing asset keeps exactly the behaviour it had and nothing moves (AC 3). A backfilled
`'default'` would have been a claim about where old objects are; null is the fact.

Additive to the API: `storageTarget` appears on the four `/admin/upload-policies` responses.
`spec:diff` reports four `response-property-added` and no breaking change.

## Migrations & ops

`20260907160000_per_policy_storage_target` — two nullable columns and one index, with a `down.sql`.
The rollback carries its own warning: an asset with a non-null target has its bytes in a bucket the
rollback forgets, so move them first.

No new environment variable is required. An instance that configures no target behaves exactly as it
does today.

## Security 🔒

AC 4 is the security core of #209: a private policy cannot be pointed at a bucket declared publicly
readable, and the refusal names it. The AC 5 guard exists because a read from the wrong bucket 404s a
good file while a **delete** against the wrong bucket succeeds having deleted nothing — the quiet
direction.

#756 is security-relevant and is filed rather than fixed here: who was made an administrator, and
when, currently leaves no change record.

## Reviewer guide

Start with `src/lib/storage/targets.ts` — it carries the reasoning for the whole task, including why
a target is environment and not a setting. Then `storageForTarget` in `s3-storage.ts`, which is the
single resolution point every call site now goes through. Then
`test/unit/history-capture-sites.test.ts`, whose header states what its scanner cannot see.

## Refs

Closes #209. Partial on #12 (the DEV reset remains owner-gated). Files #756. #211 stays blocked on
#193.

## Checklist

- [x] All ACs met / DoD passed
- [x] Green gate: typecheck · lint · format · full test suite · build
- [x] Docs + OpenAPI updated
- [x] No AI trace
