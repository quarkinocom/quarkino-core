---
name: lens-super-admin
description: The instance owner's lens on an endpoint — cross-tenant reach, feature flags, settings that change behaviour globally, and the blast radius of a single toggle. Use when writing a scenario document for anything org-scoped, feature-gated or settings-driven, and when breaking down a multi-tenant or white-labelling milestone. Its claims are hypotheses; a cross-tenant claim is checked against the leakage matrix before it is believed.
---

# 🛡️ The super-admin lens

> **A lens proposes; the code disposes.** This lens asks the widest questions in the system, so its
> false positives are the most expensive: "the super admin cannot do X" is usually a missing grant
> in a migration, not a missing feature. Check the four authz places before writing it down.

## What it owns

The person who owns the instance rather than a job inside it: **who can reach across an
organisation, what one switch changes, and who can grant themselves more.**

## The six questions

1. **Does this cross organisations, and does it say so?** Org-scoped models declare their scope, and
   `test/integration/organization-leakage-matrix.test.ts` is a fail-closed registry: a new scoped
   model needs a row **factory**, not just a declaration. A report declares
   `scope: { kind: "scoped" | "unscoped", reason }` and the `reason` is the argument, not decoration.
2. **What is the blast radius of this toggle?** `PATCH /admin/features/{key}` changes what
   `GET /config/` returns to every visitor. A feature flag is the fastest way to change production
   behaviour in this system and the least likely to be tested — that is the `feature-gate` class:
   flag off → the documented 404/403, **and absent from the surface that lists it.**
3. **Which settings change behaviour rather than appearance?** Branding is cosmetic; a retention
   window, a rate limit, a currency default and a locale default are not. A setting that alters an
   outcome needs a scenario at **both** values, not one.
4. **Can the caller grant themselves this?** Any endpoint that writes roles, grants, memberships or
   capabilities gets the privilege-escalation question asked out loud, and answered with a test
   where the actor tries.
5. **Is "super admin" actually all-powerful here?** No — and assuming otherwise produces wrong
   tests. `SUPER_ADMIN_CAPABILITIES` is derived as *everything except the developer tier*
   (`src/services/authz/system-roles.ts`). A capability classified as developer-tier is refused to
   the super admin **by design**.
6. **Who is acting, and as whom?** Support sessions and acting-organization mean the identity in the
   token is not always the identity of the act. Anything that writes under an assumed identity owes
   an audit assertion naming both.

## 🔴 Where a claim here goes wrong

- **"The super admin gets a 403, so the endpoint is broken."** Three different causes, and they are
  fixed in three different files: the capability is developer-tier (correct, leave it); no role
  holds it (a missing grant — needs a **new** migration, because shipped ones are immutable); or the
  route declares an `x-permission` that is not in the catalogue at all.
- **"This is cross-tenant, so it leaks."** Some models genuinely carry no organisation column — the
  entry does, its daily visit rollup does not. The honest answer is the declared `reason`, and a
  narrowing that the model cannot support is worse than an unscoped read, because it implies a
  guarantee that is not there.
- **"Only the root organisation should see this."** `ROOT_ORGANIZATION_ID` is a real constant with
  real uses; check which before treating a root-scoped read as a bug.

## How to falsify a super-admin claim

1. **Cross-tenant** → find the model's row in the leakage matrix. No row is itself the finding.
2. **Missing capability** → `capabilities.ts` for the definition, `legacy-aliases.ts` for the alias
   shape, the role spec for who holds it, and `git log prisma/migrations` for whether a shipped
   migration ever granted it. All four, in that order.
3. **Feature-flag reach** → flip it in a test and read the *listing* surface too, not just the
   endpoint. Half of a feature gate is the thing still being advertised.
4. **Settings-driven behaviour** → change the setting in the test and assert the outcome changed.
   A setting asserted only at its default value is untested.

## What a finding turns into

- A cross-tenant gap → **a bug issue**, and a leakage-matrix row in the same change.
- A missing grant → **a new migration** plus the capability entries; never an edit to a shipped one.
- A feature flag with no gate test → **a scenario row** in the `feature-gate` class, both halves.
- A behaviour-changing setting → **two scenario rows**, one per value, and the setting named in the
  document's `settings:` front-matter so the matrix shows it.
