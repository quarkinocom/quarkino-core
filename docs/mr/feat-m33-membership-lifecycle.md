## Summary

T33.4c — organisations become administrable. CRUD for platform administrators, the full membership
lifecycle, and a signed single-use invitation that lets somebody who has no account yet be added to
a company.

From: T33.4a's tables exist and T33.4b resolves an acting context from them, but nothing can create
an organisation or put a person in one. To: thirteen endpoints, each of which checks the
organisation **named in its path** against the one the caller is acting in.

## Scope

Three commits. Closes #143.

## Key changes

### Two capabilities, not one

`organizations:manage` administers a company's record; `memberships:manage` administers who may act
inside it. Separate for the reason the catalog already separates `order_workflow` from `orders`:
collapsing them would mean anyone who can rename a company can also let themselves into it. The
developer and super-admin roles hold both; editor, fulfilment and support hold neither, because
administering companies is not an editing, fulfilment or support job.

### The boundary is a second check, not the permission gate

Since T33.4b a capability set is an answer about the organisation the caller is **acting in**. Every
route here names an organisation in its path, which may be a different one. Without a second check
an organisation admin passes the gate on their own role and then edits somebody else's company.

`assertMayAdministerOrganization` passes in exactly two cases — acting at **root** (the platform
administrator, who administers every organisation, and the only one who can create one, since before
an organisation exists there is no context to act inside) or acting **inside the organisation
named**. "Their own organisation and nothing outside it" then needs no list to maintain: it is
`acting.id === target`, and T33.4b already proved the acting id cannot be forged.

It refuses with **404, not 403**, for the reason per-entry visibility settled: a caller must not
learn an organisation exists by watching the status code change. `organizationForAdmin` checks
authority _before_ reading the row, so the answer is identical whether the organisation exists or
not.

### The per-endpoint rule, made mechanical

The breakdown's test note says the cross-organisation attempt "must be written per endpoint, not
once — that is where a missed scope check hides". So there are eight of those. But a per-endpoint
test proves the thirteen routes that exist and says nothing about the fourteenth.

`test/endpoint/_meta/organization-scope.test.ts` reads the routes file and asserts every handler
under `/organizations/:id` calls the guard, and that every route which does **not** name an
organisation is a declared platform-admin act with a written reason. The same treatment T33.3c gave
the record-scope rule, and for the same reason: a review rule decays, and this one would decay the
first time somebody copied a handler. Three fixtures keep it from rotting into a no-op.

### An invitation is a credential, so four properties are four mechanisms

| Property     | Enforced by                                                                           |
| ------------ | ------------------------------------------------------------------------------------- |
| Unguessable  | `randomBytes(32)` — not a cuid or uuid, both structured, one time-ordered             |
| Never stored | only the SHA-256 hash; the raw token exists in the email and in the redeeming request |
| Bound        | to the organisation AND the invited address, compared in constant time                |
| Single-use   | a conditional `updateMany` on a still-null `acceptedAt`                               |
| Expiring     | `expiresAt`, asserted at redemption rather than swept                                 |

Check-then-write would let two concurrent redemptions both pass the check before either wrote. The
constant-time address compare removes a signal that would let a token holder probe the address it
was bound to without ever redeeming it. Status is **derived** from those columns rather than stored,
because a `status` column is a second source of truth that a missed sweep could leave saying PENDING
about a credential that expired last week.

One PENDING invitation per address per organisation, via a partial unique index. Re-inviting is
revoke-then-invite: several live tokens for one address are several ways in, and only one of them is
expected.

### AC3 needed no new flow

OTP sign-in already creates an account for an unknown address, so an invitee with no account signs
in with the invited address and then redeems. The alternative — a token that itself mints an
account — would make the emailed string a full credential rather than a claim to be matched.
Acceptance sits on `/me`, not `/admin`: the commonest invitee holds no back-office role anywhere, and
an admin guard would make the ordinary case unreachable.

### AC5 covers three verbs

Removal, suspension and **demotion** lock an organisation equally, so all three are refused when the
last administrator would go. The organisation-level twin of T33.1d's lock-out floor, and it fires
only when there **was** one to lose — refusing on an organisation that never had an admin would make
a fresh organisation impossible to populate.

Root is stricter: no delete, no re-key, no suspend, and no removing members. Every account is
enrolled there by a database trigger, so removal would lock the person out of the instance and the
trigger would undo it anyway. Renaming is fine — an instance renaming itself is ordinary.

## What the tests found

**A test expecting 201 got 403.** An organisation admin who omits `X-Organization` acts at root and
holds nothing there. The test was wrong, not the code — and failing closed is the behaviour worth
having, so it is now asserted deliberately rather than left as a comment.

**The pagination contract caught the invitation list** returning a bare array. It is paginated for
real rather than exempted, because accepted and revoked invitations are kept as history and the list
grows with every invite ever sent. Only the `/me/organizations` switcher is exempt, with the reason
recorded: a client that had to page through the contexts it may act in could not render a switcher
without N requests.

**The system-roles drift guard had to widen to stay honest.** It compared the code against a grant
snapshot in ONE migration — which has shipped and is therefore immutable, since Prisma records a
migration by name _and_ checksum. As written it could never pass again once any capability was added.
It now reads the union of every migration's grants, which keeps its meaning while letting the
vocabulary grow the only way it legally can.

## Verification

Every load-bearing claim checked against a deliberate regression rather than only seen passing:

| Regression                                        | Fails                         |
| ------------------------------------------------- | ----------------------------- |
| Drop the invitation's address bind                | the binding test              |
| Make single-use a check-then-write                | the replay test               |
| Let any admin administer any organisation         | all 8 cross-org tests         |
| Delete one route's scope check                    | the meta-test, naming it      |
| Point a system-role grant at the wrong capability | 2 assertions, naming the role |

`375 files / 2906 tests green at TEST_WORKERS=4.` 425 endpoints, 60 bundles, and the input-bounds
baseline unchanged at 329 — every new input is bounded.

## Note for the reviewer

The bundle map gained two bundles rather than one: thirteen endpoints exceed the ten-endpoint cap,
and the company's record and the people inside it are different subjects anyway.
