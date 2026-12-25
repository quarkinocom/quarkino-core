import { purgeable, retained } from "../../data/models/classify.js";
import { governed } from "../../data/models/govern.js";
import type { OwnedModel } from "../../data/models/define.js";
import { fromKnownModels } from "../../data/models/known.js";

/**
 * How long each table's rows live (M37 T37.5a).
 *
 * Written BEFORE the change history that follows it, and deliberately so: T37.1
 * adds the largest table in the system, and deciding retention after that lands
 * is how a database fills up.
 *
 * ## Two classes, and why not three
 *
 * A model is `retained` — no scheduled job may ever delete its rows by age — or
 * `purgeable`, with a window and a reason. That is the whole vocabulary.
 *
 * The obvious third class, "kept but anonymised", is deliberately absent. It is
 * a real thing and it already has a home: `services/privacy/personal-data.ts`
 * answers, per model, what an ERASURE does to it — `scrub`, `detach`, `delete`
 * or `retain`. Retention asks a different question (does a CLOCK delete this
 * row) and the two answers are independent: `User` is retained here and
 * scrubbed there, `LoginAttempt` is purgeable here and retained there. Merging
 * them would produce one map answering two questions, which is how the two
 * answers start drifting apart.
 *
 * ## The direction of the mistake decides the default
 *
 * Filing a retained table as purgeable is a data-loss bug with a delay fuse —
 * it does nothing for ninety days and then deletes evidence somebody needed.
 * Filing a purgeable table as retained costs disk. So `retained` is the default
 * and needs no defence; `purgeable` is the explicit choice and must say why and
 * for how long.
 *
 * ## The list has edges
 *
 * `test/unit/retention-policy.test.ts` parses `schema.prisma` and fails naming
 * any model that is not here, on the `scoped-tables.ts` / `personal-data.ts`
 * pattern. A map maintained by remembering is a map that was true once.
 */

/**
 * How a purgeable model's rows are bounded.
 *
 * `age` is a clock, and it is the only kind a scheduled purge job may act on
 * (T37.5b). `count` is a cap applied by the domain code at write time — the
 * newest N versions of an entry, the last N password hashes — which is not a
 * purge and must not acquire a sweep that deletes by date.
 */
export type PurgeWindow =
  | {
      readonly by: "age";
      /** The default window in days. A registered purge job reads this, never a literal of its own. */
      readonly days: number;
      /** The setting an operator may tune the window with, when there is one. */
      readonly settingKey?: string;
      /**
       * The shortest window an operator may configure, and why the floor exists.
       *
       * A floor is not a nicety. `WebhookEvent` is how a redelivered payment
       * webhook is recognised as a duplicate: purge those rows inside the
       * provider's own retry window and a redelivery is processed twice, which
       * on a payment means charging or crediting twice.
       */
      readonly floorDays?: number;
    }
  | {
      readonly by: "count";
      /** What bounds it, and where that cap is applied. */
      readonly note: string;
    };

/** A model whose rows are never deleted on a clock. */
export interface RetainedTable {
  readonly class: "retained";
  /** Only where the name does not settle it. Retained is the default and needs no defence. */
  readonly note?: string;
}

/** A model whose rows expire, with the reason that is safe and the window it takes. */
export interface PurgeableTable {
  readonly class: "purgeable";
  /** Why deleting these rows loses nothing anybody can be asked for later. */
  readonly reason: string;
  readonly window: PurgeWindow;
}

export type RetentionEntry = RetainedTable | PurgeableTable;

/**
 * The kernel's own models, each exactly once. A module's are declared in its
 * tree (`src/modules/<id>/models.ts`, M72 T72.7) and joined below.
 *
 * The purgeable half comes first and is short on purpose: it is the half that
 * deletes things, so it is the half a reviewer should be able to read in one
 * sitting. The retained half is alphabetical, because there is nothing to
 * compare between its entries.
 */
export const KERNEL_RETENTION_POLICY: Readonly<Record<string, RetentionEntry>> = {
  // ---------------------------------------------------------------------------
  // Purgeable — operational logs and expiring tokens.
  //
  // Everything here answers "what happened recently", never "what was agreed".
  // Each entry names a window; T37.5b's registry is where a job claims one, and
  // a purgeable table with no job is REPORTED rather than left to grow quietly.
  // ---------------------------------------------------------------------------

  AbuseCounter: purgeable(
    "hourly failure counts per hashed address (M47 T47.3b). It is a COUNTER WITH A CLOCK, not " +
      "a log: nothing reads a bucket older than the decay window, so keeping one is pure cost " +
      "and pure exposure. The purge is what makes 'an old failure does not contribute forever' " +
      "true of the table and not only of the query.",
    { by: "age", days: 2, floorDays: 1 },
  ),
  IpBlock: purgeable(
    "a persistent block that has already expired or been lifted (M47 T47.3a). The live ones are " +
      "never touched — the window is measured from `created_at` and is far longer than the " +
      "longest automatic block — and the reason to keep an expired one at all is the escalation " +
      "history, which is what makes a repeat offender's second block longer than their first.",
    { by: "age", days: 180, floorDays: 30 },
  ),
  UploadGrant: purgeable(
    "one attempted direct upload (M60 T60.2). The MAJORITY of these are abandoned — a grant is " +
      "minted for every file a client offers, and a client that changes its mind leaves the row " +
      "behind — so this is the one table the milestone adds that grows without bound if nothing " +
      "collects it. It answers 'what happened recently' and never 'what was agreed': the sweep " +
      "(T60.5) has already dealt with the OBJECT by the time this runs, and what is left is " +
      "useful only for explaining a bill or an investigation, both measured in weeks.",
    // The floor is seven days and it is not a round number for its own sake:
    // below it this purge would start deleting grants the SWEEP has not yet had
    // a chance to act on, and a `SWEPT` row is the only record that an object
    // was removed. Deleting the record of a deletion is how bytes go missing
    // with nothing to read afterwards.
    { by: "age", days: 90, settingKey: "upload_grant_retention_days", floorDays: 7 },
  ),
  LoginAttempt: purgeable(
    "the instance's record of who tried to get in. It is evidence of an attack for as long as an " +
      "attack is worth investigating and dead weight afterwards — and it holds an address and a " +
      "user agent, so keeping it forever is the compliance failure, not deleting it.",
    { by: "age", days: 180, settingKey: "security_log_retention_days", floorDays: 1 },
  ),
  TermsDocument: retained(
    "a document people were asked to accept (M80 T80.15). An acceptance points at it; purged, a record of consent would name nothing.",
  ),
  TermsDocumentVersion: retained(
    "the text somebody accepted (M80 T80.15). It is kept for exactly the reason a published version cannot be edited: 'accepted version 3' must stay a text that can be produced.",
  ),
  TermsAcceptance: retained(
    "the proof that a person accepted a version (M80 T80.15): who, which, when, and the address and device. Its value does not decay with age, since the oldest acceptance is the one a dispute is most likely to be about, so it is on no clock. It goes when the account does, by cascade.",
  ),
  IdempotencyRecord: purgeable(
    "what a write answered, kept so a repeat with the same `Idempotency-Key` is answered the " +
      "same (M80 T80.8). It is useful for as long as a client may still be repeating a request, " +
      "which is minutes, and the window is days so that a phone that was offline over a weekend " +
      "is covered. It holds a response body, so every day past that is exposure for nothing. " +
      "Once a row is gone its key is a new key: the documented limit of the guarantee.",
    {
      by: "age",
      days: 7,
      settingKey: "security_idempotency_retention_days",
      floorDays: 1,
    },
  ),
  // M64 T64.3, D64.3 — the ASYMMETRY, and it is the whole design rather than a
  // compromise between recording and not recording. `EntryVisit` and
  // `EntryVisitDaily` already declare this exact trade for a different subject,
  // and their own words are the argument: the evidence that a read happened is
  // short-lived, and how many reads there were is permanent.
  SupportVisitRead: purgeable(
    "the evidence that a support operator viewed one person's data. It is what a supervision review reads while a question about a visit is still live, and a privacy liability once it is not — the row names a subject and a record. Its expiry is what bounds the right-to-erasure conflict to a window instead of forever (T64.3 AC 7).",
    { by: "age", days: 90, settingKey: "support_read_retention_days", floorDays: 1 },
  ),
  SupportVisitStat: retained(
    "how much one visit touched, and nothing about what. It names nobody, so no privacy argument reaches it — and it is the MEASUREMENT the evidence above feeds, kept when the evidence is gone. The `EntryVisitDaily` half of the same pair.",
  ),
  OtpToken: purgeable(
    "a sign-in code with a ten-minute life. What survives its expiry is only the fact that a code " +
      "was requested, which the per-address throttle reads over a window of minutes.",
    // Days rather than minutes: the throttle counts recent requests, and a week
    // leaves plenty of room under it while keeping spent credentials from
    // accumulating indefinitely.
    { by: "age", days: 7, floorDays: 1 },
  ),
  SessionHandoff: purgeable(
    "a single-use code exchanged for a session, with a life of two minutes (M81 T81.11). Spent " +
      "or lapsed, the row is a hash nobody can present; the audit log keeps that one was issued " +
      "and used.",
    { by: "age", days: 7, floorDays: 1 },
  ),
  RefreshToken: purgeable(
    "a session. A revoked or lapsed one is a row nobody can authenticate with; the session list a " +
      "person reads shows live sessions, and the security feed keeps the record of sign-ins " +
      "separately.",
    // Comfortably longer than any refresh token's own lifetime, so an expiry
    // sweep never races a rotation, and long enough that "which device was this"
    // is still answerable during an incident.
    { by: "age", days: 90, floorDays: 30 },
  ),
  TrustedDevice: purgeable(
    "a 'remember this browser' marker that has already expired. Past its date it grants nothing; " +
      "the row is a stale device name and a token nobody will present again.",
    { by: "age", days: 30, floorDays: 1 },
  ),
  NotificationDelivery: purgeable(
    "one attempt to reach somebody through one channel. It answers 'did this send, and did it " +
      "bounce' — a question with a short shelf life — and it accumulates at the rate the instance " +
      "sends mail, which is the fastest rate in the system.",
    { by: "age", days: 90, floorDays: 7 },
  ),
  NotificationAttempt: purgeable(
    "one try at one delivery — which gateway, why it failed, what it cost. It answers 'what happened to this message', which has the same short shelf life as the delivery it hangs off, and it accumulates faster: a fallback traversal writes several of these per delivery.",
    // The same window and floor as `NotificationDelivery`, deliberately. An
    // attempt outliving its delivery would be a chain with its head cut off,
    // and one dying first would be a delivery whose 'why' is gone.
    { by: "age", days: 90, floorDays: 7 },
  ),
  NotificationDigestWindow: purgeable(
    "one batching window for a person's notifications, closed or waiting to close.",
    // 30 days after it was created, and a window lives for hours. What is
    // purged is therefore always a CLOSED window whose message went out weeks
    // ago; the delivery rows it produced keep their own 90 days, which is where
    // "were they told" is answered. The floor is 1 for the same reason the
    // tracking event's is: a spent window is evidence in nothing.
    { by: "age", days: 30, floorDays: 1 },
  ),
  NotificationDigestItem: purgeable(
    "one event that was waiting inside a batching window, with the variables it would have been rendered from.",
    { by: "age", days: 30, floorDays: 1 },
  ),
  NotificationTrackingEvent: purgeable(
    "that somebody opened a message or followed a link in it. Behavioural data about a person, kept only long enough to be counted.",
    // 30 days, and SHORTER than the 90 the delivery gets (D51.3.2). That
    // asymmetry is the decision, not an oversight: the aggregate — how many
    // people opened this campaign — has lasting value and survives as a figure,
    // while the row saying THIS person opened THAT message stops being worth
    // holding almost immediately. The floor is 1 rather than 7, because there
    // is no dispute a tracking event is evidence in.
    { by: "age", days: 30, floorDays: 1 },
  ),
  NotificationReceipt: purgeable(
    "one gateway callback about one attempt. It is worth exactly as long as the attempt it explains, and it accumulates at the same rate — a provider reports on every message it takes.",
    // The same window and floor as the attempt and the delivery. A receipt
    // outliving the attempt it names would explain a row nobody can read; one
    // dying first would leave an attempt whose state has no evidence behind it.
    { by: "age", days: 90, floorDays: 7 },
  ),
  UserNotification: purgeable(
    "somebody's in-app inbox. It accumulates per person for as long as the account exists, at the rate the instance sends — and what a notification was ABOUT is on the record it points at, which is retained. The row is the fact that they were told, which stops being worth holding long before the account does.",
    // D41.3: 180 days from CREATION and regardless of read state. Read-state
    // would be the obvious refinement and it is a trap — an unread row would
    // then live forever, which is the exact unbounded growth the window exists
    // to stop. The floor is a fortnight so an operator cannot set a window
    // shorter than somebody's holiday.
    { by: "age", days: 180, settingKey: "notifications_inbox_retention_days", floorDays: 14 },
  ),
  PasswordHistory: purgeable(
    "argon2 hashes kept only to refuse a reused password. Beyond the configured reuse window they " +
      "answer no question and are simply more hashes to hold.",
    {
      by: "count",
      note: "capped at `password_reuse_window` rows per account by `services/auth/password-policy.ts` on every password write.",
    },
  ),

  // ---------------------------------------------------------------------------
  // Retained — never deleted on a clock.
  //
  // The default. A row here goes when the domain says so (an erasure, a delete
  // the operator asked for, a cascade from its parent) and never because a date
  // passed. Alphabetical: there is nothing to compare between them.
  // ---------------------------------------------------------------------------

  Address: retained(),
  AdminNavPref: retained(),
  UserPhone: retained(
    "a person's own contact details, kept for exactly as long as their address book is (M54 T54.1). A clock " +
      "deleting these would silently remove the number a courier was meant to ring, and the account holder " +
      "would find out at a failed delivery.",
  ),
  Asset: retained(),
  ReportSchedule: retained(
    "a standing instruction an operator set up (M43 T43.3c). A clock deleting these would " +
      "silently stop a report somebody relies on arriving, and the absence is the thing nobody " +
      "notices — which is the whole reason the milestone made a disabled schedule say when and " +
      "why it stopped rather than simply going quiet.",
  ),
  ReportScheduleRecipient: retained(
    "who receives a schedule (M43 T43.3c). It goes with its schedule and with its account, both " +
      "by cascade, and by no other clock: a recipient quietly dropped from a distribution list " +
      "by a retention job is a report that stops arriving for one person and nobody else.",
  ),
  ReportScheduleRun: purgeable(
    'one firing of a schedule, kept so "why did nobody get the Monday report" is answerable a ' +
      "week later (M43 T43.3c AC5). It is a JOB RECORD rather than a disclosure record: what was " +
      "actually disclosed is the export the run produced, which is audited separately and purged " +
      "on its own seven-day clock. Six months is long enough to investigate a missed delivery " +
      "and to see a pattern of failures; beyond that it is a log of a job that ran.",
    { by: "age", days: 180, floorDays: 30 },
  ),
  TransferJob: retained(
    "the record that an import or an export happened (M42 T42.1a). RETAINED rather than " +
      "purgeable, and the distinction is D42.3's whole point: the generated FILE is purged at " +
      "seven days whether collected or not, and this ROW survives it with `file_purged_at` set. " +
      "That an export happened is an audit fact and outlives the data it produced — a clock " +
      "deleting these would erase the evidence of every bulk disclosure the instance ever made, " +
      "which is precisely the record Art. 30 is built from. " +
      "The file's own clock is NOT a purge job here: `purgeJobs()` delete ROWS, and this one must " +
      "not. It lives in the transfer-file sweep, which nulls the object key and leaves the row.",
  ),
  TransferRowError: purgeable(
    "one line of a file an operator uploaded, kept so they can correct it (M42 T42.2d). PURGEABLE " +
      "where its job is RETAINED, and the split is deliberate: the job row is the audit fact that " +
      "a bulk write happened, while these are the failing lines themselves — and a failing line " +
      "of a customer import is a copy of somebody's name and address, distilled out of an upload " +
      "that D42.7 already purges at seven days. Keeping the copy after deleting the original is " +
      "the second copy nobody is watching that D42.3 exists to prevent, so it goes on the same " +
      "clock and by the same setting. Diagnostic value decays on that horizon anyway: nobody " +
      "corrects a spreadsheet they uploaded a fortnight ago.",
    { by: "age", days: 7, floorDays: 1 },
  ),
  TransferTouchedRecord: retained(
    "which records one import created or changed (M42 T42.2e). RETAINED, matching ChangeRecord " +
      "which it sits beside and which AC5 asks it to be consistent with: this is the evidence a " +
      "bad import is diagnosed and reversed from, and a clock deleting it would remove the answer " +
      'to "what did that import do" exactly when somebody finally asks. It is safe to retain ' +
      "for the reason its sibling TransferRowError is not — it holds a model name, a record id " +
      "and an action, with no line of anybody's uploaded file in it.",
  ),
  AutomationProvider: retained(
    "one external model vendor's configuration (M45 T45.2a). Instance configuration, like a " +
      "shipping carrier or a payment method — a clock must never delete the arrangement an " +
      "instance is running on.",
  ),
  Attachment: retained(
    "which asset plays which role for which record (M36 T36.2a). It is part of the record's " +
      "content, not a trace of it — a clock that deleted these would empty galleries nobody " +
      "asked to empty.",
  ),
  // Retained rather than purgeable, and the reason is the one D45.4 turns on:
  // with no spend ceiling, the ledger IS the answer to "what did we spend and
  // why". A clock deleting last quarter's rows would make a bill unexplainable
  // exactly when somebody asks — which is the failure the precedent's AI module
  // has by construction, having no cost field at all.
  ModelUsage: retained(
    "what the instance spent with an external model vendor, and on whose behalf (M45 T45.2a). " +
      "With no hard ceiling in the design (D45.4), this ledger is the whole account of the spend.",
  ),
  AuditLog: retained(
    "the instance's record of who did what. Its whole value is that nobody can edit it and nothing " +
      "removes it — an audit trail with a purge job is an audit trail an attacker can wait out.",
  ),
  ChangeField: retained("the values of one change — see `ChangeRecord`."),
  ChangeRecord: retained(
    "the field-level record of what changed and who changed it (M37 T37.1a). It is the largest " +
      "table in the system and it is still retained, which is the constraint the index strategy " +
      "is designed under: the cheap fix — deleting history to keep the table small — would delete " +
      "the evidence the table exists to hold.",
  ),
  FieldSet: retained(),
  Country: retained("reference data."),
  Division: retained(
    "reference geography (M54 T54.2 AC 9). A clock deleting a place would break every address, " +
      "shipping zone and coupon rule pointing at it — and places do not expire: a city that " +
      "existed last year still exists. Curation is an operator action through the admin panel, " +
      "never an age.",
  ),
  DivisionPackInstall: retained(
    "which division packs this instance installed, at which version, and how the last job went: " +
      "the row an upgrade compares with the image, and the record of who asked. It goes when the " +
      "pack is uninstalled, never by age.",
  ),
  // The kernel's since M76 T76.2, with the reasons commerce gave them.
  Currency: retained("reference data."),
  ExchangeRate: retained(
    "a rate is dated on purpose: an order priced last March has to be explainable with the rate " +
      "that applied then, not with today's.",
  ),
  DashboardWidget: retained(),
  DataExportRequest: retained(
    "the record that a person exercised their right of access. What expires is the FILE — the sweep " +
      "deletes the stored object and marks the row — because the row is the evidence that the " +
      "request was answered, and that is the thing a regulator asks for.",
  ),
  FeatureFlag: retained(),
  ReferenceDataLedger: retained(
    "what the reference-data sync last wrote (M71 T71.2). Purging an entry turns a row an operator " +
      "deleted into one the next upgrade recreates, and an edited default into one it overwrites.",
  ),
  RecipeApplication: retained(
    "which recipes the instance has (M71 T71.8). Purging one lets a recipe that requires it be " +
      "applied as if it were missing, and hides the application from the refusal to remove it.",
  ),
  RecipeRecord: retained(
    "the provenance removing a recipe reads (M71 T71.8). Purged, the rows it wrote become rows " +
      "nobody can take back, which is Magento's sample data.",
  ),
  InstanceUpgrade: retained(
    "the instance's upgrade history (M74 T74.8), a row per upgrade. Its newest release row is the " +
      "installed version preflight judges the next upgrade from (D-005 §7): purged, an instance " +
      "forgets which release it runs.",
  ),
  InstalledScheduler: retained(
    "what the worker installed (M74 T74.8, #1283). Purged, a scheduler no module declares any " +
      "more is one nothing knows to remove.",
  ),
  DomainEventOutbox: purgeable(
    "a domain event already handed to its handlers (M76 T76.3). The row exists so the event " +
      "commits with its data; once its deliveries are enqueued it is only a short trail for " +
      "'was this event emitted'. The window is measured from `dispatched_at`, so a row still " +
      "waiting for the dispatcher has no date to be older than and is never purged.",
    { by: "age", days: 14, floorDays: 1 },
  ),
  InstanceBootstrap: retained(
    "the one row that says the instance is installed (M71 T71.6). Purging it makes the next " +
      "bootstrap run again on a live instance, and the next sync forget the inputs it was given.",
  ),
  ExternalIdentity: retained(
    "a live link between an account and a person's id in another system (M81 T81.11), kept " +
      "while the account lives. Nothing unlinks by itself: `lastSeenAt` is what an operator reads.",
  ),
  GoogleIdentity: retained(
    "the copy of a live Google link that the release before M81 T81.22 reads. It goes with the " +
      "link (an unlink, an erasure), and the table goes by a contract migration, never on a clock.",
  ),
  Label: retained("an operator's vocabulary. It goes when somebody deletes it, never on a clock."),
  LabelAssignment: retained("goes with its label."),
  LabelOperator: retained(
    "a grant. It goes when the label goes or the account goes, never on a clock — a right that " +
      "expired quietly would be a person losing access with nothing to point at.",
  ),
  Membership: retained(),
  MessageOverride: retained(
    "an operator's replacement for one catalogue message (#20 D14): configuration, kept while " +
      "the instance lives. A revert deletes the row; the history keeps what it said.",
  ),
  Broadcast: retained(
    "what an operator decided to send, to which audience and as which class (M81 T81.17). It " +
      "is the record an operator answers 'did we announce this, and how' from, there is one row " +
      "per decision, and it does not accumulate with the sending: the rows that do are its " +
      "deliveries, which age out under their own rule and take the counts with them.",
  ),
  NotificationChannel: retained(),
  NotificationChannelPattern: retained(),
  NotificationEvent: retained(),
  NotificationEventChannel: retained(),
  NotificationPreference: retained(
    "a person's standing instruction about what reaches them. It is not an event log and does not " +
      "accumulate: there is at most one row per person per group per channel kind, so the table " +
      "grows with the ACCOUNTS rather than with the sending. Purging it by age would silently " +
      "restore a default somebody deliberately changed, which is the worst possible failure for " +
      "this table — the person is not told, and the symptom is mail they asked to stop.",
  ),
  NotificationTemplate: retained(),
  OnboardingProgress: retained(
    "one person's own state, not an event log. There is at most one row per account per step, so " +
      "the table grows with the ACCOUNTS rather than with time. Purging it by age would show a " +
      "long-standing customer their first-run tour again — the failure being silent and mildly " +
      "insulting rather than dangerous, which is exactly the kind that survives review. The rows " +
      'go when the account does, by `erase: "delete"`.',
  ),
  Organization: retained(),
  OrganizationKeyClaim: retained(
    "the whole point of the row is that the key is never reusable (#971). Purging a claim would " +
      "release the key back into the pool, which is the defect — a client still sending it would " +
      "land in whatever tenant took it next. A row whose organisation is gone keeps its place " +
      "precisely because there is nobody left to speak for it.",
  ),
  OrganizationInvitation: retained(
    "an invitation past its date grants nothing, but the record that it was sent, to whom and by " +
      "whom is how an unexpected membership is explained afterwards.",
  ),
  PersonIntroduction: retained(
    "one row per account an organisation's operator made (#222), and what lets them see the person " +
      "they entered. It goes with the account or the organisation; a clock would hide a customer.",
  ),
  OrganizationSetting: retained(),
  Department: retained(
    "an organisation's configuration (#181): kept until an operator deletes it, which is refused " +
      "while anything still refers to it. A deactivated one is kept so what was routed to it " +
      "still names it.",
  ),
  DepartmentMember: retained(
    "who is on a team (#181), kept while they are: removing the person from the team or from " +
      "the organisation removes the row, and so does erasing them.",
  ),
  StorefrontKey: retained(
    "a revoked key is kept so it is refused as an unknown one is and never re-issued, and so " +
      "the list explains which storefronts an organisation has had (#1106). The row is a label " +
      "and a random key; it holds nothing that ages.",
  ),
  ServiceClient: retained(
    "an instance's configuration (M81 T81.13): which outside services may call, and with what. " +
      "It is kept until an operator disables it, and a disabled one is kept so the audit " +
      "entries that name it still name something.",
  ),
  ServiceClientKey: retained(
    "credential material and its record (M81 T81.13): a revoked or expired key is kept so its " +
      "prefix is refused as an unknown one is and is never issued again, and so the list says " +
      "which keys a client has had. It holds a prefix and a hash; nothing in it ages.",
  ),
  WebhookSubscription: retained(
    "an instance's configuration (#1246): which outside systems are told of which events. It is " +
      "kept until an operator deletes it; a subscription the system switched off is kept so " +
      "the operator sees why, and can switch it on again.",
  ),
  WebhookDelivery: purgeable(
    "the log of what was sent to a subscription and what it answered (#1246). It is how an " +
      "operator finds out why a receiver missed an event, and re-sends it; past a month the " +
      "receiver has long since been fixed or forgotten, and the payload is in the receiver's " +
      "own records or nowhere it is wanted. The floor outlasts the three days a delivery is " +
      "retried for.",
    { by: "age", days: 30, floorDays: 4 },
  ),
  ProfileFieldDefinition: retained(),
  RecoveryCode: retained(
    "live credential material, not a log. It goes when the account regenerates its codes or is " +
      "erased — never because a date passed, which would silently lock somebody out of their own " +
      "recovery path.",
  ),
  Remark: retained(
    "the back office's record of how a record was handled. It is also personal data about the " +
      "customer it names (D37.2), which makes a clock deleting it the wrong instrument: an " +
      "erasure request reaches it, a timer does not.",
  ),
  Role: retained(),
  RoleAssignment: retained(
    "who may do what. The grant path is the attack surface; its rows are evidence.",
  ),
  RoleCapability: retained("what a role may do."),
  UserRelation: retained(
    "somebody's own list (M44 T44.3a). A clock deleting a bookmark would be the software " +
      "forgetting something the person deliberately kept.",
  ),
  SavedView: retained(
    "a saved query somebody deliberately kept — `UserRelation`'s reasoning. It goes with its " +
      "owner only when it is PRIVATE (#689): a ROLE or ALL view is not one person's, survives " +
      "their deletion with a NULL owner, and is the instance's from then on.",
  ),
  ExportColumnPreset: retained(
    "an operator's own column set (M57 T57.7). A clock deleting it would be the software " +
      "forgetting a preference somebody deliberately kept — `UserRelation`'s reasoning, and " +
      "`SavedView` sits beside it for the same one. It goes when its owner does, by cascade — " +
      "which is right HERE and was not right for `SavedView`, whose scope enum says a shared " +
      "view is not one person's (#689). A column preset has no such scope: it is always its " +
      "owner's.",
  ),
  ExportDestination: retained(
    "where a scheduled export delivers (M57 T57.10) — instance configuration, and a clock " +
      "deleting it would silently stop every schedule pointed at it.",
  ),
  ExportSchedule: retained(
    "a standing instruction (M57 T57.10). `ReportSchedule`'s answer for the same reason: it " +
      "stops when an operator stops it or when its creator's authority lapses, never when a " +
      "sweep decides it is old.",
  ),
  ExportScheduleRun: retained(
    "the record that a file left the building (M57 T57.10). It outlives the file deliberately " +
      "— the export itself is purged on its own seven-day clock (D42.3), and what remains is " +
      "the evidence that a disclosure happened, which is what Art. 30 asks about. It holds a " +
      "due time, a status, a byte count and an object key; no name and no address.",
  ),
  Setting: retained(),
  StorageConfig: retained(
    "the instance's storage state: one row, and deleting it would send new objects back to " +
      "wherever the environment pointed at first boot",
  ),
  StorageMigration: retained(
    "where the instance's files were moved, when and by whom (#158 C): the record that says which " +
      "location held an object before, and the only way to remove the source's copies afterwards",
  ),
  StorageMigrationItem: retained(
    "the manifest of one migration: the keys each row had at the source, which nothing else " +
      "remembers once the row has moved; removed with its migration",
  ),
  StorageWrite: retained(
    "the write journal (#178): an entry lives until the hourly reconciliation settles it, an " +
      "hour after its write, or the source clearing takes its copy; a clock that deleted one " +
      "earlier would let a deleter take an object a writer is about to name",
  ),
  StorageLocation: retained(
    "a configured storage location: rows of stored objects name it, and deleting it would " +
      "strand every object that lives there; removal is an operator's, refused while it holds any",
  ),
  TimelineNode: retained(
    "what happened to a record, and who attested to it (M37 T37.2). A confirmation is a claim of " +
      "responsibility; a timeline a clock could delete would lose the evidence of who made it.",
  ),
  // M40 T40.2a — the reason this file's vocabulary has no "delete after N days"
  // answer for a fiscal document. The retention obligation is ten years from the
  // end of the year of issue (commerce-decisions.md 12.4), and `retained` states
  // the stronger thing the design actually holds: no scheduled job may delete
  // one AT ALL. The ten years is the floor a future disposal process would have
  // to clear, not a window anything acts on today.
  // M40 — the postponed erasure request. Retained until DISCHARGED, which is an
  // obligation being met rather than a clock running out: a scheduled delete by
  // age would throw away requests that had not yet come due.
  PendingErasure: retained(),
  Translation: retained(),
  UploadPolicy: retained(
    "the rule an upload was accepted under (M36 T36.1a). Configuration, and the address every " +
      "field configuration points at.",
  ),
  User: retained(
    "the account. Erasure scrubs it to a tombstone (`personal-data.ts`); nothing deletes it on a " +
      "clock, because every retained record that names a person needs something to point at.",
  ),
  NotificationChannelHealth: retained(
    "a channel's current state — its breaker, its last failure, its running tally. One row per channel, cleaned up when the channel goes, and nothing about it grows with time.",
  ),
  AutomationProviderHealth: retained(
    "a provider's current breaker state (M61 T61.3) — one row per provider, cascade-deleted with " +
      "its configuration, and nothing about it grows with time.",
  ),
  NotificationReminder: retained(
    "which lifecycle reminders exist and when they fire. Configuration, seeded from code and tuned by an operator — a clock deleting it would delete a setting.",
  ),
  NotificationReminderOccurrence: retained(
    "the record that one reminder was claimed for one subject, and what became of it — sent, cancelled, or skipped, with the reason. It is what answers 'why did this customer not get the reminder' a week later, and it is what stops a re-scan sending it twice. A window here would make the idempotency guarantee expire.",
  ),
  PushSubscription: retained(
    "a live capability to reach somebody's browser. It goes when the push service says the subscription is gone, or when the account does — a clock is the wrong thing to end it, because a browser that has not been pushed to in a year is still a browser somebody uses.",
  ),
  WebAuthnCredential: retained("live credential material."),
};

/** Every model's retention: the kernel's and those `owned` declare; refuses one classified twice. */
export function buildRetentionPolicy(
  owned: readonly OwnedModel[],
): Readonly<Record<string, RetentionEntry>> {
  return governed(
    "retention",
    KERNEL_RETENTION_POLICY,
    owned,
    (declaration) => declaration.retention,
  );
}

/**
 * Every model in `schema.prisma`, exactly once: the kernel's, and each
 * module's the composition knows, enabled or not (M72 T72.7, M76 D76.4). The
 * sweep deletes a disabled module's expired rows as it always did.
 */
export const retentionPolicy = fromKnownModels(buildRetentionPolicy);

type Policy = Readonly<Record<string, RetentionEntry>>;

/** The models a scheduled job may delete rows from, by age. */
export function purgeableByAge(policy: Policy = retentionPolicy()): string[] {
  return Object.entries(policy)
    .filter(([, entry]) => entry.class === "purgeable" && entry.window.by === "age")
    .map(([model]) => model)
    .sort();
}

/** Every purgeable model, whichever way it is bounded. */
export function purgeableModels(policy: Policy = retentionPolicy()): string[] {
  return Object.entries(policy)
    .filter(([, entry]) => entry.class === "purgeable")
    .map(([model]) => model)
    .sort();
}

/** The models no scheduled job may ever touch. */
export function retainedModels(policy: Policy = retentionPolicy()): string[] {
  return Object.entries(policy)
    .filter(([, entry]) => entry.class === "retained")
    .map(([model]) => model)
    .sort();
}

/** The policy entry for a model, or undefined when it is not classified. */
export function retentionOf(model: string): RetentionEntry | undefined {
  return retentionPolicy()[model];
}

/**
 * Clamp a configured window to the model's floor.
 *
 * The floor is the whole reason a window is configurable at all: an operator
 * who may tune a retention window may also tune it to a value that breaks
 * something, and refusing that has to happen where the number is read rather
 * than in each of the places that reads it.
 */
export function clampWindowDays(model: string, configuredDays: number): number {
  const entry = retentionPolicy()[model];
  if (!entry || entry.class !== "purgeable" || entry.window.by !== "age") {
    throw new Error(`${model} has no age-based retention window; it cannot be configured.`);
  }
  const floor = entry.window.floorDays ?? 1;
  return Math.max(Math.floor(configuredDays), floor);
}
