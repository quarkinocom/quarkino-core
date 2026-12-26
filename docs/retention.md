# Retention

How long each table's rows live, and which of them a scheduled job is allowed to delete.

Written before the change history that needed it (M37 T37.5a). T37.1 adds the largest table in the
system, and deciding retention _after_ that lands is how a database fills up.

The policy is not this document. It is
[`src/services/retention/policy.ts`](../src/services/retention/policy.ts) — a constant a job reads
and a test patrols. This document is the argument behind it.

## Two classes, and why not three

| Class       | Meaning                                                              |
| ----------- | -------------------------------------------------------------------- |
| `retained`  | no scheduled job may ever delete these rows by age. **The default.** |
| `purgeable` | rows expire, with a stated window and a stated reason it is safe     |

The obvious third class — "kept, but with the personal fields scrubbed" — is deliberately absent.
It is a real thing and it already has a home: [`personal-data.ts`](../src/services/privacy/personal-data.ts)
answers, per model, what an **erasure** does to it (`scrub`, `detach`, `delete`, `retain`), and
[`privacy.md`](privacy.md) is its document.

Retention asks a different question — does a **clock** delete this row — and the two answers are
independent. `User` is retained here and scrubbed there. `LoginAttempt` is purgeable here and
retained there, because a person must not be able to erase the evidence of an attack on their own
account by asking. One map answering two questions is how two answers start drifting apart, which is
the failure `personal-data.ts` was itself written to end.

## The default is retained, and the direction of the mistake is why

Filing a retained table as purgeable is a data-loss bug with a delay fuse: it does nothing for ninety
days and then deletes something somebody needed. Filing a purgeable table as retained costs disk.

So `retained` needs no defence and carries at most a note. `purgeable` is the explicit choice and
must state why the rows lose nothing anybody can be asked for later, and for how long they are kept.

## How the two halves are bounded

A purgeable model is bounded **by age** or **by count**.

- **By age** is a clock, and it is the only kind a registered purge job may act on. The window is a
  number of days in the policy; where an operator may tune it, the policy names the setting.
- **By count** is a cap the domain applies at write time — the newest N versions of an entry, the
  last N password hashes. That is not a purge, and the registry refuses to let a scheduled job claim
  one. `EntryVersion` is the case that matters: an entry nobody has touched for a year must not
  silently lose its history because a date passed.

## Floors

A configurable window has a floor, and the floor is not a nicety.

`WebhookEvent` is how a redelivered webhook is recognised as a duplicate. Purge those rows inside the
provider's own retry window — Stripe retries a failed webhook for about three days — and a
redelivered payment event is processed a second time, which on a payment means charging or crediting
twice. The floor is 30 days and an operator cannot configure under it: `clampWindowDays()` raises
anything lower, at the one place the number is read.

The other floors are smaller and exist for the same shape of reason: a window shorter than the thing
it is meant to outlive.

## What is purgeable today

| Model                  | Window                                      | Job                  |
| ---------------------- | ------------------------------------------- | -------------------- |
| `LoginAttempt`         | 180d, `security_log_retention_days`, ≥1d    | `security-retention` |
| `OtpToken`             | 7d, ≥1d                                     | —                    |
| `RefreshToken`         | 90d, ≥30d                                   | —                    |
| `TrustedDevice`        | 30d, ≥1d                                    | —                    |
| `DownloadGrant`        | 30d, ≥1d                                    | —                    |
| `CaseDownloadToken`    | 30d, ≥1d                                    | —                    |
| `NotificationDelivery` | 90d, ≥7d                                    | —                    |
| `WebhookEvent`         | 90d, ≥30d                                   | —                    |
| `PasswordHistory`      | count — `password_reuse_window` per account | n/a                  |
| `EntryVersion`         | count — newest N per entry                  | n/a                  |
| `EntryVisit`           | 90d, `visit_retention_days`, ≥1d            | `entry_visits`       |
| `VisitorSalt`          | count — newest 12 rotations                 | n/a                  |

The table is the kernel's first purges, not the whole list: a module registers its own, and
`GET /admin/retention/` names every purgeable table of the instance with its job.

Everything else in `schema.prisma` is retained.

A dash in the last column is not an oversight and is not silent: T37.5b's registry reports a
purgeable table with no job as **unpurged**, so a table that could expire and does not is visible
rather than quietly growing. Adding the job is a later, deliberate act.

## What keeps this true

[`test/unit/retention-policy.test.ts`](../test/unit/retention-policy.test.ts) parses
`schema.prisma` and fails, naming the model, when one is added without a class — the same device
`scoped-tables.test.ts` and `personal-data.test.ts` use. It also pins the evidence tables by name:
`AuditLog`, `Order`, `OrderLine`, `PaymentTransaction`, `WalletLedgerEntry`, `Case` and
`NewsletterSubscriber` must stay retained, so reclassifying one has to argue with a test rather than
slip through a review.

The second half of the guarantee is [the purge registry](#the-purge-registry): a job that names a
retained table fails at boot.

## The purge registry

Every scheduled purge is registered in
[`src/services/retention/registry.ts`](../src/services/retention/registry.ts), and registration is
what makes the policy enforced rather than merely documented:

- a job whose model is `retained` — or is bounded by count — **throws at module load**, naming the
  job and the table;
- a job's window comes from the policy, never from a literal in the job;
- each run records what it deleted, so an operator can read what a delete loop over production
  actually did.

A job may name an **executor** (`execute`, #182 C12) where a bare `deleteMany` would leave something
behind that no foreign key reaches. It must delete exactly the rows `purgeWhere` names, which stays
the predicate the dry-run counts. The helpdesk's `helpdesk_conversations` is the one today: a
message's files are polymorphic `Attachment` rows and assets in a store, so its executor deletes the
conversations in batches, each with its messages' attachment rows and the assets uploaded for it,
and then the stored objects through the media layer. Every runner of the job (the kernel's sweep, an
operator's purge, the helpdesk's nightly `helpdesk.retention`) takes the files with it.

### The helpdesk's guest backstop

An open conversation has no `closedAt`, so the window above never reaches one. An account's
conversation is that account's, reached by its erasure. A guest's, opened by an address, would
otherwise be kept for ever, answered or not. The nightly `helpdesk.retention` purges such a
conversation, with its files, once its last public message (`lastMessageAt`, or its creation) is
older than `helpdesk_retention_days`:

- only an **open** conversation that names **no account**. Any public message, the requester's or
  an agent's, restarts its clock; **only a close** puts it on the closed clock. An answer is not
  enough on purpose: a ticket answered and never closed would keep a guest's data indefinitely.
  (This departs from #182 C12's wording, "answering moves it to the normal clock".) A note does not
  restart the clock: it is not a message the guest sees;
- never without a **notice**: 30 days before, the organisation's ops inbox is told how many will go
  and on which date (`helpdesk.guest_purge_notice`, the ops audience and `ops_platform` group, not
  the desk's own notices). The notice is stamped on each conversation (`backstop_noticed_at`); the
  purge takes only one noticed at least 30 days ago and after its last message, so a run that
  finds a conversation already overdue only notices it, and a message after the notice restarts the
  clock and owes a new one;
- each purge is audited per organisation with its count
  (`helpdesk.conversations.backstop_purged`).

## Asking what a purge would take, before it takes it

`GET /admin/retention/dry-run` reports, per registered job, the window, the cutoff instant, **how
many rows the purge would delete**, and a bounded sample of their **identifiers**. It exists because
a scheduled delete loop ran over production data with no way to ask what it would take (#231).

**It reads the same predicate the purge reads.** `purgeWhere()` in the registry is the one definition
of which rows a purge acts on; `runPurgeJob` deletes what it selects and the dry-run counts what it
selects, through the same delegate, over a window read through the same floor, at the single instant
the response reports as `runAt`. There is deliberately nowhere else to obtain a predicate from — a
dry-run computed from a second definition of "purgeable" is worse than no dry-run at all, because the
reassurance is the thing an operator acts on. `retention-registry.test.ts` asserts the two numbers
equal per job over a seeded fixture set, and a separate assertion fails if the predicate is ever
constructed anywhere but in that function.

The two-step purge in Azure Data Explorer is the same device arrived at independently: step one runs
the predicate and returns `NumRecordsToPurge`, step two will not run without the token step one
issued. Ours runs on a schedule, and on demand with `POST /admin/retention/purge` (#134: a fresh step-up,
409 while another purge runs, audited as `retention.purge_now`). Neither takes a token from the dry-run, so
what replaces it is the reported cutoff — a count read a day later is a count about a different
instant, and the response says which one it was about.

### 🔒 It is a disclosure surface

It names records that are about to be deleted. So it is gated on `settings:manage`, exactly as the
report above it is, and it returns **counts and identifiers** — never the contents of the rows.
`LoginAttempt` alone holds an address and a user agent, and a report about deleting them must not
become a way to read them. The `select` is the id and nothing else, and the test asserts sentinel
values are absent from the **serialised response**, not that the select clause looks right.

### What it does NOT cover, and why that is in the response

The report carries a `notCovered` list, and it is there for the reason the dashes are: a
complete-looking report about a delete loop will be read as complete.

| not counted                   | why                                                                                                                                                                                                                                                                                          |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| generated export files        | `services/export/retention.ts` deletes storage **objects** on its own clock and keeps its rows, because that a bulk disclosure happened outlives the data. It is not a registered job.                                                                                                       |
| a migration's source copies   | a migration between storage locations (#158 C) leaves every file at its source until an operator removes the source's copies, a separate step. Until then an erased file's copy at the source is not counted here or anywhere: remove the source's copies, or the source, after a migration. |
| count-bounded tables          | their cap is applied by the code that writes them, so no clock deletes them and there is no cutoff to report.                                                                                                                                                                                |
| cascades into unpurged tables | deleting a counted row can take rows in other tables with it by foreign key. Where that table has **no** purge of its own, the true number a sweep removes is **at least** the total shown.                                                                                                  |

A cascade into a table that **does** have a purge is counted (#1044). The job declares the earlier jobs
whose deletes reach it (`cascadesFrom`, held to `schema.prisma` both ways by a test, and refused at boot
unless the parent is swept first), its `count` is what its own `deleteMany` will find once those have
run, and the rows the cascade takes are its `cascaded`. So each job's count is the number the audit
trail will record against it, and `totalRows` is every row that leaves, once.

The retention report (`GET /admin/retention/`) carries the same list since #1045 — the first two
entries word for word, and its own cascade entry, because a run's recorded `deleted` is what its own
delete removed and leaves out every cascade, including one into a table with a purge of its own.

Widening the registry to model an artifact purge is the right change when there are **two** of these
(#212's follow-up may be the second). Until then the gap is stated where an operator meets it rather
than closed by a change that has not earned itself.

### A purge a trigger would refuse

Five triggers fire on `DELETE`, and they are invisible both in the application source and in
`policy.ts`. None of the models behind them is age-purgeable today — but the classification and the
trigger are **independent facts that agree by accident**, and until M56 nothing was watching.

**"Does it raise" is the wrong predicate**, and the first version of this guard used it. Four bodies
contain `RAISE EXCEPTION` and only **one** refuses unconditionally:

| table                  | what the trigger actually does                                                         |
| ---------------------- | -------------------------------------------------------------------------------------- |
| `stock_movements`      | raises immediately. Genuinely append-only — correct it with a compensating movement.   |
| `legal_documents`      | raises **unless** `app.erasure_discharge` is set — the sanctioned GDPR discharge path. |
| `legal_document_lines` | the same hatch, on the child table.                                                    |
| `organizations`        | raises only for `OLD.is_root`. Every other organisation deletes freely.                |
| `entries`              | does not raise at all — it deletes the row's `user_relations` and returns.             |

A boolean guard would tell a future retention author that discharging an issued legal document is
**impossible**, when it is the sanctioned route. So `retention-registry.test.ts` classifies each
trigger three ways — derived from whether an `IF` precedes the raise — and **pins the classification**,
so `legal_documents` losing its hatch or `stock_movements` gaining one is a failure long before
anybody reclassifies a model.

The verdict is still that an age-purgeable model must not sit behind any of them: a `deleteMany` over
a cutoff cannot set a session flag it does not know about, and cannot skip the root organisation. What
changes is the failure message, which says which kind it met — so "refused" is never read as
"impossible".

⚠️ **The guard does not set the escape flag to find out.** A retention guard that borrowed
`app.erasure_discharge` would eventually be read as evidence that the flag is safe to set, and a
retention job is exactly where somebody would copy it from.

## Erasure is a separate path

A GDPR erasure is not a purge and does not go through this registry. It reaches **retained** tables
on a legal basis, and what it does to each one is `personal-data.ts`'s answer, not this file's — a
fiscal record survives with the link to the person removed, an account is scrubbed to a tombstone.
See [`privacy.md`](privacy.md).
