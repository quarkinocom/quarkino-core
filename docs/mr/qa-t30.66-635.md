# T30.66 — Organizations: the company record (#635)

The five `/admin/organizations` CRUD endpoints, taken from the inventory rather than from the surface,
because the surface was already covered and the inventory was not.

Branched from `43e91e31`, the same base as !211, rather than from the moved `main`.

Closes #635.

## What this bundle found

### 🔴 #970 — deleting an organisation cascades 35 tables, audit log included. High.

`DELETE /admin/organizations/{id}` refuses exactly one thing, the root organisation, and then calls
`prisma.organization.delete`. `Organization` declares **35 relations `onDelete: Cascade`**, there is
no `deletedAt`, and there is no confirmation parameter.

The sibling resource one service over refuses precisely this shape and writes down why:

> Refused while anyone holds it, because the alternative — cascading the assignments away — silently
> removes people's access. `reassignTo` is the documented way to say where they go instead, so the
> destructive path is a sentence the caller wrote rather than a default they inherited.

Deleting a role with holders is a 409 naming the count. Deleting an organisation with members, orders
and an audit log is a 200. Measured through the endpoint:

|                     | before | after |
| ------------------- | ------ | ----- |
| memberships         | 1      | 0     |
| pending invitations | 1      | 0     |
| audit log entries   | 1      | 0     |
| setting overrides   | 1      | 0     |

`AuditLog` is the one to look at. `legacy-aliases.ts` singles that table out as _"the one record whose
value is that nobody can edit it"_, and gives `audit:read` a read-shaped expansion so no alias holder
can write to it. This call removes it wholesale, so the deletion cannot be investigated from inside
the instance afterwards. `Order` and `WarrantyRegistration` are also in the cascade.

Not claimed: that cascading is wrong. It is probably right for a tenant erasure somebody meant. The
finding is that nothing distinguishes that from a mis-click on the wrong row, and the evidence needed
to tell the difference afterwards is inside the cascade.

### 🔴 #971 — the key is the address clients send, and a released one can be re-claimed. High.

`X-Organization` carries the **key**, not the id, and `acting-organization.ts` states the property it
relies on in its own header: _"A key is stable, readable, and already public."_ `PATCH` is what makes
it not stable, checking only that no organisation holds the new key **now**.

One step, and every client of that tenant is cut off:

| step                                       | result  |
| ------------------------------------------ | ------- |
| member's request under the old key, before | **200** |
| `PATCH` the key                            | 200     |
| the same request, after                    | **403** |
| the same request under the new key         | 200     |

Two steps, and a client silently changes tenant:

| step                                       | the unchanged request acts in |
| ------------------------------------------ | ----------------------------- |
| before any rename                          | **Org B**                     |
| B releases the key, A takes it             |                               |
| after — same cookie, same header, same URL | **Org A**                     |

200 both times, nothing in the response saying anything moved. `GET /admin/me` is the observable,
because it is the endpoint whose job is to report which organisation the caller is acting in; a status
code could not tell the two apart.

Roles refuse a re-key outright, at two layers, because _"a key is an address, not a label"_.
Organisations apply that reasoning to root alone, whose key the seed uses, while a tenant's key is
used by all of its traffic.

## ⚠️ This branch deliberately pins two defects live — a fix WILL redden it

Neither #970 nor #971 is fixed here. Each has a **skipped** scenario asserting what the issue asks
for and a **live** scenario asserting what the endpoint does today. Whoever merges should know that
the second half is intentional and that fixing either issue turns this file red.

That is the point of it. A defect recorded only as a skipped test stops being true silently the day
somebody changes the behaviour half-way, because a skipped test is never run and therefore never
objects. Both of these are half-fixable: #970 cascades 35 tables, so a fixer who adds a
count-and-refuse for memberships and does not think about `AuditLog` has half-fixed it; #971 has two
steps, and stopping the rename without stopping the re-take is the likely shape of a first attempt.

Both live scenarios name their issue **in the title** rather than in a comment, because the title is
what a fixer sees in a red run:

- `S6 200 — 🔴 the cascade takes the audit log with it (pins #970; delete this half with the fix)`
- `S6 200 — 🔴 re-keying cuts off every client acting under the old key (pins #971; delete this half with the fix)`

Delete the live half with the fix and unskip the other.

This is not proposed as the default for every defect in the programme. Pinning current behaviour live
is worth it when a **partial** fix is plausible and would otherwise pass silently; a one-behaviour
defect with no half wants a skip and nothing else.

## A vacuous probe, caught before it produced a result

The first attempt at measuring the key re-take used `/admin/permissions/explain` as the observable. It
answered **403 on both sides** of the re-take, for a reason that had nothing to do with the re-take —
that endpoint needs `roles.view`, which the fixture's member did not hold. Two identical readings, and
the natural conclusion from them would have been _no redirection happens_.

Nothing failed to reveal it. It was caught by applying the rule directly: a measurement that comes out
the same on both sides of the thing being toggled has not measured the toggle, so before believing a
zero, produce a one. The replacement observable is `GET /admin/me`, which names the acting
organisation, and the redirection was immediate.

## What was already here

`organizations.test.ts` is 791 lines and meets all five acceptance criteria — the per-endpoint
cross-organisation 404 with its positive control beside it, the tenant-list refusal including the body
not leaking the other tenant's name, root's three protections, `isRoot` never minted, and the omitted
header failing closed. None of it is repeated; the scenario documents reference it.

What was missing is the endpoint shape. Not one of those describe titles is `METHOD /path`, so
`conventions.test.ts` mapped none of the five `INVENTORY.md` rows to a test. The boundary was proved;
the per-endpoint contract — validation, conflicts, round-trips, the pagination bound — was not, and
both defects are on write paths inside that gap.

## The actor matrix, built before the assertions

`organizations.list`, `.view`, `.create`, `.edit` and `.destroy` all expand from `organizations:manage`
and from nothing else, so no actor holds one without all five (#956). A 403 here says only that an
admin holding nothing is refused, and the scenarios say no more than that.

What separates actors on this surface is not the capability gate but `assertPlatformAdmin` and
`assertMayAdministerOrganization`, which read the **acting organisation** rather than a permission
string. Both are covered next door and referenced.

## 🔴 One correction the bundle paid for

The first draft of `POST` S1 and S2 asserted that `ACME` and `acme` collide with a 409, read straight
out of `createOrganization`, which opens `body.key!.trim().toLowerCase()` and then checks uniqueness
on the result. Both came back **400**.

The body schema's `^[a-z0-9][a-z0-9_-]{1,62}$` refuses the non-conforming form first, so the service's
normalisation is unreachable through the API and is defence for the seed and the tests. S2b now
asserts that directly, because a reader of the service alone gets the contract wrong — and a scenario
written from it and never run would have asserted a status the API never produces.

## Scenarios

`docs/endpoints/scenarios/admin-organizations/` — five documents, one per endpoint.
`test/endpoint/admin/organization-endpoints.test.ts` — 29 scenarios: 27 passing, 2 skipped.

| endpoint                           | scenarios                                                                                                     |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `GET /admin/organizations`         | happy · validation (page size refused, not clamped) · search across key **and** name · forbidden · unauth     |
| `POST /admin/organizations`        | happy + round-trip · conflict · 🔴 validation (the schema, not the service) · validation · forbidden · unauth |
| `GET /admin/organizations/{id}`    | happy · notfound · forbidden · unauth                                                                         |
| `PATCH /admin/organizations/{id}`  | happy + round-trip · conflict · notfound · forbidden · unauth · 🔴 the re-key cutoff · 🔴 skipped on #971     |
| `DELETE /admin/organizations/{id}` | happy + round-trip · conflict (root) · notfound · forbidden · unauth · 🔴 the cascade · 🔴 skipped on #970    |

Every write scenario asserts the row, not only the status.

## Two notes for the between-rounds cleanup

**`memberOf` is a third local copy of one fixture, and there are really two fixtures.** Nothing in
the shared kit can place an actor inside an organisation: `asAdmin` takes `Partial<UserUncheckedCreateInput>`,
and the acting organisation comes from `Membership`, which no `User` override reaches. So each file
builds it. Separating the two that get conflated:

| fixture                                                | what it sets                    | copies                                                                                            |
| ------------------------------------------------------ | ------------------------------- | ------------------------------------------------------------------------------------------------- |
| an actor at a chosen **level** with a chosen grant set | `Role.level` + `RoleCapability` | `role-guards.test.ts` `actorWithRole`; `role-endpoints.test.ts` `actorWithRole` (!211)            |
| an actor **inside a chosen organisation**              | `Membership` + a minted role    | `organizations.test.ts` `orgAdmin`; `admin-settings.test.ts` `operatorIn`; this file's `memberOf` |

Both copies here mint a role rather than reusing a system one — a system role drags in every other
capability, so an actor meant to hold nothing but X quietly holds everything — and both end with
`invalidateUser`. That second detail is not tidiness: without it the capability cache serves the
pre-membership answer, and the positive control fails **in the direction that reads as the boundary
working**. A missing cache bust and a correct refusal are the same 404.

**#972 was checked against this surface, and does not reach it.** The per-function registry keys
exemptions by function while the decision is per caller. It has no entry naming anything under
`src/services/organization/`, because `Organization`, `OrganizationInvitation` and
`OrganizationSetting` are all declared `global_` in `scoped-tables.ts` — the first because it _is_
the scope, the third because _"it names its organisation in its PRIMARY KEY"_. That reason was read
against its callers rather than taken on trust: all four functions in
`organization-setting.repository.ts` take an `organizationId` and put it in the `where`, so the
reason is true of every caller inside that file. Its two external callers are the settings surface,
not this bundle.

What does cover these five routes is `_meta/organization-scope.test.ts`, and it is the **stronger**
form of the same idea: keyed per ROUTE rather than per function, with a non-vacuity test that fails
if the route scanner stops finding routes, plus a positive and a negative control. A sixth endpoint
under `/admin/organizations/:id` that forgot `assertMayAdministerOrganization` would be caught there,
which is why AC 1 is not re-proved per endpoint in this file.

## Sabotage

Each anchor asserted unique before patching, each restored with `git checkout -- <path>`.

| #   | sabotage                                             | predicted     | measured            |
| --- | ---------------------------------------------------- | ------------- | ------------------- |
| A   | one conditional field spread replaced with `?? null` | `PATCH` S1    | as predicted, alone |
| B   | the `key` clause dropped from the search `OR`        | `GET` list S3 | as predicted, alone |
| C   | the service's root-delete refusal removed            | `DELETE` S2   | as predicted, alone |

C is the informative one. The database refuses root through a `BEFORE DELETE` trigger regardless, so
the row was never at risk — what the service check buys is the 409 a client can read instead of a
driver error, which is exactly what its comment claims, and removing it reddened the status assertion
and nothing else.

#970 and #971 need no sabotage. The defect is the measurement.

## Checks

- `npm run typecheck` — exit 0.
- `npx vitest run test/endpoint/admin/organization-endpoints.test.ts` — 27 passed, 2 skipped (29).
- `npx vitest run test/endpoint/_meta/` — 21 files, 146 passed.

`perf: pending` on all five.
