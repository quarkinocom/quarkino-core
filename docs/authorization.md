# Authorization

How this backend decides what an admin may do. Written for M33 T33.2a, before
the catalog that generates from it exists — the vocabulary is a contract, and a
contract invented while its first consumer is being written is a contract shaped
by that consumer.

## The shape

A permission is **`<resource>.<action>`**. A role holds grants; a user holds
roles; the effective set is the union. Nothing is inferred from a role's name or
its rank — `instance.config` reaches somebody only through a role that says so.

## Actions

Fifteen verbs, taken from the Quark precedent rather than guessed. That platform
ran this model across a hundred deployments; four of the verbs a fresh guess
would omit each earned their place there over years.

| Action    | Means                                                                                              |
| --------- | -------------------------------------------------------------------------------------------------- |
| `view`    | read one record                                                                                    |
| `list`    | read a page of them                                                                                |
| `search`  | find them by query — separate because search crosses resources and leaks through result counts     |
| `create`  | make a new one                                                                                     |
| `edit`    | change **this record's** own fields                                                                |
| `config`  | change how the **resource** behaves — its settings, not one row of it                              |
| `publish` | make visible. Distinct from `edit`, which is the entire point: a copywriter may write and not ship |
| `trash`   | reversible removal                                                                                 |
| `restore` | undo a `trash`                                                                                     |
| `destroy` | irreversible removal — never implied by `trash`                                                    |
| `process` | advance a workflow: refund, fulfil, approve                                                        |
| `block`   | deny a subject — an address, an account, a device                                                  |
| `report`  | read aggregates. Separate from `list` because an aggregate **discloses without returning a row**   |
| `export`  | take the data out of the system                                                                    |
| `permit`  | grant others rights to this resource                                                               |

**`permit` is the one whose absence would hurt most.** Without it, delegation can
only be expressed as "may edit roles", which is the same as being unable to
delegate anything narrower than everything.

**`trash` vs `destroy`** and **`edit` vs `config`** are the two pairs a reviewer
conflates. They are separate verbs because the blast radius differs by an order
of magnitude, and a role that may tidy a list should not thereby be able to
delete the resource's configuration.

## Resource keys

Dot-segmented, lower-snake within a segment: `^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$`.

- A content type is `content.<typeKey>` — **derivable from the type key with no
  lookup table**, which is what lets a type created through the API contribute
  its permissions with no restart and no migration.
- Everything else is a plain noun: `orders`, `media`, `roles`, `settings`.

## The wildcard is segment-wise, and substring matching is forbidden

`*` matches **exactly one segment**. `content.*.view` covers
`content.blog_post.view`; `content.*` does not, because the permission has three
segments and the grant has two.

This is a rule with a body count. The precedent implemented its check as
`Str::contains($this->permits(), $permit)` and its wildcards by _deleting the
star_. Two consequences, both real:

- a grant of `content.` covered `content.` **anything**;
- a permit named `orders.view` satisfied a check for `orders.vi`.

And the collision that would bite this codebase specifically: `content.blog`
must not cover `content.blog_post`. Every one of these is a test in
`test/unit/authz-vocabulary.test.ts`, written before the matcher.

**Deny by default.** An unparseable grant, an empty string, an unknown action:
all cover nothing. An unrecognised permission is never a permission.

## Record-level scope

A grant may carry a scope suffix: `content.blog_post.edit:own` means "…but only
the ones they wrote". **Unsuffixed means unscoped**, which is what every grant
meant before the suffix existed, so nothing narrows by accident.

**The widest scope wins.** Holding both `edit:own` and `edit` gives `all`. A
narrower grant can never take away what a broader one gave — otherwise adding a
role to somebody could reduce what they may do, which is not how an additive
union may behave.

**The scope goes in the QUERY.** `scopedWhere()` returns a Prisma `where`
fragment, not a predicate to filter with. Filtering after fetching passes a
naive list test and leaks through three doors the test does not look at: the
pagination `total` counts rows the caller may not see, `skip`/`take` slice the
unfiltered set so a page arrives short, and any aggregate sums them. #531 fixed
exactly this shape for the settings list; this is the same rule for records.

**A star on the CHECK side means "on at least one".** A route gate runs before
the record — and therefore its content type — is known, so
`content.*.publish` asks whether the caller may publish _any_ type. The
record-level check then uses the concrete key.

### The null-owner rule

**A row with no owner belongs to nobody.** An `:own` grant never reaches it;
only an unscoped grant does.

This is a security decision, not a default. The alternative reading — unowned
means everyone's — would hand every `:own` holder the entire pre-migration
archive in one step. Rows predate the column, and rows whose author's account
was deleted go back to null by design (`onDelete: SetNull`), so the case is
permanent rather than transitional.

The owner column is `Entry.authorId`, which already existed. The breakdown asked
for a new one; adding it would have left two columns meaning the same thing.

## Per-entry visibility

Separate from scope, and answering a different question. Scope asks _whose_ records these are;
visibility asks _who may see this one_.

`Entry.visibleToRoleIds` is a list of role ids. **Empty means no restriction** — what every row
meant before the column existed, so an instance that never uses the feature behaves exactly as it
did. A non-empty list restricts the row to holders of one of those roles.

| Viewer                                           | Sees                                                    |
| ------------------------------------------------ | ------------------------------------------------------- |
| The public, and any caller holding no admin role | Unrestricted rows only                                  |
| An admin                                         | Unrestricted rows, plus rows listing one of their roles |
| A holder of `instance:manage`                    | Everything                                              |

Three rules make it a control rather than a decoration.

**It goes in the query, in both forms.** `whereFor()` returns a Prisma fragment and `sqlFor()`
the equivalent SQL predicate, because two read paths are raw SQL. Both return the permissive
value (`{}` / `TRUE`) when they do not narrow, so a caller ANDs them in unconditionally. Anything
that lets a caller _decide_ whether to apply an access rule is a place the rule can be forgotten —
which is exactly how the FTS branch of the admin list came to drop the record scope it was handed.

**A single record that fails the check is a 404, never a 403.** A caller must not be able to
learn that a record they may not see exists.

**Removing a role never empties the list.** Emptying it would mean _unrestricted_, so deleting a
role would publish the content it was hiding. A deleted role's id is therefore left in place: it
matches nobody, the row stays hidden, and `instance:manage` is the recovery path. Deleting a role
_with_ reassignment is the exception — it rewrites the old id to the target's, so the operators
who were just reassigned keep the entries they could reach.

The `instance:manage` exemption exists because without it a row restricted to a since-deleted role
would be unreachable by every human being while still holding its unique `(type, locale, slug)`.
It grants nothing new: that holder can already assign themselves any role.

## The acting organisation

A request says which organisation it acts as with the **`X-Organization`** header, carrying the
organisation's **key** — never its id. A key is stable, readable and already known to a client that
belongs to the organisation; an id is the thing the rule below is trying not to disclose, and
putting it in a header the client has to echo back is a slow way of disclosing it.

**An absent header means the root organisation**, which is what every request meant before
organisations existed. `20260824150000_organizations_and_memberships` creates root and enrols every
user in it, and `20260824160000_enrol_new_users_in_root_organization` makes that hold for every user
created since — a trigger, so signup, Google login, the admin create endpoint and the seed all get
it without any of them having to remember. Root membership is the database's to write: a caller
that creates one too gets the one-per-person-per-organisation refusal.

| The caller's active memberships | No header resolves to                                                                    |
| ------------------------------- | ---------------------------------------------------------------------------------------- |
| Root, plus any number of others | **Root** — an untouched client behaves exactly as before                                 |
| Exactly one, and it is not root | **That one** — there is nothing to disambiguate                                          |
| Several, none of them root      | **Refused** — picking one would silently choose whose data the caller is about to change |
| None                            | **Refused** — the deliberate lock-out a suspension is for                                |

"Active" means the membership's own status _after_ the organisation's has been applied: a suspended
or archived organisation suspends every membership in it, and an active organisation never revives
a membership that was suspended on its own. The rule lives in one function
(`effectiveStatus`) so a second `if (org.status !== "ACTIVE")` cannot drift away from it.

Three rules make the context a control rather than a label.

**Switching REPLACES the capability set; it does not add to it.** Acting inside an organisation
grants exactly what the role held _there_ grants. An editor at head office who is support staff at
a customer company must not carry head office's editing rights in — which is precisely what a union
would let them do, while passing every other test on this page.

`instance:manage` is the one exception, for the two reasons the per-entry visibility exemption
took. Without it a holder who switches loses the ability to switch back or repair anything, which
is a lock-out rather than a boundary; and it grants nothing new, because that holder can already
assign themselves any role in any organisation.

**One refusal, whatever the reason.** An unknown organisation, one the caller is not in, a
suspended membership and a suspended organisation all answer 403 with the same message and no
organisation name in it. The difference between them is exactly the fact worth hiding: an attacker
who can tell them apart can enumerate the tenant list from a single account.

**Memberships are read on every request, never cached with the session.** That is what makes a
suspension reach a session established before it: there is no token claim to wait out and no cache
to remember to bust. The resolution runs inside `authenticateAdmin` — after authentication, before
`requirePermission`, which is a later `onRequest` hook — so the capability set the gate reads is
already the one this context grants.

## Administering organisations

Two capabilities, not one: `organizations:manage` administers a company's record,
`memberships:manage` administers who may act inside it. Collapsing them would mean anyone who can
rename a company can also let themselves into it.

**Every route that names an organisation in its path checks it twice.** The permission gate answers
a question about the organisation the caller is _acting in_; the path names a possibly different
one. So each handler also calls `assertMayAdministerOrganization`, which passes in exactly two
cases — acting at **root** (the platform administrator, who administers every organisation) or
acting **inside the organisation named** (the organisation admin, bounded by the context they are
already in). A cross-organisation attempt is a **404**, not a 403, for the same reason a hidden
entry is: a caller must not learn an organisation exists by watching the status code change.

`test/endpoint/_meta/organization-scope.test.ts` asserts every route does it, so the fourteenth
endpoint is covered before anyone writes it. Listing and creating are the two declared exceptions —
both are platform-administrator acts over the collection, and both say so by calling
`assertPlatformAdmin`.

**The failure mode is closed.** An organisation admin who omits `X-Organization` acts at root, holds
nothing there, and is refused.

### Invitations

An invitation is a credential, so it is stored like one: 32 random bytes, emailed once, never
persisted — only the SHA-256 hash is in the table. No response body ever carries the token.

| Property    | Enforced by                                                                      |
| ----------- | -------------------------------------------------------------------------------- |
| Unguessable | `randomBytes(32)` — not a cuid or uuid, both of which are structured             |
| Bound       | the organisation and the invited **address**, compared in constant time          |
| Single-use  | a conditional `updateMany` on `acceptedAt`, so concurrent redeems can't both win |
| Expiring    | `expiresAt`, asserted at redemption rather than swept by a job                   |

One **pending** invitation per address per organisation (a partial unique index). Re-inviting is
revoke-then-invite, because several live tokens for one address are several ways in and only one of
them is expected.

Redemption requires being signed in as the invited address. An invitee with no account signs in
first — OTP creates one — which keeps the emailed string a claim to be matched rather than a
credential that mints an account.

### The last administrator

No change may leave an organisation with nobody who can administer it — removal, suspension and
**demotion** alike, since all three lock it equally. The organisation-level twin of T33.1d's
lock-out floor, and it fires only when there was an administrator to lose: refusing on an
organisation that never had one would make a fresh organisation impossible to populate.

The root organisation is stricter still. It cannot be deleted, re-keyed or suspended, and nobody can
be removed from it — every account is enrolled there by a database trigger, so removal would lock the
person out of the instance and the trigger would undo it anyway. Suspension is the expressible act.

## A token is a name, not an answer

The access token carries `userId`, `iat` and `exp`. Nothing else — no role, no capability, no
organisation, no membership.

That is a security rule before it is a size rule. A token that carries what a caller MAY DO keeps
saying so after the answer changes, so revoking a role would mean waiting out an expiry. Everything
on this page is resolved from rows on every request precisely so a suspension lands on the _next_
one, and that property holds only while the token stays a name. The precedent platform packed roles
into its payload until the token could no longer be parsed; the size was how they found out, not
what was wrong.

| Token                              | Claims                                                | Why                                                     |
| ---------------------------------- | ----------------------------------------------------- | ------------------------------------------------------- |
| Access                             | `userId`, `iat`, `exp`                                | a name and a lifetime                                   |
| Refresh                            | none — an opaque random string                        | its meaning lives in a row, so there is no payload      |
| Challenge (2FA, WebAuthn, step-up) | `userId`, `purpose`, `ctx`, `challenge`, `iat`, `exp` | names the surface it is for, never the powers behind it |

`test/integration/auth-token-shape.test.ts` enforces it two ways, because either alone is weak. It
mints real tokens for a user in **twenty organisations** and checks the decoded claim set against an
**allow-list** — a denylist misses the claim nobody thought of — and asserts the token is byte-identical
in length to one for a user in none. Then it reads every `jwt.sign` call site out of `src/` and fails
on a claim outside the allowed set, walking the tree rather than trusting a list, so the sixth call
site somebody adds is covered before they write it.

### Two names is still a name (M34 T34.1a)

An impersonation access token carries `userId` — the customer the request
resolves as — and `impersonatorId`, the operator answerable for it. That is a
second name, not a second kind of claim: it says WHO, never what they may do.
Every question about access is still answered from rows on each request, so
revoking or expiring the operator's right ends the session on their next one
rather than whenever the token happens to run out.

The token is also the whole session. No refresh token is issued at all, which is
a stronger statement than refusing to rotate one: the machinery for extending an
impersonation was never handed out. `POST /auth/refresh` refuses on top of that,
because the operator's own refresh cookie is still in their browser and rotating
it mid-visit would quietly end the impersonation and return a fresh operator
session instead — a surprising outcome dressed as a success.

`impersonatorId` is named in `ALLOWED_CLAIMS` in
`test/integration/auth-token-shape.test.ts`, and the source guard there found the
new signing site the moment it was written. Adding a claim is an act; that is the
point of the list.

### Starting one, and stopping it (M34 T34.1b)

Two gates, refusing different things. **`impersonation.create`** answers "may
this operator ever do this" — its own resource rather than a verb on `users`,
because administering an account and acting in its name are different rights.
An **unconditional step-up wall** answers "is this operator at the keyboard right
now": the policy-driven guard on the rest of the admin surface applies only where
2FA policy is `required`, and an unattended session starting an impersonation is
precisely what that latitude would wave through.

The capability is **not granted to `support`**, who are who the feature is for.
The action denylist that makes such a session safe is T34.1c and does not exist
yet, and IDEA-34.1 proposes a read-only mode that suits first-line support
better. A super-admin can mint a role carrying it the moment an instance wants
one; handing it out in a migration would be a decision nobody made.

**An impersonated session cannot reach `/admin`.** The feature is "support sees
what the customer sees". A target ranked below the operator can still be an
administrator, so without this an operator could act inside the panel as another
admin — attributed, but with nobody having decided it should be possible.

**Stopping a stateless token.** The token IS the session, so stop cannot revoke a
row; it records the second at which an operator's impersonations ended, and any
of their tokens issued at or before it is dead. Per OPERATOR rather than per
session, because all three ways an impersonation must end — stop, logout,
revocation — mean the same thing: everything this person is doing as somebody
else stops now.

That marker **fails closed**. Every other cache here degrades to "answer from the
database"; this one has nothing to fall back to, and the safe wrong answer to
"has this session been stopped?" is yes. An operator who cannot impersonate
during a Redis outage still has their own access; a stopped impersonation that
keeps working for ten more minutes is an open door with somebody else's name on
it.

### What a support session may never do (M34 T34.1c)

An impersonation exists so an operator can SEE what a customer sees. The moment
it can change the customer's credentials it stops being a support tool and
becomes an account takeover with a nicer name — the operator could lock the
owner out and keep the account.

The forgotten route is the vulnerability, so the rule is shaped to make
forgetting impossible rather than unlikely: **every mutation under
`/me/security` is denied, with no exemptions.** That surface is entirely made of
things only the account holder should do — the second factor, passkeys, trusted
devices, sessions, and the step-up that would let an operator re-authenticate AS
the customer. A route added there next year is covered before it is written.

Outside that prefix each denial is named with its reason. One is worth spelling
out: `POST /auth/logout` revokes the refresh token it is presented with, and
during a visit that cookie is the **operator's** — logging out "as the customer"
would destroy the operator's own session and leave the impersonation running
until its TTL. `POST /auth/impersonate/stop` is the way out, and the refusal says
so.

Reads are never denied. A support session sees exactly what the customer sees;
that is the whole feature.

The refusal is **audited with both identities**. Somebody reaching for a
customer's credentials from a support session is precisely the event an
investigation would look for, and a refusal that left no trace would be the
quietest possible record of it.

`test/endpoint/_meta/impersonation-denylist.test.ts` is the rule, and it reads
the generated endpoint inventory rather than a hand-kept list. Two
credential-shaped admin routes are excused there — `POST /admin/auth/logout` and
`PATCH /admin/users/{id}/email` — because `/admin` is shut to an impersonated
session one layer above. That is written down as a structural claim with its own
assertion, not as two silent exemptions, and the plugin still names nested
impersonation explicitly: it is the escalation, and worth covering twice.

### What survives the session (M34 T34.1d)

An impersonation that leaves no trace is indistinguishable from a compromise, so
what matters is what outlasts it.

**`AuditLog.impersonatorId`, and the null is the flag.** `actorId` stays the
account the request resolved as — a customer's own history reads correctly
either way — and the new column adds who is ANSWERABLE. Collapsing the two would
have made a support action look like the customer's own, which is the single
thing this milestone exists to prevent.

The shape is consistent: **start** is the operator's own act, made from their own
session with no impersonator; **stop**, and everything else that happens inside
the visit, reads as the customer's request with the operator answerable. So
"everything this operator did while acting as somebody else" is one indexed
query.

**It is read from a request context, not threaded through call sites.**
Seventeen modules write audit rows and most have no `request` in scope. An
`impersonatorId` parameter would work until the eighteenth, and the eighteenth
is the one that quietly records a support action as the customer's own. So the
fact travels with the async execution: `createAuditLog` reads it, every writer
keeps its signature, and a module added next year is covered without knowing the
context exists. It holds exactly one field with exactly one reader, which is the
discipline that stops an ambient store becoming a place to hide "the current
user".

**The customer is told, or the decision is recorded.**
`impersonation_notify_customer` defaults ON; when an instance turns it off, the
start row says `customerNotified: false`. A notification that was never wired up
and a notification an owner decided against look identical afterwards unless one
of them is written down.

**It dies without anybody pressing stop.** Three ways, and each is tested by
ending the session with something that never touched the impersonation token:
the operator logs out of their own session in another tab; their right is
revoked; their right lapses (#150). The last two work because the operator's
permission is re-resolved from rows on EVERY request of the session — the
M33 T33.1b rule applied to a session rather than to a route. Losing the right to
impersonate is not losing your account, and that is pinned too.

### The session directory, and the visit inside it (M34 T34.2a)

An operator can read where an account is signed in, behind `users.view` — and
**the read is audited**. Knowing where somebody is signed in, from what address,
on what device, is the kind of look that should leave a trace: the same
reasoning that made a cross-organisation READ auditable in M33 T33.5b.

It calls the customer's own listing rather than querying again. A parallel query
would be a second definition of "what counts as a live session", and the two
would disagree the first time one of them changed.

**A live support visit appears in the customer's own directory**, labelled and
naming the operator (owner, 2026-08-26). Hiding it is what most products do and
it contradicts this milestone's thesis — the fact is meant to be unmistakable,
and the directory is the first place a worried customer looks.

There is no row to list: an impersonation token IS the session, so nothing was
written to `RefreshToken`. The entry is reconstructed from the
`impersonation.start` audit row — bounded by the token's own lifetime, so the
query only ever looks at the last few minutes, and filtered by the same
live-check every request makes, so a visit the operator stopped stops being
shown. Reading it back out of the trail is honest rather than clever: it shows
the customer exactly what the audit log would show an investigator.

`kind` is present on an ordinary session too, for the same reason `impersonated`
is present on an ordinary `/auth/me`: absence must never be how a client learns
"no".

### Ending a session, and the race that hid inside it (M34 T34.2b)

An operator may end one of an account's sessions, or all of them, behind
`users.edit` and audited — and the customer is told. Being signed out by
somebody else looks exactly like a compromise from the inside; an unexplained
sign-out is how a support action becomes a support ticket.

Both paths reuse the customer's own revocation. A second implementation would be
a second answer to "is this session dead", and the one that disagreed would be
the one nobody tested.

**Revocation follows the rotation chain**, and this was a real hole rather than a
theoretical one. Revoking a row by id alone loses a race with an ordinary
refresh: the operator lists the sessions and sees row X; between the listing and
the click the customer's browser rotates X into Y, which revokes X as part of
rotation; the click lands on X, reports success, and Y is still live with nothing
anywhere saying so. Revocation now walks forward along `replacedByTokenId` and
kills every descendant.

A row that rotation revoked a moment ago is **not** a 404. Reserving that for an
id which is not this user's at all is what stops the fix turning a race into a
confusing error instead of a closed session.

There is no operator equivalent of "revoke others": an operator holds none of the
customer's sessions to keep, and pretending otherwise would leave one alive with
nobody able to say which.

### Telling somebody what happened to their account (M34 T34.3a)

One feed, merged from the sign-in record `LoginAttempt` has kept since M20 and
the account changes the audit log holds. They read as one story only when they
are one list.

**The allow-list is the security property.** The audit log is the INSTANCE's
record: operator-internal acts, other people's ids, metadata written for
investigators. A feed built by excluding what looked sensitive would leak the
action nobody thought about, so the direction is reversed — an audit action
reaches a customer only by being named, with the message key that says what it
means to them. `user.sessions_read` is deliberately left off: an operator
LOOKING is recorded for an investigator, and surfacing every look would turn a
support desk into an anxiety machine without telling anyone something they can
act on.

**The feed carries no email address at all** — not even the caller's own. They
know it; printing it adds nothing, and a feed that printed an address would be
one refactor away from printing the wrong one. That is the whole of AC6: an
attempt recorded against a mistyped address cannot surface in the mistyped
account's feed, because the feed is scoped by user id and has no address in its
shape to leak.

**One retention policy, not two.** The existing prune worker deletes login
attempts on `security_log_retention_days`; audit rows outlive them, so the feed
applies the same number at read time. A two-year-old account change beside a
thirty-day sign-in history would be two policies wearing one name.

The operator's view calls the same composition, so a support call is looking at
exactly what the person is describing.

### Signing in, as configuration (M34 T34.4b)

**One password sign-in.** There were two — an admin path and nothing for
customers — and there is now one function both use. That is not tidiness: an
admin check and a customer check that drifted apart would drift in exactly the
places nobody looks, the lockout window, the timing-blunt on an unknown account,
whether a second factor is composed on top. Every one of those is a security
property, and the cheapest way to keep two copies of a security property in step
is to have one.

The context decides who is ELIGIBLE — an admin sign-in requires an ADMIN account
— and which ops notifications fire. It decides nothing about the checks. A
customer account is not a less important account; it is the one with the order
history in it.

**A method turned off is refused at its endpoint**, not merely omitted from
`GET /auth/config`. A descriptor that omitted a method while its endpoint still
answered would be a fiction a client could walk straight past. Both halves of
the one-time-code flow are guarded, because a code issued while the method was
on must not still be spendable after it was turned off. And a setting nobody can
parse FALLS BACK to the defaults rather than closing the door — a misconfigured
string must not be able to lock an instance out of itself.

**One normalisation, called on the way in and the way out.** The breakdown named
this task's main risk exactly: a mismatch between write and lookup creates
duplicate accounts or unreachable ones. So there is one `normalise` per
identifier type, and the uniqueness constraint in the database is defined in
terms of what it produces. Store `Ali` and look up `ali` and the account is
unreachable; store both and the unique index holds two rows a human considers
one person.

**Disabling an identifier does not destroy it.** An account created while phone
was enabled keeps its number and stays reachable by its other identifiers. The
module that READS an identifier and the setting that decides whether an instance
ACCEPTS one are deliberately separate, which is what makes that true.

### The password policy (M34 T34.4c)

There was a `minLength: 8` in a request schema. That is a rule, but it is not a
policy: it cannot change without a deploy, it cannot say WHICH rule was broken,
and nothing else that writes a password went near it.

**One door.** Every write goes through `acceptPassword`, and
`test/endpoint/_meta/password-writes.test.ts` is the rule that keeps it that
way: nothing but the policy module may call `hashPassword`. A caller that
reached for it directly would get a perfectly valid argon2 hash and skip the
length, the classes, the breach list and the reuse window — silently, with no
test failing, because the password it set works fine.

**A keyed error naming the rule.** "Password invalid" makes somebody guess. Each
rule has its own message key, and the tests assert one refusal PER rule, because
a combined assertion would pass on a policy that only ever checked length.

**Safe defaults are what the instance already did.** Only the minimum length is
on. Classes, reuse and expiry switched on for every existing deployment at
upgrade would lock people out to enforce a rule nobody chose. Every number is
clamped: a window nobody can satisfy is a lock-out with a policy's name on it.

**The history holds hashes.** The reuse check works by comparison, so there is no
plaintext and no way to derive one. A history of what people typed would be a
breach waiting for a backup to leak — and would leak passwords they may still be
using on other sites.

**Expiry refuses; it does not warn.** "You must change it" that still hands over
a session is a policy nobody has to obey. It is checked AFTER the password, so
an expired account answers a wrong password exactly as an unknown one does —
otherwise expiry becomes an oracle for which accounts exist.

**The breach list is bundled, and that is the recorded decision.** An online
service in the password-change path is a latency dependency on every change and
an outage that stops somebody moving to a SAFER password. There is no network
call, so there is no availability question to answer. If a provider is ever
added it must fail **OPEN**, for the same reason.

## Which tables an organisation owns

Every model in `schema.prisma` is classified in `src/services/authz/scoped-tables.ts`, and every
global one carries the reason it is global — because a table with no organisation column is a
decision, and a decision nobody wrote down is indistinguishable from an oversight.
`test/unit/scoped-tables.test.ts` fails when a model is added to the schema and not to the list, so
this stays true as the schema grows rather than only on the day it was written.

**Two groups**, and one distinction inside the scoped one: a scoped row either carries its own
`organization_id`, or inherits one through a parent it already points at. Giving `cart_lines` its own
column would be a second source of truth that can disagree with its cart, and a query filtering on
the wrong one would be wrong in a way no test would notice.

| Group                   | What is in it                                                                                                                                                                                                                                                                           |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Organisation-scoped** | the content it authors (entries and everything hanging off them, media, menus), the commerce it transacts (carts, orders, coupons, campaigns, shipping zones/methods/slots, wallets, customer groups, price lists), the engagement it runs (forms, submissions, cases, UGC, newsletter) |
| **Instance-wide**       | people and their credentials, the authorisation vocabulary, reference data, and the instance's own configuration                                                                                                                                                                        |

Four arguments decided the harder half.

**A person is not a tenant's record.** `User` and everything keyed to it — credentials, addresses,
bookmarks, the personal tax profile — stay global. T33.4a put people and companies in separate tables
precisely so neither is the other's identity, and scoping users would rebuild the `persons` table it
refused.

**The model is global; the content is scoped.** `ContentType` is instance-wide and `Entry` is not.
`OrderState` is the process this instance runs; the `Order` moving through it belongs to somebody.
`ShippingCarrier` holds integration credentials; the zones and rates built on it are commercial
policy. Same for spec templates versus spec values.

**The vocabulary that defines scoping cannot itself be scoped.** `Organization`, `Membership` and
`Role` are global — per-tenant roles would fork the vocabulary and make `assertOutranks`
incomparable across organisations, which is the comparison T33.1d's guards rest on.

**Reference data is global because scoping it fails quietly.** Countries, currencies, exchange rates
and the tax tables. A scoped tax rate does not throw — it lets two organisations disagree about the
same statutory rate, and nobody finds out until an invoice is wrong. `REFERENCE_DATA` names them, and
a separate test refuses to let one be flipped.

**`EntryFieldClaim` is scoped**, and it is the one that changed. #533 gave it `@@id([fieldKey,
value])` — globally unique, so a product's translations share one reference code. On a multi-tenant
instance that means organisation A claiming `SKU-1` permanently blocks B, and the 409 from
`claimSharedValues()` names the field and value, so a uniqueness constraint becomes a side channel
that discloses another tenant holds it. The key becomes `(organizationId, fieldKey, value)`. A
global reference namespace is a feature an operator asks for, not one they inherit from a constraint.

## What a number discloses

A row you cannot read is protected by a `where` clause. A **count** of those rows is not, and neither
is a sum, a percentage, or a "3 results" hint on an empty list. These are the derived surfaces
(T33.5c), and they leak without returning a single row.

Every aggregate in the back office narrows by the acting organisation: dashboard tiles and their nav
badges, the tax and sales reports, admin-search result counts, i18n coverage percentages, and the
bulk-selection visibility guard. Two rules fall out of doing it:

**The cache key carries the organisation.** Narrowing a widget's query makes its value one
organisation's answer; the key it is stored under decides who is handed that value back. A key of
`widget:config:days` leaves the leak fully intact and moves it into Redis, where the source query
looks correct and nothing in the codebase reads as wrong. The organisation is in the key
unconditionally — not gated on the widget declaring that it touches scoped data, because that is
exactly the question an author should not have to answer correctly for the cache to be safe.

**A count that narrows must narrow on one axis only.** The bulk guard compares "rows you can see"
against "rows that exist". If the second count is not organisation-narrowed too, another
organisation's row shows up as a row _you may not see_ — a 403 that confirms the id is real, where
the honest answer is that it does not exist here.

### An organisation sees its own people, and an account is the instance's

🔴 **An account is a person, not a tenant's record** (`User` in `scoped-tables.ts`), so it carries no
organisation to narrow by. Who an operator of one organisation sees is decided by what the person has done
there ([D-013](decisions/D-013-whose-people-an-operator-sees.md)):

- `GET /admin/people` answers the acting organisation's people, whoever asks: their name, how and since when
  each is related, and the contact details that organisation's own records hold.
- `/admin/users` and everything under it answers 403 `user.instance_only` to whoever acts for one organisation,
  whatever their role there grants. So do the wallets (`wallet.instance_only`), broadcasts, newsletter subscribers,
  customer groups of a person and tax profiles.
- A role that carries `users:manage` may therefore be given inside an organisation. It opens that
  organisation's people, and no account.

A relation counts only where the PERSON made it, signed in as themselves. A new kind of record that names a
person declares it in its module's `personRelations`, and a list that shows a person's address asks
`emailsShownTo` for it.

The sign-in attempts and the address blocks are the instance's as well, and are refused there: `/admin/security`
answers 403 `security.instance_only` to whoever acts for one organisation.

### Aggregates that must NOT narrow

Three kinds, each recorded in `DELIBERATELY_UNSCOPED` with its reason:

**The instance's own operational record** — the audit feed and the notification-failure badge. These
belong to the operator, and narrowing either would let a tenant filter itself out of the log kept
about it.

**Delete-guards over something the instance shares.** `usageCount` counts the orders denominated in a
currency; `countOrdersInState` counts the orders sitting in an order state. Both protect an
instance-wide object, so both must see everything that object is shared with — a narrowed guard
reports zero and lets one organisation delete a currency or a state that another organisation's
orders depend on.

**The storefront**, which has no acting organisation to narrow by. Public content, term pages,
reverse-reference lists, and the customer dashboard's published announcements. Where the answer must
still be bounded, the CART's organisation does it, applied in the service — the same division of
labour `findCouponByCode` uses.

### Notifications stay on the instance's inbox

An event in organisation A reaches the recipients configured for A, and this needs no narrowing code:
per-record recipients come from the record itself. A form's lead notification goes to that form's
`notifyEmails`, and the form is organisation-owned, so the addresses are within A by construction.

The fallback is the instance-wide `ops_notification_emails` setting, and it stays instance-wide
deliberately. Under this instance's model — one shop whose organisations own content, not a
marketplace of sellers — the ops inbox is the shop's own staff, and the operator who acts on a failed
delivery is the one person who must see every organisation's. Per-organisation notification
recipients are an organisation-level settings overlay (IDEA-33.6), not a narrowing of this one.

## Declaring a capability (M72 T72.5)

**A capability is declared by the unit whose guards check it, and a migration never grants it.**
Each unit's manifest lists its capabilities in `contributes.capabilities`
(`src/modules/<id>/domain.ts`): the kernel's 26, content's 2, engagement's 5 and commerce's 24. The
core's keep one literal union in `src/services/authz/capabilities.ts`, so a typo in a first-party
guard is a compile error; who holds each by default is `system-roles.ts`. A module outside the core
declares `defineCapability({ key, grantedTo })`, where `grantedTo` names system roles, and the
developer role among them whenever any is named: the install tier holds whatever a system role holds.

- **The system roles' grants are reference data.** Every install and upgrade syncs each system
  role to its spec's grants plus every grant the enabled modules' capabilities make to it. A
  capability a module brings reaches its roles with no migration. `migration-conventions.test.ts`
  refuses a new migration that inserts into `role_capabilities`; the fifteen that predate this are
  frozen by name until the M73 squash.
- **A custom role is the operator's.** The sync never adds to it or takes from it.
- **An instance has what its units declare.** The role editor's catalogue
  (`GET /admin/roles/capabilities`) lists the capabilities of the kernel and the enabled modules,
  each with its owner. A grant of a disabled module's capability is kept: not listed, not dropped by
  an edit, refused if somebody tries to grant it now, and in force again with the module.
- **A guard nobody could pass stops the boot.** Every route's permission must be reachable from a
  capability this instance has, and every `requireCapability` must name one; the error names the
  route and the key. The kernel owns the `content:*` family, `forms:manage` and `specs:manage`
  because its own field metadata, field sets and content translation are gated on them.
- **A resolved set is not composition-dependent for the core's capabilities.** A stored grant of
  one resolves whether or not its module runs here, because the answer is cached per user across
  processes; one no unit here declares resolves to nothing.

## Granting a capability in a migration (before M72)

Kept for the migrations that did, and for the next reader of them. Select the grants and **JOIN
them against `roles`**. Never `INSERT ... VALUES` a hardcoded
`role_id`.

```sql
INSERT INTO "role_capabilities" ("role_id", "capability")
SELECT "roles"."id", grant_row.capability
FROM (
  VALUES
    ('role_sys_developer',   'orders:manage'),
    ('role_sys_super_admin', 'orders:manage')
) AS grant_row(role_id, capability)
JOIN "roles" ON "roles"."id" = grant_row.role_id
ON CONFLICT ("role_id", "capability") DO NOTHING;
```

`ON CONFLICT ("role_id", "capability") DO NOTHING` looks like it makes the plain form safe and does
not. It absorbs a **duplicate**; a **missing parent row** is not a duplicate, so the foreign key to
`roles` still fires. Against an empty `roles` table a blind grant kills the whole deploy with
`role_capabilities_role_id_fkey` — a message naming the constraint and not the cause, so it reads as
a schema problem rather than a seed-ordering one (#552).

The JOIN turns that into a **skip**: a grant for a role that does not exist is not a grant, and
skipping it is the right answer rather than an error. The row arrives when the seed does.

The exception is a migration that creates the roles itself first —
`20260822140000_roles_as_data` inserts the five system roles and then grants against them in the
same file, and its blind insert is safe because the statement above it created the parents.
`test/unit/migration-conventions.test.ts` derives that from the SQL rather than keeping it on a
list, and refuses every other blind grant, naming the file.

**Two shipped migrations are frozen in the unsafe form** —
`20260824170100_grant_organization_capabilities` and
`20260826160000_grant_impersonation_capability`. Prisma keys an applied migration by name _and_
checksum, so editing either would give every deployed instance a mismatch on its next
`migrate deploy`. `20260902300000_repair_blind_capability_grants` re-states their six grants safely,
and the two are recorded as named exceptions in the guard. A chain that meets an empty `roles` at
those two still dies there and nothing placed after them could rescue it — which is why the
protection that matters is the guard on the _next_ one.

**A core capability is never a migration** (since M72 T72.5). It needs an entry in
`src/services/authz/capabilities.ts`, an expansion in `legacy-aliases.ts`, a resource in
`catalog.ts`, a place in `system-roles.ts`, its owner's manifest — and a test that BUILDS an
operator holding it and passes the gate. A fine-grained permission no capability expands to is a gate nobody can pass, and
it is indistinguishable from one that works until somebody needs to pass it.

## Legacy aliases

The twenty coarse `<area>:manage` capabilities resolve through an explicit
expansion table (`src/services/authz/legacy-aliases.ts`) while T33.2c migrates
the routes. The table is asserted by a test, so narrowing an expansion is a
deliberate act.

**`audit:read` is the entry that must never be generated mechanically.**
Nineteen of the twenty end in `:manage`; that one does not. A table derived from
the suffix would give it a manage expansion, and every alias holder would gain
write access to the audit log — the one record whose entire value is that nobody
can edit it. Its expansion is read-shaped: `view`, `list`, `search`, `report`,
`export`.

`content:manage` expands to `content.*`, a wildcard, because content types are
data: enumerating them would go stale the moment an operator adds one.

**Removal criterion:** an alias goes when the last route that declares it stops
doing so. Not before, because both have to resolve during the migration, and not
later, because a second vocabulary that nothing uses is a trap for the next
reader.

## The developer tier

`instance` and `locales` are install-level resources. They sit above
super-admin: the seeded developer role grants them and the super-admin role does
not. Nothing about that is special-cased in the matcher — it is simply which
role holds which grant, which is why a super-admin cannot hand them out either
(they do not hold them, and nobody grants what they do not hold).

## Registered, and held by nobody (#560)

There is a second axis, and it is not the developer tier wearing a different
hat. The developer tier is a **ceiling**: a super-admin must never hold
`instance:manage`, so a grant would be an escalation. `UNASSIGNED_BY_DEFAULT`
in `src/services/authz/capabilities.ts` is a **default**: any role may be given
one of these, and none is given one until somebody decides to.

Who gives one out (#5, F-232): nobody holds one when the instance is provisioned, so "grant only what
you hold" would leave each of them a gate nobody can open. The install tier, which holds
`instance:manage`, may grant one of these without holding it, on a role or by assigning a role that
carries it. A super-admin may not, since it is denied the install tier. Once given, such a
capability is passed on by its holders like any other, and every other guard (outranking, the
developer ceiling) still applies.

Merging the two would be wrong in both directions. A developer-only capability
that became grantable is a security hole; an unassigned capability that became
ungrantable is a gate nobody can pass, which is indistinguishable from one that
works until the day it matters.

`supervision:read` is the first entry, and it is the reason the axis exists.
`SUPER_ADMIN_CAPABILITIES` is derived as "everything except the developer
tier", so a new capability otherwise reaches super-admin the moment it is
written. Seeing what another operator did is a power over colleagues — with the
order desk live, an operator composes orders, sets discretionary discounts and
marks them paid — so it arrives by a deliberate grant rather than with the
install. The set is subtracted from **every** derived role including developer:
"held by no role by default" means every role, or the power arrives with the
install after all.

It needs **no migration**, and that follows from the same fact rather than
being a convenience: no role holds it, so there is no `role_capabilities` row
for a migration to write. `test/unit/system-roles.test.ts` asserts that no
migration grants it, because "we did not need a migration" is the kind of claim
that quietly stops being true.

What it actually gates, and the parameters behind it, are documented with the
rest of the list vocabulary in [list-contract.md](list-contract.md) — including
the part that is easy to get backwards: the capability decides who may **name**
another person, and it never widens what that person's rows are. A supervisor
whose own scope is narrow passes the gate and still gets an empty page.

To grant it, an instance adds the capability to a role like any other. The
permission it expands to is `supervision.list` — a resource of its own rather
than a verb on `users`, `orders` or `audit`, because the question it answers
cuts across resources: one right lets a manager filter orders, entries, cases
and submissions by operator. Attaching it to any single resource would either
scatter four permissions or hand the power to whoever administers that one
surface.

### One suffix, not two

`parseGrant` splits on the last colon and understands exactly one suffix —
`:own`, `:all` or `:all_orgs`. The record and organisation axes cannot be
combined in one grant string, and a grant that tries (`…:own:all_orgs`) grants
**nothing**: deny-by-default, correctly, and silently. A supervisory grant that
should reach only one organisation does not need a second suffix, because the
acting organisation already narrows every read through `whereForOrg`.

## Naming the actor

Every response that carries an actor id also carries the person (#545). The id
stays; the object sits beside it.

**Hydration follows the referencing row.** If you may read the audit entry, the
entry or the submission, you get its actor — no extra capability (owner,
2026-08-25). The alternative was gating it behind a users-read capability, which
would make the audit log unreadable for exactly the operator it exists for.

That is only safe because the shape exposes **strictly less than the user
record**: an id, a display name, an avatar and a deleted flag. Nothing else. A
meta-test pins the property list and `additionalProperties: false`, so adding
`email` here is a decision somebody has to argue for rather than a one-line diff
— otherwise every comment list quietly becomes a user directory readable by
anyone who can read comments.

### Two representations, and why

|           | Admin surfaces                                                  | Public surfaces                                                           |
| --------- | --------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Name from | the ACCOUNT — `firstName lastName`, else the email's local part | the PUBLIC PROFILE, and only when `isPublic AND profileStatus = APPROVED` |
| Fallback  | —                                                               | `Member`. Never the account, never any part of an email                   |
| Avatar    | always null                                                     | the profile's, under the same gate                                        |

`PublicProfile.displayName` is set by the user and starts life `PENDING`.
Sourcing an audit trail from it would let somebody put an unvetted string in
front of the operator reading the log about them, which is why the back office
reads the account instead.

The public fallback is anonymous rather than account-derived for the mirror-image
reason. `isPublic: false` is the user's own recorded answer to being named, and a
fallback that names them from the account anyway overrides the switch it is
falling back from — publishing `jsmith` out of `jsmith@gmail.com` to a storefront.

**To an operator of one organisation, a person without a name is a reference.** The local part of an email
is part of an address that operator may not see ([D-013](decisions/D-013-whose-people-an-operator-sees.md)),
so they read "Unnamed account 7K3QX", in their language: the same for that person each time, and different in
another organisation. Their own organisation's staff keep the fallback above, and whoever speaks for the
instance reads what they always did. The resolver takes the reader from the request. A caller outside an
operator's request names one (`INSTANCE_READER`, `staffOf(organizationId)`); one that names none gets the
reference.

### An erased account

GDPR erasure scrubs the user row in place and detaches only three relations
(`formSubmission.userId`, `entry.authorId`, `asset.createdById`). Everything else
keeps its actor id — the audit log, entry versions, wallets, memberships, role
assignments, payment transactions — so hydration meets erased users routinely.

They resolve to a tombstone with `deleted: true`. Note what that is protecting
against: the name fallback reads the email's local part, and erasure rewrites the
address to `deleted+<id>@deleted.invalid`, so without the check the audit log
would have called the actor **`deleted+cm3x9f2…`** — an id, dressed as a person.

A row whose actor id was _detached_ reports `null`, not a tombstone. It has no
actor at all, and naming one would invent it.

## Why was I denied?

A 403 says `auth.you_do_not_have_permission_to` and stops there, which is right
for the person who hit it and useless for the operator holding the ticket. The
answer exists — spread across a role's grants, the alias table, a membership and
the acting organisation — and reassembling it by hand is what
`GET /admin/permissions/explain` replaces (#151).

It answers **both ways**. `granted` is not a courtesy: "the panel says she can,
prove it" is the same question asked by QA rather than by support, and a
diagnostic that only explained refusals would be half a tool.

### It re-runs the decision; it does not re-implement it

The verdict comes from the same `permissionGranted(permissionsForCapabilities(…))`
call the route gate makes, over capabilities resolved by the same functions, in
the same order `authenticateAdmin` resolves them. Only the **reason** is new, and
a reason is derived by inspecting which input was empty.

This is not fastidiousness. T33.1e removed a second authority on purpose; a
diagnostic that quietly grew into another would be the same bug wearing a helpful
face, and on the day the two disagreed the explanation is the thing people would
believe. The endpoint bundle pins it by driving real requests through real routes
and comparing the status code with the explanation, for every system role. The row
that makes the comparison sharp is `order_workflow.config`: `orders:manage` grants
_reading_ the workflow graph and not rewiring it, so a diagnostic that matched by
resource prefix — the way the Quark precedent's `str_contains` did — passes every
other row and fails that one.

### The reasons are ordered as the pipeline decides

| Reason                                     | What it means                                              |
| ------------------------------------------ | ---------------------------------------------------------- |
| `unknown_permission`                       | Not in the catalog. A typo, or a content type that is gone |
| `no_admin_identity`                        | Not an administrator, so no admin route is reachable       |
| `account_not_active`                       | Deactivated or erased; refused before any gate             |
| `not_a_member`                             | Not an active member of the organisation asked about       |
| `grant_expired`                            | They held it, and the grant's end date has passed          |
| `no_roles_in_context`                      | No role held here, so the grant set is empty               |
| `capability_not_in_organization_role`      | Held on the instance; the role held _inside_ lacks it      |
| `developer_tier_not_reachable_by_wildcard` | A wildcard matches, and never reaches the install tier     |
| `no_grant_covers`                          | Roles exist, none of their grants covers it                |

The **first** thing that refused is the thing to fix: telling an operator to widen
a role when the account is deactivated sends them to the wrong screen. Where two
answers are both true — a member of an organisation with no role there, who holds
the capability globally — the more actionable one wins, so an empty role set is
reported ahead of the narrowing.

One of these cannot be reached through the database today. Roles grant coarse
capabilities and the alias table expands them to concrete strings, none of which
is a wildcard over an install-tier resource, so
`developer_tier_not_reachable_by_wildcard` describes a rule `permissionGranted`
enforces right now against a grant nothing can yet write. When T33.2c lets roles
grant permissions directly, `*.config` becomes writable and the branch goes live —
which is why the derivation is a pure function with its own unit test rather than
an unproven branch that would one day mislabel that refusal as `no_grant_covers`.

### It is a diagnostic about a person, not a way to read one

The subject is named with the closed actor shape (see [Naming the actor](#naming-the-actor))
and nothing else: no email, no status detail beyond the coarse reason, no
membership list. An explanation that leaked a directory would disclose more than
the 403 it explains.

Two gates, not one. The route requires `roles.view`, because seeing how grants
resolve is part of administering them. Asking about **somebody else** additionally
requires `users.view` — otherwise anyone who may look at roles could probe another
account's standing, and "is this id an active administrator" is exactly the fact
`users.view` gates. Asking about yourself needs neither: a person's own access is
not a disclosure to them.

## May A act as B

Impersonation is M34 T34.1's feature; the comparison behind it is here, because
"may A act on B" already had an answer and a second ranking invented for a second
verb is a second thing to keep in step (#154). `mayImpersonate` is
`assertOutranks` restated: **strictly** below, never at or below. Two peers able
to sign in as each other defeats attribution, which is the only thing
impersonation has going for it.

The install tier is never impersonable — not "unless you outrank them", but never,
by anybody, including another holder. A developer account can change what the
instance is, so a session acting as one is an instance takeover carrying an audit
trail that says somebody was helping a customer.

That check reads the **capability**, not the role's key. An operator who mints a
role called "Helpdesk" granting `locales:manage` has created another install-tier
account whatever they called it, and a check that read the key would wave it
through.

The verdict names its reason so an audit trail can; the refusal does not. The
grant-path guards name the target's level in their message, and here that would
tell an operator exactly how far above them an account ranks — a refusal is not a
place to disclose the org chart.

## May A close B's account

Deactivating an account, and reactivating one, takes the same comparison when the account holds a
role (M81 T81.20): the actor outranks **every** role it holds, strictly, or the answer is 403
`role.cannot_act_on_role_at_or_above_your_level` and nothing is written. `users.block` is what a
support operator holds to close a customer's account, and it used to close the instance owner's as
well: the last-administrator floor refuses only when nobody else is left. Demotion has refused the
same end since #817, on the same function.

- **An account holding no role is unchanged**: a customer's is anybody's who holds the permission.
- **The grants are read, not `User.role`.** A demoted account keeps its grants, and is somebody's
  senior again the day it is promoted.
- **Global roles only.** A role held through a membership in an organisation is not compared; the
  actor's rank is the global one.
- **The bulk action runs the same service**, so a row of a batch fails with that key (`errorKey`)
  and the rest of the batch goes on.
- **Self and the two floors answer as before**: the actor's own account is 409 before rank is read,
  and the last holder of the instance grant is 409 to an operator who outranks them.

### And the acts that reach the same end (M81 review A1, #1418)

Four more acts on an account were the same end by another verb, and compared nothing but the
permission. They take the same rule, on the same function (`assertOutranksEveryRoleOf`,
`src/services/authz/guards.ts`):

| Act                                            | Route                                                                                          | What it was, on an operator's account                                           |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Changing the email                             | `PATCH /admin/users/{id}/email`                                                                | the takeover: the junior's own address with `markVerified`, then a sign-in code |
| Changing the phone (set or cleared)            | `PATCH /admin/users/{id}`                                                                      | the same by the other identifier, wherever sign-in by phone is on               |
| Ending the sessions, all of them or one by one | `POST /admin/users/{id}/sessions/revoke-all` · `DELETE /admin/users/{id}/sessions/{sessionId}` | deactivation without the status change, repeatable at will                      |
| Erasing the account                            | `DELETE /admin/users/{id}` and the `delete` bulk action of `users`                             | deactivation with no way back (#1418)                                           |

- **A profile edit that changes no phone compares nothing.** Correcting a senior's name is what
  `users.edit` is for; the rule is on the identifier, not on the row.
- **The operator's own account** is not compared on the email, the phone and the sessions: nobody
  outranks themselves, those routes never refused it, and it is their own access. Erasure keeps its
  own 409 (`user.no_self_delete`), read before rank.
- **The refusal stands before anything is done**: before the notice to the old address, before the
  stored exports are purged, before a session is looked up.
- **The system is not an operator.** A recipe taking back the account it created
  (`SYSTEM_ACTOR_ID`) holds no rank and is compared with nobody.
- **The single-session route was not on the review's list.** It is guarded with the three others
  because a rule on "all of them" that leaves "each of them" open refuses nothing.

Not compared, still: support access to an operator's account has its own rule (below, "never the
install tier"), and merging accounts refuses any account that holds a role at all.

Reactivating asks for `users.block` **as well as** `users.edit`, for one release: what one
permission closes, the same permission opens. Both expand from `users:manage` and from nothing
else, so no role is refused by the addition; the upgrade note
(`docs/upgrade-notes/closing-an-operators-account-takes-rank.md`) says so.

## Grants that end

A role assignment and a membership may carry an end date (#150) — a contractor,
somebody covering a colleague. Two mechanisms, and the owner chose both
(2026-08-26). They are not alternatives; they do different jobs, and only one of
them is security.

**The read-time check is the enforcement.** Every read that resolves authority
spreads in `liveGrantFilter()`, so an expired grant stops applying at the instant
it expires — not when a job next runs, and not at all if that job is broken,
paused, or was never deployed. A feature whose safety depends on a cron running
on time is a feature with an open window.

**The sweep is the housekeeping.** `sweepExpiredGrants` removes the rows hourly
and records each removal in the audit log, so the panel stops showing dead grants
and there is something to point at when somebody's access stops. It reads before
it deletes on purpose: a bare `deleteMany` is one query and tells the log
nothing, and "somebody lost access at 04:00" with no row to point at is worse
than the state before the sweep existed. The entries carry **no actor** — time
removed the grant, not a person, and naming the operator who set the date would
put their name on an act they did not perform today.

The window is **half-open**, like every other range here: `expiresAt` is the
first instant the grant no longer applies, so adjacent grants tile rather than
overlapping by one instant.

### The floor counts only permanent grants

`countFloorHolders` counts holders of `instance:manage` whose grant has **no end
date at all**. An instance whose sole install-tier holder holds it until Friday
is an instance that locks itself out on Friday, and a floor that counted them
would call that change safe.

One word in that count also refuses the subtler act. Guard 4 already re-counts
the floor after every role write, so putting an end date on the last permanent
holder is now refused at the moment it is scheduled rather than discovered on the
day it happens. That is the argument for expressing the rule as "what counts as a
holder" rather than as a new check: the guard that catches it is one that already
existed.

### An expiry narrows; it never rewrites

An expired membership resolves to `SUSPENDED` and its **declared** status is left
untouched — the same shape an organisation suspension already had, so extending
the date restores whatever the row said. `expired` is reported as its own boolean
rather than as a third status value, because a client that could not tell an
expiry from a suspension would render the wrong sentence and offer the wrong
button.

### The cache cannot outlive the grant

T33.1b built `effectiveTtlSeconds` a milestone before anything could set a date,
precisely so this would not need retrofitting: a cached capability set expires
with the **soonest** grant that produced it, never after. `resolveGrants` returns
that date alongside the set, so the clamp is applied where the answer is cached
rather than remembered at each call site.

### The rule, not the fix

Nine places resolve authority from a grant. Eight had to start filtering on a
date; the ninth — the invalidation list — must not, because an expired holder can
still have a warm cache entry. That difference between "forgot" and "decided" is
invisible in a diff, so `test/endpoint/_meta/grant-expiry-reads.test.ts` requires
every read of a `roleAssignment` or a `membership` to use one of the helpers or
to name itself with a reason.

## What an organisation may decide for itself

An organisation may answer a subset of the instance's settings differently
(#153) — its own logo, its own legal name, its own inbox. `OrganizationSetting`
is an **overlay**, not a copy: the `Setting` row stays the definition (its type,
its config, whether it is public) and the overlay carries only a value. Two
tenants must never be able to disagree about what a setting IS.

### Opt-out, with the cost paid where it can be seen

The owner chose opt-out (2026-08-26): a key is overridable unless
`setting-overrides.ts` names it. That is the flexible half of the trade and it
has a real cost — a setting added next year becomes tenant-overridable without
anybody deciding it should. So the overridable set is **pinned** by
`test/unit/setting-overrides.test.ts`: a new key arrives as a line in that diff,
and adding it is an act rather than a silence. That is all the opt-in model was
ever buying.

Three kinds of thing stay with the instance, and each denial says which:

- **the install tier** — what the instance IS;
- **the shop's own rules** — VAT, reserve windows, payment providers, wallets.
  One shop and one merchant account: "organisations own CONTENT, not a
  marketplace" is the ruling this follows from;
- **safety and uniqueness** — upload limits, the anti-automation cost, download
  token lifetimes, robots.txt, tracking-code prefixes. A control is not a
  preference, and a uniqueness prefix that varies per tenant is a collision
  waiting to be found.

### The registry belongs to the instance

A tenant may answer a key. They may not decide what keys exist, what type one
is, or whether it is public — so creating and deleting are refused outside root,
and the update path narrows to the value alone. Enforced in the SERVICE rather
than the route, so a service caller acting for a tenant cannot reach the
instance's row by another door.

### The classification is checked on the way out, not only on the way in

The resolver applies it too. That looks redundant for exactly as long as the
classification never changes: the moment a key moves back to instance-only,
every override already written for it is still in the table, and a resolver that
trusted the write path would go on serving them. Re-classifying stays a code
change rather than a data migration — the lesson T33.5b paid for.

### Root is the instance

An absent organisation, or the root one, resolves to the instance value with no
second query. That is what T33.4b settled, so looking for an override at root
would be looking for a row that must never exist.

### It reverses one earlier ruling, deliberately

M33 T33.5c kept `ops_notification_emails` **instance-wide**, on the grounds that
on a one-shop instance the ops inbox is the shop's own staff. This is the feature
that changes that, and the owner decided it should (2026-08-26): an organisation
that names its own inbox gets it, and one that does not still reaches the
instance's. The fallback is what keeps the earlier reasoning true for every
instance that never uses the feature.

The public `GET /settings` stays instance-wide. There is one storefront to
describe; the overlay is for the back office and the messages it sends. `GET /seo/site` is narrower and does
follow the storefront's key (F-421): it states who the site at that address is, and the address was already the
organisation's own.

## What a person may decide for themselves

An account holder answers a **registered** preference (M34 T34.6a), stored in
one JSONB column on `User`. The column is open; the vocabulary is closed —
`src/services/account/preferences/registry.ts` declares every key, the write
path refuses one it has not declared, and the read path projects through it.

This is a third layer, and it is worth naming all three because they are easy to
confuse:

| Layer                 | Whose answer       | Where it lives                |
| --------------------- | ------------------ | ----------------------------- |
| `Setting`             | the instance's     | `settings` table              |
| `OrganizationSetting` | one organisation's | the overlay (#153)            |
| `User.preferences`    | one person's       | a JSONB column on the account |

They do not substitute for one another. A company naming its own ops inbox and
a person switching off delivery emails are different decisions about different
messages, and neither can answer for the other.

### The column is open so that a switch is not a migration

Quark's `create_persons_table` declares sixty-seven columns, and the class
hierarchy above it declares forty-two field types. A boolean per switch is how a
table gets there. What that model buys — a closed vocabulary — is bought here by
the registry instead, at no schema cost: retiring a preference is a deletion in
code, not a migration chasing rows.

Only what the person actually **answered** is stored. Writing the resolved set
would freeze today's default into every account that has never been asked, so an
instance changing a default later would change it for nobody.

### A notification is unsilenceable unless a preference names it

`silenceable.ts` is the security half. Two rules, and the first needs no list:

- **an ADMIN-audience event is never a personal preference.** That inbox is a
  recipient list an organisation named (#153); a personal opt-out that removed
  somebody from it would let one person stop an ops notice reaching the address
  it was sent to.
- **user-audience events that are the product rather than a courtesy** —
  security notices, receipts, the statutory cooling-off notice, case progress,
  wallet movements, the newsletter's own consent flow — are named, each with the
  reason a refusal quotes.

Everything else is silenceable only if a preference explicitly names it, so an
event added next year cannot be silenced by accident. The set that CAN be
switched off is pinned by `test/unit/preference-registry.test.ts`: widening it
is a line in a diff, the same device that keeps the tenant-overridable settings
honest.

`account.support_access` is the case the owner ruled on (2026-08-26). An
instance may switch the whole event off by policy — a decision on the record —
but a customer cannot silently lose the notice that support signed in as them.

### An operator may set a preference while impersonating, and that is deliberate

`PATCH /me/preferences` is not on the impersonation denylist. "Please stop
emailing me about deliveries" is an ordinary support request, and the denylist
exists for credentials and the identity a recovery flow depends on. The reason
it is safe is structural rather than trusted: no preference can silence a
security notice, so there is nothing here an operator could switch off that the
account holder needed to see.

## Moving the address an account is reached at

Email is the recovery channel, so changing it is an account-takeover vector at
both ends (M34 T34.6b). A typo hands the channel to nobody; a hijacked session
hands it to somebody. The path this replaced did it in one write — the new
address landed on the account and a verification link went after it — so a
mistyped address had already taken the account over by the time anyone noticed.

### The request is a state, not a change

`pendingEmail` / `pendingEmailTokenHash` / `pendingEmailExpiresAt` hold the
request. The current address stays authoritative: it is what `GET /me/profile`
reports as `email`, what signs the person in, and what receives their messages.
A pending address is deliberately **not** an identifier — if it were, a typo
would hand a sign-in route to whoever owns the address that was typed.

The swap is one statement. Atomicity is the whole point: a half-applied change
(a new address that is not verified, or a cleared request whose address never
moved) is worse than no change at all. The unique index on `email` is what
refuses an address taken while the request was open, and the old address's own
verification token is burned in the same write — left alive, it would mark the
NEW address verified on the old one's say-so.

### Both addresses hear, and they hear different things

The new address is **asked** to prove it can be read. The old address is
**told**: a change was requested, nothing has changed yet, and here is how to
stop it. The old address is where the real owner still is, and a change they did
not ask for is the visible half of a takeover — a flow that mailed only the new
address would be a takeover nobody is told about.

### A taken address is refused by silence

A request naming somebody else's address behaves exactly like one naming a free
address: the pending state is stored, the old address is notified, the same
response comes back. The only difference is that no confirmation link is sent,
so the change can never complete and lapses like a typo. Storing the pending
state in that case is deliberate — if a taken address were refused, or silently
not stored, `GET /me/profile` would answer differently for a taken address than
for a free one, and the flow would be an oracle for which addresses have
accounts.

### An unconditional step-up, and the hole that had to be filled first

Both `POST` and `DELETE /me/profile/email` sit behind `buildFreshStepUpGuard` —
the same wall impersonation sits behind, and for the same reason: the risk is an
unattended or stolen session, and a session cookie alone is exactly what an
attacker has.

That wall is only fair if every account can pass it. Until now a step-up window
was opened only by a second factor or an admin password login, which left
passwordless customers — most account holders — unable to produce a step-up
proof at all. So **completing any sign-in now opens the window**, which is what
the step-up guard's own description always claimed ("a fresh login or a
`POST /me/security/step-up` within the window"). Branches that hand back a 2FA
challenge open nothing: nobody has authenticated yet.

## Three rules the maintainer confirmed (#97)

Each was the code's behaviour found while mapping admin-panel screens to permissions; each is now a
decision, with a test.

- **Restoring a payment method needs the right that trashing it needs**, `payment_methods.destroy`,
  not `payment_methods.create`. Whoever may trash one may undo it
  (`test/endpoint/admin/payments.test.ts`).
- **Creating, changing and deleting a tax zone are for the instance's operators only.** An operator
  acting for one organisation gets `403` `tax.zones_are_the_instances` on all three; a zone is
  what every organisation's prices resolve against
  (`test/endpoint/admin/tax-reads-and-zone-delete.test.ts`).
- **What every organisation shares is written by whoever speaks for the instance (#222).** A role, a tax class, a
  shipping rate, a redirect, a channel: every model `scoped-tables.ts` gives to the instance. The route takes
  `instanceWrite` (`src/plugins/instance-guard.ts`), and an operator acting for one organisation gets `403`
  `organization.instance_only`. Older areas answer a key of their own. The few writes that stay open, each with its
  reason, are the list `OPEN` in `test/endpoint/_meta/instance-writes.test.ts`, which sends every write of the admin.
- **A shared record is read by an organisation where its screens need it, and not where it shows what the others did
  (#222).** Failed jobs, service clients, channels, carriers, broken addresses, the retention reports and the live
  connections take `instanceRead`, with the same key. The reads that stay open, each with its reason, are the list
  `READS` in the same test, so a new one fails it until it has a guard or a reason.
- **`stocktake_review:manage` expands to `stocktake.view`, `stocktake.list` (#348) and `stocktake.process`.** The person who
  closes a count can look at it (`test/endpoint/admin/stocktakes.test.ts`).

## Where the rules are enforced

| Rule                                                             | Enforced by                                                               |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------- |
| One authorisation answer per request, from rows                  | `src/plugins/auth.plugin.ts`                                              |
| The acting organisation and its defaults                         | `src/services/organization/acting-organization.ts`                        |
| Root membership for every user, past and future                  | the trigger `users_enrol_in_root_organization`, in the baseline migration |
| Union across roles, cached, busted on every write                | `src/services/authz/capability-resolver.ts`                               |
| The four escalation guards                                       | `src/services/authz/guards.ts`                                            |
| Role data written in exactly one module                          | `test/endpoint/_meta/role-writes.test.ts`                                 |
| Segment-wise matching, alias expansions                          | `test/unit/authz-vocabulary.test.ts`                                      |
| Every org-scoped route checks the organisation                   | `test/endpoint/_meta/organization-scope.test.ts`                          |
| Invitation binding, single use and expiry                        | `src/services/organization/invitation.service.ts`                         |
| No authorisation data in any token                               | `test/integration/auth-token-shape.test.ts`                               |
| Every table classified, reference data global                    | `test/unit/scoped-tables.test.ts`                                         |
| Every scoped read narrows, or says why not                       | `test/endpoint/_meta/organization-scope-reads.test.ts`                    |
| No aggregate, count or total crosses an organisation             | `test/integration/organization-derived-surfaces.test.ts`                  |
| One organisation's tile never served from another's cache        | `test/integration/organization-widget-cache.test.ts`                      |
| Every actor id is resolved, and the shape stays closed           | `test/endpoint/_meta/actor-representation.test.ts`                        |
| An erased account never resurfaces through hydration             | `test/integration/actor-representation.test.ts`                           |
| The denial explanation agrees with the gate that refused         | `test/endpoint/admin/permission-explain.test.ts`                          |
| Which refusal gets named, including the branch not yet live      | `test/unit/authz-denial-reason.test.ts`                                   |
| Impersonation outranks strictly, and never the install tier      | `test/endpoint/roles/role-guards.test.ts`                                 |
| Closing or opening an operator's account takes rank              | `test/endpoint/admin/admin-users-privileged.test.ts`                      |
| An operator's email, phone, sessions and erasure take rank       | `test/endpoint/admin/admin-users-privileged.test.ts`                      |
| Which permissions the two status routes declare                  | `test/unit/admin-user-route-guards.test.ts`                               |
| Every grant read filters on its expiry, or says why not          | `test/endpoint/_meta/grant-expiry-reads.test.ts`                          |
| An expired grant stops applying with no sweep having run         | `test/endpoint/roles/grant-expiry.test.ts`                                |
| Every setting is classified, and the overridable set is pinned   | `test/unit/setting-overrides.test.ts`                                     |
| A tenant answers a setting; only the instance defines one        | `test/endpoint/admin/setting-overrides.test.ts`                           |
| An impersonated session names two people and grants nothing      | `test/endpoint/auth/impersonation-session.test.ts`                        |
| Two gates on starting one, and a stop that really stops          | `test/endpoint/auth/impersonation-start-stop.test.ts`                     |
| No credential route is reachable from a support session          | `test/endpoint/_meta/impersonation-denylist.test.ts`                      |
| A support session is attributed, announced, and ends on time     | `test/endpoint/auth/impersonation-audit.test.ts`                          |
| A support visit is visible in the directory, and stops being     | `test/endpoint/admin/user-sessions.test.ts`                               |
| Revoking a session kills its whole rotation chain                | `test/endpoint/admin/user-session-revoke.test.ts`                         |
| A customer's activity feed leaks no address and no other's event | `test/endpoint/auth/security-activity.test.ts`                            |
| One password sign-in, shared by the admin and customer surfaces  | `test/endpoint/auth/sign-in-methods.test.ts`                              |
| Nothing hashes a password behind the policy's back               | `test/endpoint/_meta/password-writes.test.ts`                             |
| A preference is declared, and what may be silenced is pinned     | `test/unit/preference-registry.test.ts`                                   |
| An opt-out is honoured, and a receipt is sent regardless         | `test/integration/preferences-notify.test.ts`                             |
| A retired preference stops applying with no migration            | `test/endpoint/account/preferences.test.ts`                               |
| An email change moves nothing until the new address confirms     | `test/endpoint/account/email-change.test.ts`                              |
