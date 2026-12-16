# Five defects the owner had decided, one commit each

Round 9's remaining queue: the three that were waiting on a sentence from the
owner, the media-dedupe pair, and the largest of the three "big" items. #535 is
not here and cannot be — it needs the VPS and the DNS, which are the owner's.

- Branch `fix/round-9-decided-defects`, base `9f86e966`
- One commit per issue, each carrying its own `Closes` — the reliable execution vector (#699)

---

## Summary

| issue     | what it was                                                                | what it is now                                                              |
| --------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| [#703]    | `PaymentTransaction` was declared scoped through a parent it does not have | declared `global_` for what it is, with the revisit condition written down  |
| [#737]    | a schedule outliving its report was invisible and unremovable              | its creator can still see and delete it; only re-enabling is refused        |
| [#738]    | the label tree was acyclic by accident — one function nobody had to call   | a source guard: nothing but `createLabel` writes `parentId`                 |
| [#739]    | one checksum could only ever have one asset, across every upload policy    | dedupe is per-policy, so a private upload never resolves to a public object |
| 🔴 [#707] | seven org-scoped models could only be written into root                    | four take their organisation from a real source; three are a named register |

Six commits for five issues: `8efbc522` carries no `Closes` on purpose — it
completes `e3ef1264`, and is described under **Testing** below.

## What is worth a reviewer's attention

**#707's seven do not share a blocker, and that is the finding.** The issue reads
as one defect with seven instances. It is two. For four of them the organisation
is a fact about _what the row hangs off_ rather than about who sent the request —
a submission belongs to its form, a post to its entry, an order to the cart it
came from or to the operator who rang it up — so a public visitor having no
acting organisation never blocked them at all. Only three depend on the question
`pickActingOrganization` currently answers "root, by compatibility": which
organisation does a request with no `x-organization` header belong to? That is
#712's subject, and threading those three before it is settled would write the
same constant through a longer pipe.

**#707's fix has two halves and the second is the one that lasts.** Every one of
these columns carries `@default("org_root")` in the schema, so a create that
merely _omits_ the field compiles, runs, and writes root — the same defect spelled
as an absence, and invisible to any scanner looking for a constant. So
`organizationId` is now a **required** field of each repository's input type. That
is what the 24 test-fixture edits are: the type finding every call site, which is
the point rather than the cost.

**#707's guard is derived, and says what it cannot see.** The model list comes
from `scoped-tables.ts` — the same declaration the read guards use — so a new
org-scoped model that pins a constant lands in the guard without anybody adding
it. The three remaining sites sit in `KNOWN_PINNED`, kept **separate** from
`DELIBERATELY_ROOT` for the reason `organization-scope-parent-reads.test.ts`
keeps its own two apart: once an omission and a decision share a list, nobody can
tell which entries somebody thought about. A debt entry must name the issue that
clears it; an exemption must carry a reason long enough to disagree with; an
entry whose site no longer pins is a failure, so the register empties itself as
the work lands. Its blind spot — a constant it sees, an omission it does not — is
stated in the file so nobody trusts it further than that.

**#707's assertions are all made against a NON-root organisation, on purpose.**
Root is the default of the column, the default of the acting-organisation
resolver, and what the bug wrote. An assertion made in root passes on the broken
code and the fixed code alike. Every fixture in
`test/integration/organization-of-a-created-row.test.ts` therefore mints a second
organisation and asserts the row landed _there_ — the one arrangement in which
the constant and the correct answer differ. Sabotaging each of the four writes in
turn made exactly the matching test fail.

**#703 is a declaration, not a narrowing.** `PaymentTransaction` is polymorphic —
its `subjectType`/`subjectId` point at an order, a subscription or a wallet — so
there is no single parent to scope through, and the previous `scoped("Order")`
was a claim the data does not support. It is now `global_` with the honest
reason: the ledger is the instance's, and the condition to revisit is written
into the declaration itself — a second tenant taking money under its own provider
credentials. Thirteen `KNOWN_UNNARROWED` entries and the whole of
`UNDERIVABLE_PARENT_LINK` fell out as a consequence.

**#737 splits one question into three.** A schedule whose report key is no longer
registered was previously invisible on every surface and could not be removed.
The three verbs now differ deliberately: listing shows it (flagged), deleting it
is allowed for its creator, and _enabling_ it is still refused — because running
a schedule for a report that no longer exists is the one action that would fail
at execution time rather than at the click.

**#738 is a test, and the comment above the code says why the code is not
wrong.** `assertDepth` is a DEPTH check; it would accept a cycle. That is safe
today only because nothing but `createLabel` ever writes `parentId`, which is an
accident of the current code rather than a property of it. The new guard makes it
a property: a future `moveLabel` fails the suite until somebody decides what a
cycle should do.

## Testing & verification

Full ten-command gate under Node 24, un-piped.

**The first run failed, and it failed on something real.** Nine stages green;
`test` came back 812/813 files with one failure — `organization-scope-reads.test.ts`
flagging `findStoredObjectByChecksum`, the read `e3ef1264` added so a second asset
under a different policy points at bytes already in the object store. It reads
`Asset` without narrowing by organisation, and the guard is right to ask why. The
failure was already on the branch before #707; the gate had not been run since
#739.

The answer is one this repository has already given twice, which is what makes
it a declaration rather than a fudge. `findAssetForPolicy` is exempt because "a
checksum that matched only within one organisation would re-upload the same bytes
for every other one"; `countOtherAssetsWithChecksum` because narrowing it "would
report zero for the other tenant's asset and delete the renditions out from under
it". The new read is the reuse half of that same pair, and the pair is only
coherent if both halves see the same set: a narrowed reuse read beside an
unnarrowed delete check would have one organisation store a second copy of an
object the other still points at, with the two halves disagreeing about whether
the bytes are shared. `8efbc522` declares it, and names the condition to revisit
— `Asset`'s own scope, which is one of the three #707 leaves open.

Second run, clean tree: all ten green.

## Migrations & ops

The migration for #739 (`20260906200000_asset_dedupe_is_per_policy`) drops
`assets_storage_key_key`, adds `assets_storage_key_idx` and
`assets_checksum_upload_policy_id_key`. It has a `down.sql`. Nothing else.

## Security 🔒

#707 and #703 are both tenancy declarations. #739 is a privacy fix in the strict
sense: before it, a private upload of bytes that already existed under a public
policy resolved to the public object.

## Reviewer guide

Start at `test/unit/organization-create-sites.test.ts` — it states the whole shape
of #707, including what it cannot catch. Then
`src/services/authz/scoped-tables.ts` for #703's declaration.

## Refs

Closes #703, #737, #738, #739, #707.
