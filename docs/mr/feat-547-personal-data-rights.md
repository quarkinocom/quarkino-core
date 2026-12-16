## Summary

The two halves of the same law were in opposite states. **Erasure** existed but was a hand-written
list: nine related models handled, and twenty-eight of the thirty-seven that carry a link to a
person never classified at all — including, since M34, a live routable address in `pending_email`.
**Access** did not exist: this codebase had GDPR _erasure_ and three admin CSV exports, and no way
for a person to obtain their own data. M34 T34.3a assumed a `gdpr-export.service.ts` that has never
been written, which is how the gap was found.

After this branch there is **one classification of every model**, read by both rights so they cannot
drift; an erasure that removes or deliberately retains every piece of personal data with the reason
recorded; and a self-service, asynchronous export delivered by a single-use expiring link, in a
structured JSON document that satisfies Art. 15 and Art. 20 at once.

Three new endpoints, one migration, six new test files, two new mechanical rules.

## Scope

Eight commits: the breakdown, then six sub-tasks. The plan and the reasoning for every decision are
in `docs/milestones/547-548-personal-data-rights.md`; `docs/privacy.md` is the durable record.

| Sub-task | What it is                                              | Issue    |
| -------- | ------------------------------------------------------- | -------- |
| T547.1a  | `personal-data.ts` — every model, two axes, a meta-test | #547     |
| T547.1b  | The erasure walks the map, and closes what it finds     | **#548** |
| T547.2a  | The bundle: identity, account, security                 | #547     |
| T547.2b  | The bundle: commerce, content, cases                    | #547     |
| T547.3a  | The request, the job and its state                      | #547     |
| T547.3b  | Delivery: one link, once, and then gone                 | #547     |

**#548 did not exist when this started.** It was filed while mapping what an export owes, and the
owner decided (2026-08-26) to fix it FIRST, using the classification the export needed anyway.

## The research, and what it decided

Art. 15(3) requires "a commonly used electronic format"; the _structured, machine-readable_
requirement belongs to Art. 20 portability. **JSON satisfies both**, and a dump without field labels
satisfies neither — which is why the bundle is sectioned and versioned rather than a blob. Recital 64
asks for **"all reasonable measures to verify the identity"** of a requester, proportionate to the
data. A session cookie alone is not that for the largest single act of exfiltration this API can
perform, so the request needs a fresh step-up and the file is delivered to the account's own mailbox
— the attacker needs the session _and_ the mailbox, and the real owner is told either way.

The Quark precedent is empty: two marketing mentions, no implementation. Nothing to mirror.

## Key changes

### One map, two readers

`src/services/privacy/personal-data.ts` classifies all 105 models on two axes — `export`
(full / summary / none) and `erase` (delete / detach / scrub / retain) — with a reason required
wherever the answer is negative, and a reason forbidden where it is not, so a `retain` flipped to
`delete` cannot keep arguing for the opposite of what the map says.

The rule that matters is that **the schema overrules the map**. The dangerous mistake is not
classifying a model wrongly; it is filing a table that quietly holds an address as "nothing to do
with a person". So the test derives that judgement from `schema.prisma` itself, and the map cannot
argue with it. It earned its place immediately, twice:

- it found **`twoFactorPendingSecret`**, a column nobody had thought about, missing from the account
  scrub list;
- it refused to let **`Organization`** be filed as impersonal (`contactEmail`, `contactPhone`) until
  somebody argued for it. The argument is on the record: those are the organisation's own business
  contact, reached from the organisation and never from an account — erasing a person must not erase
  their employer.

Rows are reached three ways, because two are not enough: a column naming the account, an **email and
no account at all** (a one-time code, a newsletter subscription, a lead's download grant, a guest's
order), or a **parent** — carrying the relation FIELD as well as the parent model, so the `where` is
built by recursion. `CaseDownloadToken` reaches `CaseDocument` through `document`, which no naming
convention would have told us.

### The erasure, driven rather than remembered

There is no list of tables in `erasure.service.ts`. A model added to the schema and not to the map
fails one test; a model in the map the erasure does not clear fails another, which iterates the map
against a real database and asks each one whether a row survived.

Order is derived from the `parent` links rather than hand-maintained. `Reservation` is the case that
proves it matters: its link to `Cart` is `SetNull`, so deleting the cart first would leave it behind
with nothing pointing at it. NOT NULL columns are handled rather than avoided — a constraint that
refuses a null is exactly how a column gets quietly dropped from a list to stop an erasure throwing.

**What #548 found surviving no longer does**: `pending_email`, `username`, `preferences`, the public
profile with its handle and bio, the passkeys, the recovery codes, the trusted devices and the
password history. Orders, payments, the wallet ledger, cases and the audit log survive **on the
record**, with the reason and the owner's date attached.

### The bundle

A versioned JSON document with named sections, and every field picked by hand — which is the security
design, not an oversight: `...row` is how a password hash reaches a file somebody then emails to
themselves. The rule against credential-shaped keys is **absolute and has no exemption list**, which
is why sign-in methods are a LIST with `method: "password"` as a value rather than an object with
`password` as a key. An exemption list is a thing that grows.

History is read, never recomputed. Every total is the stored snapshot and the address is the one that
was used: a bundle that recalculated a two-year-old order under today's rules would disagree with the
invoice that was actually sent. Somebody else is never in it — a moderator, an operator on a case
event, a counterparty wallet, the admin who wrote a reply — while the fact that the thing happened
stays in.

### The request, the job, the link

`POST /me/data-export` queues the work behind an unconditional step-up and answers with a STATE;
`GET /me/data-export` reports it; `GET /me/data-export/:token/download` collects it once. A support
session may not ask — the POST is on the impersonation denylist, audited under both identities —
while the read beside it stays open, because a status is not data.

Two ceilings that count different things: one request at a time (refused, never substituted, so a
double-click cannot cancel the export somebody is waiting for) and a small number per rolling day,
counted **per account** — the distinction the app-wide limiter cannot make, because an office router
is one address and a stolen session is one account.

The job payload is an id. The failure recorded on the row is a short reason we wrote, never the
driver's message, which can quote a row or an address. A failure is a STATE: pending forever is
indistinguishable from a job that died.

The link needs the session as well as the token, is spent before the bytes go out, and every
re-presentation is recorded. The hourly sweep exists for the FILE — a row saying EXPIRED while the
object survived would be the whole failure, which is why a sweep that cannot delete it leaves the row
READY and tries again.

## Testing & verification

Full green gate on `b0f1a2a`:

```
TEST_WORKERS=4 npx vitest run   → 415 files / 3418 tests, all passing
npm run lint                    → clean (--max-warnings=0)
npm run format:check            → clean
npm run typecheck               → clean (build · seed · scripts · test)
npm run gen:inventory:check     → up to date (444 endpoints)
npm run gen:bundles:check       → up to date (63 bundles)
```

**Six new test files**, and every claim checked by sabotage: the guarded code deliberately broken,
the guarding test watched to fail, then restored. Twenty-three probes across the six sub-tasks — the
map's five guards, the erasure loop, the scrub list, the enquiry payload, the credential walk, the
unscoped section query, the recomputed total, the cart token, the guest-order clause, the named
moderator, the step-up wall, both ceilings, the job payload, the read-time expiry, the rebuild guard,
the diverted notice, the unbound token, the unspent link and the sweep that marks without deleting.

**Three vacuous tests were found that way and fixed rather than trusted:**

- "no row belonging to another account" could not be checked over ids alone — two customers with the
  same name at the same address are indistinguishable once serialised, so dropping `where: { userId }`
  from a section leaked one into the other's file and every assertion went on passing. Each fixture
  stamps a unique marker into every row it writes now;
- "history is a snapshot, not a recalculation" passed against a fixture whose stored total happened
  to equal the arithmetic of its own parts. It now stores a total that deliberately does not;
- the first draft of the erasure sweep would have passed on an account with nothing in it, so the
  fixture is deliberately wide and a second test asserts it really populated what the sweep checks.

## Behavior / compatibility

Additive, with one deliberate behaviour change: **an erasure now removes more than it did.** That is
the defect being fixed, and every additional deletion is a model classified in the map with the
reason on the record. Nothing that was retained before is deleted now; several things that were
silently kept are not.

New surfaces are off by nature: nobody has a pending export until they ask for one, and the request
needs a step-up. `security_data_export_ttl_hours` seeds to the existing constant, so an instance that
never touches it behaves as the code always would have.

## Migrations & ops

One, additive, no backfill:

| Migration                             | What it adds                                         |
| ------------------------------------- | ---------------------------------------------------- |
| `20260827100000_data_export_requests` | the `data_export_requests` table and its status enum |

**Ops:** the worker process gains a `data-export` queue and an hourly sweep scheduler
(`scheduleDataExportSweep`) — a deployment that runs `dist/worker.js` picks both up with no config.
One new setting seeds into the `security` group. One new notification event
(`account.data_export_ready`) seeds on deploy. The export writes to the S3 bucket already configured
for media, under `data-exports/`.

## Security 🔒

Almost the whole diff. The properties worth a reviewer's attention:

- **the export never carries a credential** — a recursive walk of the serialised document rejects
  credential-shaped keys at any depth, and a second test rejects the VALUES, so renaming a key does
  not help;
- **the link is not a bearer token** — it requires the caller's own session, and somebody else's
  token answers exactly as an unknown one does;
- **the file has a lifetime, and the sweep enforces it against storage**, not against a row;
- **an erased account's stored export goes with it** — a deleted row whose object survived would
  leave one person's whole account in a bucket nothing points at any more;
- **a support session cannot ask for an export**, and the refusal is audited under both identities;
- **the throttle counts accounts, not addresses**, which is the only count that constrains a stolen
  session.

Two existing meta-rules caught this branch and both were answered rather than silenced: the #150
grant-expiry rule (an export deliberately reads expired grants — a lapsed grant is still _held_) and
the M33 organisation-scope rule (the one read in this codebase where an organisation filter would be
wrong: somebody who bought from two organisations is owed both halves).

## Reviewer guide

Start here, in this order:

1. `docs/privacy.md` — the durable rules, and at the end the table of what enforces each one.
2. `src/services/privacy/personal-data.ts` — the map. Long, but it is the whole programme; read the
   negative answers and their reasons.
3. `test/unit/personal-data.test.ts` — the rule that makes the map answer to the schema.

Then `erasure.service.ts` and `data-export.service.ts`, which are both short.

## Refs

Closes #547, #548. Follows !83 (M34). Milestone doc:
`docs/milestones/547-548-personal-data-rights.md`.

## Checklist

- [x] All ACs met / DoD passed
- [x] Green gate: typecheck · lint · format · full test suite · generators
- [x] Docs updated: new `docs/privacy.md`, the breakdown, the M30 bundle map, the endpoint inventory
- [x] No AI trace
