# T30.67 — Memberships & invitations (#636)

The eight membership and invitation endpoints, taken from the inventory rather than from the surface.

Branched from `90449f37`, current `main`, on the coordinator's instruction. The two earlier bundles in
this lane (!211, !214) stay on `43e91e31`.

Closes #636.

## ⚠️ This branch deliberately pins one defect live — a fix WILL redden it

🔴 **#978 — the role handed out is checked for existence and nothing else. Filed, not fixed here.**

`PATCH /admin/organizations/{id}/members/{userId}` and `POST /admin/organizations/{id}/invitations`
both take a `roleId`. Both resolve it the same way:

```ts
const role = await prisma.role.findUnique({ where: { id: roleId }, select: { id: true } });
if (!role) throw new NotFoundError({ messageKey: "role.not_found" });
```

`select: { id: true }`, so the role's level and capabilities are never loaded and no guard can read
them. Neither `assertMayGrant` nor `assertOutranks` is called. The route above each calls only
`assertMayAdministerOrganization`, which answers _"may this admin administer THIS organisation"_, not
_"may they hand out THIS role"_. And `{userId}` may be the caller's own.

Measured, with an organisation admin holding `memberships:manage` and `organizations:manage` inside
their own tenant and nothing at root:

| step                                                       | result  |
| ---------------------------------------------------------- | ------- |
| `GET /admin/settings/` acting in their organisation        | **403** |
| `PATCH .../members/{themselves}` with an elevated `roleId` | **200** |
| `GET /admin/settings/` again                               | **200** |

and with a role carrying the install tier:

|        | `GET /admin/me` capabilities                     |
| ------ | ------------------------------------------------ |
| before | `["memberships:manage", "organizations:manage"]` |
| after  | **`["memberships:manage", "instance:manage"]`**  |

`capability-resolver.ts` states the invariant that breaks, in its own header: _"`instance:manage`
reaches a user only through a role that explicitly grants it, so a second role can never launder a
developer-tier capability into someone's set."_ True of the resolver. Not true of the system, because
this endpoint lets the organisation admin choose which role they hold.

The invitation path reaches a third party: invite with an elevated `roleId` (201), the invitee accepts
(200), and their request to the `settings:manage` surface answers 200. They need no prior standing.

**How it was found.** By grepping for the shape behind #965 — a role fetched `select: { id: true }` at
a call site that then ASSIGNS it to somebody. #965 was the reassignment target on the role delete;
these are two more instances. Every place this codebase hands out a role has that shape except
`setUserRoles`, which selects `level` and guards both directions with a comment explaining why.

**Why the live half.** The defect has TWO call sites, so guarding one of them is the likely shape of a
first attempt, and a skip-only record would stay silent through a half-fix. Three live scenarios pin
today's behaviour and two skipped ones assert the refusals — kept separate per call site, so a red run
says which half is done. Each live title names the issue, because the title is what a fixer sees:

- `S5 201 — 🔴 an organisation admin invites somebody into a role they do not hold (pins #978; delete this half with the fix)`
- `S4 200 — 🔴 an organisation admin gives THEMSELVES a role they do not hold (pins #978; delete this half with the fix)`
- `S5 200 — 🔴 and the role may hold the install tier (pins #978; delete this half with the fix)`

Not fixed here: the fix threads an actor id through two services that do not take one today.

## A refutation, recorded so it is not re-investigated

The expected defect on this surface was the cross-organisation id in the **second** path segment: the
caller's own organisation in `{id}`, which passes `assertMayAdministerOrganization`, with another
organisation's row in `{invitationId}` or `{userId}`. It does not exist. `revokeInvitation` is
`findFirst({ where: { id: invitationId, organizationId } })`, `memberOrThrow` is
`findFirst({ where: { organizationId, userId } })`, and both lists build one predicate for rows and
count alike.

Worth asserting rather than assuming, because `scoped-tables.ts` declares `OrganizationInvitation`
`global_` — _"an offer of membership; it names its organisation by relation"_ — so the
organisation-scope scanner never checks any read of it. Four scenarios now hold that in place, and
sabotages A and B confirm they catch its loss.

## What was already here

`organizations.test.ts` is 791 lines and meets all six acceptance criteria: the invitation tested as a
credential in four separate refusals, the invitee with no account, the one-pending-per-address rule,
the four lock-out refusals, root's protections, and the lifecycle notifications with the
invitation-accepted one going to the inviter. None of it is repeated.

What was missing is the endpoint shape — no describe title is `METHOD /path`, so `conventions.test.ts`
mapped none of the eight `INVENTORY.md` rows — and with it the per-endpoint contract: the pagination
bound on both lists, the unauthenticated case per route, the round-trip on each write, and the
second-segment cross-organisation attempt.

## Two scenarios that are new rather than restated

**`POST .../accept` S2 — the organisation was suspended in between.** The existing suite covers every
state of the _invitation_: accepted, revoked, expired, aimed elsewhere. S2 is the state of the
_organisation_. A valid token for a company since switched off would otherwise mint a membership that
`pickActingOrganization` refuses to resolve — a row that grants nothing and reads as access.

**`GET /me/organizations` S1 — the contract is a claim about another endpoint.** Its documented
contract is _"the values a client may send in `X-Organization`"_, so the test sends each returned key
as the header and requires 200, then sends one belonging to an organisation the caller is not in and
requires 403. The second half is what stops the first passing against a list of everything.

## Scenarios

`docs/endpoints/scenarios/admin-memberships/` — eight documents, one per endpoint.
`test/endpoint/admin/membership-endpoints.test.ts` — 31 scenarios: 29 passing, 2 skipped on #978.

| endpoint                                                      | scenarios                                                                             |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `GET /me/organizations`                                       | round-trip through the header, both directions · unauth                               |
| `POST /me/organizations/invitations/{token}/accept`           | happy + round-trip + no token in the body · 🔴 gone (organisation suspended) · unauth |
| `GET /admin/organizations/{id}/invitations`                   | happy + no token or hash in the body · validation · ownership incl. `total` · unauth  |
| `POST /admin/organizations/{id}/invitations`                  | happy + round-trip · validation · notfound · unauth · 🔴 the defect · 🔴 skipped      |
| `DELETE /admin/organizations/{id}/invitations/{invitationId}` | happy + the token stops working · idempotence + the timestamp · ownership · unauth    |
| `GET /admin/organizations/{id}/members`                       | happy + `total` · validation · unauth                                                 |
| `PATCH /admin/organizations/{id}/members/{userId}`            | happy + access stops next request · ownership · unauth · 🔴 two defects · 🔴 skipped  |
| `DELETE /admin/organizations/{id}/members/{userId}`           | happy + access stops next request · ownership · unauth                                |

Every write scenario asserts the row, and the three that are about access ending assert the **next
request** rather than the row — a 403 after a change and a 403 from an account that never had access
are the same status code, and only the earlier 200 separates them.

## Sabotage

Each anchor asserted unique before patching, each restored with `git checkout -- <path>`.

| #   | sabotage                                             | predicted            | measured                   |
| --- | ---------------------------------------------------- | -------------------- | -------------------------- |
| A   | `organizationId` dropped from the revoke lookup      | revoke S3            | as predicted, alone        |
| B   | `organizationId` dropped from `memberOrThrow`        | PATCH S2 + DELETE S2 | as predicted, both, alone  |
| C   | the suspended-organisation refusal removed on accept | accept S2            | as predicted, alone        |
| D   | the invitation token stored raw instead of hashed    | create S1            | create S1 **and 4 others** |

D overshot for the usual reason: redemption looks the row up by `hashToken(token)`, so storing the
token raw breaks acceptance entirely and every scenario that redeems one fails with it. The fixture
depends on the property, not the assertion being imprecise. A and B are the two that matter — they are
real cross-tenant defect shapes, and each reddened exactly the scenarios written against it.

#978 needs no sabotage. The defect is the measurement.

## Checks

- `npm run typecheck` — exit 0.
- `npx vitest run test/endpoint/admin/membership-endpoints.test.ts` — 29 passed, 2 skipped (31).
- `npx vitest run test/endpoint/_meta/` — 21 files, 146 passed.
- `npx vitest run test/endpoint/admin/organizations.test.ts` — 43 passed, run as an untouched control
  on the new base before any of this was written.

`perf: pending` on all eight.
