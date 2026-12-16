## Summary

Support could not see what a customer sees, could not end a compromised session, and could
not answer "where was my account signed in from" without a database console. Sign-in itself
was fixed at build time — customers got email OTP or Google, admins got an argon2 password,
and those were two separate code paths with two separate rule sets.

After this branch an operator can act as a customer with every constraint enforced
server-side and every act attributed; sessions are visible and revocable from both sides;
the identifier set, the method set and the password policy are configuration the server
**describes** rather than assumes; a person owns a registered set of preferences; and the
address an account is reached at moves only once somebody proves they can read it.

Thirteen new endpoints, six migrations, sixteen new test files, three new mechanical rules.

## Scope

M34 — all twelve sub-tasks, thirteen commits plus two documentation commits. The breakdown
and the reasoning for every decision are in `docs/milestones/M34-account-experience-support.md`;
`docs/authorization.md` carries the durable rules.

| Group         | Sub-tasks | Issue      |
| ------------- | --------- | ---------- |
| Impersonation | T34.1a–d  | #155–#158  |
| Sessions      | T34.2a–b  | #159, #160 |
| Activity feed | T34.3a    | #161       |
| Sign-in       | T34.4a–c  | #162–#164  |
| Account       | T34.6a–b  | #168, #169 |

**T34.5 is not here.** Its entry criterion is M35 T35.1 (five sub-tasks, two of them `L`),
so it moved to M35 — the alternative was forking a validator, which this document's own
reasoning rules out. IDEA-34.5 and IDEA-34.6 followed it.

**#161 is `Refs`, not `Closes`.** T34.3a's AC5 requires the feed to appear in "the GDPR
export"; the codebase has GDPR _erasure_ and three admin CSV exports, and no way for a
person to obtain their own data. Nothing was faked to look satisfied — the missing feature
is filed as **#547** with the scope a right-of-access export actually needs. Close #161 with
that note, or leave it open until #547 lands; that is the owner's call.

## Key changes

### A support session that names two people

The impersonation token carries `impersonatorId` alongside `userId`: one session, two
identities, and the answerable one is never lost. Ten-minute TTL and **no refresh token** —
a visit is bounded by construction rather than by a rule somebody has to enforce.

Two gates on starting one. `assertMayImpersonate` requires the operator to outrank the
subject **strictly**, and the install tier is never impersonable; the refusal is a single
keyed message that discloses no rank. On top of that sits an unconditional fresh step-up:
the risk is an unattended session, so signing in as somebody else asks for recent proof of
identity on every instance, whatever the 2FA policy says.

Impersonation is its own resource — `impersonation.create` — not a sixteenth verb on
`users`. The precedent is the `organizations` / `memberships` split: administering a record
and administering who may act in its name are different rights.

### What a support session may never do

`impersonation-denylist.ts` denies **every mutation under `/me/security`, with no
exemptions**, plus a handful of named routes outside that prefix, each with its reason. The
forgotten route is the vulnerability, so the shape makes forgetting impossible rather than
unlikely — a route added under that prefix next year is covered before it is written.

`test/endpoint/_meta/impersonation-denylist.test.ts` reads the **generated endpoint
inventory**, not a remembered list: every credential-shaped mutation is denied or names the
reason it need not be. A refusal is audited with both identities — an attempt to change a
customer's credentials from a support session is exactly the event somebody would want to
find later.

### Attribution, and who is answerable for what

An `AsyncLocalStorage` request context carries one field with one reader, so every audit row
written inside a visit records the customer as actor and the operator as answerable. The
model was corrected during the work: **start** is the operator's own act; **stop** and
everything inside the visit read as the customer's request with the operator answerable.

The customer is told, in their own language, and that notice is **not suppressible by a
preference** (owner, 2026-08-26). An instance may switch the whole event off by policy — a
decision on the record — but a customer cannot silently lose it.

### Sessions, from both sides

`GET /admin/users/:id/sessions` calls the customer's own listing rather than querying again:
a parallel query would be a second definition of "what counts as a live session", and the two
would disagree the first time one changed. The read is **audited** — knowing where somebody
is signed in, from what address, on what device, is the kind of look that should leave a
trace.

A live support visit appears in the **customer's own** directory, labelled and naming the
operator (owner, 2026-08-26). Hiding it is what most products do and it contradicts the
milestone's thesis.

Forced sign-out revokes the whole rotation chain, not just the row it was handed. The test
that proved a descendant was alive originally did so by _refreshing_ it — which consumes it —
so it passed for the wrong reason and agreed with the bug; it reads the row now.

### One sign-in, described rather than assumed

`GET /auth/config` tells a login screen what this instance offers. `POST /auth/password`
gives customers the **same** path admins use — same lockout, same enumeration-blunting
comparison, same second factor composed on top — because a customer account is not a less
important account; it is the one with the order history in it. Off by default: giving every
existing instance a second way into every customer account at upgrade would be a security
change wearing a feature's clothes.

Identifiers are configuration (email / phone / username), and there is exactly **one**
`normalise` used by the write path and every lookup. Store `Ali`, look up `ali`, and the
account is unreachable; store both and the unique index holds two rows a human considers one
person.

The password policy is an object, not a `minLength: 8` in a request schema: length,
character classes, a bundled breach list, a reuse window over hashes and expiry — with one
door (`acceptPassword`) and a meta-rule that nothing else may call `hashPassword`. Safe
defaults mean _what the instance already did_: only the length rule is on.

### What a person may decide, and what they may never switch off

A registered preference set on one JSONB column — open in shape, closed in vocabulary.
`notify()` consults it at send time and a skipped send records a SKIPPED delivery whose
reason **names** the preference.

`silenceable.ts` is the security half: an event is unsilenceable unless a preference names
it; an ADMIN-audience event may never be named at all (that inbox is an organisation's
recipient list, #153); and the transactional, legal and security ones are named with the
reason a refusal quotes. The set that _can_ be switched off is pinned by a test, so widening
it is a line in a diff.

### An address that moves only once somebody proves they can read it

The change path wrote the new address straight onto the account. A typo therefore moved the
recovery channel to an address nobody controls. It is a pending **state** now: the current
address stays authoritative — profile, sign-in and delivery — and the swap is one statement.
Both addresses hear, and they hear different things. An address that already has an account
is refused **by silence**: same response, same stored state, no link.

That flow sits behind an unconditional step-up, which needed a hole filled first — a step-up
window was opened only by a second factor or an admin password login, so a passwordless
customer could never produce one. **Completing any sign-in now opens the window**, which is
what the step-up guard's own description always claimed.

## Testing & verification

Full green gate on `998eb2d`:

```
TEST_WORKERS=4 npx vitest run   → 409 files / 3327 tests, all passing
npm run lint                    → clean (--max-warnings=0)
npm run format:check            → clean
npm run typecheck               → clean (build · seed · scripts · test)
npm run gen:inventory:check     → up to date (441 endpoints)
npm run gen:bundles:check       → up to date (62 bundles)
```

**Sixteen new test files**, and every security claim was checked by sabotage: the guarded
code was deliberately broken, the guarding test watched to fail, then restored. Probes were
run for the rank guard, the org-context bypass, the denylist prefix, the second factor, the
expiry filter, the normalisation, the reuse window, the opt-out filter, the protected-event
guard, the step-up wall, the pending-state write and the token supersede — among others.

Three vacuous tests were found that way and fixed rather than trusted:

- a refresh-token descendant proved alive by _refreshing_ it (rotation consumes it, so the
  assertion passed for the wrong reason and agreed with the bug);
- an activity-feed scope test that checked only `total` — a probe that unscoped just the row
  query left the count correct;
- an email-change test that counted `notify()` calls under a mock, which cannot observe the
  dedupe the real one performs; it asserts the dedupe keys now.

One real bug the tests found: `passwordChangedAt` was set at the call site and silently
dropped by the repository's field whitelist, so expiry would never have fired. The hash and
the date are one fact and the repository stamps them together now.

## Behavior / compatibility

Additive. Every new surface is off, absent or unchanged by default:

- password sign-in is **off** until an instance enables it; the identifier set stays email-only;
- the password policy's classes, reuse window and expiry are all **off** — switching them on
  for every existing deployment at upgrade would lock people out to enforce a rule nobody chose;
- preferences default to hearing everything;
- impersonation requires a capability nobody holds until it is granted.

Two intentional behaviour changes: **completing any sign-in now opens a step-up window** (see
above), and `PATCH /me/profile` stays denied to a support session for a better reason than
when it was written — it writes `phone`, which is now a sign-in identifier.

## Migrations & ops

Six, all additive, no data backfill and no downtime step:

| Migration                                       | What it adds                                     |
| ----------------------------------------------- | ------------------------------------------------ |
| `20260826160000_grant_impersonation_capability` | the `impersonation.create` capability            |
| `20260826180000_audit_impersonator`             | `audit_logs.impersonator_id`                     |
| `20260826200000_username_identifier`            | `users.username` (nullable, unique)              |
| `20260826220000_password_policy`                | `users.password_changed_at` + `password_history` |
| `20260826230000_user_preferences`               | `users.preferences` (JSONB)                      |
| `20260827000000_pending_email_change`           | the three pending-email columns                  |

New settings live in the `auth` group, which is **instance-only** (#153): sign-in
configuration per tenant is a security decision nobody has made. Two new notification events
seed on deploy (`account.email_change_requested`, `account.email_change_confirm`), plus the
support-access and session-revoked events from earlier in the branch.

## Security 🔒

This branch is almost entirely security surface. The properties worth a reviewer's attention:

- **no authorisation data in any token** — the impersonation token carries identities, not rights;
- **the denylist is a rule over the generated inventory**, so it cannot silently stop covering something;
- **the refusal to impersonate discloses no rank**, and an expired _or_ revoked grant ends a live visit;
- **enumeration**: a wrong password, an unknown identifier and a disabled account answer
  byte-identically; expiry is checked _after_ the password so it is not an existence oracle;
  and an email-change request naming a taken address is indistinguishable from one naming a free address;
- **no plaintext anywhere new** — the password history holds hashes, the breach list is bundled
  and offline, and the activity feed carries no email address at all, not even the caller's own;
- **one door for password writes**, enforced mechanically rather than by review.

## Reviewer guide

Start here, in this order:

1. `docs/authorization.md` — the durable rules and, at the end, the table of what enforces each one.
2. `src/services/authz/guards.ts` and `src/plugins/impersonation-denylist.ts` — the two gates and the wall.
3. `src/services/account/preferences/silenceable.ts` — small, and the one file that decides what a person can stop being told.

Then the meta-tests, which are where the durable claims live:
`test/endpoint/_meta/impersonation-denylist.test.ts`, `test/endpoint/_meta/password-writes.test.ts`,
`test/unit/preference-registry.test.ts`.

## Refs

Closes #155, #156, #157, #158, #159, #160, #162, #163, #164, #168, #169.
Refs #161 (AC5 deferred — see **#547**, customer right-of-access export).
Milestone: `docs/milestones/M34-account-experience-support.md`. Follows !82 (#150, #151, #153, #154).

## Checklist

- [x] All ACs met / DoD passed (T34.3a AC5 excepted and filed as #547)
- [x] Green gate: typecheck · lint · format · full test suite · generators
- [x] Docs updated: `authorization.md`, the M34 breakdown, the M30 bundle map, the endpoint inventory
- [x] No AI trace
