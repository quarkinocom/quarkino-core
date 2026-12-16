# fix/role-lookups-stable-pins — #1084 and #1085, one registry's two weak keys

## Summary

`role-lookups.test.ts` pins three things: the role reads that may skip `level`, the writes that put a
role onto somebody, and the one write whose rank guard is delegated. All three were keyed
`file:line`. A line number is a property of everything **above** a site, not of the site — so the
registry failed on any edit earlier in the file and said nothing about the one event it meant to
catch.

It cost two gate cycles in two days. The second time, a comment block added to `revokeInvitation`
renumbered a pinned write in `acceptInvitation`, a different function entirely. The key is now
`file::function::model.op#NofM`.

## Scope

Three commits, two issues, one file. #1084 is the key; #1085 is what the key's own sabotage exposed
about the clause sitting next to it. They are on one branch because they are edits to the same
registry and splitting them would mean rebasing one onto the other for no review benefit.

## The key, and why not the obvious one

The issue suggested keying by **function name**. That is the alternative this file had already
rejected in writing — the tenancy registry's incident, where three call sites in one file shared one
exemption — and it is wrong here for a concrete reason rather than a remembered one:

> `deleteRoleForAdmin` holds **two** `role.findUnique` calls. One reads the role being deleted, one
> reads the role people are moved **onto**. Collapsing them is precisely how #965 became an
> escalation: the role being deleted was checked against the actor's rank and the role people were
> moved onto was not.

So the key carries the call as well as the function. And it carries `#NofM` rather than a bare
ordinal, because `#1` alone leaves a hole: delete the first of two and the survivor becomes `#1` and
silently inherits the dead read's exemption. The group size makes that loud — the survivor is
`#1of1` and the pinned `#1of2` stops resolving.

| edit                                       | old key | new key  |
| ------------------------------------------ | ------- | -------- |
| a comment anywhere earlier in the file     | ❌ red  | ✅ green |
| a comment directly above the site          | ❌ red  | ✅ green |
| the read moves to another function         | ✅ red  | ✅ red   |
| a second read appears in the same function | ✅ red  | ✅ red   |
| a new assigning write anywhere             | ✅ red  | ✅ red   |

The intent the old comment stated — _a moved read is a read worth looking at again_ — is kept. What
is dropped is the accident.

## Two things found by putting the name in the key

- The third pin's comment read `extendRoleAssignment`. **There is no such function**; the block is
  `setRoleAssignmentExpiry`. A line number carries no name, so the comment beside it was free to
  drift and had.
- The guard test recovered the enclosing function with `source.indexOf(block.source)`, which returns
  the **first** copy of a body — so in any file with two textually identical functions it attributed
  the write to the wrong one. It reads the name off the key now, and the block offsets are derived
  exactly rather than by `indexOf`.

## Two new clauses

**Every pinned key names exactly one block in its file.** Not vacuous: 53 files in `src/` have two
blocks sharing a name — `validate`, `run`, `apply`, the object-literal callbacks handed to a factory.
None is pinned here today, and the day one is, two sites merge into one group and an exemption for
one covers the other.

**Every delegation is keyed on a write the registry actually pins.** The two lists key on the same
string and had nothing saying so. A half-done re-key would leave the delegation pointing at a key no
site produces, so `acceptInvitation` would fall through to "your own function runs the guard" — which
it does not and must not, since the actor at acceptance is the invitee. The failure would have read
as a missing guard on the invitation path rather than as a stale key.

## 🔴 #1085 — the clause next door tested presence, not count

#1084's AC4 sabotage removed one of `changeMemberRole`'s two `assertOutranks` calls and **fired
nothing**. The guard clause was `includes("assertOutranks(")` — _does this function call the guard at
all_ — and three of the five pinned functions call it **twice**, for two different roles:

| function                  | calls | what each one protects                                                   |
| ------------------------- | ----- | ------------------------------------------------------------------------ |
| `deleteRoleForAdmin`      | 2     | the role being deleted · the role holders are reassigned **onto** (#965) |
| `setUserRoles`            | 2     | every role granted · every role **removed**                              |
| `changeMemberRole`        | 2     | the role granted · the role **taken away**                               |
| `setRoleAssignmentExpiry` | 1     | the role whose assignment's expiry moves                                 |
| `assertRoleGrantable`     | 1     | the role the invitation mints, checked at mint time                      |

The pairs are not belt-and-braces, and two of the functions say so in their own comments: granting a
role above the actor is the obvious escalation, and **stripping** one is the quiet one — a level-40
operator who can remove a super-admin's role is then the most powerful account left standing.
`deleteRoleForAdmin`'s second call _is_ #965: reassigning is assigning, and `?reassignTo=` reached
that write without a guard while the role being deleted was checked.

So dropping the first call is an escalation, dropping the second is a takeover, and a presence test
tells neither from healthy code.

`RANK_GUARDS` pins a **reason per call** rather than a number — the rule the rest of this file already
follows, because `2` says nothing about which two and a guard deleted plus a guard added cancel out in
a total. It is keyed exactly as the other two lists and compared against `ASSIGNS_A_ROLE` both ways,
so a new assigning write arrives with its guards named and a declaration cannot outlive its write. The
count is measured in the function that actually **runs** the guard, so the invitation's delegation
moves the count with it instead of being exempt from counting.

A third clause refuses `[]`: the cheapest way to green a count check is to declare zero guards, which
converts a missing guard into a documented one.

**The code is correct today** — all seven calls are present. This is the instrument.

## Testing & verification

8 clauses, up from 6. Every acceptance criterion in #1084 is sabotage-verified, and the two that
must stay GREEN were run as explicit negative controls rather than argued:

| criterion                            | sabotage                                                         | result                  |
| ------------------------------------ | ---------------------------------------------------------------- | ----------------------- |
| AC1 stable under unrelated edits     | 12 comment lines at the top of the file                          | green ✅                |
| AC1 the original incident, replayed  | 20 comment lines inside `revokeInvitation`                       | green ✅                |
| AC2 comment directly above the site  | 3 comment lines above `membership.upsert`                        | green ✅                |
| AC3 a new assigning write            | a second `membership.update` carrying `roleId`                   | red — population        |
| AC4 the guard goes away              | both `assertOutranks` removed from `changeMemberRole`            | red — guard             |
| AC4 the delegate loses its guard     | `assertOutranks` removed from `assertRoleGrantable`              | red — guard             |
| AC4 the delegate is renamed          | `assertRoleGrantable` → `…Renamed`                               | red — delegation        |
| AC5 one list re-keyed, not the other | `GUARD_DELEGATED_TO` back to `file:371`                          | red — paired keys       |
| collapse                             | a second `role.findUnique` inside the exempted `getRoleForAdmin` | red — staleness + level |
| duplicate name                       | a second block named `acceptInvitation`                          | red — uniqueness        |

Gate: recorded in the Checklist below.

## Behavior / compatibility

**Zero behaviour change.** Nothing under `src/` is touched; this is one `_meta` registry's keying.
No migration, no contract change, no new message key.

## Security 🔒

The registry guards privilege escalation through role assignment (#965, #978, T33.1d), so its
reliability is the security property. This branch makes it harder to silence by accident and records
in #1085 the case where it is still too weak to notice a real one.

## Reviewer guide

Start at the `LEVEL_NOT_NEEDED` docblock — it carries the argument for the key and the reason the
issue's own suggestion was declined. Then `sites()`, which is where `#NofM` is derived.

## Refs

Closes #1084
Closes #1085

Follows !280. Both refs are on their own line — #699's reach is on execution, not parsing, and two is
inside it either way.

## Checklist

- [x] All ACs met / DoD passed — every one of #1084's five and #1085's five is sabotage-verified
- [x] Green gate on the combined branch — **10 of 10**, 1 063 files, **14 021 passed**, 112 skipped,
      0 failed. `spec:diff` → _No contract changes. No breaking changes._ Run twice: once on #1084's
      commits alone (14 019) and again after `RANK_GUARDS` landed, because the first run predates the
      code it would have had to check.
- [x] Docs + memory updated
- [x] No AI trace
