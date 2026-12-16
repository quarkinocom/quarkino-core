# Milestone M34 — Account Experience & Support Tooling (task breakdown)

> Status: **COMPLETE AND MERGED.** All 12 sub-tasks shipped. The line below said "NOT merged; no
> MR opened yet" long after both had happened — its issues stayed open for the same reason, and all
> were closed in the 2026-09-02 audit. T34.5 is no longer part of this milestone — it moved to M35, see the review
> below.
>
> M33 is complete and the four ideas it raised are shipped (#151, #154, #150, #153) — see
> `M34-idea-followups-150-151-153-154.md`.
>
> **Done here so far:** T34.1a–d (the whole impersonation group), T34.2a–b (session directory and
> forced sign-out), T34.3a (the security activity feed), T34.4a–c (the sign-in descriptor, one
> converged password sign-in with identifiers as configuration, and the password policy), T34.6a
> (registered user preferences, and what may never be silenced) and T34.6b (the two-phase email
> change). `docs/authorization.md` carries the reasoning for each.
>
> Issues #37–#42 are the **product scope** and stay as written. This document is the **engineering
> cut**: each becomes several independently testable sub-tasks, numbered `T34.<n><letter>`.
>
> **The 2026-08-26 review changed four things.** Read `## Review, 2026-08-26` below before picking
> up any sub-task: two of them are largely built already, one cannot be built in this milestone at
> all, and one declares a permission that does not exist.

## Recap — goal (from → to)

- **From:** support cannot see what a customer sees, cannot end a compromised session, and cannot
  answer "where was my account signed in from" without a database console. Sign-in is fixed at build
  time — customers get email OTP or Google, admins get an argon2 password, and those are two
  separate code paths. The user record's shape is fixed with it.
- **To:** an operator can safely act as a customer with the constraints enforced server-side;
  sessions are visible and revocable from both sides; the identifier set, method set and password
  policy are configuration the server describes; and an instance adds the profile fields its market
  needs without a migration.

**Effort:** L. **Deps:** M20 (the security surface this builds on), M26 (developer tier),
**M33 T33.1a–d** (impersonation and per-role fields both key off real roles and `Role.level`),
**M35 T35.1** (T34.5 draws its field types from the shared registry).

## What the Quark precedent actually shows

**The anti-pattern, measured.** `Modules/Persons/Resources/ProfileFields/` contains **42 field
classes**, each extending `ProfileFieldAbstract` with a ~9-method contract (`title`, `slug`, `form`,
`validationRule`, `mutators`, `corrections`, `setMetaData`, `addForceResource`, …). The
`create_persons_table` migration declares **67 columns**. The class names give the game away —
`CodeMelliProfileField`, `EconomyCodeProfileField`, `BirthDivisionProfileField`,
`DivorcedAtProfileField`, `DeathAtProfileField`, `EduLevelProfileField`: one market's requirements,
frozen into code and shipped to every deployment. **This is exactly what T34.5 exists to avoid.**
Fields are data; field _types_ are the registry.

**The good idea in the same module.** `persons_fields` gets the model right where the classes get it
wrong:

| Column           | What it does                     | Why we want it                                                                              |
| ---------------- | -------------------------------- | ------------------------------------------------------------------------------------------- |
| `involved_roles` | which roles the field exists for | field presence is per role, not global                                                      |
| `required_roles` | which roles **must** fill it     | 🔑 presence and obligation are **separate** — #41 does not make this distinction and should |
| `is_unique`      | uniqueness as a field property   | a national ID or licence number needs a real constraint, not a convention                   |
| `panel` / `form` | which surface it appears on      | the same field behaves differently at registration vs in the operator's editor              |
| `order`          | display order                    | ordering is data                                                                            |

**Login history.** `persons_logins` records `user_id, username, ip, browser, os, agent, passed_auth,
passed_2fa`. Two things to take: `username` is stored **separately from `user_id`**, so a failed
attempt against a non-existent account is still recorded; and the two booleans record _how far_ an
attempt got. **Our `LoginAttempt` is already richer** — it has `failureReason`
(`bad_password|unknown_account|inactive|twofa_failed|locked|rate_limited`), `method`, `context`, `ip`,
`userAgent`. So T34.3 is a **read surface over data we already capture**, not new capture. That is a
real scope reduction against what #39 implies.

**Impersonation.** `Modules/Auth/Services/Impersonate.php` marks the session with a token **prefix**
(`const PREFIX = "eyJ0eXAiimp"`). Crude, but the instinct is right: the session must be
self-identifying. We take the instinct and implement it as an explicit claim plus a response marker,
not a magic string.

## Entry criteria

- [x] M33 T33.1a–T33.1d merged — roles are rows and `Role.level` exists. **Done** (M33 closed
      2026-08-26, zero open issues).
- [ ] M35 T35.1 merged, or T34.5 deferred until it is. **T34.5 must not invent a fifth field system.**
      ⚠️ **Unsatisfiable inside M34** — T35.1 is itself five sub-tasks in a LATER milestone. See the
      review below; this is the finding that decides the milestone's shape.
- [x] Owner approves this breakdown. **Done.**

## Exit criteria — the milestone DoD

1. An operator can impersonate a customer; the fact is unmistakable in every response and audit row;
   the session cannot perform destructive or credential-changing actions.
2. Operators and customers can both see active sessions and end them.
3. The identifier set, method set and password policy are configuration, described by the server,
   and turning a method off makes it unusable **at the endpoint**.
4. An instance defines profile fields per role from the API — validated, localised, and searchable
   where declared.
5. Changing an email address can never lock a user out.
6. Green gate on every commit; no AI trace.

## Review, 2026-08-26 — before starting

The breakdown was written before M33 shipped. Re-read against the code, most of it holds: every
"current state" claim about `RefreshToken`, `LoginAttempt`, `expectNoPii` and the verification
machinery is still accurate. Four things are not, and they are the ones that decide what to build.

### 1. T34.5 cannot be built in this milestone (scope)

Its entry criterion is M35 T35.1, and T35.1 is **five sub-tasks** (T35.1a–e, two of them
`effort::L`, including a migration and a parity suite) in a milestone that comes AFTER this one. So
M34 as scoped cannot finish. Three ways out, and only one of them is honest:

- **Move T34.5a–c into M35, after T35.1.** M34 becomes twelve sub-tasks. Recommended: the
  dependency is real, and the field registry is where profile fields belong anyway.
- Pull T35.1 forward into M34 — roughly doubles the milestone.
- Build T34.5 on its own validator — **rejected by this document's own reasoning**: it is exactly
  how the fifth field system starts.

IDEA-34.5 (profile completeness) and IDEA-34.6 (field groups as tabs) both depend on T34.5 and
follow it wherever it goes; their "target M34" is wrong either way.

### 2. `users.impersonate` is not a permission that can be declared

T34.1b names it, and it cannot exist as written. `impersonate` is not one of the fifteen verbs in
`src/services/authz/actions.ts`, and the `users` resource in the catalog declares
`[...CRUD, "block", "export", "report"]`. `assertDeclaredPermissions` fails the BOOT with the
endpoint named — which is the guard working, but it means T34.1b starts with a decision:

- add `impersonate` to the action vocabulary (a sixteenth verb, and the vocabulary was deliberately
  taken from Quark's proven set rather than grown ad hoc); or
- reuse `users.block` — wrong meaning; or
- model it as its own resource (`impersonation.create`), which is what the two-capability split for
  organisations/memberships did when "administering the record" and "administering who may act"
  turned out to be different rights.

The third reads best against the existing precedent. It is a decision, not a detail.

### 3. T34.2 and T34.3 are largely BUILT (scope)

The document says session revocation "is not exposed as a directory operation" and that login
history is exposed to neither side. Both were true when it was written and are false now — M20
shipped all of it:

| Endpoint                                   | Status                                                  |
| ------------------------------------------ | ------------------------------------------------------- |
| `GET /me/security/sessions`                | **exists** — paginated, with the current-session marker |
| `DELETE /me/security/sessions/:id`         | **exists** — 404 on somebody else's id                  |
| `POST /me/security/sessions/revoke-others` | **exists** — returns the count revoked                  |
| `GET /me/security/login-history`           | **exists** — the exact shape T34.3a describes           |

T34.2a AC1, AC4 and AC5 are already satisfied. AC2 ("one session per chain") is satisfied _by
construction_ — rotation revokes the old row and the query filters `revokedAt: null` — but is
untested, and "true by construction" is precisely the claim this repo has learned to pin.

**What actually remains:**

- the **operator** side of both (`GET /admin/users/:id/sessions`, operator revocation),
  permission-gated, audited, notifying the customer;
- the chain assertions (T34.2a AC2, T34.2b AC5 — revoking the head must revoke descendants);
- T34.3a's _other half_: composing audit events into the feed, localised labels, GDPR export.

T34.2a and T34.2b are **S**, not M. T34.3a stays **S** but is a different S than the one described.

### 4. Three rules now exist that this breakdown does not mention

Every new list endpoint in M34 — the operator session directory, the activity feed — is subject to
meta-tests that did not exist when these ACs were written. A task that ignores them fails the gate
for a reason its ACs never named:

- **#531** — a list carries `total`/`page`/`pageSize`, or names itself in `EXEMPT` with a reason.
- **#544** — a list declares what it can be sorted and bounded by, **and its handler forwards it**.
- **#545** — a response carrying an actor id carries the actor object, and the actor shape is a
  CLOSED set. This bites the operator session directory directly: it is a surface about a person.

Add these to each affected task's DoD rather than discovering them at the gate.

### 5. Smaller corrections

- **T34.1b's level guard is already built.** #154 shipped `assertMayImpersonate(actor, target)` in
  `src/services/authz/guards.ts` — strictly-below, and the install tier never impersonable. The
  sub-task is ticked; do not invent a second ranking.
- **T34.1d AC4 now has a second case.** It says the session must die when the operator's grant is
  _revoked_. Since #150 a grant can also **expire**, and a time-bounded `users.impersonate` that
  lapses mid-session must end it too. Same rule, second door.
- **T34.4a must classify its settings group.** #153 made settings overridable per organisation on an
  **opt-out** basis, so a new group is tenant-overridable _by default_. Sign-in configuration per
  tenant is a security decision nobody has made — the group belongs in `INSTANCE_ONLY_GROUPS` in
  `src/services/settings/setting-overrides.ts` when T34.4a creates it, and the pinned-keys test in
  `test/unit/setting-overrides.test.ts` will fail until it is. The same goes for T34.4c's password
  policy. This is the opt-out risk landing in the very next task, exactly as flagged.
- **T34.6a is a different layer from #153.** A preference is one PERSON's opt-out; the settings
  overlay is one ORGANISATION's recipient list. `notify()` now takes an `organization`; the
  preference registry sits on top of it, and neither replaces the other.
- **T34.6a must not re-home `User.locale` / `panelLocale`.** Those columns exist and are read by
  locale negotiation; the preference registry is for choices that do not already have a home.
- **T34.2a's "location hint" has no sub-task and no source.** The geo lookup is IDEA-34.3, which is
  unapproved and itself depends on #4 (backlog, low priority). Either drop it from the target state
  or defer it explicitly — as written the task promises something nothing delivers.

### Decisions taken, 2026-08-26

All four settled by the owner at the end of this review.

**T34.5 moves to M35**, after T35.1. The dependency was real and forking a validator was the one
option the breakdown itself rules out. M34 is twelve sub-tasks and can finish. IDEA-34.5 and
IDEA-34.6 followed it.

**Impersonation gets its own resource: `impersonation`**, not a sixteenth verb on `users`. The
precedent is the `organizations` / `memberships` split — administering a record and administering
who may act in its name are different rights — and it leaves the fifteen-verb vocabulary, which was
taken from Quark's proven set rather than grown ad hoc, untouched.

**An impersonated session IS shown in the customer's own directory**, explicitly labelled. Hiding it
is what most products do and it contradicts the milestone's own thesis: the fact is supposed to be
unmistakable, and a directory that omits it is the one place the customer would look.

**The support-access notification is NOT opt-outable by the customer** — it is registered as a
non-suppressible security notice. The instance policy in T34.1d can still switch the whole event
off, but that is the owner's decision to record, not something a customer can silently lose.

---

## Task dependency order

```
T34.1a ─→ T34.1b ─→ T34.1c ─→ T34.1d
T34.2a ─→ T34.2b
T34.3a
T34.4a ─→ T34.4b ─→ T34.4c
T34.5a ─→ T34.5b ─→ T34.5c        (T34.5a needs M35 T35.1)
T34.6a
T34.6b
```

## Effort roll-up

Revised 2026-08-26 — see the review above for why T34.2 shrank and why T34.5 is bracketed.

| Group                            | Sub-tasks | Effort | Note                                    |
| -------------------------------- | --------- | ------ | --------------------------------------- |
| T34.1 impersonation              | 4         | L      | the level guard is already built (#154) |
| T34.2 session directory          | 2         | S      | was M — the customer half ships already |
| T34.3 login history              | 1         | S      | the login-attempt read ships already    |
| T34.4 sign-in as data            | 3         | L      |                                         |
| T34.5 profile fields             | 3         | L      | **blocked on M35 T35.1 — see review**   |
| T34.6 preferences + email change | 2         | M      |                                         |
| **Total, without T34.5**         | **12**    | **L**  |                                         |

---

### T34.1a — The impersonation session `effort:M` · deps: M33 T33.1a

**Goal / why:** A session that acts as the customer while remaining permanently attributable to the
operator who started it. This sub-task is the token and its lifecycle only — the guards follow — so
the session type can be proved in isolation before anything can start one.

**Personas:** 🔒 Security (an impersonation bug is an account-takeover bug) · 🌐 API

**Current state:** Nothing. `src/services/auth/token.service.ts` issues `{ userId }` access tokens
and a refresh pair; `src/services/security/session.service.ts` manages sessions; there is no way to
act as another user.

**Target state:** An impersonation access token carrying `userId` (the subject) **and**
`impersonatorId`, with a short non-renewable TTL. It cannot be refreshed. `/auth/me` reports the
session as impersonated and names the operator.

**Affected files (likely):** `src/services/auth/token.service.ts`, new
`src/services/auth/impersonation.service.ts`, `src/plugins/auth.plugin.ts`,
`src/controllers/auth/me.controller.ts`.

**Sub-tasks:**

- [x] Token shape with `impersonatorId`; short TTL from a named constant, not a literal
      (`IMPERSONATION_TOKEN_TTL`, 10m — shorter than the ordinary access token).
- [x] `authenticate` populates `request.impersonatorId` alongside the subject; so does
      `authenticateOptional`.
- [x] `/auth/me` reports `impersonated` — **always present** — and names the operator in the shared
      closed actor shape (#545), so the customer learns a human is in their account without
      learning that human's email.
- [x] Refusal to refresh. Two layers: no refresh token is issued at all, and `POST /auth/refresh`
      refuses outright when the access cookie is an impersonation, because the operator's own
      refresh cookie is still in their browser and rotating it would silently end the visit.
- [x] `impersonatorId` added to `ALLOWED_CLAIMS` deliberately — the source guard in
      `auth-token-shape.test.ts` found the new signing site the moment it was written.

**Left for T34.1b:** `authenticateAdmin` currently accepts an impersonation token. Nothing can mint
one yet, so there is no reachable hole — but the endpoint that starts an impersonation must settle
whether an impersonated session may reach `/admin` at all, before it becomes reachable.

**Acceptance Criteria (AC):**

1. Given an impersonation token, when it authenticates, then the request resolves as the customer and
   `request.impersonatorId` is the operator.
2. Given `/auth/me` on an impersonated session, then it reports the session as impersonated and names
   the operator.
3. Given an impersonation token presented to `POST /auth/refresh`, then it is refused — it cannot be
   traded up into a long-lived normal session.
4. Given the TTL elapsing, then the token stops authenticating.
5. Given a normal session, then `/auth/me` reports `impersonated: false` and no operator — the flag is
   always present, so a client cannot mistake absence for "not impersonated".
6. Given the token, then it carries no roles, permissions or capabilities (the M33 T33.4d rule).

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] The token-shape assertion extends the existing allow-list test
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** AC5 matters more than it looks — an always-present boolean is what stops a client
rendering an impersonated session as normal.

**Risks / edge cases:** the refresh path is the one that turns a 15-minute tool into a permanent
account takeover. Test it explicitly.

---

### T34.1b — Start/stop, step-up and the privilege guard `effort:M` · deps: T34.1a

**Goal / why:** Who may start one, and against whom. An unattended admin session must not be able to
begin impersonating.

**Personas:** 🔒 Security · 🎨 Admin experience

**Current state:** Step-up exists (`src/services/security/step-up.service.ts`, the `/admin` preHandler
wall). `Role.level` arrives with M33 T33.1a.

**Target state:** `POST /admin/users/:id/impersonate` requiring a dedicated permission **and** a fresh
step-up; `POST /auth/impersonate/stop` returning the operator to their own session. Impersonating an
equal-or-higher `level` is refused; a developer is never impersonable.

**Affected files (likely):** `src/routes/admin/users.routes.ts`, `src/routes/auth/`,
`src/services/auth/impersonation.service.ts`.

**Sub-tasks:**

- [x] Start/stop endpoints, behind **`impersonation.create`** (owner, 2026-08-26). Its own resource
      in `catalog.ts`, plus the `impersonation:manage` capability and a migration granting it —
      a deployed instance runs `migrate deploy` and may never run the seed. **Not** granted to
      `support`: they are who this is for, but T34.1c's denylist does not exist yet.
- [x] Fresh step-up requirement — an UNCONDITIONAL wall (`buildFreshStepUpGuard`), not the
      policy-driven one. The existing guard applies only where 2FA policy is `required`, and
      "an unattended session started an impersonation" is exactly what that latitude would let
      through.
- [x] Level comparison guard — **already built** (#154): `assertMayImpersonate(actor, target)` in
      `src/services/authz/guards.ts`. `Role.level`, strictly below, install tier never. Called, not
      re-invented.
- [x] Stop restores the operator's own session cleanly. Only the ACCESS cookie is replaced when a
      visit starts, so the operator's refresh cookie survives it and `stop` rotates it in one call.
- [x] **An impersonated session cannot reach `/admin` at all.** The hole T34.1a flagged, closed at
      the request where it first became reachable. The sharp case is an admin SUBJECT ranked below
      the operator — without this, the session would carry real panel access.
- [x] Early termination for a stateless token: a per-OPERATOR stop marker
      (`src/lib/cache/impersonation-cache.ts`). All three ways an impersonation must end mean
      "everything this person is doing as somebody else stops now", so one marker answers all
      three and T34.1d reuses it. It fails **CLOSED** — the safe wrong answer to "has this been
      stopped?" is yes.

**Acceptance Criteria (AC):**

1. Given an operator with the permission and a fresh step-up, when they start impersonation, then
   subsequent requests resolve as that customer.
2. Given no fresh step-up, then starting is refused with the step-up challenge, not a plain 403.
3. Given an operator whose role level is ≤ the target's, then it is refused.
4. Given a developer as the target, then it is always refused, regardless of the actor's level.
5. Given stop, then the operator's own session works again and the impersonation token is dead.
6. Given an actor without `users.impersonate`, then 403 even with a fresh step-up.
7. Given a target that does not exist, then 404 — and the same shape as any other unknown user, so it
   is not an existence oracle.

**Definition of Done (DoD):**

- [ ] All ACs verified, each guard with a positive and negative case
- [ ] 🔒 Security review recorded on the MR
- [ ] Green gate; no AI trace

**Test notes:** write the refusals first; they are the feature.

**Risks / edge cases:** "equal level" must be refused, not just "higher" — two super-admins
impersonating each other defeats attribution.

---

### T34.1c — The action denylist `effort:M` · deps: T34.1b

**Goal / why:** An impersonated session must never do the things that only the account holder should:
change credentials, change the recovery channel, delete the account, or start another impersonation.

**Personas:** 🔒 Security · 🧪 QA (the negative cases **are** the feature)

**Current state:** No denylist exists because impersonation does not.

**Target state:** One enforced hook, plus a meta-test listing every route it covers, so a route added
later is either covered or the suite fails.

**Affected files (likely):** `src/plugins/` (the denylist hook), `test/endpoint/_meta/conventions.test.ts`.

**Sub-tasks:**

- [x] Declared as data in `src/plugins/impersonation-denylist.ts`: a PREFIX plus a named list.
      Every mutation under `/me/security` is denied with **no exemptions** — that surface is
      entirely things only the account holder should do, and a route added there next year is
      covered before it is written. The named entries are the ones outside it, each with a reason.
- [x] One instance-level `onRequest` hook. It verifies the token itself rather than reading
      `request.impersonatorId`, for two reasons that both matter: an instance-level hook runs
      BEFORE a route's own guards, so the field is not populated yet; and refusing there means
      refusing before the body is parsed, which is what BUG-AUTH-01 settled for the capability gate.
- [x] `test/endpoint/_meta/impersonation-denylist.test.ts` — the rule. It reads the generated
      endpoint inventory, so the corpus is every route the app serves rather than the ones somebody
      remembered. A credential-shaped mutation is denied, or named with the reason it is safe.
- [x] The refusal is AUDITED with both identities. An attempt to reach a customer's credentials
      from a support session is exactly what somebody would look for later.

**Two things the rule surfaced.** `POST /admin/auth/logout` and `PATCH /admin/users/:id/email` are
credential-shaped and NOT in the denylist — they are closed one layer up, by `/admin` being shut to
an impersonated session. That is recorded in the meta-test as a structural claim with its own
assertion, rather than as two silent exemptions.

**And one that is not obvious:** `POST /auth/logout` is denied. It revokes the refresh token it is
presented with, and during a visit that cookie is the OPERATOR's — logging out "as the customer"
would destroy the operator's own session and leave the impersonation running until its TTL. The
refusal names `POST /auth/impersonate/stop` as the way out.

**Acceptance Criteria (AC):**

1. Given an impersonated session, when it attempts a password change, an email change, a 2FA change,
   account deletion, or a nested impersonation, then each is refused with a keyed 403 — **asserted
   per action, not once**.
2. Given the same actions on a genuine customer session, then they succeed — the denylist applies
   only to impersonation.
3. Given a new route matching the credential-changing shape and not in the denylist, then the
   meta-test fails and names it.
4. Given a denylisted refusal, then the audit row records both identities.

**Definition of Done (DoD):**

- [ ] All ACs verified; one test per denylisted action
- [ ] Meta-test with a violating fixture, following the T30.6 convention
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** enumerate the denylist from the route table rather than hand-listing it, so the test
and the hook cannot disagree.

**Risks / edge cases:** the forgotten route is the vulnerability — hence the meta-test rather than a
review checklist.

---

### T34.1d — Audit, notification and automatic termination `effort:M` · deps: T34.1c

**Goal / why:** Attribution and the customer's right to know. An impersonation that leaves no trace
is indistinguishable from a compromise.

**Personas:** 🔒 Security · 🔔 Notifications · 🛡️ Ops

**Current state:** `src/services/audit/audit.service.ts` records actor + action. The notifications
engine is live with `notify(eventKey, context, options)`.

**Target state:** Every write during an impersonated session records **both** identities and is
distinguishable from a genuine customer action. The customer is notified per an instance policy
setting. The session terminates on operator logout, on the operator's permission being revoked, and
at TTL.

**Affected files (likely):** `src/services/audit/audit.service.ts`,
`src/services/notifications/events/*`, `src/services/security/session.service.ts`.

**Sub-tasks:**

- [x] `AuditLog.impersonatorId`, nullable — and **the null is the flag**. `actorId` stays the
      account the request resolved as, so a customer's own history reads correctly either way;
      the new column adds who is ANSWERABLE. Collapsing the two would have made a support action
      look like the customer's own, which is the one thing this milestone exists to prevent.
- [x] It is read from a **request context** (`src/lib/request-context.ts`, AsyncLocalStorage), not
      threaded through call sites. Seventeen modules write audit rows and most have no `request` in
      scope; an `impersonatorId` parameter would work until the eighteenth, and the eighteenth is
      the one that quietly records a support action as the customer's own.
- [x] 🔔 `account.support_access`, in the customer's own language, gated by
      `impersonation_notify_customer` (default ON) — and the setting is classified **instance-only**
      under #153's opt-out model, because a tenant lowering it would be lowering it for accounts
      the instance is answerable for. When it is off, the DECISION is written onto the start row:
      "the customer was not told" is a fact with a reason, not a silence.
- [x] Termination on operator logout — both logout paths, resolving the operator from whichever of
      the two identities the route has, since `POST /auth/logout` carries no auth guard.
- [x] Termination on permission revocation **and on expiry** (#150). The operator's right is
      re-checked from rows on EVERY request of the session, so losing it lands on the next one
      rather than at the next expiry — the M33 T33.1b rule applied to a session rather than a route.
      Losing the right to impersonate is not losing your account, and a test pins that too.
- [x] Audit on start and on stop, in a consistent shape: START is the operator's own act (made from
      their own session, impersonator null); STOP and everything else inside the visit read as the
      customer's request with the operator answerable.

**Acceptance Criteria (AC):**

1. Given any write during impersonation, then the audit row records the customer **and** the
   responsible operator, and is distinguishable from a genuine customer action.
2. Given the notification policy enabled, then the customer receives "your account was accessed by
   support" in **their own** locale; disabled, then no notification and the decision is recorded.
3. Given the operator logging out, then the impersonated session stops working immediately.
4. Given the operator's impersonation grant revoked mid-session, then it stops working on the
   next request — this is the M33 T33.1b cache-invalidation rule applied.
   4b. Given that grant **expiring** mid-session (#150), then it stops working just the same. Since
   time-bounded grants there are two ways to lose a right, and a session that survived one of them
   would be a hole with a date on it.
5. Given start and stop, then each is audited.

**Definition of Done (DoD):**

- [ ] All ACs verified, including the two live-termination cases
- [ ] The notification asserted end to end
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** AC4 depends on M33's invalidation being explicit rather than TTL-based; if that
slipped, this test catches it.

**Risks / edge cases:** the notification is itself a disclosure decision — an instance may have a
legitimate reason to disable it, so it is a policy, not a constant.

---

### T34.2a — Session directory `effort:S` · deps: none

> **Revised 2026-08-26.** Re-cut from M to S: the CUSTOMER half already ships. What is left is the
> operator side and the chain assertion.

**Goal / why:** Both sides can see where an account is signed in. Today only the customer can.

**Personas:** 🔒 Security · 🎨 Admin experience

**Current state:** `GET /me/security/sessions` **exists** (M20) — paginated, adopting #544's list
contract, and it already marks the caller's current session by comparing the refresh-token hash.
`RefreshToken` carries `userAgent`, `ipAddress`, `expiresAt`, `revokedAt` and the rotation chain
(`replacedByTokenId`); the listing filters `revokedAt: null` and rotation revokes the row it
replaces, so one-row-per-chain holds **by construction and is untested**. There is no operator-side
equivalent.

**Target state:** `GET /admin/users/:id/sessions` alongside the existing customer endpoint, returning
live sessions with device, IP, created/last-seen and a current-session marker.

**Not in scope:** the location hint. It needs a geo source (IDEA-34.3, unapproved, itself waiting on
#4). Deferred explicitly rather than promised.

**Affected files (likely):** `src/services/security/session.service.ts`,
`src/routes/auth/me-security.routes.ts`, `src/routes/admin/users.routes.ts`.

**Sub-tasks:**

- [x] Derive the live-session list from the refresh-token chain (head rows only). **Shipped in M20**
      — the query filters `revokedAt: null`, which is what collapses a chain to its head.
- [x] Mark the caller's current session. **Shipped in M20.**
- [x] `GET /admin/users/:id/sessions`, behind `users.view` and AUDITED — knowing where somebody is
      signed in is the kind of look that should leave a trace, the same reasoning that made a
      cross-organisation READ auditable in M33 T33.5b. It calls the customer's own listing rather
      than querying again: a parallel query would be a second definition of "a live session".
- [x] AC2 pinned. A test rotates a refresh token and asserts the list stays at one.
- [x] #545: the operator endpoint carries the subject as an actor object. #531 and #544 satisfied.
- [x] **AC1b** (owner, 2026-08-26): a live support visit APPEARS in the customer's own directory,
      labelled `kind: "support"` and naming the operator. There is no row to list — the token IS
      the session — so it is reconstructed from the `impersonation.start` audit row, bounded by the
      token's own lifetime and filtered by the same live-check every request makes. A visit the
      operator stopped stops being shown.
- [x] `kind` is present on an ORDINARY session too, for the reason `impersonated` is present on an
      ordinary `/auth/me`: absence must never be how a client learns "no".

**Its own route file.** `src/routes/admin/user-sessions.routes.ts`, not beside the impersonation
endpoints they were written with — a route file is owned by one lane, and support sessions (T30.69,
L3) and the user directory are different ones. Sharing a file would stop two lanes running
concurrently for a cosmetic saving.

**Acceptance Criteria (AC):**

1. Given a user signed in from three devices, then `/me/sessions` returns three, and exactly one is
   marked current.
   1b. Given an impersonated session on the account, then it APPEARS in the customer's own directory,
   explicitly labelled as support access (owner, 2026-08-26). Hiding it contradicts the milestone's
   thesis, and the directory is the one place a customer would look.
2. Given a rotated refresh chain, then the list shows one session per chain, not one per rotation.
3. Given the operator endpoint, then it requires its permission, is audited, and never returns token
   material — `expectNoPii` asserts it.
4. Given a revoked or expired session, then it is absent.
5. Given another user's id on `/me/sessions`, then it is not addressable at all.

**Definition of Done (DoD):**

- [ ] All ACs verified; `expectNoPii` on both endpoints
- [ ] #531 pagination, #544 list contract **with handler forwarding**, #545 actor shape — all three
      meta-rules satisfied by the new operator endpoint
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** AC2 is the one that needs the rotation chain exercised — reuse the refresh test's
setup.

**Risks / edge cases:** listing one row per rotation makes a normal account look compromised. Collapse
by chain.

---

### T34.2b — Forced sign-out `effort:S` · deps: T34.2a

> **Revised 2026-08-26.** Re-cut from M to S: the customer half already ships.

**Goal / why:** Seeing a compromised session is only useful if you can end it.

**Personas:** 🔒 Security · 🎨 Admin experience · 🔔 Notifications

**Current state:** `DELETE /me/security/sessions/:id` and `POST /me/security/sessions/revoke-others`
**both exist** (M20); the first 404s on an id that is not the caller's, the second returns the count.
Neither is available to an operator, neither notifies, and neither asserts that revoking a head
revokes its descendants.

**Target state:** Revoke one session or all-but-current, from both sides, with the customer notified.

**Affected files (likely):** `src/services/security/session.service.ts`, the two route files above.

**Sub-tasks:**

- [x] `DELETE /me/sessions/:id` and `POST /me/sessions/revoke-others`. **Shipped in M20** at
      `/me/security/sessions*`.
- [x] `DELETE /admin/users/:id/sessions/:sessionId` and `POST /admin/users/:id/sessions/revoke-all`,
      behind `users.edit`, audited, notifying the customer. Both reuse the customer's own
      revocation: a second implementation would be a second answer to "is this session dead", and
      the one that disagreed would be the one nobody tested.
- [x] 🔔 `account.session_revoked`. Being signed out by somebody else looks exactly like a
      compromise from the inside, and an unexplained sign-out is how a support action becomes a
      support ticket.
- [x] **AC5 — the chain, and it was a real hole.** Revoking by id alone loses a race with an
      ordinary refresh: an operator lists sessions, the customer's browser rotates row X into Y
      (revoking X), the click lands on X, and the operator is told the session is dead while Y is
      live. Revocation now walks FORWARD along `replacedByTokenId`. A row rotation revoked a moment
      ago is not a 404 — turning the race into a confusing error would be a worse fix than the bug.
- [x] "Revoke others" has no operator equivalent, deliberately: an operator holds none of the
      customer's sessions to keep, and pretending otherwise would leave one alive with nobody able
      to say which.

**The test for AC5 was vacuous first.** Proving the descendant was alive by refreshing it CONSUMED
it — rotation revokes the token presented — so the final assertion passed for the wrong reason and
agreed with the head-only implementation. Caught by the probe, not by review. The liveness check
reads the row instead.

**Acceptance Criteria (AC):**

1. Given a revoked session, then its refresh token fails **immediately** and its access token fails
   at latest on expiry — the documented window is stated and tested.
2. Given revoke-others, then every session except the caller's is ended and the caller stays signed in.
3. Given an operator revoking a customer's session, then it is audited and the customer is notified in
   their locale.
4. Given a session id belonging to another user, then 404 — not 403, so it is not an existence oracle.
5. Given revocation, then the whole rotation chain is revoked, not just the head.

**Definition of Done (DoD):**

- [ ] All ACs verified, including the access-token window
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** state the access-token window explicitly in the test name — "revoked refresh fails
now, access fails within 15m" — so the guarantee is legible.

**Risks / edge cases:** revoking the head but not the chain leaves a usable descendant.

---

### T34.3a — Customer-visible security activity `effort:S` · deps: none

**Goal / why:** Show the user what happened to their account. **This is a read surface over data we
already capture** — the scope is smaller than #39 implies.

**Personas:** 🔒 Security · 📊 Product · 🌍 i18n

**Current state:** `LoginAttempt` already records `email`, `userId`, `success`, `failureReason`
(`bad_password|unknown_account|inactive|twofa_failed|locked|rate_limited`), `method`
(`password|otp|google|totp|recovery|webauthn`), `context`, `ipAddress`, `userAgent`, `createdAt`.
**`GET /me/security/login-history` already exposes it** (M20) — paginated, filtered through #544's
list contract, in exactly the shape this task describes. The AUDIT half is not exposed to the
customer, the labels are not localised, and none of it is in the GDPR export.

**Target state:** `GET /me/security/activity` — the login history joined with the relevant audit
events into one feed; `GET /admin/users/:id/activity` for operators, permission-gated and audited.
Retention configurable; included in the GDPR export.

> **Revised 2026-08-26.** Still `effort:S`, but a different S: the login-attempt read is done. What
> is left is the audit half, the localised labels, and the export. If the feed turns out to be
> nothing more than the existing endpoint plus labels, say so and shrink the task rather than
> building a second listing beside the first.

**Affected files (likely):** `src/services/security/login-attempt.service.ts`,
`src/routes/auth/me-security.routes.ts`, `src/services/account/gdpr-export.service.ts`.

**Sub-tasks:**

- [x] `GET /me/security/activity` composes the feed from `LoginAttempt` + the audit events on an
      **ALLOW-LIST**. The direction is the security property: the audit log is the instance's
      record, full of operator-internal acts and other people's ids, and a feed built by excluding
      what looked sensitive would leak the action nobody thought about.
- [x] Localised labels, including the REASON a sign-in failed, en + fa.
- [x] `GET /admin/users/:id/activity`, behind `users.view` and audited — the same composition, not
      a second query, so an operator on a support call is looking at exactly what the customer is
      describing.
- [x] Retention: ONE policy. The prune worker deletes login attempts on
      `security_log_retention_days`; the audit half is bounded by the same number at read time
      rather than by a second job.
- [x] **AC6 as a property, not a filter.** The feed carries no email address at all — not even the
      caller's own. They know it, printing it adds nothing, and a feed that printed an address
      would be one refactor away from printing the wrong one. Scoped by USER ID, so an attempt
      recorded against a mistyped address has no way in.
- [ ] ⚠️ **AC5 (GDPR export) NOT satisfiable — the export does not exist.** The breakdown names
      `src/services/account/gdpr-export.service.ts`; the codebase has GDPR _erasure_ and three
      ADMIN CSV exports, and no way for a person to obtain their own data. Filed as **#547**
      against Backlog with the scope it actually needs. Nothing here was faked to look satisfied.

**Acceptance Criteria (AC):**

1. Given a user with sign-ins, failures, a new device and a 2FA change, then the feed returns all of
   them in order with localised labels.
2. Given the feed, then it contains only the caller's events — asserted with a two-actor test.
3. Given `?locale=fa`, then labels are Farsi.
4. Given the retention setting, then events older than it are absent, and the existing retention
   worker is the mechanism (not a second one).
5. Given the GDPR export, then the feed is included.
6. Given the feed, then it never exposes another account's address, even on a failed attempt against
   a mistyped address.

**Definition of Done (DoD):**

- [ ] All ACs verified; the two-actor ownership test present
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** AC6 is the subtle one — a failed attempt recorded against a typo'd address must not
surface in the typo'd account's feed.

**Risks / edge cases:** the feed is itself sensitive; it must be ownership-scoped, not merely
authenticated.

---

### T34.4a — The sign-in descriptor `effort:M` · deps: none

**Goal / why:** Let the client render the sign-in screen from the server's description instead of
hardcoding this instance's choices.

**Personas:** 🌐 API · 📊 Product · 🔒 Security

**Current state:** Customer sign-in is email OTP (`src/services/auth/otp.service.ts`) plus Google;
admin sign-in is argon2 password (`admin-auth.service.ts`) — a separate path. `OtpChannel` has
`EMAIL` and `SMS`, SMS wired but unused. No endpoint describes any of it.

**Target state:** `GET /auth/config` returning accepted identifiers, offered methods, whether
registration is open, the password policy for client-side hinting, the captcha requirement and the
enabled social providers.

**Affected files (likely):** new `src/routes/auth/config.routes.ts`,
`src/services/settings/auth-settings.ts`, `src/models/auth/*.schemas.ts`.

**Sub-tasks:**

- [x] The `auth` settings group, named in `INSTANCE_ONLY_GROUPS` (#153) — a tenant widening how
      people sign in would be widening it for accounts the instance is answerable for, and the
      CAPTCHA secret lives in that group.
- [x] `GET /auth/config`, public and rate-limited, in its own route file as the breakdown
      specified. **None of the keys is seeded**, so a default instance has no rows and the
      descriptor reports exactly what the server already does — AC1 is satisfied by construction
      rather than by care.
- [x] AC5 by having nowhere to disagree: `DEFAULT_PASSWORD_MIN_LENGTH` is ONE definition, read by
      the request schema and by the descriptor. The test submits a password one character short
      and asserts the `REQUEST_VALIDATION` code — the status alone cannot tell a length refusal
      from a wrong current password, and the second half asserts a long-enough password is NOT
      refused as a validation error, without which a server that refused everything would pass.
- [x] AC3: the CAPTCHA **provider name** is published and its secret is not. Two layers stop it —
      the service picks fields rather than spreading, and the response schema is closed so
      anything unpicked is stripped on the way out. A probe had to break BOTH before the test
      failed, which is the right number of layers for a secret.

**Bundle note.** `GET /auth/config` is in the `auth` area but is not a step in a sign-in: it is
public config a client reads before it knows anything. Claimed by id into T30.8 beside `GET /config/`
and `GET /settings/`, which also kept T30.14 inside the ten-endpoint cap. It has its own route file
so no two lanes end up sharing one.

**Acceptance Criteria (AC):**

1. Given the default instance, then the descriptor reports exactly today's behaviour — email OTP and
   Google for customers — so this task alone changes nothing.
2. Given a disabled method, then the descriptor omits it.
3. Given the descriptor, then it contains no secret: no client secrets, no pepper, no policy internals
   beyond what a client needs to hint.
4. Given an anonymous caller, then it is served (it is pre-authentication by nature) and rate-limited.
5. Given the password policy, then the described rules are the ones the server enforces — asserted by
   a test that submits a password violating each described rule.

**Definition of Done (DoD):**

- [ ] All ACs verified; `expectNoPii` on the descriptor
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** AC5 is what stops the descriptor drifting into decoration.

**Risks / edge cases:** a public pre-auth endpoint is a fingerprinting surface; rate-limit it and keep
it free of instance-identifying detail beyond what the login screen needs.

---

### T34.4b — Identifiers and methods as configuration `effort:L` · deps: T34.4a

**Goal / why:** Make the descriptor honest: turning a method off must make it unusable at the
endpoint, not merely hidden.

**Personas:** 🔒 Security (every option is an authentication path) · 📊 Product

**Current state:** Email is the only identifier. Two hardcoded method paths.

**Target state:** Identifier set (email, phone, username) each independently enabled with its own
uniqueness and normalisation rule; method set (one-time code per channel, password, social, passkey)
each independently enabled, with the second-factor policy composed on top.

**Affected files (likely):** `src/services/auth/*`, `prisma/schema.prisma` (identifier columns +
uniqueness), `src/plugins/`.

**Sub-tasks:**

- [x] `src/services/auth/identifiers.ts` — ONE `normalise` per type, called by the write path and
      the lookup path. The breakdown named the risk in as many words, and the answer is a function
      rather than a convention: store `Ali` and look up `ali` and the account is unreachable; store
      both and the unique index holds two rows a human considers one person. `username` is a new
      nullable unique column; `phone` already existed.
- [x] Enforcement **at the endpoint** via `assertMethodEnabled`, on both halves of the OTP flow —
      a code issued while the method was on must not still be spendable after it was turned off.
      A misconfigured setting FALLS BACK rather than locking everybody out: a string nobody can
      parse must not be able to close the door.
- [x] `POST /auth/password`, **off by default**. Giving every existing instance a second way into
      every customer account on upgrade would be a security change wearing a feature's clothes.
- [x] **Converged**: `src/services/auth/password-login.ts` is the one password sign-in, and
      `loginAdmin` is now a thin wrapper over it. The context decides who is ELIGIBLE and which ops
      notifications fire; it decides nothing about the checks. The lockout, the anti-automation
      gate, the enumeration-blunting comparison and the second factor apply identically — a
      customer account is not a less important account, it is the one with the order history in it.

**AC5 held.** The only test changed in this task was `auth-config.test.ts`, which is T34.4a's own
from this branch. Every pre-existing auth suite passed unmodified, and the probe that removed the
second factor from the shared path failed `two-step-login` and `step-up` — the pre-existing
integration suites — as well as the new one.

**One honest limitation.** Enabling `phone` makes an account reachable by phone for the PASSWORD
method. One-time codes by phone need an SMS sender, and `OtpChannel.SMS` is in the enum wired to
nothing — so the descriptor still reports `channels: ["email"]` for `otp`, which is true. Sending
codes by SMS is a separate piece of work, not a line in this one.

**Acceptance Criteria (AC):**

1. Given a disabled method, when it is invoked directly at its endpoint, then it is refused — not
   merely absent from the descriptor.
2. Given phone enabled as an identifier, then sign-in by phone works and the number is normalised
   consistently on write and on lookup.
3. Given two identifiers enabled, then a user may hold both and either resolves to the same account.
4. Given an identifier disabled after accounts exist with it, then those accounts remain reachable by
   their other identifiers and the documented behaviour is tested.
5. Given the converged resolver, then the existing admin password path and customer OTP path behave
   exactly as before — the pre-existing auth suites pass unmodified.
6. Given a second factor required by policy, then it composes on top of **every** enabled method.

**Definition of Done (DoD):**

- [ ] All ACs verified; the pre-existing auth suites unmodified and green
- [ ] Green gate; 🔒 security cleared; 🔒 review recorded on the MR
- [ ] No AI trace

**Test notes:** AC5 is the regression net for a change that touches the most sensitive path in the
system. Do not modify the existing auth tests to make this pass.

**Risks / edge cases:** identifier normalisation mismatches between write and lookup create
duplicate accounts or unreachable ones. Normalise in one place.

---

### T34.4c — The password policy object `effort:M` · deps: T34.4b

**Goal / why:** One policy, enforced server-side, described to the client, shared by the admin and
customer paths.

**Personas:** 🔒 Security · 📊 Product

**Current state:** Admin passwords are argon2-hashed with no declared policy object; there is no
customer password at all.

**Target state:** min/max length, character classes, breach-list check, expiry and reuse window —
enforced server-side; the admin path adopts it rather than keeping its own rules.

**Affected files (likely):** `src/utils/password.ts`, `src/services/auth/admin-auth.service.ts`,
`src/services/settings/auth-settings.ts`.

**Sub-tasks:**

- [x] `src/services/auth/password-policy.ts` — min/max length, character classes, breach list,
      reuse window and expiry, in the `auth` settings group which is already instance-only (#153).
      **Safe defaults means what the instance already did**: only the length rule is on. Classes,
      reuse and expiry switched on for every existing deployment at upgrade would lock people out
      to enforce a rule nobody chose. Every number is CLAMPED — a window nobody can satisfy is a
      lock-out with a policy's name on it.
- [x] Enforcement on every write, through ONE door (`acceptPassword`), with
      `test/endpoint/_meta/password-writes.test.ts` as the rule: nothing but the policy may call
      `hashPassword`. A caller that reached for it directly would get a perfectly valid hash and
      skip every rule — silently, because the password it set works fine.
- [x] Reuse window over a HASH history. No plaintext: a history of what people typed would be a
      breach waiting for a backup to leak, and would leak passwords they may still use elsewhere.
      It keeps the window rather than the archive, so a password that ages out becomes usable
      again — which is what a window means.
- [x] Expiry REFUSES the sign-in rather than warning about it. "You must change it" that still
      hands over a session is a policy nobody has to obey. Checked AFTER the password, so an
      expired account answers a wrong password exactly as an unknown one does and expiry is not
      an existence oracle.
- [x] The breach list is BUNDLED, and that is AC5's answer rather than a dodge: there is no network
      call in the password path, so there is no availability question. If an online provider is
      ever added it must fail **OPEN** — refusing to let somebody change their password because a
      breach service is down leaves them on the password that prompted them to change it.

**A bug the tests found.** `passwordChangedAt` was first set at the call site and silently dropped
by the repository's field whitelist — the update succeeded, the date stayed null, and expiry would
never have fired. The hash and the date are one fact, so the repository stamps them together now and
no caller can set one without the other.

**Acceptance Criteria (AC):**

1. Given a password violating any described rule, then it is refused with a keyed, localised error
   naming which rule — asserted per rule.
2. Given the reuse window, then a password within it is refused, and the history stores hashes only.
3. Given expiry, then the user is forced to change at next sign-in and cannot proceed without it.
4. Given the admin path, then it enforces the same policy object — no second rule set.
5. Given the breach check unavailable, then the documented degradation applies (fail-open or
   fail-closed) and it is a recorded decision, not an accident.

**Definition of Done (DoD):**

- [ ] All ACs verified, one per policy rule
- [ ] The breach-check degradation decision recorded
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** the reuse-history test must assert that only hashes are stored.

**Risks / edge cases:** a breach-list call in the sign-in path is a latency and availability
dependency. Decide fail-open vs fail-closed deliberately.

---

### T34.5a — Profile field definitions `effort:M` · deps: M35 T35.1

**Goal / why:** Let an instance collect what its market needs without a migration — and without
Quark's 42 classes and 67 columns.

**Personas:** 📊 Product (every white-label instance asks in week one) · 🗄️ Data · 🌍 i18n

**Current state:** `User` has a fixed column set. The content engine already validates JSON values
against a definition (`src/services/content/field-validation.ts`), but it is not applied to users.

**Target state:** `ProfileFieldDefinition` rows: key, **type drawn from the M35 registry**, label,
help, validation, options, required, unique, searchable, order, group. Values in a JSONB column on
`User` with GIN indexing.

**Affected files (likely):** `prisma/schema.prisma` + migration, new
`src/services/user/profile-fields/`, `src/services/user/profile.service.ts`.

**Sub-tasks:**

- [ ] Definition model + migration; JSONB value column + GIN index.
- [ ] Validation through the shared registry — **no new validator**.
- [ ] Admin CRUD for definitions.
- [ ] Unique and searchable enforcement with real indexes.

**Acceptance Criteria (AC):**

1. Given a definition using a registry type, then values validate by that type's rules with no
   field-specific code.
2. Given a field declared `unique`, then a duplicate value is refused with a keyed 409 and the
   constraint is enforced in the database, not only in the service.
3. Given a field declared `searchable`, then admin search matches on it and the query uses the index.
4. Given a definition deleted while values exist, then the documented behaviour applies (refuse, or
   orphan with a force flag) and is tested.
5. Given a definition whose type is not in the registry, then it is refused at write time.
6. Given the JSONB column, then reads do not degrade the user list endpoint's p95 beyond its budget.

**Definition of Done (DoD):**

- [ ] All ACs verified; no second validator introduced
- [ ] Perf record for the user list before/after
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** AC1 is the anti-Quark assertion — if it needs field-specific code, the design is wrong.

**Risks / edge cases:** unique-in-JSONB needs a real expression index; a service-level check races.

**Done, 2026-08-27**, on `feat/m35-field-registry` — it is M35's fifth surface, not M34's tail.

`ProfileFieldDefinition` rows; the answers in `users.metadata`, the JSONB bag whose first-migration
comment already promised "non-core profile fields added later ... so introducing one needs no
migration". This is what makes that comment true: until now anything could be written there and
nothing described what belonged.

**AC1 is the one that mattered**, and it holds twice over. Values go through `validateFieldValue` and
nothing in `src/services/user/profile-fields/` knows what a date or an option list is — and neither
does `config-validation.ts`, which reads each type's declared `configSchema` instead of the
sixteen-arm `switch` the content surface needs. A test asserts the file never names a type.

| AC  | How it was met                                                                                                      |
| --- | ------------------------------------------------------------------------------------------------------------------- |
| 1   | The registry validates; a unit test asserts `config-validation.ts` mentions no type by name                         |
| 2   | A **partial unique index** on `(metadata ->> key)`, built with the flag. Proved by writing straight to the database |
| 3   | `users.search.ts` matches searchable fields by exact value — `jsonb_ops` GIN serves it; substring would not         |
| 4   | **Refuse**, with the count. An orphan in a shared bag is invisible; deactivation already covers the real need       |
| 5   | `assertSurfaceAllows("profile", …)` at write time, plus the request schema enumerated FROM the allow-list           |
| 6   | By construction: the user-list DTO has never selected `metadata`, and a test asserts an answer cannot leak into it  |

_Three decisions worth keeping._ **`key` is not updatable** — it addresses every stored answer, and
renaming it orphans them all. **The key pattern is the injection boundary**, not a tidiness rule: it
names both a JSON path and an index, neither of which takes a bind parameter, so `unique-index.ts`
re-checks it on every call rather than trusting the row. And **`profile_fields` is its own permission
resource**, read-only under `users:manage` and managed under `settings:manage`, on the
`orders`/`order_workflow` precedent — an operator who may edit a customer needs to READ the
definitions to render the editor, but deciding what every person is asked is instance configuration.

_Undeclared keys still pass through._ `metadata` has been free-form since the first migration and
both write paths shallow-merge into it. Declared keys are validated; the rest are stored as they
always were, so an instance with no definitions behaves exactly as it did. **T34.5b**, which
introduces the effective field SET, is where "only these fields may be submitted" belongs.

_Two meta-rules caught it and were answered rather than silenced_ — `TABLE_SCOPE` (global, for the
reason `ContentType` is global) and the unbounded-input ratchet (every string field got a
`maxLength`). A third found a real gap in the test harness: `resetDatabase` truncates a hand-listed
set of tables and does not undo DDL, so a `unique` field declared by one test kept constraining
`users` in every test after it. The reset now owns the schema a test changed, not only its rows.

---

### T34.5b — Per-role, per-surface visibility and requirement `effort:M` · deps: T34.5a

**Goal / why:** The distinction Quark got right and #41 does not make: a field's **presence** and its
**obligation** are configured separately, per role and per surface.

**Personas:** 📊 Product · 🔒 Security · 🗄️ Data

**Current state:** No profile fields exist yet.

**Target state:** `involvedRoleIds` (presence) and `requiredRoleIds` (obligation) per definition,
mirroring `persons_fields`, plus a surface set (registration, self-service profile, operator editor).
A user's effective field set is the union across their roles, with the strictest requirement winning.

**Affected files (likely):** `src/services/user/profile-fields/`, `src/services/user/profile.service.ts`,
`src/routes/account/profile.routes.ts`.

**Sub-tasks:**

- [ ] Presence and requirement as separate role sets.
- [ ] Surface set per definition.
- [ ] Effective-set resolution: union of presence, strictest requirement.

**Acceptance Criteria (AC):**

1. Given a field present for role A and required for role B, when a user holding both saves, then it
   is required — strictest wins, asserted directly.
2. Given a user holding neither role, then the field is absent from their effective set and is
   rejected if submitted.
3. Given a field on the registration surface only, then it is absent from the self-service profile.
4. Given a required field omitted, then the save fails with a keyed, localised error naming the field.
5. Given an operator editing a user, then the operator surface's field set applies, not the customer's.

**Definition of Done (DoD):**

- [ ] All ACs verified, including the strictest-wins case
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** AC1 and AC2 together are the whole model; write them first.

**Risks / edge cases:** a field required for a role the user later loses must not block their next
save. Decide and test.

**Done, 2026-08-27**, on `feat/m35-field-registry`.

Three columns — `involvedRoleIds` (presence), `requiredRoleIds` (obligation), `surfaces` — and a pure
`effective.ts` that turns them into "what is this person asked, here, and must they answer it".
**Empty means _everyone_ and _everywhere_ in all three**, which is what makes the change additive:
every definition T34.5a created keeps behaving exactly as it did, and narrowing one is a deliberate
act rather than a default nobody chose.

Obligation is one sentence — `isRequired` **or** a held role in `requiredRoleIds` — so there is no
ambiguity about which knob wins. That OR _is_ "strictest requirement wins", said in the only way it
can be said when the two answers are yes and no.

| AC  | How it was met                                                                                             |
| --- | ---------------------------------------------------------------------------------------------------------- |
| 1   | `isRequiredFor` unit-tested directly on the both-roles case, and through the wire on `PATCH /me/profile`   |
| 2   | A DECLARED key outside the effective set is refused as `profile_field.not_asked`, and dropped from the bag |
| 3   | `surfaces` filtering, asserted both ways round                                                             |
| 4   | The required check now runs on **every** profile write, not only when the client sends `metadata`          |
| 5   | The surface is the CALLER's (`profile` vs `operator`); the roles are always the SUBJECT's                  |

**Three things worth recording.**

_The three surfaces are two._ `registration` does not exist in this codebase — an account is created
from an email or a Google token and nothing collects profile data at sign-up, so the first
opportunity to ask anything IS the self-service profile. A surface nothing reads is dead
configuration, which is what this milestone exists to remove rather than add. `PROFILE_SURFACES` is
`["profile", "operator"]`, and adding a third later needs one entry and no other change.

_"Required" was unenforceable and now is not._ The resolution used to run only when a request
carried `metadata`, so anybody who had never answered a required question could sail past it by
editing their name. It now runs on every profile write and is **written** only when the caller sent
some. The consequence is deliberate and worth knowing: mark a field required and every account that
has not answered it is refused its next profile save until it does — which is what a required field
means, and they can answer it in the same request.

_A lapsed grant stops asking._ `liveRoleIdsForUser` filters by `liveGrantFilter()` (#150), so a field
required of a contractor's role stops being required the instant the grant expires. That was the
task's own recorded risk, and it has a test that expires the assignment and saves again.

**Not in scope, deliberately:** the READ side. An editor needs to fetch its effective field set, and
that contract belongs to **T34.5c** — "profile field metadata and localisation" — which is the task
that decides the shape. `effectiveProfileFields(userId, surface)` is the service function it will
serve; it is unit-tested now so the model is observable without guessing the API. `POST /admin/users`
also still takes no `metadata`, so a required field cannot be answered at operator-create time.

---

### T34.5c — Profile field metadata and localisation `effort:S` · deps: T34.5b, M35 T35.3

**Goal / why:** Serve the definitions so the panel and storefront render the form without knowing any
field in advance — through the **same** metadata shape M35 T35.3 defines, not a parallel one.

**Personas:** 🌐 API · 🌍 i18n · 🎨 Admin experience

**Current state:** N/A.

**Target state:** Profile fields emitted through the M35 metadata contract, localised.

**Affected files (likely):** `src/services/fields/metadata.ts`, `src/routes/account/profile.routes.ts`.

**Sub-tasks:**

- [ ] Emit through the shared metadata emitter.
- [ ] Localised labels, help and validation messages, en + fa.
- [ ] Contract snapshot test.

**Acceptance Criteria (AC):**

1. Given the profile metadata, then its shape is identical to every other surface's — asserted
   against the shared schema.
2. Given `?locale=fa`, then labels, help and validation messages are Farsi.
3. Given a missing translation, then the documented fallback applies.
4. Given a field added at runtime, then it appears in the metadata with no deploy.
5. Given a snapshot test, then removing a field fails the suite naming it.

**Definition of Done (DoD):**

- [ ] All ACs verified; snapshot committed
- [ ] Green gate; no AI trace

**Test notes:** if this needs its own metadata shape, M35 T35.3 was not general enough — treat that
as the finding, not as a reason to fork.

**Risks / edge cases:** forking the metadata shape here is exactly how a fifth field system starts.

**Done, 2026-08-27**, on `feat/m35-field-registry`, AFTER **M35 T35.3a** rather than before — this
task's own dependency line asked for it, and its risk note above is the reason. Nothing here defines
a shape.

| AC  | How it was met                                                                                                               |
| --- | ---------------------------------------------------------------------------------------------------------------------------- |
| 1   | Emitted by `metadata.service.ts` through `toFieldMetadata`; a test validates all five surfaces against the shared AJV schema |
| 2   | `?locale=fa` returns Farsi label, help and option labels, through M28's store                                                |
| 3   | The documented fallback is `resolveField`'s: **requested locale → default locale → as authored**, per FIELD                  |
| 4   | A field declared through the API a moment ago appears immediately — the emitter reads rows, registers nothing                |
| 5   | `CONTRACT` in `test/unit/field-metadata.test.ts` — written out, not derived, so removing a key fails NAMING it               |

**Profile fields became translatable by registration, not by plumbing.** One entry in `TRANSLATABLE`
(`label`, `helpText`, `options`) and one in `ENTITY_SOURCES`, and M28's whole seam — the admin
translate surface, coverage reporting, the batched loader — covers them. That is the property M28
was built for, and it is worth noticing that it held: the only code written for localisation was a
generic `localiseMetadataInput`, which **T35.3c** now widens to the other four surfaces with one
bundle-load per emitter and no change to the localiser.

_The key and the option VALUES are never translated._ They are what is STORED in somebody's account,
and translating one would change the answer rather than what the answer is called.

**The read side T34.5b deferred landed here**, as planned: `GET /me/profile-fields` returns the
caller's own effective set — narrowed by role and surface, with per-person obligation — in the SAME
document shape the panel reads. Asserted directly: the two responses have identical key sets. A
separate "my fields" shape would have been the sixth field system.

_Bundling note:_ the endpoint is claimed by **id** into `T30.71` rather than by path into `T30.17`,
which is already at the ten-endpoint cap. Its route file stays owned by `T30.17`, because naming one
file in two lanes puts two owners on it.

---

### T34.6a — User preferences `effort:S` · deps: none

**Goal / why:** A home for the user's own choices that is not a new column each time.

**Personas:** 📊 Product · 🌍 i18n · 🔔 Notifications

**Current state:** No preferences store. Locale is resolved per request from `User.locale` /
`User.panelLocale`, which are real columns with real readers — the registry is for choices that do
NOT already have a home, and re-homing those two is a separate decision with a migration attached.
Notification opt-ins exist only as the newsletter's consent record.

Since #153 `notify()` also resolves the ADMIN audience through an organisation's settings overlay.
That is a different layer and neither replaces the other: a preference is one PERSON's opt-out, the
overlay is one ORGANISATION's recipient list.

**Target state:** A JSONB `preferences` column with a **registered** key set — a preference is
declared, not invented at a call site — read and written through `/me/preferences`, and consulted by
the notification layer at send time.

**Affected files (likely):** `prisma/schema.prisma`, new `src/services/user/preferences/`,
`src/routes/account/profile.routes.ts`, `src/services/notifications/notify.ts`.

**Sub-tasks:**

- [x] `src/services/account/preferences/` — `define` / `notification.preferences` / `registry`,
      the same shape as the notification-event registry and validated at module load for the same
      reason: a mistake surfaces when the process starts, not when somebody opens their settings.
      One JSONB `User.preferences` column, open in shape and CLOSED in vocabulary.
- [x] `GET/PATCH /me/preferences`, self-describing — key, type, default, the person's answer, and
      the label resolved in the request's locale with its message key beside it (M27). A client
      that had to hard-code the list of switches would need a redeploy to add one.
- [x] `notify()` consults them at send time: the recipient lookup that already resolved each
      address's language now also carries their answers, so the opt-out costs no extra query. A
      skipped send records a SKIPPED delivery whose reason NAMES the preference — "I never got the
      email" is answerable from the log rather than from a guess.
- [x] `silenceable.ts` — the security half. An event is unsilenceable unless a preference names it,
      admin-audience events may never be named at all (that inbox belongs to an organisation, #153),
      and the transactional/legal/security ones are named with the reason a refusal quotes. The set
      that CAN be switched off is pinned by a test, so widening it is a diff rather than a silence.

**What is NOT here, deliberately.** `User.locale` / `panelLocale` keep their columns — they have
readers and a negotiation path already, and re-homing them is a separate decision with a migration
attached. Only what a person ANSWERED is stored: writing the resolved set would freeze today's
default into every account that has never been asked, so changing a default later would change it
for nobody.

**Acceptance Criteria (AC):**

1. Given an unregistered preference key, then writing it is refused 422 — preferences cannot be
   invented at a call site.
2. Given a notification opt-out, then `notify()` skips that recipient for that event and records a
   SKIPPED delivery with the reason.
3. Given a preference with a default, then an unset preference reads as the default.
4. Given `/me/preferences`, then it returns only the caller's, and another user's are unreachable.
5. Given a preference removed from the registry, then stored values are ignored, not returned.

**Definition of Done (DoD):**

- [x] All ACs verified
- [x] Green gate; no AI trace

**Test notes:** AC2 needs a real `notify()` assertion including the SKIPPED row — done in
`test/integration/preferences-notify.test.ts`, with `notify()` unmocked. The half that matters most
is the negative one: the same opted-out account still receives its receipt and still learns that
support signed in as it.

**Risks / edge cases:** an opt-out must never suppress a transactional or legal notification. The
registry declares which events are opt-outable — and `silenceable.ts` refuses the ones that must
always be sent, at module load, with the reason in the message.

---

### T34.6b — Two-phase email change `effort:M` · deps: none

**Goal / why:** A mistyped new address must not cost someone their account. Email is the recovery
channel, so changing it is an account-takeover vector at both ends.

**Personas:** 🔒 Security · 🔔 Notifications

**Current state:** The change path updates the address directly. There is **no pending state** — a
typo sends the verification mail nowhere and leaves the recovery channel at an address nobody
controls. Verification machinery exists
(`src/services/auth/email-verification.service.ts`, and `User` already has
`emailVerificationTokenHash` / `emailVerificationExpiresAt`).

**Target state:** The new address lands in a **pending** field; the current address stays
authoritative and functional; the swap happens only on verification. Both addresses are notified. The
pending change expires, can be cancelled, and never blocks a second attempt.

**Affected files (likely):** `prisma/schema.prisma` (pending columns), `src/services/auth/email-verification.service.ts`,
`src/services/account/profile.service.ts`, `src/routes/account/profile.routes.ts`.

**Sub-tasks:**

- [x] `pendingEmail` / `pendingEmailTokenHash` / `pendingEmailExpiresAt` on `User`, expiry applied
      at READ time (the rule #150 settled, and `isExpired` is the same function). Their own columns
      rather than reuse of the verification pair: an account whose current address is still
      unverified may ALSO have a change pending, and a shared token column would let one overwrite
      the other. `pendingEmail` is deliberately NOT unique — a unique index there would turn a
      request into a way of learning that somebody else is trying to claim an address.
- [x] `POST` / `DELETE /me/profile/email` plus the existing `GET /auth/verify-email/{token}`, which
      now completes either kind of link. Both mutations sit behind an **unconditional** fresh
      step-up — the wall impersonation uses — because the risk is a stolen session and a session
      cookie is exactly what an attacker has. The pending state reads back from `GET /me/profile`
      rather than from a third endpoint.
- [x] 🔔 Both addresses, saying different things. The NEW one is asked to prove it can be read; the
      OLD one is told a change was requested, that **nothing has changed yet**, and how to stop it.
      Two new events (`account.email_change_requested`, `account.email_change_confirm`) rather than
      a reuse of `account.email_verify`, whose copy confirms an address the account already has.
- [x] A second request supersedes the first in ONE write, so there is no window in which both links
      work. The dedupe key carries the request's own token — a key of `email-change-${userId}`
      would have collapsed the second notice into the first and the owner would hear about one
      change out of two.

**The step-up wall needed a hole filled first.** A window was opened only by a second factor or an
admin password login, so a passwordless customer — most account holders — could never produce a
step-up proof at all, and an unconditional guard here would have been a feature they could not use.
**Completing any sign-in now opens the window**, which is what the guard's own description always
claimed ("a fresh login or a `POST /me/security/step-up` within the window"). Branches that hand
back a 2FA challenge open nothing: nobody has authenticated yet.

**AC6 is answered by silence, not by a message.** A request naming a taken address stores the
pending state, notifies the old address and returns the same response as one naming a free address;
only the confirmation link is withheld, so the change can never complete. Storing it is the point —
refusing (or silently not storing) would make `GET /me/profile` answer differently for a taken
address, and the flow would be the enumeration oracle the AC forbids.

**Acceptance Criteria (AC):**

1. Given a pending change, then sign-in, recovery and notifications all still use the **current**
   address until verification.
2. Given a mistyped new address, then the account remains fully usable and the pending change expires
   harmlessly.
3. Given verification, then the addresses swap atomically and the pending state clears.
4. Given a second request while one is pending, then it supersedes cleanly and the first token is dead.
5. Given a change request, then the **old** address is notified — so a takeover attempt is visible to
   the real owner.
6. Given the new address already belongs to another account, then it is refused without disclosing
   that the address is taken.
7. Given cancellation, then the pending state clears and the current address is untouched.

**Definition of Done (DoD):**

- [x] All ACs verified, including the enumeration-safe refusal
- [x] Green gate; 🔒 security cleared; no AI trace

**Test notes:** AC6 is the enumeration case — the refusal must look identical to a generic failure.
It does, and the test asserts both halves: the same status for a taken and a free address, and no
confirmation send for the taken one.

**Risks / edge cases:** the swap must be atomic; a half-applied change is worse than no change. It
is one `UPDATE` — address, verified stamp, the old address's stale verification token and all three
pending columns — so there is no half to apply. The uniqueness race is checked before the write and
caught after it, because between those two moments is exactly where it lives.

---

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-34.1 — Impersonation read-only mode:** an impersonation that cannot write at all, for
  first-line support who only need to see. Narrower blast radius than the denylist · target M34 follow-up · effort S.
- **IDEA-34.2 — Support session recording:** capture the request trail of an impersonated session as
  a reviewable timeline, so an audit answers what support actually did · target M37 · effort M.
- **IDEA-34.3 — Session location hint from IP:** turn the recorded IP into a coarse city for the
  session directory, so "was that me?" is answerable. Needs a geo source; see #4 · target M34 follow-up · effort S.
- **IDEA-34.4 — Suspicious sign-in challenge:** when a sign-in comes from a new country or an
  unusual pattern, require a second factor even if policy says optional · target M34+ · effort M.
- **IDEA-34.5 — Profile completeness as data:** a computed percentage driven by the field registry,
  replacing the hardcoded `/me/profile-completion` from M22 (it exists, in
  `me-dashboard.service.ts`) · **target: wherever T34.5 lands** — it cannot precede the fields it
  counts · effort S.
- **IDEA-34.6 — Field groups as tabs:** Quark's `ProfileTabs` grouped fields into panel tabs; the
  `group` column already allows it and the panel would render it free · **target: wherever T34.5
  lands** — the `group` column arrives with it · effort S.
- **IDEA-34.7 — Identifier merge:** when a user ends up with two accounts (one per identifier), an
  operator-driven merge. Painful to retrofit; cheap to design for now · target M34+ · effort L.

## Risks & open questions

1. **T34.5 must wait for M35 T35.1.** Building profile fields on their own validator is how the fifth
   field system starts — the exact mistake this programme exists to avoid. If M35 slips, T34.5 slips.
2. **T34.4b touches the most sensitive path in the system.** The rule is that the pre-existing auth
   suites pass **unmodified**; a test edited to accommodate the change is the signal to stop.
3. **Impersonation is the highest-risk feature in the milestone.** T34.1c's denylist is enforced by a
   meta-test rather than review precisely because the forgotten route is the vulnerability.
4. **Open question:** does an impersonated session appear in the customer's own session directory
   (T34.2a)? Showing it is honest; hiding it is what most products do. Owner decision.
5. **Open question:** should the customer notification for support access be opt-outable by the
   customer, or is it a non-suppressible security notice? Affects T34.6a's registry classification.
