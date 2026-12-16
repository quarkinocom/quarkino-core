# M58 — Field Registry Depth, plus the history-capture round (#756)

## Summary

Two things, in one branch because the second grew out of the first's groundwork.

**#756** closed five gaps where a write changed a column the change-history registry tracks and
recorded nothing: an account's role, status and address; a soft-deleted entry; a role grant's
expiry; an operator's line edits on the order desk; and the `stateKey`/`paymentStatus` question the
registry itself posed. `KNOWN_UNCAPTURED` in `test/unit/history-capture-sites.test.ts` is now empty.

**M58** is the second half of M35. M35 unified the field TYPES — one registry, one engine, five
surfaces. It did not unify the DEFINITIONS, and the sale-rules panel registry has privately carried
four capabilities the unified registry never received. All eight tasks shipped, one commit each:

| task  | issue | what it delivers                                                  |
| ----- | ----- | ----------------------------------------------------------------- |
| T58.1 | #194  | a field type can be retired without breaking what already uses it |
| T58.2 | #188  | conditional visibility, promoted out of the sale-rules registry   |
| T58.3 | #192  | who may READ a field, and who may WRITE it                        |
| T58.4 | #193  | named, reusable field SETS — define "address" once                |
| T58.5 | #191  | a field whose value is DERIVED, from a closed calculator          |
| T58.6 | #174  | profile completeness computed from the registry                   |
| T58.7 | #175  | a field group a panel can actually draw as a tab                  |
| T58.8 | —     | retire the duplicate; exit criterion 4                            |

## The rules this branch decided, and why

**A hidden field has no value** (T58.2). Its `required` does not apply, a submitted value is refused,
and a stored one does not survive the write. That is one rule, and AC 3's refusal and AC 4's clearing
fall out of it rather than being two separate decisions — a deviation from the breakdown's
recommendation of retention, recorded in the code and in the commit.

**The read permission is the floor for the write permission** (T58.3). An actor who cannot see a
field cannot coherently be asked to preserve it, so it is unwritable whatever its own write
permission says — and the write path carries the stored value forward, which is the classic
field-permission data-loss bug.

**A computed field inherits its inputs' restriction, transitively** (T58.5 AC 5). The most subtle
leak in the milestone, and it is the composition of two features that are each correct alone: an
actor who may not read `salary` reads `salary_band` and now knows the salary to within a band.

**A field set is APPLIED, not resolved** (T58.4). A content field definition is read by thirty-eight
call sites, most of them synchronous; a shape only some of them could expand would be a second
definition of the same field.

**No expression language** (T58.5, D58.1). `eval` and `new Function` were disqualified outright;
JSONLogic and CEL are both good and were disqualified for shipping an expression language to an
author who asked for a full name and a total. Three operations, bounded depth, no dependency added.
**No requirement has yet been recorded that the closed set could not express** — that list is what
would promote the decision.

## Every guard, verified against broken code

Exit criterion 1. Each break was made, the named test watched to fail, and the file restored from a
scratchpad copy (never `git checkout --`, which would have taken the uncommitted work with it).

| guard               | the break                                       | what failed                                                  |
| ------------------- | ----------------------------------------------- | ------------------------------------------------------------ |
| T58.1 AC 5          | gave `values.ts` its own deprecation check      | the structural test, naming that file                        |
| T58.2 AC 2          | moved visibility after the `required` check     | unit + endpoint: "This field is required." on a hidden field |
| T58.2 AC 6 🔒       | made the entry read strip the conditional field | the 🔒 case: hiding is presentation, not access control      |
| T58.3 read gate 🔒  | neutered `redactUnreadable`                     | AC 1 and AC 3, unit and endpoint                             |
| T58.3 write gate 🔒 | neutered the engine's `unwritable` check        | AC 2, both levels                                            |
| T58.3 AC 3 🔴       | removed `preserveWithheld`                      | the restricted operator's save erased the withheld field     |
| T58.4 AC 4 🔴       | removed the retype refusal                      | a member's type changed under stored values                  |
| T58.4 AC 3 🔴       | removed the removal refusal                     | a member with stored answers was dropped without a word      |
| T58.5 AC 1 🔒       | removed depth, size and cycle refusals          | both AC 1 cases                                              |
| T58.5 AC 2 🔒       | trusted a submitted computed value              | the wrong name was stored                                    |
| T58.5 AC 5 🔒       | dropped the computed closure                    | the band readable to an actor who cannot read the salary     |
| T58.8 AC 1          | restored the old `dependencySatisfied` body     | the structural check and the changed-answer record           |

## Defects found on the way

**Three are M35's `group` widening being declared and not reachable**, all found by T58.4 trying to
use it:

- `SPEC_KEY_TYPES` in the request schema never gained `GROUP`, so the one type M35 T35.2b added
  could not be written through the API at all;
- `readSpecKeyConfig`'s whitelist dropped `subFields`, so a spec GROUP resolved to a row with no
  members and validated as an empty item;
- `itemFieldSpecs` handed a member's stored type to the engine without `toRegistryKey`, so every
  spec member resolved to "there is no field type called TEXT". Content converted its own first and
  spec did not.

**And two of my own, both caught by a test rather than by review:**

- applying a field set had to happen BEFORE the config validator, not after — a GROUP with no
  sub-fields is refused, and a definition whose members come from a set has none until the set is
  applied. Naming a set was impossible until the order was right;
- the entry WRITE paths returned their result through `getEntryForAdmin` with no viewer, so they
  resolved the PUBLIC reader's access and withheld a restricted field from the very operator who had
  just written it. Fail-closed, so never a leak, and wrong in a way that would have read as a bug in
  the permission rather than in the plumbing;
- `concat`'s emptiness test dropped a literal `" "`, producing `"AdaLovelace"`. That is the first
  thing anybody writes with the operation. A LITERAL is never a missing answer, however blank it
  looks.

## Migrations

Four, all additive and all nullable, so every existing row keeps its current meaning:

| migration                                     | what it adds                                                    |
| --------------------------------------------- | --------------------------------------------------------------- |
| `20260907180000_conditional_field_visibility` | `visible_when` on `content_type_fields` and `form_fields`       |
| `20260907190000_field_level_permission`       | `read_permission` / `write_permission` on `content_type_fields` |
| `20260907200000_named_field_sets`             | the `field_sets` table + `field_set_key` on two owners          |
| `20260907210000_computed_fields`              | `computed` on `content_type_fields`                             |

`FieldSet` walked the new-model checklist: `personal-data.ts` (holds nothing — it declares what an
address IS; no address is stored in it), `scoped-tables.ts` (global), `retention/policy.ts`. Not
org-scoped, so no leakage-matrix factory; not personal, so no export-bundle section.

## The contract break this took

`spec:diff` reports nine spec-form endpoints breaking under `response-property-enum-value-added`:
one enum, one value, `GROUP`. It is the first defect above seen from the outside — the value M35
declared and left unreachable is now reachable, and reachability is the only thing a contract diff
can see. This is worth keeping: **an unreachable declaration is invisible to every gate in this
repo**, so the milestone that widens an enum and forgets its request schema pays nothing, and the
milestone three later pays a labelled break for a change it did not make.

It cannot be made additive, for the reason `docs/api-versioning.md` gives at length: a key's `type`
is the answer to "what is this key", and a second field beside it in a wider vocabulary would tell
an old client `TEXT` about a key that holds sub-fields — silently, and in the direction that looks
like working software. The merge request carries `breaking-change`, and the reasoning, the exact
enum, and what stops the value vanishing while the label stays are recorded in that file rather
than in the label.

## Cross-milestone

⚠️ **M60 T60.10 (#211) is unblocked.** It was written against "M35's field sets", which M35 never
shipped; they are T58.4 here.

## What is deliberately NOT here

- **Member-level permission on a field set.** A member lives inside an array nested in one key, so
  withholding it would need a second read gate that walks into items — which T58.3 AC 6 forbids, and
  a permission the write path honoured while the read path did not would read as protection.
- **Conditional visibility and field permission on every surface.** Profile fields already answer
  presence from `involvedRoleIds`, spec sheets from `EntrySpec`'s hide lists, and a setting is
  validated one key at a time and has no siblings. A second presence mechanism in a surface that has
  one is what T58.8 exists to remove.
- **Three of the sale-rules registry's four capabilities**, each with the reason beside the code:
  panel permission decides whether a SECTION exists beside a feature flag; a panel can vanish with
  its module and a tab cannot; an option source is a list whose contents are a query and the
  registry is pure. That last one is IDEA-58.2 and is the only one of the four still open.
