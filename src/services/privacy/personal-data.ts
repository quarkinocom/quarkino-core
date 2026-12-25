import { NO } from "../../data/models/classify.js";
import { governed } from "../../data/models/govern.js";
import type { OwnedModel } from "../../data/models/define.js";
import { fromKnownModels } from "../../data/models/known.js";

/**
 * What is data about a person, and what happens to it (#547 / #548, T547.1a).
 *
 * The right of access and the right to erasure ask the SAME question of every
 * model — is this data about a person, and what becomes of it? Asked twice, the
 * two answers drift: a model exported but not erased, or erased but not
 * exported, with nothing noticing. So it is asked once, here, and both features
 * read this map.
 *
 * ## The shape is `scoped-tables.ts`, deliberately
 *
 * That file answers a different question (which organisation owns a row) over
 * the same 105 models, and its test fails when the schema grows and the map does
 * not. The mechanism is proven; this is the second question asked in the same
 * way. A model is listed or the test fails — "not listed" is never a silent
 * "no".
 *
 * ## Why an erasure needs this at all
 *
 * Because the erasure it replaces was a hand-written list inside a transaction.
 * Nine models were handled and twenty-eight were never considered, so every
 * column and table added since fell quietly outside it — including, by M34, a
 * live routable address in `pending_email`. A list nobody can see the edges of
 * cannot be reviewed. This one has edges, and a test that patrols them.
 *
 * ## Reaching a person's rows three ways
 *
 * Most rows carry a column naming the account. Some carry an EMAIL and no
 * account at all — a one-time code, a newsletter subscription, a lead's
 * download grant, a guest's order — and an erasure that only followed
 * `userId` would leave every one of them behind. The rest are reached through a
 * parent they already point at, where giving them their own person column would
 * be a second source of truth that can disagree with the first.
 */

/** What happens to this model's rows when the person asks for their data. */
export type ExportDisposition =
  /** The rows appear in the bundle. */
  | "full"
  /** Composed into a summary rather than dumped — the security feed, not raw audit rows. */
  | "summary"
  /** Absent, with the reason recorded. */
  | "none";

/** What happens to this model's rows when the person asks to be erased. */
export type EraseDisposition =
  /** The rows go. */
  | "delete"
  /** The row survives as a business record; the link to the person is nulled. */
  | "detach"
  /** The row survives and is the person's own; the listed columns are nulled. */
  | "scrub"
  /** Untouched, because somebody decided so and said why. */
  | "retain";

export interface PersonLink {
  /** `column` — a field naming the account. `email` — an address and no account. `parent` — reached through the named model. */
  readonly by: "column" | "email" | "parent";
  /** The column, or the parent model's name. */
  readonly via: string;
  /** A second column that also names a person (an invitation has both a recipient and an acceptor). */
  readonly and?: string;
  /**
   * A column holding a phone the row is also found by — `column` links only,
   * and only for a subject whose phone is VERIFIED. A phone typed into a form
   * by a guest is nobody's until an account proves it holds that number; an
   * unproved one would let anybody claim a stranger's enquiry.
   */
  readonly verifiedPhone?: string;
  /**
   * The relation FIELD this row reaches its parent through — `parent` links only.
   *
   * The map names the parent MODEL so a reader can follow it; a query needs the
   * field. Both, rather than guessing one from the other: `CaseDownloadToken`
   * reaches `CaseDocument` through `document`, and no naming convention would
   * have told us that.
   */
  readonly through?: string;
}

/** A model holding no data about any person. */
export interface HoldsNothing {
  readonly holds: "none";
  /** Only where the name does not settle it — most reference tables need no defence. */
  readonly because?: string;
  /**
   * Required when the SCHEMA says otherwise.
   *
   * `test/unit/personal-data.test.ts` derives "this model touches a person"
   * from `schema.prisma` — a `User` relation, or a column naming or reaching
   * one — and refuses `holds: "none"` for anything it matches. A model that
   * trips the heuristic and is genuinely not a person's record says so HERE,
   * with the argument. An override is a decision on the record; the absence of
   * one is what stops a table quietly holding an address from being filed as
   * nothing.
   */
  readonly despiteLookingPersonal?: string;
}

/** A model holding data about a person, and what the two rights do with it. */
export interface HoldsPersonalData {
  readonly holds: "personal";
  readonly link: PersonLink;
  readonly export: ExportDisposition;
  readonly erase: EraseDisposition;
  /**
   * Required when the answer is negative — `export: "none"` or `erase: "retain"`.
   *
   * "No" without a reason is indistinguishable from an oversight, which is the
   * exact failure this file exists to end.
   */
  readonly reason?: string;
  /** Columns set to NULL by a `scrub`, or the extra ones a `detach` also clears. */
  readonly columns?: readonly string[];
  /**
   * Narrows a `delete` (or a `detach`, #182) to the rows that are really this
   * person's (#689). For a detach, the rows it names lose `columns`; the rest
   * lose only the link.
   *
   * The registry classifies a MODEL, and one model can hold both kinds of row.
   * `SavedView` is the case that forced this: `scope` says a view may be
   * PRIVATE, ROLE or ALL — deliberately not one person's — while the erasure
   * blanket-deleted every row naming them, so a view somebody had shared with
   * the whole team went when its author's data did.
   *
   * Deliberately narrow. It is an AND on the subject predicate, never a
   * replacement, so it can only ever spare rows and never reach somebody else's.
   * A model using it owes an explanation of which rows it is sparing and why
   * those are not the person's — `retention-policy.test.ts`'s exemption
   * discipline, applied to erasure.
   *
   * The spared rows are then DETACHED, and that half is not optional. Leaving
   * them pointing at the scrubbed tombstone would keep the person's id on a row
   * an erasure was supposed to remove them from — and for `SavedView` it also
   * breaks the row: a ROLE view is visible through its owner's role
   * assignments, which the same erasure deletes, so a spared-but-attached view
   * would exist and be readable by nobody.
   */
  readonly eraseOnly?: { readonly where: Record<string, unknown>; readonly because: string };
  /**
   * Which columns IDENTIFY a person, where the erase disposition does not
   * already enumerate them (M42 T42.1d).
   *
   * `scrub` and `detach` answer this already: `columns` (plus the `replace`
   * keys) is exactly the set that stops naming anybody. `delete` and `retain`
   * do not — one takes the whole row and the other takes none of it, and
   * neither says which fields were the person.
   *
   * The export engine needs that per-column answer and must not keep its own
   * list, so it is asked HERE. Declaring it is optional and the default is
   * fail-closed: a `delete` or `retain` model with no list is treated as
   * personal in EVERY column, which for `Address` is simply true and for
   * `Order` would gate the whole finance export until somebody says otherwise.
   *
   * The erasure does not read this. It is one more answer in the file that
   * already owns the question, rather than a second file that can disagree
   * with it.
   */
  readonly personalColumns?: readonly string[];
  /**
   * Columns that cannot be nulled, and what they become instead.
   *
   * A NOT NULL column holding personal data is the awkward case, and pretending
   * it away is how `contact_email` would have survived: the constraint refuses
   * the null, the erasure throws, and somebody removes the column from the list
   * to make it pass. `@tombstone` is the id-derived, non-routable address the
   * account row already uses; `@empty-json` is `{}`; anything else is written
   * literally.
   */
  readonly replace?: Readonly<Record<string, string | number | boolean>>;
  /** A judgement worth writing down that is not itself a refusal. */
  readonly note?: string;
  /**
   * The retention that blocks this erasure POSTPONES it rather than cancelling
   * it (GDPR Art. 17(3)(b)).
   *
   * Only meaningful with `erase: "retain"`, and it is what turns "we keep this"
   * into "we keep this until a date, and then we do what you asked". Setting it
   * makes the erasure record a `PendingErasure` against each retained row
   * instead of walking past it, so the request outlives the run — which is the
   * whole difference between honouring a request late and never honouring it.
   *
   * The named column is the DATE the retention is measured from.
   */
  readonly deferUntilRetentionLapses?: { readonly from: string };
}

export type PersonalDataEntry = HoldsNothing | HoldsPersonalData;

/**
 * The kernel's own models, each exactly once. A module's are declared in its
 * tree (`src/modules/<id>/models.ts`, M72 T72.7) and joined below.
 *
 * Grouped by domain so a reviewer can read a section rather than a wall. The
 * order has no meaning to the code — `test/unit/personal-data.test.ts` is what
 * gives the list its authority.
 */
export const KERNEL_PERSONAL_DATA: Readonly<Record<string, PersonalDataEntry>> = {
  // --- the account itself ---------------------------------------------------

  User: {
    holds: "personal",
    link: { by: "column", via: "id" },
    export: "full",
    erase: "scrub",
    // The row survives as a tombstone so every retained record still has
    // something to point at (`actor.ts` renders it). What must not survive is
    // anything that identifies or reaches the person — which is why this list
    // lives in the map rather than inline in the repository, where every column
    // added since it was written fell outside it.
    // `email` and `marketingConsent` are NOT NULL, so they are replaced rather
    // than nulled. `locale` is deliberately absent: a language preference on a
    // row that names nobody identifies nobody.
    replace: { email: "@tombstone", marketingConsent: false },
    columns: [
      "firstName",
      "lastName",
      "phone",
      "phoneVerifiedAt",
      "emailVerifiedAt",
      "username",
      "metadata",
      "preferences",
      "marketingConsentUpdatedAt",
      "passwordHash",
      "passwordChangedAt",
      "emailVerificationTokenHash",
      "emailVerificationExpiresAt",
      "pendingEmail",
      "pendingEmailTokenHash",
      "pendingEmailExpiresAt",
      // #1086 \u2014 a pending NUMBER is a live routable one, for the same reason
      // this list already carries `pendingEmail`: it is where a message would
      // actually arrive, and a tombstone that still reaches somebody is not a
      // tombstone.
      "pendingPhone",
      "pendingPhoneCodeHash",
      "pendingPhoneExpiresAt",
      // #803 — a live reset token on a tombstone would be a way back into an
      // account that no longer exists.
      "passwordResetTokenHash",
      "passwordResetExpiresAt",
      "passwordResetRequestedAt",
      "twoFactorSecret",
      "twoFactorPendingSecret",
      "twoFactorEnabledAt",
      "twoFactorLastStep",
      "lastLoginAt",
      "panelLocale",
    ],
  },
  Address: {
    holds: "personal",
    link: { by: "column", via: "userId" },
    export: "full",
    erase: "delete",
  },
  UserPhone: {
    holds: "personal",
    link: { by: "column", via: "userId" },
    export: "full",
    erase: "delete",
    note:
      "a number somebody can be reached on is data about them, and the whole row is that number (M54 T54.1). " +
      "It goes WITH the person: unlike an order there is no business record here to keep — the row is a way " +
      "to contact somebody who has asked to be forgotten. Deleting it leaves any address that pointed at it " +
      "standing with a null reference, which is the address's own erasure decision to make and not this one's.",
  },
  UserNotification: {
    holds: "personal",
    link: { by: "column", via: "userId" },
    export: "full",
    erase: "delete",
  },
  UserRelation: {
    holds: "personal",
    link: { by: "column", via: "userId" },
    export: "full",
    erase: "delete",
    note: "what a person chose to keep — favourites, follows, watches (M44 T44.3a). It replaces `SavedArticle` and takes the same answers: it is theirs, so it is exported in full and it goes.",
  },
  SavedView: {
    holds: "personal",
    link: { by: "column", via: "ownerId" },
    export: "full",
    erase: "delete",
    eraseOnly: {
      where: { scope: "PRIVATE" },
      because:
        "a PRIVATE view is one person's saved query and may encode filters about them, so it goes " +
        "with their data. A ROLE or ALL view is not theirs and never was — `SavedViewScope` says " +
        "so — and deleting one would take a colleague's shared workspace away as a side effect of " +
        "somebody else's erasure. Those survive with a NULL owner, which is what the scope " +
        "already claimed (#689).",
    },
  },
  // An operator's own saved column set (M57 T57.7). `SavedView`'s
  // classification, arrived at the same way: a preference keyed by a person is
  // theirs, it belongs in their own export beside their saved views, and it
  // goes when they do. No `reason` — that field is for a model that WITHHOLDS
  // something, and this one answers yes to both questions. It names exporter
  // keys and column keys and never a value from an exported row, so handing it
  // back to its owner discloses nothing about anybody else.
  ExportColumnPreset: {
    holds: "personal",
    link: { by: "column", via: "ownerId" },
    export: "full",
    erase: "delete",
  },
  TransferJob: {
    holds: "personal",
    // The OPERATOR who ran it, never the subjects of the file. The rows the
    // export contained are not reachable from here — the job records a
    // definition key and a filter set, and the file itself is purged on its own
    // seven-day clock (D42.3).
    link: { by: "column", via: "requestedById" },
    export: "none",
    erase: "retain",
    reason:
      "the instance's record that a bulk disclosure happened, which is the thing a supervisory " +
      "authority asks about under Art. 30. It is the AuditLog ruling applied to the same kind of " +
      "fact: `actor.ts` renders an erased operator as a tombstone, so the row survives without " +
      "naming anybody. It is absent from a subject's own export for the opposite reason — it is " +
      "an operator's action, not the requester's personal data, and a customer asking for their " +
      "data has no claim on the list of exports an employee ran.",
    note:
      "the FILE is a different question from the row and has a different answer: purged at seven " +
      "days whether collected or not, by the transfer-file sweep, with `filePurgedAt` recording " +
      "that it went. The row outliving the file is D42.3 exactly.",
  },
  TransferRowError: {
    holds: "personal",
    // Reached through the job, which names the operator. There is no second
    // person column here and there must not be: a refused row belongs to a
    // run, and the run has already answered whose it is.
    link: { by: "parent", via: "TransferJob", through: "job" },
    export: "none",
    erase: "delete",
    reason:
      "an operator's failed upload, not the requester's personal data — the same reasoning that " +
      "keeps TransferJob out of a subject's bundle, and for the stronger reason that this row " +
      "holds a line of a file somebody else uploaded. A customer asking for their own data has " +
      "no claim on it. `delete` rather than the job's `retain` because this is DIAGNOSTIC " +
      "detail, not the Art. 30 fact: what must survive an operator's erasure is that a bulk " +
      "write happened, which the job row records, and not the eleven lines that failed.",
    note:
      "⚠️ `originalRow` can name THIRD PARTIES. It is a line of whatever the operator uploaded, " +
      "so a customer import puts names and addresses in this table — people who are not the " +
      "operator and have no relation to this row at all. Nothing in the erasure graph reaches " +
      "them here, because nothing could: the content is untyped text and the subjects are not " +
      "identified. What bounds it instead is the CLOCK — `retention/policy.ts` makes this " +
      "purgeable on the same seven-day window as the uploaded file it was distilled from, which " +
      "is D42.3's reasoning applied to the copy rather than to the original.",
  },
  TransferTouchedRecord: {
    holds: "personal",
    link: { by: "parent", via: "TransferJob", through: "job" },
    export: "none",
    erase: "retain",
    reason:
      "a pointer, not a payload: a model name, a record id and whether it was created or " +
      "updated. It names the OPERATOR's run through its job and holds nothing about the " +
      "requester, so it has no place in a subject's own export. `retain` on the same reasoning " +
      "as ChangeRecord, which it sits beside — this is the evidence a bad import is diagnosed " +
      "and reversed from, and a row here whose target was erased is an id pointing at nothing, " +
      "which discloses nobody.",
    note:
      "Deliberately UNLIKE its sibling TransferRowError, which is purgeable because it holds " +
      "lines of an uploaded file. The difference is content, not provenance: there is nothing " +
      "in this table to purge on a third party's behalf.",
  },
  ExportDestination: {
    holds: "personal",
    // The OPERATOR who typed the endpoint, and nobody the delivered files are
    // about. The rows a schedule sends are not reachable from here — the
    // destination names a bucket and holds a sealed credential.
    link: { by: "column", via: "createdById" },
    export: "none",
    erase: "retain",
    reason:
      "shared instance infrastructure rather than the creator's personal data. The column is " +
      "already SET NULL when the account is hard-deleted — deliberately not a cascade, because " +
      "deleting the person who typed an endpoint must not silently stop everybody else's " +
      "deliveries. What `retain` covers is the row itself, which names a bucket and holds a " +
      "sealed credential and nothing about anybody. It is absent from a subject's own export " +
      "for the same reason `ReportSchedule` is: it is an operator's configuration, and a " +
      "customer is never on one.",
  },
  ExportSchedule: {
    holds: "personal",
    // The OPERATOR whose standing instruction this is. `ReportSchedule`'s
    // answer, for the same reason and with the same cascade.
    link: { by: "column", via: "createdById" },
    export: "none",
    erase: "retain",
    reason:
      "a standing instruction of the instance, not the creator's personal data — the " +
      "`ReportSchedule` ruling applied to the same shape. The row goes when the account is " +
      "hard-deleted, because the relation cascades: a schedule delivering unattended under a " +
      "creator who no longer exists is exactly what the run-time re-resolution exists to " +
      "prevent. What `retain` covers is the SCRUB — an erased operator is rendered as a " +
      "tombstone by `actor.ts`. It is absent from a subject's own export because it is an " +
      "operator's configuration rather than anything about the requester.",
  },
  ExportScheduleRun: {
    holds: "none",
    because:
      "one firing: when it was due, whether it delivered, how many bytes left and to which " +
      "object key. Written by this system — no address, no name, and not the file's contents, " +
      "which live in the export the run produced and are purged on that file's own clock.",
  },
  ReportSchedule: {
    holds: "personal",
    // The OPERATOR who set it up, never anybody the report is about. A schedule
    // names a report key, a filter set and a cadence; the figures it delivers
    // are computed at run time and are never stored here.
    link: { by: "column", via: "createdById" },
    export: "none",
    erase: "retain",
    reason:
      "a standing instruction of the instance, not the creator's personal data. The row is " +
      "already removed when the account is hard-deleted — the relation cascades, because a " +
      "schedule running under a creator who no longer exists is exactly what T43.3c's " +
      "re-resolution exists to prevent. What `retain` covers is the SCRUB: an erased operator " +
      "is rendered as a tombstone by `actor.ts` and the schedule keeps working for the people " +
      "who receive it. It is absent from a subject's own export because it is an operator's " +
      "configuration rather than anything about the requester.",
  },
  ReportScheduleRecipient: {
    holds: "personal",
    // A person receives it. That is the whole row.
    link: { by: "column", via: "userId" },
    export: "none",
    erase: "delete",
    reason:
      "the row exists only to say that this account receives a schedule, so an erasure that " +
      "kept it would keep somebody on a distribution list after they asked to be forgotten. " +
      "It is absent from a subject's own export because a back-office distribution list is " +
      "the instance's configuration, not the person's data — and a customer, who is never on " +
      "one, would export nothing.",
  },
  ReportScheduleRun: {
    holds: "none",
    because:
      "a schedule firing: when it was due, whether it went out, how many recipients it reached " +
      "and why any were refused. Counts and a reason string written by this system — no " +
      "address, no name, and not even the report's figures, which live in the export the run " +
      "produced and are purged on that file's own clock.",
  },
  DataExportRequest: {
    holds: "personal",
    link: { by: "column", via: "userId" },
    export: "full",
    erase: "delete",
    note: "the row goes with the account, and `deleteUserForAdmin` removes the STORED FILE beside it — a deleted row whose object survived would leave one person's whole account sitting in a bucket that nothing points at any more.",
  },
  AdminNavPref: {
    holds: "personal",
    link: { by: "column", via: "adminId" },
    export: "full",
    erase: "delete",
  },
  DashboardWidget: {
    holds: "personal",
    link: { by: "column", via: "adminId" },
    export: "full",
    erase: "delete",
  },

  // --- credentials and sessions --------------------------------------------
  //
  // Everything here is either a live credential or the trace of using one.
  // None of it is exported: an access request is answered with a person's DATA,
  // never with the means to authenticate as them. Handing back recovery codes
  // or a password history would turn the right of access into a credential dump
  // — and the person already knows their own password.

  RefreshToken: {
    holds: "personal",
    link: { by: "column", via: "userId" },
    export: "summary",
    erase: "delete",
    note: "exported as the session list a person can already see (device, address, last used) — never the token.",
  },
  OtpToken: {
    holds: "personal",
    // By the address, and by the account a spent code was written to: a code
    // sent to a PHONE has no address (M80 T80.9), and one nobody spent is gone
    // within minutes by its own retention.
    link: { by: "email", via: "email", and: "userId" },
    export: "none",
    reason:
      "a live sign-in credential with a lifetime measured in minutes. Exporting one would hand over a working way into the account, and it is gone before an export could be delivered anyway.",
    erase: "delete",
  },
  RecoveryCode: {
    holds: "personal",
    link: { by: "column", via: "userId" },
    export: "none",
    reason:
      "credential material. An access request is answered with a person's data, never with the means to authenticate as them.",
    erase: "delete",
  },
  PasswordHistory: {
    holds: "personal",
    link: { by: "column", via: "userId" },
    export: "none",
    reason:
      "argon2 hashes of passwords the person may still use elsewhere. Exporting them would create a new copy of the most dangerous thing this table holds, in the least controlled place.",
    erase: "delete",
  },
  WebAuthnCredential: {
    holds: "personal",
    link: { by: "column", via: "userId" },
    export: "summary",
    erase: "delete",
    note: "exported by label and creation date — the key material never leaves.",
  },
  TrustedDevice: {
    holds: "personal",
    link: { by: "column", via: "userId" },
    export: "summary",
    erase: "delete",
    note: "exported as 'this browser is remembered', without the token that makes it so.",
  },
  GoogleIdentity: {
    holds: "personal",
    link: { by: "column", via: "userId" },
    export: "none",
    reason:
      "a copy, kept for the release before M81 T81.22 to read. The link it copies is an `ExternalIdentity` under the provider `google`, exported whole there and as the `google` line of `signIn`; exporting the copy as well would show one link twice.",
    erase: "delete",
    note: "the fact of a linked Google account and its address — a federation link is data about the person, and its copy is erased with it.",
  },
  ExternalIdentity: {
    holds: "personal",
    link: { by: "column", via: "userId" },
    export: "full",
    erase: "delete",
    note: "who the person is to another system (M81 T81.11): the provider, that system's id for them and what it last said of them. Exported whole, the id included: it is theirs, and it is how they would ask that system about themselves.",
  },
  SessionHandoff: {
    holds: "personal",
    link: { by: "column", via: "userId" },
    export: "none",
    reason:
      "a live sign-in credential with a lifetime of two minutes (M81 T81.11), kept as a hash. Exporting one would hand over nothing a person can read, and it is spent or lapsed before an export could be delivered.",
    erase: "delete",
  },
  TermsDocument: {
    holds: "none",
    because:
      "a document the instance asks people to accept (M80 T80.15): a key, a title and whether it is required. The operator's text, about nobody.",
  },
  TermsDocumentVersion: {
    holds: "none",
    because:
      "one version of such a document: its text per locale and when it takes effect. Who accepted it is `TermsAcceptance`.",
  },
  TermsAcceptance: {
    holds: "personal",
    link: { by: "column", via: "userId" },
    export: "full",
    erase: "delete",
    note: "who accepted which version, when, and the address and device the request came from (M80 T80.15). Kept as the operator's proof for as long as there is an account to prove it about, and it goes with the account: the foreign key cascades. After an erasure there is nobody left for the record to be evidence against.",
  },
  IdempotencyRecord: {
    holds: "personal",
    link: { by: "column", via: "userId" },
    export: "none",
    reason:
      "a copy of an answer the person was already sent (M80 T80.8): the status and body of a write they made, kept for `security_idempotency_retention_days` so a repeat is answered the same. What the write DID is exported with the record it made (the ledger entry, the order); this row adds a second copy of the response and a client-chosen key that means nothing outside the client that chose it.",
    erase: "delete",
    note: "the foreign key cascades: the rows go with the account. A row owned by a service client (M81 T81.13) has no `userId` and names no person.",
  },
  LoginAttempt: {
    holds: "personal",
    link: { by: "column", via: "userId", and: "email" },
    export: "summary",
    erase: "retain",
    reason:
      "the instance's security record of who tried to get in, kept for exactly as long as `security_log_retention_days` says and pruned by a sweep that already runs. Deleting it on request would let anybody erase the evidence of an attack on their own account by asking.",
  },
  AuditLog: {
    holds: "personal",
    link: { by: "column", via: "actorId", and: "impersonatorId" },
    export: "summary",
    erase: "retain",
    // What names or can name somebody, for the export's column gate (#1470 D15).
    // The rest of the row is what was done, to what kind of thing, and when.
    personalColumns: ["actorId", "impersonatorId", "metadata"],
    reason:
      "the instance's record of who did what, which is the thing an investigator reads. `actor.ts` already renders an erased actor as a tombstone, so the row survives without naming anybody. Owner-confirmed 2026-08-26.",
  },

  PendingErasure: {
    holds: "personal",
    link: { by: "column", via: "userId" },
    export: "full",
    // RETAINED, and the reason is almost circular in a way worth stating: this
    // row IS the erasure request. Erasing it during an erasure would delete the
    // record of the very thing being asked for, and the person would be
    // forgotten in the one sense they did not ask for. It goes when it is
    // DISCHARGED, which is the moment the request has actually been honoured.
    erase: "retain",
    reason:
      "the record that an erasure was requested and postponed by a legal retention obligation. Erasing it would discard the request itself, which is the failure the row exists to prevent.",
    note: "`subjectEmail` is scrubbed to a tombstone at discharge rather than at erasure: it is how the subject is told the request has been carried out, and there is no one left to write to afterwards.",
  },

  ChangeRecord: {
    holds: "personal",
    link: { by: "column", via: "actorId", and: "impersonatorId" },
    export: "summary",
    erase: "retain",
    reason:
      "the instance's field-level record of what changed and who changed it (M37 T37.1a) — the audit log's answer, one layer down, and retained for the same reason: a person who could erase it could erase the evidence of what they did. It survives without naming anybody, because the account row survives as a tombstone and `actor.ts` renders it as one. What keeps this safe is the OTHER half of the design: a field an erasure scrubs may not record its VALUES here at all (`history/registry.ts`, asserted by its own test), so there is nothing in a retained history row for an erasure to have missed.",
  },
  Label: {
    holds: "none",
    because: "an operational vocabulary — a key, a name and a colour, authored by the operator.",
  },
  LabelAssignment: {
    holds: "personal",
    link: { by: "column", via: "assignedById" },
    export: "none",
    reason:
      "an internal operational mark. Its SUBJECT may be a person — a customer labelled 'VIP' — but the row is a note about how the instance works, and the person it names is reached through the label's owner rather than through this column. `assignedById` names the OPERATOR, and their acts are already answered by the audit log; exporting it to a customer would hand them the back office's process.",
    erase: "retain",
  },
  Remark: {
    holds: "personal",
    link: { by: "column", via: "authorId" },
    export: "summary",
    erase: "retain",
    reason:
      "an operator's note ABOUT a customer is that customer's personal data (D37.2). Nowak (C-434/16, CJEU, 20 December 2017) holds that an assessor's comments about a person are the person's data — there is no blanket exemption for 'internal notes'. So it is exported, as a SUMMARY: the body and the date, and not the author's identity. Article 15(4) says the right to a copy must not adversely affect the rights of others, and Recital 63 is the basis for redacting a third party; the operator is a third party whose name is not necessary for the requester to verify that processing was lawful, which is what the right is for. Retained on erasure because the note is the instance's record of how a case was handled, and the account it names survives as a tombstone. \u2696\ufe0f A defensible default, not legal advice: this is the one decision in M37 worth confirming with counsel, and the reasoning is recorded precisely enough to ask in one sentence. The `link` is the AUTHOR because that is how an erasure finds an operator's own rows; the export finds a subject's notes by target, which is a different query and is written by hand in the bundle.",
  },
  TimelineNode: {
    holds: "personal",
    link: { by: "column", via: "actorId", and: "confirmedById" },
    export: "summary",
    erase: "retain",
    reason:
      "what happened to a record and who attested to it (M37 T37.2). Retained for the audit log's reason: a confirmation is a claim of responsibility, and evidence somebody can remove by asking is not evidence. It survives without naming anybody — the account row remains as a tombstone and `actor.ts` renders it as one — and its `payload` is declared non-personal, which the read surface depends on because a node is visible to everybody who may read its target.",
  },
  ChangeField: {
    holds: "personal",
    link: { by: "parent", via: "ChangeRecord", through: "record" },
    export: "summary",
    erase: "retain",
    reason:
      "the values of a retained change record — see `ChangeRecord`. Classified personal despite carrying no person-shaped COLUMN, because what it holds is whatever the field held: the column names would not have flagged it, and filing it as nothing would be exactly the mistake this map exists to catch.",
  },

  // --- organisations and rights ---------------------------------------------

  MessageOverride: {
    holds: "none",
    despiteLookingPersonal:
      "`createdById` and `updatedById` are the operators who wrote the override, kept as plain references the way other configuration keeps who made it; they say nothing about those people beyond an act the audit log already records, and the row is the instance's configuration, not anybody's data.",
  },
  Membership: {
    holds: "personal",
    link: { by: "column", via: "userId" },
    export: "full",
    erase: "delete",
    note: "an erased account must not go on appearing in an organisation's member list.",
  },
  PersonIntroduction: {
    holds: "personal",
    link: { by: "column", via: "userId" },
    export: "full",
    erase: "delete",
    note: "which organisation's operator made the account, and the address and phone they typed (#222).",
  },
  RoleAssignment: {
    holds: "personal",
    link: { by: "column", via: "userId" },
    export: "full",
    erase: "delete",
  },
  /// M56 T56.7 (#227) — which labels this operator may use. Classified exactly
  /// as `RoleAssignment` above and for the same reason: it is a GRANT held by a
  /// named person, so it is theirs, it belongs in their export, and a hard
  /// erasure takes it. What they DID with the label is a `LabelAssignment`,
  /// which is a different row with a different answer.
  LabelOperator: {
    holds: "personal",
    link: { by: "column", via: "userId" },
    export: "full",
    erase: "delete",
  },
  OrganizationInvitation: {
    holds: "personal",
    link: { by: "email", via: "email", and: "acceptedByUserId" },
    export: "summary",
    erase: "delete",
    note: "holds an address and a token; exported as 'you were invited to X on this date'.",
  },

  // --- automation, translation and uploads -----------------------------------

  AutomationProvider: {
    holds: "none",
    because:
      "an external model vendor's configuration (M45 T45.2a) — an endpoint, a model name and a secret-boxed credential. It is about the INSTANCE's arrangement with a supplier, and the credential belongs to the instance, not to any person.",
  },
  ModelUsage: {
    holds: "personal",
    // The row names WHO asked for a generation. It is the instance's spending
    // record and outlives the account — the same answer `AuditLog` gives, for
    // the same reason: an investigator reading "what did this cost and why"
    // must not find the rows gone because somebody closed their account.
    link: { by: "column", via: "actorId" },
    export: "none",
    erase: "retain",
    reason:
      "an OPERATOR's back-office activity and the instance's record of what it spent with an external vendor (M45 T45.2a) — the same answer `Entry` and `EntryVersion` give about the work somebody did here. It is not the person's data to take away, and deleting it would make a month's bill unexplainable. `actor.ts` renders an erased actor as a tombstone, so the row survives without naming anybody. The T61.4 verdict columns deliberately keep this classification unchanged: they hold a verdict word, a similarity FIGURE and answer DIGESTS — never the operator's edit, which could be personal data and is not needed for the measure (T61.4 AC 6).",
  },
  Asset: {
    holds: "personal",
    link: { by: "column", via: "createdById" },
    export: "none",
    reason:
      "the media library belongs to the instance; who uploaded a file is the only personal part and it is detached. A person's OWN uploads reach them through the record that references them (a case document, a profile avatar).",
    erase: "detach",
  },
  // What a person is owed here is **the list of upload attempts made in their
  // name**. The row is not about the file — the file may never have arrived. It
  // is about somebody asking this server for permission to send one, and it
  // records who asked, what they said they were sending, and what became of it.
  //
  // Exported in FULL rather than summarised, because the reason a person reads
  // it is to recognise an attempt that was not theirs, and a summary cannot
  // carry that. The bundle renders the declared type, the declared size and the
  // outcome and NEVER `storageKey`: a key is how an object is fetched, and a
  // document telling somebody what they uploaded must not become a way to
  // fetch it — the same rule `orphans.ts` states for its report.
  //
  // Detached rather than deleted, because the row is the operational record of
  // a capability this server issued and the sweep's `SWEPT` marker is the only
  // evidence an object was removed. Nothing is kept long: `retention/policy.ts`
  // purges these at 90 days.
  UploadGrant: {
    holds: "personal",
    link: { by: "column", via: "requestedById" },
    export: "full",
    erase: "detach",
  },

  // --- abuse control -------------------------------------------------------

  IpBlock: {
    holds: "personal",
    // An address is data about a person under GDPR even when it is hashed, and
    // pretending otherwise is the comfortable answer rather than the correct
    // one. It is reachable by NEITHER a column nor an email, though: the row
    // holds an HMAC keyed with the instance secret, so there is no query that
    // finds "this person's blocks" — which is why the export is none and the
    // erasure is the EXPIRY rather than a delete.
    link: { by: "column", via: "createdById" },
    export: "none",
    erase: "detach",
    reason:
      "a persistent block against an address or range (M47 T47.3a). The address is stored only as an HMAC and every row carries a REQUIRED expiry, so the record erases itself on a clock; `createdById` names the OPERATOR who blocked, and that link is detached. Exporting it would hand somebody a security control's internals, and deleting it early would undo a live control on request.",
  },
  AbuseCounter: {
    holds: "personal",
    link: { by: "column", via: "addressHash" },
    export: "none",
    erase: "retain",
    reason:
      "how many times an address failed a sensitive action in an hour (M47 T47.3b). Hashed, aggregated and purged on a clock — a counter with an expiry rather than a log of who tried what. It survives an erasure request because the rows are not reachable from an account at all and expire within a day regardless.",
  },

  // --- everything that is about the shop, not about a person -----------------

  Attachment: {
    holds: "none",
    because:
      "a link between an asset and the record that uses it. Who uploaded the file is on the `Asset`; this row says only where it appears.",
    despiteLookingPersonal:
      "`ownerId` is POLYMORPHIC — it names whatever `ownerType` says, and no declared owner type is a person. `user` was deliberately left out of the attachment group registry for exactly this reason: an avatar would make this column name an account only sometimes, and neither `holds: personal` nor `holds: none` would then be true of the table. Every owner type that IS declared — an entry, a UGC post, a case, a taxonomy term, a menu item — is classified in its own right, and erasing a person reaches their media through those records rather than through this index of them.",
  },
  // A reusable SHAPE — member keys, labels and types (M58 T58.4). It declares
  // what an address IS; no address is stored in it.
  FieldSet: NO,
  Country: NO,
  // M54 T54.2 AC 8 — and the point is that this answers explicitly rather than
  // by looking obvious. A PLACE is not personal data: Milan is not about
  // anybody, and the tree is the same kind of reference table as `Country`
  // beside it. What IS personal is an ADDRESS's link to one, and that lives on
  // `Address`, which is classified `personal` in full. Filing the tree as
  // personal would put every city in the country into one person's export.
  Division: {
    holds: "none",
    because:
      "a place, not a person. The LINK from an address to a place is personal and is `Address`'s, " +
      "which is classified in full above; the place itself is reference data on `Country`'s footing.",
  },
  // Names an operator by id, as every back-office job does; the act, not a person's data.
  DivisionPackInstall: NO,
  // The kernel's since M76 T76.2: a currency and a dated rate name nobody.
  Currency: NO,
  ExchangeRate: NO,
  FeatureFlag: NO,
  ReferenceDataLedger: {
    holds: "none",
    because:
      "keys and hashes of the reference data the sync applied (M71 T71.2). Never a value, and never a person: 🔒 a default setting may hold a secret, so the ledger keeps its hash.",
  },
  RecipeApplication: {
    holds: "none",
    because:
      "which recipe an instance applied, when, and with which inputs (M71 T71.8). Inputs are a site's name, a country, a rate: a recipe cannot carry a secret or name a person, and the actor is always the system.",
  },
  RecipeRecord: {
    holds: "none",
    because:
      "a model name, a row id and a hash per row a recipe wrote (M71 T71.8). What the row holds is the row's business, classified on its own model; `previous` keeps a setting's or a feature's earlier value, and a recipe cannot write a secret setting.",
  },
  InstanceUpgrade: {
    holds: "none",
    because:
      "which versions the instance ran and how each upgrade ended (M74 T74.8): versions, migration names, counts, and the words a failure was reported in. The command runs as the operator's process, and no account is named.",
  },
  InstalledScheduler: {
    holds: "none",
    because:
      "a queue, a scheduler key and the module that declared it (M74 T74.8, for #1283): the instance's own machinery.",
  },
  DomainEventOutbox: {
    holds: "none",
    because:
      "an event's key and its payload (M76 T76.3). A payload is what its event's schema allows, and a schema naming a personal field is refused where the event is defined: ids and the minimum fields, never a person's record. The row is pruned once its deliveries are enqueued.",
  },
  InstanceBootstrap: {
    holds: "personal",
    link: { by: "column", via: "ownerId" },
    export: "none",
    reason:
      "the record that this instance was installed, and which account the install made its first owner (M71 T71.6). It names the OPERATOR, and says how the instance came to be rather than anything that person did — the `InventoryCostingPolicy` ruling, applied to the one row every later sync reads its inputs from.",
    erase: "detach",
    note: "The FK is SET NULL, so erasing the owner leaves the record without the name. The row itself must survive: delete it and the next bootstrap runs again, creating a second first owner on a live instance, and the next sync moves every default the install set back to the platform's own.",
  },
  /// 🔒 A record of WHOSE DATA an operator viewed (M64 T64.3 AC 6). That is
  /// personal data about the customer, and calling it "an operational log"
  /// because it holds no name would be the classification this map exists to
  /// refuse — it holds a row id, and a row id resolves to a person.
  ///
  /// `retain`, on `LoginAttempt`'s and `AuditLog`'s reasoning and with the same
  /// bound: this is the instance's evidence that an OPERATOR looked, and a
  /// subject who could delete it on request could erase the evidence of being
  /// looked at by asking. The conflict does not vanish — it SHRINKS from
  /// "forever" to "at most the retention window", which is a defensible
  /// position rather than an unanswerable one (AC 7). What survives the window
  /// is `SupportVisitStat`, which names nobody.
  SupportVisitRead: {
    holds: "personal",
    link: { by: "column", via: "subjectUserId" },
    export: "summary",
    erase: "retain",
    reason:
      "the instance's evidence that an operator viewed this person's data, kept for exactly as long as `support_read_retention_days` says and pruned by the sweep. Erasing it on request would let a subject remove the record of having been looked at, which is the one thing the record is for; it expires on its own inside the window.",
  },
  /// Counts and model names. It holds NOTHING about a person — no id, no
  /// column, no link — which is precisely why it may be kept forever, and it
  /// is the half of D64.3 that makes the other half's short life affordable.
  /// `EntryPriceHistory` makes the same move: it names nobody, so no privacy
  /// argument reaches it.
  SupportVisitStat: NO,
  // What an operator decided to say to an audience (M81 T81.17): a title, the
  // text, an audience's key and parameters. Who it reached is in the deliveries,
  // which are classified below and exported with the person.
  Broadcast: {
    holds: "none",
    despiteLookingPersonal:
      "`createdById`, `sentById` and `cancelledById` are the operators who made, sent and stopped it, kept as plain references the way other configuration keeps who made it; each says nothing about that person beyond an act the audit log already records. The text is the instance's announcement, written to many, and names nobody.",
  },
  NotificationChannel: NO,
  NotificationChannelPattern: NO,
  NotificationDelivery: {
    // Was `holds: "none"` with the note that it names a recipient ADDRESS and
    // nothing else. M41 T41.4c gave it a `userId` — an address that later
    // becomes an account is linked to it, so the person's own history is theirs
    // — and a column naming an account is what this map calls personal. The
    // classification changed because the table did.
    holds: "personal",
    link: { by: "email", via: "recipient", and: "userId" },
    export: "summary",
    // Detach and not scrub: a scrub is for a row that is the person's OWN, and
    // the send log is the instance's. The row survives as the answer to "were
    // they told, and when"; the person comes out of it.
    erase: "detach",
    // The link here is by ADDRESS, so the executor's "a detach also nulls the
    // link column" rule does not fire — it only fires for `by: "column"`. The
    // account link therefore has to be named explicitly, or a detached delivery
    // would keep pointing at the person it was detached FROM. This is the first
    // `by: "email"` + `detach` pair in the map, which is why the gap had never
    // been live before; `personal-data.test.ts` now asserts the rule map-wide.
    columns: ["userId"],
    replace: {
      // `recipient` is NOT NULL, so it is REPLACED rather than nulled: a NOT
      // NULL column listed in `columns` makes the whole erasure throw and roll
      // back, losing every other model's erasure with it. The tombstone is the
      // same id-derived, non-routable form the account row already uses.
      recipient: "@tombstone",
    },
    note: "the instance's send log — what was sent, where, and whether it arrived. Kept as a business record with the person taken out of it rather than deleted: 'we sent this on that date' is the answer to a dispute about whether somebody was told, and it is not the erasing person's alone to remove. Exported as a summary, never with rendered content — the row holds none.",
  },
  NotificationAttempt: {
    holds: "none",
    because:
      "one try at one delivery: which channel, what class of failure, what it cost. It reaches a person only through its delivery, which is classified above, and it deliberately holds no recipient of its own — the address is on the delivery row and does not want a second copy.",
  },
  NotificationTrackingEvent: {
    holds: "personal",
    link: { by: "parent", via: "NotificationDelivery", through: "delivery" },
    export: "full",
    // DELETE. A delivery is the instance's send log and survives erasure as a
    // tombstone — "we told them on that date" is not the erasing person's alone
    // to remove. An OPEN is the opposite: it is a record of what the PERSON
    // did, it answers no dispute, and nothing is owed to anybody by keeping it.
    erase: "delete",
    note: "that somebody opened a message or followed a link in it (M51 T51.4c, D51.3.1). Behavioural data, collected because the owner chose open and click tracking over the narrower option — and classified accordingly rather than treated as engine telemetry. It names the delivery and never the person, so the address is stored once; a shorter retention window than the delivery's is deliberate (D51.3.2), because the aggregate has lasting value and the per-person event does not.",
  },
  NotificationReceipt: {
    holds: "none",
    because:
      "one provider callback: their event id, our attempt id, a status and a reason code. It reaches a person only through the attempt it names, whose delivery is classified above — and it deliberately holds no recipient of its own, for the reason `NotificationAttempt` gives: the address is on the delivery and does not want a second copy.",
  },
  NotificationDigestWindow: {
    holds: "personal",
    link: { by: "column", via: "userId" },
    // SUMMARY, unlike the preference beside it. A window is a queue and not a
    // decision: what it holds is a list of messages the person is about to
    // receive anyway, each of which already has its own delivery row in the
    // export. Exporting the window in full would put the same events in the
    // bundle twice, in two shapes, and the second shape answers nothing the
    // first does not.
    export: "summary",
    // DELETE. An unsent window is not a send log — nothing has been told to
    // anybody yet, so there is no "were they told, and when" to preserve. It
    // goes with the account, and the items go with it by cascade.
    erase: "delete",
    note: "one open batching window: which notification group, which channel, when it closes (M51 T51.5a, #346). It exists only between the first event of a batch and the message that carries them, which is minutes to hours.",
  },
  NotificationDigestItem: {
    holds: "personal",
    link: { by: "parent", via: "NotificationDigestWindow", through: "window" },
    export: "summary",
    erase: "delete",
    note: "one event waiting inside a batching window, with the producer's variables kept so the message can be rendered when the window closes (M51 T51.5a). Every item also has its own `NotificationDelivery` row, which is where the send log keeps it.",
  },
  NotificationChannelHealth: NO,
  AutomationProviderHealth: NO,
  NotificationEvent: NO,
  NotificationEventChannel: NO,
  NotificationPreference: {
    holds: "personal",
    link: { by: "column", via: "userId" },
    export: "full",
    // DELETE, not detach or scrub. A preference is the person's own standing
    // instruction and nothing else's business — unlike `NotificationDelivery`,
    // which is the instance's send log and survives as the answer to "were they
    // told". A detached preference row would be a choice belonging to nobody,
    // and it would go on suppressing sends to an address that no longer has an
    // account behind it.
    erase: "delete",
    note: "what somebody chose to hear about, per notification group and per channel. Exported in full rather than summarised: it is short, it is theirs, and 'why did I stop getting these' is a question only the actual values answer.",
  },
  NotificationReminder: NO,
  NotificationReminderOccurrence: {
    holds: "none",
    because:
      "a claim that one reminder is due for one subject — a hold, an order, a cart — by id. The person is reached through that subject, and the row holds nothing about them: not an address, not a name, not what the message said.",
  },
  NotificationTemplate: NO,
  OnboardingProgress: {
    holds: "personal",
    link: { by: "column", via: "userId" },
    export: "full",
    // DELETE, on `NotificationPreference`'s reasoning rather than
    // `NotificationDelivery`'s: this is the person's own state, not the
    // instance's record of anything it did. A detached row would be progress
    // belonging to nobody, and it holds nothing the instance needs afterwards
    // — not who was told what, not what was sent, just which coach-marks
    // somebody dismissed.
    erase: "delete",
    note: "which first-run tour steps this person has finished, by step key. Exported in full because it is a handful of short strings and it is theirs; summarising it would be more work than the values.",
  },
  Organization: {
    holds: "none",
    despiteLookingPersonal:
      "`contactEmail` and `contactPhone` are the ORGANISATION's own business contact, entered by whoever administers it and edited on the organisation's own screen. The row is reached from the organisation, never from an account: erasing a person must not erase their employer, and the address survives their departure because it was never theirs. Where such an address does name an individual, the route to correcting it is the organisation's, not this map's.",
  },
  OrganizationKeyClaim: NO,
  OrganizationSetting: NO,
  // An operator's label and a random public key. Nothing names a person (#1106).
  StorefrontKey: NO,
  // An organisation's team (#181): a key and a label in each language.
  Department: NO,
  // That a person is on a team (#181). A fact about the person, as a
  // membership is, and kept only while they are one: erasing them removes it.
  DepartmentMember: {
    holds: "personal",
    link: { by: "column", via: "userId" },
    export: "full",
    erase: "delete",
    note: "an erased account must not go on appearing in a team's member list.",
  },
  // A caller that is not a person (M81 T81.13): a slug, a name and the scopes
  // an operator gave it. `allowedIps` are a partner's servers' addresses, not
  // a person's.
  ServiceClient: {
    holds: "none",
    despiteLookingPersonal:
      "`createdById` is the operator who set the client up, kept as a plain reference the way other configuration keeps who made it; it says nothing about that person beyond an act the audit log already records, and the row is the instance's configuration, not anybody's data.",
  },
  // A public prefix and the hash of a random secret (M81 T81.13). Nothing
  // names a person, and the secret itself is not held at all.
  ServiceClientKey: NO,
  // A URL an operator subscribed to domain events (#1246): the instance's
  // integration with an outside system, and its sealed secret.
  WebhookSubscription: {
    holds: "none",
    despiteLookingPersonal:
      "`createdById` is the operator who set the subscription up, kept as a plain reference the way other configuration keeps who made it; it says nothing about that person beyond an act the audit log already records, and the row is the instance's configuration, not anybody's data.",
  },
  WebhookDelivery: {
    holds: "none",
    because:
      "an event's key, its payload and what sending it answered (#1246). A payload is what its event's schema allows, and a schema naming a personal field is refused where the event is defined: ids and the minimum fields, never a person's record. What a receiver answered is kept as a status code and the first line of an error, never its body.",
  },
  PushSubscription: {
    holds: "personal",
    link: { by: "column", via: "userId" },
    export: "summary",
    erase: "delete",
    // Not "none". The endpoint is minted per browser by the push service and,
    // with the two keys beside it, is the ability to reach that specific
    // device — as much a live credential as a session token, and as much a
    // device identifier as a trusted-device row. Erasure DELETES rather than
    // scrubs, for the same reason `TrustedDevice` does: a scrubbed subscription
    // is either a dead row nothing can use or a live capability with the
    // owner's name taken off it.
    note: "exported as 'this browser receives notifications', without the keys that make it so.",
  },
  // A QUESTION the instance asks, not anybody's answer (M35 T34.5a). The answers
  // live in `User.metadata`, which `User` already classifies.
  ProfileFieldDefinition: NO,
  Role: NO,
  RoleCapability: NO,
  Setting: NO,
  StorageConfig: NO,
  StorageLocation: NO,
  StorageMigration: NO,
  StorageMigrationItem: NO,
  StorageWrite: NO,
  Translation: { holds: "none", because: "translated strings of instance content." },
  UploadPolicy: {
    holds: "none",
    because:
      "a rule about files, not about anybody. Who uploaded a file is on the `Asset`, which is classified above.",
  },
};

/**
 * Every model in `schema.prisma`, exactly once: the kernel's, and each
 * first-party module's, enabled or not (M72 T72.7). A disabled module's rows
 * are still a person's data, so an export still carries them and an erasure
 * still reaches them.
 */
export const personalData = fromKnownModels(buildPersonalData);

/** Every model's classification: the kernel's and those `owned` declare; refuses one classified twice. */
export function buildPersonalData(
  owned: readonly OwnedModel[],
): Readonly<Record<string, PersonalDataEntry>> {
  return governed(
    "personal-data",
    KERNEL_PERSONAL_DATA,
    owned,
    (declaration) => declaration.personalData,
  );
}

/** Every model classified as holding data about a person. */
export function personalModels(): string[] {
  return Object.entries(personalData())
    .filter(([, entry]) => entry.holds === "personal")
    .map(([model]) => model);
}

/** The entry for a model, or undefined when it is not classified. */
export function classificationOf(model: string): PersonalDataEntry | undefined {
  return personalData()[model];
}

/** Models whose rows an erasure must act on, by disposition. */
export function modelsToErase(disposition: EraseDisposition): [string, HoldsPersonalData][] {
  return Object.entries(personalData()).filter(
    (pair): pair is [string, HoldsPersonalData] =>
      pair[1].holds === "personal" && pair[1].erase === disposition,
  );
}

/** Models the export bundle must render, by disposition. */
export function modelsToExport(disposition: ExportDisposition): [string, HoldsPersonalData][] {
  return Object.entries(personalData()).filter(
    (pair): pair is [string, HoldsPersonalData] =>
      pair[1].holds === "personal" && pair[1].export === disposition,
  );
}
