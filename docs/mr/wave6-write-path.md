## Summary

The system accepted what it could not honour. Twenty-nine issues describe the same failure mode from
different rooms: a write is validated, echoed back with a `200`, and then ignored — an uncapped
coupon, a shipping zone that can never match, a field order nobody authored, a delivery question
never asked, a signed-in customer stored as anonymous. **The failure mode of this family is not an
error; it is a success response.**

This branch closes all twenty-nine, in 27 tasks, by making the write path answer at the moment of the
write: refuse what cannot be honoured, name what was refused, and — where a refusal would be wrong —
persist the thing the operator actually asked for. Twelve decisions the breakdown left open were
delegated to me and are recorded in `docs/milestones/wave6-write-path.md` §12, each with the option
that lost.

Twenty-eight of the twenty-nine already had scenarios in `test/`, most of them skipped with the issue
linked — so a large part of the work was **un-skipping what a previous lane had written**. 🔴 Six of
those scenarios turned out to pin the defect rather than the contract: a scenario that records a bug
owes its rewrite on the day the bug is fixed, and mistaking one for the other yields a green suite
asserting the old behaviour. Every such case is named in §12.

## Scope

**W6.1 – W6.27**, 30 commits on `wave6/write-path` from `c6f89ba9` (the wave-5 merge).
Breakdown, acceptance criteria and the decision log: `docs/milestones/wave6-write-path.md`.

Closes #975 #843 #881 #903 #936 #825 #827 #844 #902 #869 #885 #832 #868 #860 #871 #819 #830 #828
#851 #852 #879 #905 #911 #821 #910 #898 #1022 #1030 #938 #1039.

## Key changes

### One guard for a family, rather than one fix per issue (phase 1–2, 5 tasks)

| area                           | before                                                                                     | after                                                                                                                                               |
| ------------------------------ | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| six reorder endpoints          | each rolled its own membership loop; three accepted a subset, an unknown id or a duplicate | one `src/utils/ordering.ts` permutation guard, at the repository, with `test/endpoint/_meta/reorder-sites.test.ts` proving every surface reaches it |
| create-time position           | `count()` — correct until something is deleted                                             | `nextSortOrder` (`max+1`) inside the transaction, under a `pg_advisory_xact_lock` on the sibling scope                                              |
| `sortOrder` as a request input | accepted on terms and menu items, then overwritten or collided                             | withdrawn: position is assigned, and moved by the reorder endpoint                                                                                  |

🔴 **The exemplar the issues named was the weaker one.** Two of the six guards had two conditions and
four had three; against `{a,b,c}` the request `[a,a,b,c]` — the duplicate shape two issues actually
measured — passes the two-condition version. Copying the named exemplar would have reproduced the
defect on four new surfaces.

🔴 **`count()` and `max+1` agree until something is deleted**, so the only discriminating scenario is
create-3 / delete-first / create-4, and AC4 was measured rather than argued: six parallel creates
against one form produced `[0,0,0,0,4,5]`, which is why the advisory lock is there.

### A declaration may not move out from under its values (phase 3, 4 tasks)

A content-field rename or type change applied instantly over stored entry data; a detach orphaned
every value it left behind; a SELECT key's option set could be shrunk under the values using it; and
per-entry spec disable lists were stored and never read. These now refuse **with the count of
affected rows**, and `force` migrates `entries.data` and `entry_versions.data` in one transaction.

### Commerce configuration that is obeyed, not echoed (phase 5, 7 tasks)

Coupon rule configs are validated against the rulebook at write time (the property is that every
config **key a reader reads** is recognised — "every type declares a validate" goes green over the
opening example); a `PATCH` no longer silently drops fields; a shipping rate must be in a currency
the shop can quote; a zone with nothing to match on is refused; a zone that names countries applies
only inside them — the tax resolver had scoped zones this way since M56 and the shipping matcher had
not, and **that disagreement, not either behaviour, was the defect**; a carrier credential can be
withdrawn (`null` removes, with an audit row); and a method whose form was deleted says so.

### Asset, evidence, identity (phase 6, 6 tasks)

- A FILE field's own upload policy now governs its upload.
- 🔴 **A form submission or a comment could reference any private asset in the instance.** The repair
  is one shared rule — `src/services/media/asset-intent.ts` — where an asset carries the
  `uploadIntent` it was uploaded for, is spent when used, and must have been uploaded by the caller.
  The census behind it found **two more doors than the issues named**, filed as #1091 and #1092;
  `test/endpoint/_meta/asset-reference-guard.test.ts` is fail-closed over every asset read by id, so
  a new one cannot be added unclassified.
- A return's evidence is uploaded through a door that did not exist (the issue's premise — "the ids
  already come from the media pipeline" — was false), resolved, owned, and stored as attachments.
- An operator can withdraw a return, explicitly.
- `GET /menus?slugs=` is capped at ten distinct slugs, refused before the first lookup.
- A signed-in customer joining a waitlist or registering a warranty is recorded as themselves.

## Testing & verification

`TEST_WORKERS=4 npm run gate` — **the gate passed, 10 of 10 commands. 14 468 tests passing,
55 skipped, across 1 094 test files.**

🔴 The FIRST full gate failed: eight tests in seven files, **none of them belonging to the task
that caused it** — three integration fixtures that were the old contract written down, a
ratchet whose total had fallen, and four registries catching call sites no issue mentioned.
They are written up in §13 of the breakdown, because a wave that edits services and runs
endpoint suites cannot see them and the gate is the only thing that will.

- typecheck (four tsconfigs: build, seed, scripts, test) · lint (`--max-warnings=0`) · format ·
  unit · integration · endpoint · build · spec generation · spec diff.
- `spec:diff` against the merge base: three `request-property-removed` rows (the withdrawn
  `sortOrder`), the shipping and claims `response-property-added` rows, four newly documented `422`s
  and `GET /menus/`'s new `400`. **Every one has a `docs/api-versioning.md` entry, written before the
  code.**
- **Nine new `_meta` registries**, all fail-closed and keyed `<file>::<function>` with a prose reason
  per row: reorder sites, sort-order assignment, entry scalar writes, `PATCH`-null clears, coupon
  rule configs, coupon rule readers, spec disable lists, zone match dimensions, asset references.
- Every task carried four to six **sabotages** with verified restores. Three of them reddened nothing
  and each time that was the finding, not a formality — most sharply on W6.27, where a sabotage that
  failed to discriminate exposed a second defect inside the repair itself.

## Behavior / compatibility

Behavioural changes are enumerated per surface in `docs/api-versioning.md`. In short: writes that
were accepted and ignored are now refused (`400`/`409`/`422` as documented per endpoint); `sortOrder`
is no longer accepted on term and menu-item writes; a private asset can no longer be referenced by
someone who did not upload it for that purpose; and two inventory endpoints now store the caller's
id where they always stored `null`. **No client exists** — as of 2026-09-18 nothing consumes this
API — so every row is recorded for the record rather than for a migration.

## Migrations & ops

Two migrations, both additive:

- `20260918100000_asset_upload_intent` — `assets.upload_intent` (default `''`), `upload_intent_used_at`,
  and the dedupe unique key extended to include the intent.
- `20260918110000_claim_evidence_policy` — the claim-evidence upload policy.

No one-off scripts, no env-var changes. Existing rows take the default intent and are unaffected.

## Security 🔒

The wave's centre of gravity. The asset-intent rule closes a **cross-tenant private-asset read**: a
guest could attach any private asset in the instance to a comment and have it served back. The two
further doors the census found are filed rather than silently left (#1091, #1092) and are pinned as
`unguarded` **with their reason** in the registry, so neither can be forgotten. A carrier credential
withdrawal writes an audit row, because removing a credential is a security act. And a deactivated
account's still-valid token stays a guest on the two inventory endpoints — the distinction between
`request.authUserId` (what the guard decided) and `request.user` (the raw JWT) is what makes that
true, and it has a scenario on both endpoints.

## Reviewer guide

Start here:

1. `src/utils/ordering.ts` + `test/endpoint/_meta/reorder-sites.test.ts` — the shape the wave uses
   everywhere: one guard, one derived registry proving the family reaches it.
2. `src/services/media/asset-intent.ts` + `test/endpoint/_meta/asset-reference-guard.test.ts` — the
   security change, and the census that found more than the issues did.
3. `docs/milestones/wave6-write-path.md` §12 — the twelve delegated decisions with the option that
   lost, and the findings no issue reported.

## Refs

Closes the twenty-nine issues listed under **Scope**. Breakdown:
`docs/milestones/wave6-write-path.md`. Follow-ups filed and deliberately **not** in this wave: #1087,
#1088, #1089, #1090, #1091, #1092. Two adjacent issues left open with a comment saying what this wave
did to them: #914 (the shipping method writes' undeclared statuses) and #833 (the config-rejection
envelope).

## Checklist

- [x] All ACs met / DoD passed
- [x] Green gate: typecheck · lint · format · full test suite · build
- [x] Docs + OpenAPI + versioning entries + memory updated
- [x] No AI trace
