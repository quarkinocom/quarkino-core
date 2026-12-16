# M60 T60.10 + M63 — Membership & Composition Depth

## Summary

Two milestones close in one branch. **M60's last task** (#211) had been blocked since it was cut,
against a premise that turned out to be wrong twice over; **M63's five** are the same question asked
in five places — _who may see this, and from when?_ — plus the one place that question reaches money
somebody physically pays.

Six issues, six commits, one closing reference each (#699).

## Scope

| task   | issue | commit     | what it delivers                                               |
| ------ | ----- | ---------- | -------------------------------------------------------------- |
| T60.10 | #211  | `72d44d1e` | an attachment's metadata is a field set, checked by ONE engine |
| T63.1  | #521  | `903bcfce` | the member-price chain, asserted end to end                    |
| T63.2  | #522  | `dbfe6d16` | one visibility rule, askable by anything                       |
| T63.3  | #475  | `0dd7eb61` | blocks that can be gated and scheduled                         |
| T63.4  | #518  | `1b6e2642` | trials, as a rule rather than a model                          |
| T63.5  | #526  | `a9a99281` | member benefits that reach an order                            |

Breakdowns: [`docs/milestones/M60-media-depth-direct-uploads.md`](docs/milestones/M60-media-depth-direct-uploads.md),
[`docs/milestones/M63-membership-composition-depth.md`](docs/milestones/M63-membership-composition-depth.md).
Both status lines now record what was found as well as what was built.

## What was FOUND, not built

**A defect exactly where T63.3 AC 8 said to look.** The layout assembler drops a hidden container
and its nested rows go with it, so the `layout` tree looked right — but the flat `blocks` list is a
**second surface** and the child block was still in it, content and all. A block absent from the
page and present in the payload beside it is the gate not holding. Hiding is now a closure over the
parentage, one extra join, capped at one step because nesting is.

**The gap T63.1 expected is not there.** AC 3's risk note says nothing in the schema forces a
customer-group row to end with the subscription, and a member price that outlives the membership is
a money defect that looks like a working feature. It does end, on both exits, in the same call that
busts entitlements. What was missing was not the behaviour but the assertion, and a capability that
works because four mechanisms happen to line up is one refactor away from not working with nothing
failing.

**Two stale premises in #211**, both of which changed the design. Its Goal says "today an attachment
has no metadata at all" — `Attachment.metadata` has existed since M36 T36.2b and the content mirror
fills it, so AC 2's "nothing changes" is the operative half. And AC 4 presumes a per-field
personal-data classification that does not exist.

## Key changes

**One engine, asserted structurally** (T60.10). `metadata.ts` resolves a shape and hands every value
to `validateFieldValue` — the function content, forms, spec sheets, settings and profile fields all
go through. It contains no validation of its own and a test refuses any, because "one mechanism" is
the entire justification for the task and a second validator would leave it unmet while every
behavioural test passed.

**The shared rule grew a refusal rather than being bent to fit** (T63.2, T63.3). A block's schedule
is NOT an early-access window: early access is a timing privilege over content that becomes public
anyway; a schedule is closed to everybody outside it. The first attempt reused `earlyAccessUntil`
and would have made a scheduled block visible early to any member holding that key.

**Free shipping sets the fee to zero and never subtracts** (T63.5). The risk the task names is free
shipping arriving from two directions and producing a negative line in production and in no test.
It cannot, because the benefit does not know or care what the fee was.

**Free shipping is re-read; priority handling is written down.** The two member benefits are mirror
images and the difference is the design: a quote has not been committed to anything, so the
entitlement is resolved on every pass from the reader's ID and never carried in; an order was
PLACED under the benefit, so it is recorded on the row and a lapse next week does not un-place it.

## Testing & verification

Green gate, all ten commands, each unpiped with its own exit code read (Node 24, `TEST_WORKERS=4`):
**842 test files, 8505 passed, 8 skipped, 0 failed.** `spec:diff` is green on its own — this branch
takes no contract break and needs no `breaking-change` label.

New suites: `attachment-metadata` (unit + integration), `member-pricing-chain`, `visibility-rule`,
`block-visibility`, `membership-trials`, `member-fulfilment-benefits`.

**Every new guard verified against deliberately broken code:**

| guard                                            | the break made                                           |
| ------------------------------------------------ | -------------------------------------------------------- |
| one mechanism (T60.10 AC 3)                      | a private type check added to `metadata.ts`              |
| the single validation site                       | the service reaching the engine around the module        |
| binding reachability                             | a binding naming a field set the install does not create |
| 🔒 the privacy pin (T60.10 AC 4)                 | a group claiming personal metadata                       |
| one visibility rule (T63.2 AC 3)                 | a block gate with its own copy of the decision           |
| the decision written once inside the gate        | `isVisible` growing its own grace comparison             |
| 🔒 the fail-open's REASON (T63.2 AC 5)           | softening the "do not fix this" warning                  |
| 🔒 a gate that ships the payload (T63.3 AC 5)    | returning hidden blocks with a flag                      |
| the cache cannot outlive a schedule (T63.3 AC 9) | caching for the default hour regardless                  |
| trial eligibility (T63.4 AC 2)                   | not recording the trial at all                           |
| 🔒 re-reading the benefit (T63.5 AC 4)           | carrying it from an earlier read                         |
| the surface names a read path (T63.5 AC 1, AC 2) | a key whose surface enforces nothing                     |

## Behavior / compatibility

Additive throughout. Every new column is nullable or defaulted false, so an existing row keeps its
current meaning: an attachment with no bound set passes its values through as before, a block with
no bounds is always visible to everybody, a plan offers no trial, an order is not priority.

`test/helpers/redis-double.ts` now records the TTL a key was written with. Its header said TTLs were
not modelled because nothing asserted on expiry and a double that pretended to expire would be a new
untested claim — that reasoning stands and the double still does not expire. What it records is the
ARGUMENT the caller passed, which is the thing a caller can get wrong.

## Migrations & ops

Three, all additive. No data migration, no one-off script, no new environment variable.

| migration                                      | what it adds                                                   |
| ---------------------------------------------- | -------------------------------------------------------------- |
| `20260907230000_block_visibility_and_schedule` | three nullable columns on `entry_blocks`, plus their index     |
| `20260908000000_membership_trials`             | `membership_trials`, and `trial_offered` on `membership_plans` |
| `20260908010000_member_fulfilment_benefits`    | `priority_handling` on `orders`, plus the queue index          |

### `MembershipTrial` did not walk the new-model checklist — the gate walked it

Worth writing down, because it is the second time a lane has claimed a walk it had not taken. The
commit that added the model shipped it classified nowhere, and six tests in five files refused the
branch. The registries it owed, and what each was told:

| registry                                  | the answer, and why                                                                                        |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `personal-data.ts`                        | personal, linked by `user_id`, exported in full, **`retain` on erasure** — erasing it hands the trial back |
| `authz/scoped-tables.ts`                  | `scoped("MembershipPlan")` — it inherits the organisation through the plan, the `Subscription` shape       |
| `retention/policy.ts`                     | retained, and for a correctness reason: "once ever" cannot have a retention window                         |
| `export-sections.ts` + `export-bundle.ts` | its own section — a trial outlives the subscription it was taken on, so `memberships` would hide it        |
| `export-bundle-furnishing.ts`             | a factory; the row is four foreign keys and a date, so the witness is the **plan name** it renders under   |
| `organization-scope-reads.test.ts`        | `trialEligibility` registered as deliberately unscoped, on `activateIn`'s reasoning for the same plan read |

Two of those are decisions rather than paperwork. **`erase: "retain"`** is the one to check: an
erasure that took the trial with it would restore the eligibility the row exists to spend, which is
the repeat-eligibility hole the whole task is about — the account is scrubbed to a tombstone by
`User` and the row stands, naming an id and no person. And the **section of its own** follows from
`subscription_id` being `SetNull`: a spent trial with no membership left beside it is exactly the
answer to "why can I not have the free month again", and folding it into `memberships` would render
the trials a person would not ask about and hide the ones they would.

The finding is not the classification — it is that nothing in the authoring path asks. Nine
fail-closed registries now exist and the model owed six of them; the checklist is remembered by the
gate, twenty minutes after the commit, rather than by the person writing the migration.

## Security 🔒

- an attachment binding that would make the privacy map untrue fails the build — the pin between
  `OwnerTypeDef.personalMetadata` and `PERSONAL_DATA.Attachment`;
- the deliberate fail-open on an undeclared entitlement key now covers every caller rather than only
  the surface written first, and a guard reads its doc comment so a refactor cannot lose the reason;
- a hidden block is absent from the payload, not present and flagged — asserted over the whole
  serialised page rather than over the block list;
- a member benefit is resolved from the reader's ID on every quote, so a lapse between quote and
  checkout is caught;
- trial eligibility is keyed on the account and nothing broader, and that trade is stated: the cost
  of the abuse is one trial period, the cost of a wrong refusal is a real customer who cannot find
  out why.

## Reviewer guide

Start with `src/services/membership/content-gate.ts` — the whole of T63.2 and the shape T63.3 plugs
into. Then `src/services/media/attachments/metadata.ts`, which is one idea with its reasoning in the
header. Then `test/unit/visibility-rule.test.ts` and `test/unit/attachment-metadata.test.ts`, whose
structural halves are the claims a behavioural test cannot make.

## Refs

Closes #211. Closes #521. Closes #522. Closes #475. Closes #518. Closes #526.

**M60 and M63 are both complete with this branch.**

## Checklist

- [x] All ACs met / DoD passed, deviations recorded in both milestone documents
- [x] Green gate: typecheck · lint · build · format · generators · spec:diff · full test suite
- [x] Docs updated (both milestone statuses, this report)
- [x] No AI trace
