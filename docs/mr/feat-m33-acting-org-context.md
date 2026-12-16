## Summary

T33.4b — a request says which organisation it is acting as, and the answer to "what may you do"
becomes an answer about **that context** rather than about the account. The precedent platform
chains it implicitly (`at($this->getChainedOrg())`); this makes it explicit, validated on every
request, and refusable.

From: T33.4a's tables exist and nothing reads them. To: `X-Organization` resolves inside
`authenticateAdmin`, the capability set the permission gate reads is the one that organisation
grants, and a suspension reaches a session established before it.

## Scope

Two commits. Closes #142.

## Key changes

### The header carries the KEY, not the id

A key is stable, readable, and already known to a client that belongs to the organisation. The id
is precisely the thing AC2 is trying not to disclose — asking the client to echo it back is a slow
way of disclosing it.

**Absent means root**, which is what every request meant before organisations existed, so an
untouched client behaves exactly as it did. The other defaults are stated rather than assumed:

| Active memberships              | No header resolves to                                         |
| ------------------------------- | ------------------------------------------------------------- |
| Root, plus any number of others | **Root**                                                      |
| Exactly one, and it is not root | **That one** — there is nothing to disambiguate               |
| Several, none of them root      | **Refused** — picking one silently chooses whose data changes |
| None                            | **Refused** — the lock-out a suspension is for                |

### Switching REPLACES the capability set; it does not add to it

The security claim of the whole task. A union passes AC1's letter — capabilities _do_ change on
switching — and defeats its purpose: an editor at head office would carry editing rights into a
customer's company because head office made them an editor.

`instance:manage` is the single exemption, on the two grounds the per-entry visibility exemption
took one task earlier. Without it a holder who switches can neither switch back nor repair
anything, which is a lock-out rather than a boundary; and it grants nothing new, because that
holder can already assign themselves any role in any organisation.

The endpoint suite asserts the **losing** half explicitly, not just the winning one. The union
implementation fails three of its tests.

### One refusal, whatever the reason

Unknown organisation, not a member, suspended membership and suspended organisation all answer 403
with the same message and no organisation name in the body. The difference between them is exactly
the fact worth hiding: an account that can tell them apart can enumerate the tenant list.

Asserted byte-for-byte (`expect(notAMember.body).toBe(unknown.body)`), and verified against an
implementation that looks the organisation up and says "you are not a member of X" — which fails
both AC2 tests.

### Memberships are read every request, never cached with the session

Which is what makes AC4 hold with nothing else in the picture: no token claim to wait out, no cache
to remember to bust. Suspending a membership, or suspending the organisation without touching a
single membership row, takes effect on the caller's very next request.

Reactivating restores what each membership already said, because those rows were never rewritten —
the reason the two statuses are separate columns in the first place.

### The ordering (AC5) is observable, not asserted about the code

A caller who fails **both** checks — not a member, and holding no capability — is told which one
answered. Resolution runs inside `authenticateAdmin`, and `requirePermission` is a later
`onRequest` hook, so the gate reads a set this context already narrowed. The mirror case is
asserted too: a member who lacks the capability gets the permission refusal, so the first test
cannot pass vacuously.

### A second migration, not an edit to T33.4a's

T33.4a enrolled every user that existed when it ran, making the root-membership guarantee true at
one instant. T33.4b depends on it holding permanently: an acting organisation is resolved from
memberships, so a user created a minute later resolves to none and is refused every admin request.

`20260824160000_enrol_new_users_in_root_organization` makes it an `AFTER INSERT` trigger, for the
same reason the root-delete guard is one: in a service it would mean remembering it on OTP signup,
Google login, the admin create endpoint, the seed, a console session, and whichever path is written
next — and the paths that forgot would be the bugs.

**It is a separate file because `20260824150000_…` merged this morning.** Prisma records an applied
migration by name _and checksum_, so appending to a file stage has run turns every later
`migrate deploy` into "migration modified after being applied". That is also what fixed the sharded
test run this task hit: the test template is migrated by `migrate deploy`, which skips a name it has
already recorded, so only a new file reaches it.

### `GET /admin/me` echoes the acting organisation

`capabilities` is now an answer about a context rather than about an account; a panel that renders
the set without saying where it applies is showing a claim the operator cannot check. The list of
organisations to switch **to** is T33.4c's surface, not this route's.

## A consequence pinned by a test rather than left to be discovered

Prisma inserts the user before a nested `memberships.create`, so the trigger has already written the
root row and a caller that also creates one gets T33.4a AC4's one-per-person-per-organisation
refusal. Root enrolment belongs to the database; no caller needs to repeat it. Enrolling the same
user in a _different_ organisation in the same statement works, and is asserted.

## Tests

`test/unit/acting-organization.test.ts` (16) — the resolution rules as a table of cases, without a
database. `test/endpoint/admin/acting-organization.test.ts` (18) — every AC through a real request,
switching context on an already-issued cookie. `test/integration/organizations.test.ts` gained the
four trigger tests, including a raw `INSERT` that bypasses Prisma entirely, because "the ORM does
it" is the guarantee this replaces.

**Each of the four load-bearing claims was verified against a deliberate regression rather than only
seen passing:**

| Regression                                          | Fails                   |
| --------------------------------------------------- | ----------------------- |
| Union instead of replacement                        | 3 tests (AC1)           |
| A refusal that looks the organisation up            | 2 tests (AC2)           |
| Resolution filtering on `declared`, not `effective` | 3 tests (AC4)           |
| A distinguishable refusal message                   | 3 tests (AC2, AC4, AC5) |

Four T33.4a assertions changed to read a membership by **key** rather than by position, because the
trigger changes what `resolveMemberships` returns. That is a correction, not an accommodation: an
assertion on `[0]` was an assertion about ordering wearing the clothes of one about content.

## Docs

`docs/authorization.md` gains "The acting organisation" — the header, the defaults table, the three
rules, and two rows in the enforcement table. The OpenAPI description gains an **Organizations**
paragraph next to the existing Auth and i18n ones, so a client integrating against `/docs` finds the
header where they would look for it.

## Verification

`373 files / 2856 tests green at TEST_WORKERS=4` — the topology that was red before this migration
landed. Typecheck, lint, prettier, the endpoint-inventory and bundle-map checks, and the
input-bounds ratchet all clean (412 endpoints, 58 bundles, baseline unchanged at 329).
