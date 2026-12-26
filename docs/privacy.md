# Personal data

Two rights, one question. The right of **access** (GDPR Art. 15/20) and the right to **erasure**
(Art. 17) both ask, of every model: is this data about a person, and what happens to it? Asked
twice, the two answers drift — a model exported but not erased, or erased but not exported, with
nothing noticing. So it is asked once, in `src/services/privacy/personal-data.ts`, and both features
read the same map.

## Why a map at all

The erasure this replaces was a hand-written list inside a transaction. It handled nine related
models and scrubbed a fixed set of columns on `users`. It was correct when it was written — and then
twenty-eight person-linked models and five columns appeared beside it, every one of them falling
silently outside the list. By M34 that included `pending_email`: **a live, routable address surviving
a GDPR erasure** (#548).

A list nobody can see the edges of cannot be reviewed. This one has edges, and
`test/unit/personal-data.test.ts` patrols them: every model in `schema.prisma` appears exactly once,
a stale entry is a failure, and — the rule that matters most — **the schema decides what counts as
personal, not the map**.

## The schema overrules the map

The dangerous mistake is not classifying a model wrongly. It is filing a table that quietly holds an
address as "nothing to do with a person". So the test derives that judgement from `schema.prisma`
itself: a model with a `User` relation, or a column named `userId` / `actorId` / `authorId` /
`createdById` / `adminId` / `ownerId` / `reporterId` / `email` / `phone` / `ipAddress` / `userAgent`
/ `requestIp` / `usedIp` / `firstName` / `lastName`, **must** be classified as personal. The map
cannot argue with it.

It earned its place immediately: it found `twoFactorPendingSecret`, a column nobody had thought
about, missing from the account scrub list.

## The two axes

| `export`  | Meaning                                                             |
| --------- | ------------------------------------------------------------------- |
| `full`    | the rows appear in the bundle                                       |
| `summary` | composed rather than dumped — the security feed, not raw audit rows |
| `none`    | absent, **with the reason recorded**                                |

| `erase`  | Meaning                                                                 |
| -------- | ----------------------------------------------------------------------- |
| `delete` | the rows go                                                             |
| `detach` | the row survives as a business record; the link to the person is nulled |
| `scrub`  | the row survives and is the person's own; the listed columns are nulled |
| `retain` | untouched, because somebody decided so and **said why**                 |

A negative answer — `export: "none"` or `erase: "retain"` — requires a reason, and the test rejects a
thin one. "No" without a reason is indistinguishable from an oversight, which is the exact failure
this file exists to end. The converse is checked too: a model that withholds nothing may not carry a
leftover reason, or a `retain` flipped to `delete` keeps an argument for the opposite of what the map
now says.

## Three ways to reach a person's rows

Most rows carry a column naming the account. Some carry an **email and no account at all** — a
one-time code, a newsletter subscription, a lead's download grant, a guest's order — and an erasure
that only followed `userId` would walk past every one of them. The rest are reached **through a
parent** they already point at, because giving a cart line its own person column would be a second
source of truth that can disagree with the first.

## What is never exported

An access request is answered with a person's **data**, never with the means to authenticate as
them. Recovery codes, password history, one-time codes and download tokens are all `export: "none"`,
each with that reason. Passkeys, trusted devices and sessions are exported as **summaries** — a
label and a date, never the key material.

## What survives an erasure, and on whose authority

Owner-confirmed 2026-08-26: **orders, payments, the wallet ledger and the audit log are retained**.
An invoice is an accounting record the instance is legally required to keep, and the right to erasure
does not reach a record another law compels. What makes that lawful rather than merely convenient is
that the person's **account** stops being theirs: the account row is scrubbed to a tombstone and
`src/services/actor/actor.ts` renders it as one, so the order points at a tombstone and not at a living account.
The order row itself is kept whole, as the invoice it is: the buyer's email or, where they gave none, their phone (#68), the delivery address and
the recipient's name stay on it, because an invoice that did not say whom it was issued to, and where
it went, would not be one. Retained does not mean anonymous: what is scrubbed is the account, and
what stays on the order is what the record needs to be a record.

`LoginAttempt` is retained for a different reason and it is worth stating plainly: it is the record
of who tried to get in. Deleting it on request would let somebody erase the evidence of an attack on
their own account by asking. It expires on its own horizon (`security_log_retention_days`), swept by
a worker that already runs.

`Case` and `CaseDocument` are retained on the same ground, owner-confirmed 2026-08-26: a filing is a
service record with a statutory retention behind it, and deleting one is not reversible — a later
dispute would have no record of what was filed on whose behalf.

`FormSubmission` is the one entry where detaching was **not enough**. The row carries the enquirer's
name, address and phone in their own columns and their answers in `valuesJson`, so nulling `userId`
left every bit of it in place. Owner-confirmed 2026-08-26: keep the enquiry, scrub what the person
typed. What survives is the SHAPE — which form, when, and what became of it — so counts and reports
stay meaningful.

The helpdesk's conversations (#182) are kept as the organisation's record of what it was asked
and what it answered, and stop naming the person: the conversation loses its link to the account,
its name, phone and locale, and its address becomes the account's tombstone. What the person wrote
as the requester is blanked. **A reply an agent wrote is kept, words and all**, as the
organisation's answer: it may quote or name the requester in its text, and that text is the
organisation's record, not a link. No column of a kept reply, or of its conversation, still points
at the erased account (`test/integration/helpdesk-core.test.ts`). An internal note is kept the same
way and was never in the person's copy. A ticket's subject line is usually the requester's own words, so it is in
their copy with the conversation and is blanked on erasure; its number, status and times stay as
the organisation's record of the case. The conversation's preview (`lastPreview`, the first 140
characters of its last public message) is blanked with it. An erasure also **closes** what the
person still had open (#182 C12): its ticket moves to CLOSED (`requester_erased`), a live chat on it
ends (`endedBy: system`), and the screens are told after the commit. The files the person sent go,
rows and stored objects; their place in each conversation (`requester`) goes; a widget visitor of
theirs is revoked, its token replaced by one nobody holds.

A guest's conversation, held by an address with no account, is the account's **only where the
account proved that address** (`emailVerifiedAt`), as a guest's orders are (F-089): a typed address
proves nothing, and a stranger who registers with somebody's address must not read or erase their
tickets. With a proved address, the copy holds every guest conversation opened with it (by the
portal or by a form, matched case-blind), and the erasure names the account on each inside its
transaction so the map blanks it as it blanks the account's own. A file of a guest's conversation
is named in the copy and not linked: it opens by the guest's link, not by the account.

**What an organisation's desk sees of a person** (#182 T1). A person's account is the instance's,
not any seller's. An organisation's operator sees what the person gave that organisation, the name,
address, phone and language written on the conversation, and never the account's email, phone,
language or name read live; a requester's message names no account. Only an operator who speaks for
the instance (acting at the root, or holding the grant at `all_orgs`) sees the account behind the
conversation. A seller may open a ticket for an account only when it already knows the person (an
accepted membership, or a conversation the person wrote in there); any other id is refused exactly as
one that does not exist, so a seller cannot learn which accounts exist.

A ticket a signed-in person opens through `/me/helpdesk` (#182 C6) always names their account, so
it is in their copy and reached by their erasure: the requester routes do not widen the guest gap.
A guest's ticket opened through `POST /helpdesk/tickets` does: it names the address the guest typed
and no account, even when an account has that address, because a typed address proves nothing. It
writes a conversation with that name and address, its first message, its ticket, and a **guest
link** (`helpdesk_guest_links`): the sha256 of the token, the conversation, the address the link was
sent to, when it expires, was revoked and was last used. A guest link is personal (linked by the
address), not in any copy (a revocable credential, not the person's data), deleted by the erasure
of an account that proved the address (erasure matches guest records by verified contact only),
and purged 30 days after it expires and with its conversation. An erasure of an account whose address
is proved also revokes, after its commit, every link sent to that address however it was written
(`revokeGuestLinksForAddress`), so a link issued before is refused with the one 401. The token is
never stored or logged: it is in the email, in the link's fragment, and comes back in the redacted
`X-Helpdesk-Guest` header. The rendered email holding it rides in the notification delivery job
until the job is removed, as an email-verification link does.

A file sent on a helpdesk message is a private asset filed under the message (`helpdesk_message`),
read only through the helpdesk's door. Its `Attachment` row is polymorphic, with no foreign key, so
nothing cascades to it: every path that ends a conversation or what a person wrote deletes the rows
and the assets, **stored objects included**, through the media layer (#182 C12). The purge of a
closed conversation and the guest backstop take every file of the conversation, sent or only
uploaded for it; an erasure takes the files the person sent; an organisation's delete takes all of
its helpdesk files, keeping an object another organisation's asset holds the same bytes of. With
the rows gone, the orphan report counts none of them.

The audit log is retained, so a deletion must not leave the file's name in it. The media layer's
`media.deleted` entry says why it was written (`cause`): only an operator's own delete from the
media library (`operator`) keeps the file's name. A redaction (`redaction`), a purge (`purge`, the
helpdesk's retention and backstop and the media orphan purge alike), an erasure (`erasure`) and a
person taking their own file back (`owner`, a pending case document) keep the asset's id, its type
and its size, never its name; so does a deletion that names no cause. Entries written before this
change are not rewritten. An organisation's delete writes one entry for each of its helpdesk files too,
in the instance's own log (`erasure`): the organisation's log goes with the organisation.

The live chat's tables (#183) follow the conversation. A **chat session** is kept with it and loses
the page the chat started on; who served it is an operator who acted, and stays. A **widget
visitor** linked to an account is that account's: in its copy (`supportVisitors`, never its token
hash or its address digest), and detached and blanked by its erasure rather than deleted, because a
conversation may name the visitor and nobody else, and a conversation with no requester is refused
by the database. A visitor is deleted 30 days after no conversation names it. An unlinked visitor
names no account: a conversation held only through a visitor is reached by neither right until
linking the visitor stamps the account on its conversations, which is the visitor's sign-in's
(#182 D2), not the erasure's. An
operator's **agent profile** (what visitors see them as, their declared status) is in their copy
as a summary (`supportAgentProfiles`) and deleted by their erasure; it stays with the absorbed
account in a merge, as the membership it stands on does.

No entry ships carrying an unmade decision. A test refuses the words `PROVISIONAL`, `OPEN` and `TODO`
anywhere in a reason: a map that becomes behaviour must not contain a judgement nobody has made.

## An override, where the schema is wrong about a model

`Organization` trips the heuristic — it has `contactEmail` and `contactPhone` — and is classified as
holding nothing about a person anyway. That is allowed only with an argument, in
`despiteLookingPersonal`, and the test rejects a thin one. The argument here: those are the
organisation's own business contact details, entered by whoever administers it and edited on the
organisation's screen. The row is reached from the organisation, never from an account — erasing a
person must not erase their employer, and the address survives their departure because it was never
theirs.

## How an erasure reads the map

`src/services/privacy/erasure.service.ts` walks the classification. There is no list of tables in
it, which is the point: a model added to the schema and not to the map fails a test, and a model in
the map that the erasure does not clear fails a different one — `test/endpoint/admin/user-erasure.test.ts`
iterates the map against a real database and asks each `delete` model whether any row survives.
Neither can be forgotten, because neither is remembered.

Four passes, in this order:

1. **Delete**, children before parents. That order is derived from the `parent` links rather than
   hand-maintained. `Reservation` is the case that proves it matters: its link to `Cart` is
   `SetNull`, so deleting the cart first would leave the reservation behind with nothing pointing at
   it.
2. **Detach** — the row survives as a business record, the person does not.
3. **Scrub** the account row, last, because every query above reads its id and its address and one
   of them is about to become a tombstone.
4. **Retain** does nothing, deliberately, with the reason on the record.

The guards — the last active admin, the last holder of the instance floor — stay in the repository
that owns the transaction. They have to be decided in the same transaction that does the erasing, or
two accounts could each pass a guard the other had already invalidated.

### Reaching a row, three ways, as one query

A `parent` link carries the relation FIELD as well as the parent model, so the `where` is built by
recursion: a download token is reached through its document, which is reached through its case,
which names the account — `{ document: { case: { userId } } }`. The map names the model so a reader
can follow it and the field so a query can. Guessing one from the other would have failed on
`CaseDownloadToken.document`, where no naming convention would have told us.

### NOT NULL is handled rather than avoided

A NOT NULL column holding personal data cannot be nulled, and pretending otherwise is exactly how a
column gets quietly dropped from a list: the constraint refuses, the erasure throws, and somebody
removes the column to make it pass. The map says what such a column becomes instead — `@tombstone`
for an address, `@empty-json` for a payload, a literal for anything else. `FormSubmission` needs both.

## What the bundle is, and what keeps it honest

`src/services/privacy/export-bundle.ts` builds a versioned JSON document —
`{ schemaVersion, generatedAt, subject, sections }` — and every field in it is picked by hand. That
is the security design, not an oversight: `...row` is how a password hash reaches a file the person
then emails to themselves. The recursive assertion in `test/integration/export-bundle.test.ts` is the
second line of that defence, not the first.

`schemaVersion` is pinned by a test. Changing the shape a person receives is a deliberate act, not a
side effect of an unrelated refactor.

### The map decides what is owed; the sections decide where it goes

`export-sections.ts` maps each model to the section that answers for it, or names the task that
will. A model classified `full` or `summary` and absent from both fails the test — hand-written is
exactly how a table gets forgotten. The deferred table is not a silent gap: emptying it is how
T547.2b finishes.

### No credential-shaped key, and no exemption list

The test rejects any key matching `hash`, `secret`, `password`, `token`, `publicKey` or
`credentialId`, at any depth — and a second test rejects the VALUES too, so renaming a key does not
help. That rule is absolute, which is why sign-in methods are a LIST with `method: "password"` as a
value rather than an object with `password` as a key: an exemption list is a thing that grows, and
the shape that avoids needing one is also the shape `GET /auth/config` already uses.

What a person does get is the FACT of each method — a password is set, changed on this date; a
passkey labelled "My laptop", added then, last used then. Absence would be its own failure: somebody
is entitled to know how their account can be opened.

### A marker per fixture, because two customers look identical

The rule that one bundle contains no row belonging to another account cannot be checked over ids
alone: two people with the same name at the same address are indistinguishable once serialised, so
an unscoped query leaks one into the other's file and every id assertion goes on passing. Each test
fixture therefore stamps a unique marker into every row it writes, and the bundle is asserted not to
contain anybody else's. A probe that dropped `where: { userId }` from a section proved the point —
it passed until the marker existed.

### An expired grant is still a fact about the person

`buildExportBundle` is named in `DELIBERATELY_UNFILTERED` in the #150 grant-expiry rule, with the
reason: the export answers "what does this instance hold about me", and a grant that lapsed last
month is still held. Each entry carries its `expiresAt`, so a reader can tell a live grant from a
spent one.

## The half about what a person did

`export-records.ts` carries orders, payments, the wallet, an unfinished basket, cases and their
documents, everything they posted, and the enquiries they sent. It is a separate module because
these sections share a tension the identity half does not: an order is simultaneously the person's
data and the shop's accounting record.

**History is read, never recomputed.** Every total is the stored snapshot, and the address is the one
that was actually used. A bundle that recalculated a two-year-old order under today's tax rules would
hand somebody a document that disagrees with the invoice they were sent, and the invoice is the one
that is true. The test fixture stores a total that deliberately does NOT equal the arithmetic of its
own parts — the only shape of fixture that can tell a snapshot apart from a recalculation. A probe
that swapped the stored total for a recomputed one passed until it did.

**A payment is a reference and an amount.** The provider's own reference is what a dispute is argued
with; nothing here can be replayed to move money, and instrument data does not exist in this system
at all. A basket's `token` is the credential that reaches a guest cart and never appears.

**Files travel by reference.** A case document is pointed at through the route that already guards
it, and the file is fetched by first minting a single-use, IP-bound grant at the sibling
`/download-token` route — which is where ownership is actually decided, so that is what the test
asserts. Embedding a passport scan would build a second, unguarded way to read one.

**Somebody else is never in it.** A moderator, an operator on a case event, a counterparty wallet,
the admin who wrote a reply — each is another person's identity, and each is left out while the fact
that the thing happened stays in. A moderation decision made about somebody is theirs to see; who
made it is not.

### The one read where an organisation filter would be wrong

`buildRecordSections` is named in `DELIBERATELY_UNSCOPED` in the M33 organisation-scope rule. The
bundle answers "what does this instance hold about me", and somebody who bought from two
organisations on one instance is owed both halves. Narrowing by the acting context would hand them a
partial answer to a legal request, and which half they received would depend on which organisation
happened to be acting. Every read there is already narrowed by something stronger — their own user id
or their own address.

### Measured, not asserted vaguely

A bundle for an account with **a thousand orders** builds in about 45ms. The number is printed by the
test rather than described, so a regression is visible rather than argued about.

## Asking for it, and the job that answers

`POST /me/data-export` queues the work and answers with a STATE; `GET /me/data-export` says where it
got to. Neither carries the bundle, the object key or the collection token — the asynchronous shape
exists precisely so the file is fetched somewhere that asks for a second proof of identity.

**The request is behind an unconditional step-up**, the same wall impersonation and the email change
sit behind. A full export is the largest single act of exfiltration this API can perform, and a
session cookie alone is not "reasonable measures to verify the identity of the data subject" (GDPR
Recital 64) for a request of that size. **The read is not walled** and that is deliberate: making
somebody re-authenticate to learn whether their export has finished protects nothing.

**A support session may not ask.** `POST /me/data-export` is on the impersonation denylist, and the
refusal is audited under both identities. An operator who needs somebody's data for a legitimate
reason has the admin surface and an audit trail to do it on the record instead. The `GET` beside it
stays open, because the denylist never denies a read and a status is not data.

### Two ceilings, counting different things

One request at a time, and a small number per rolling day. The first stops two jobs building the
same bundle — a second request is **refused**, never queued behind or substituted for the first,
because a double-click must not cancel the export somebody is waiting for. The second stops a
compromised session being used to scrape an account repeatedly.

Neither is the app-wide limiter, which counts per address and cannot tell one signed-in person from
another behind the same office router. The per-account count is what makes that distinction, and
`RATE_LIMITED` was added to the error registry for it.

### The job carries an id and nothing else

Whatever the bundle contains must not reach a queue payload, a job result or a log line. The worker
reads the row and builds; the failure it records is a short reason it wrote itself, never the
driver's message — which can quote a row, an address, or the very data the export was meant to
protect. The operator's log gets the real error; the person's row gets the summary.

A failure is a recorded STATE. "Still pending" forever is indistinguishable from a job that died, and
leaves somebody watching a spinner for a legal request.

### The file does not outlive the account

An erasure removes the stored exports before it removes the rows, outside the transaction because
object storage is a network call. Deleting the rows alone would leave one person's entire account in
a bucket that nothing points at any more — leftover data in the worst possible shape, because
nothing remains to find it by. Best-effort by design: a storage outage must not stop an erasure.

## Collecting it, once

The job that builds an export mints the collection token, stores only its hash, and sends the link
to the address the account uses **now**. A pending email change does not divert it — that is exactly
the state an account takeover leaves behind, and this notice is one of the things that would expose
it. The event is `account.data_export_ready`, and no preference can silence it: the `account.` rule in
`silenceable.ts` refuses any that tries, because it answers a legal request the person made.

**The link opens a page of the site**, `{storefront_url}/account/data-export/{token}`, not the API
route behind it (F-259). The route answers only to an access token, which lives fifteen minutes and
which a mail client opening a link does not carry; the page signs the person in, or refreshes their
session, and then collects the copy through `GET /me/data-export/{token}/download`. A front end owes
that page.

**The link requires the session too.** Possession of a URL that arrived by email is not proof of
anything, and a link that worked without a session would work for whoever the mail was forwarded to
— the failure the research names explicitly. A token belonging to somebody else answers exactly as
an unknown one does, so the link is not an oracle for whose export exists.

**It is spent before the bytes go out.** A stream that fails mid-flight is a link the person asks us
to reissue; a link left spendable while they read the email is one somebody else can use. Every
re-presentation is recorded — a spent link tried twice is either a double-click or an attacker with
the mail, and an investigator should be able to tell them apart afterwards. Collection is audited
with the address it came from, and appears in the person's own security feed.

### A failure leaves no file, and a lost job does not block the next request

A build that fails after its file was stored removes the file, and the row stops pointing at it
(F-071); where the removal fails too, the key stays on the FAILED row and the sweep removes it later.
A request still `PENDING` or `BUILDING` an hour after it was made is failed by the same sweep
(F-258): one unfinished request refuses the next, so a job the queue lost used to stop the person
asking for their own data at all. A build that finishes after the sweep gave up on it does not
bring the row back; it removes its file instead.

### The window closes on the FILE

`security_data_export_ttl_hours` is a setting rather than a constant, instance-only for the same
reason `gated_download_ttl_hours` is: the stored object is one person's entire account, and how long
it sits in a bucket is a control a security review changes.

The read-time check already stops a lapsed export looking collectable, so the hourly sweep exists for
the object. A row that said EXPIRED while the file survived would be the whole failure — which is why
a sweep that cannot delete the object leaves the row READY and tries again, rather than throwing away
the only pointer to it. The test asserts against storage, not against the row.

## Where the rules are enforced

| Rule                                                                       | Enforced by                                       |
| -------------------------------------------------------------------------- | ------------------------------------------------- |
| Every model is classified, exactly once                                    | `test/unit/personal-data.test.ts`                 |
| The schema decides what is personal, not the map                           | same file, `looksPersonal`                        |
| Every withheld or retained answer carries its reason                       | same file                                         |
| Every column of `users` that names or authenticates the person is scrubbed | same file, derived from the schema                |
| A parent link leads somewhere personal, and never loops                    | same file                                         |
| Every model the map deletes really is emptied                              | `test/endpoint/admin/user-erasure.test.ts`        |
| One erasure, whether it is one account or a bulk action                    | same file                                         |
| No credential, and nobody else's row, reaches the bundle                   | `test/integration/export-bundle.test.ts`          |
| Every model the map owes is rendered or explicitly deferred                | same file                                         |
| An order is reproduced, never recalculated                                 | `test/integration/export-bundle-commerce.test.ts` |
| A guest order that became theirs is theirs; one that never was, is not     | same file                                         |
| A support session cannot ask, and neither can a stale one                  | `test/endpoint/account/data-export.test.ts`       |
| A failed job is a state with a reason, never a spinner                     | same file                                         |
| A stored export does not outlive the account                               | `test/endpoint/admin/user-erasure.test.ts`        |
| The link needs a session, works once, and the replay is recorded           | `test/integration/data-export-delivery.test.ts`   |
| The window closes on the file, asserted against storage                    | same file                                         |
