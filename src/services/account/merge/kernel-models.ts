import type { ModelMerge } from "./define.js";

/**
 * What a merge of two accounts does to each of the kernel's own models that
 * names a user (M81 T81.12, D81.10). A module's are in its declarations
 * (`merge` on `defineModel`); both are read by `plan.ts`, and a model that
 * points at a user and is in neither stops the boot.
 *
 * Three rules decide almost every entry, and each entry says which:
 *
 * 1. **What is the person's moves, or is handled by a step where it can clash
 *    with what the survivor already has.** Where the two clash the survivor's
 *    row wins, and the absorbed account's stays with it.
 * 2. **What records an act stays.** A login attempt, an audit entry, a change
 *    somebody made: the history of what that account did is not rewritten to
 *    say another account did it.
 * 3. 🔒 **What gives power stays, or is destroyed.** A role, a membership of an
 *    organisation, a second factor, a session, a password: the surviving
 *    account keeps exactly what was proved to IT. An account that could be
 *    given another's credentials by a merge is an account that can be taken
 *    over by one.
 *
 * An administrator's account is never merged (`absorb.ts` refuses it on either
 * side), so the rows of the back office below exist only for an account that
 * once was staff. They stay for rule 3, not because they cannot occur.
 */
const HISTORY =
  "a record of what that account did, or of what was done to it: it stays the history of the absorbed account and is not rewritten to name another.";
const DESK =
  "an operator's own desk and what they set up in the back office: an administrator's account is never merged, and the surviving account is given no part of another's back office.";
const ACTED =
  "names the operator who acted, not whose the row is: who did a thing does not change when their account is absorbed.";

const UPLOADED =
  "names who uploaded a file or asked for the slot to, not whose the file is: a file is found by what it is attached to, and that row has its own decision.";

const moves: ModelMerge = Object.freeze({ merge: "moves" });
const stays = (because: string): ModelMerge => Object.freeze({ merge: "stays", because });
const step = (key: string, because: string): ModelMerge =>
  Object.freeze({ merge: Object.freeze({ step: key }), because });

export const KERNEL_MERGE: Readonly<Record<string, ModelMerge>> = Object.freeze({
  // --- the account, and what it is reached by -------------------------------

  User: step(
    "kernel.identifiers",
    "the absorbed account becomes a tombstone; the survivor gains a verified email or phone it lacks, and nothing it has is replaced.",
  ),
  ExternalIdentity: step(
    "kernel.identities",
    "an identity moves so that signing in through it reaches the survivor; where both have one of a provider the survivor keeps its own and the other is dropped.",
  ),
  GoogleIdentity: step(
    "kernel.identities",
    "the copy of a Google link that the release before M81 T81.22 reads (the link itself is an `ExternalIdentity` now). One per account: it moves where the survivor has none and is dropped where it has, as the link does, so an instance rolled back signs the person in to the survivor.",
  ),
  UserPhone: step(
    "kernel.contact_details",
    "a contact number moves unless the survivor already lists the same number, and never becomes the survivor's primary where it has one.",
  ),
  Address: step(
    "kernel.contact_details",
    "addresses move with the numbers they ring; the survivor's default address stays the default.",
  ),

  // --- 🔒 what proves a person: never the survivor's, and not kept ----------

  RefreshToken: step(
    "kernel.credentials",
    "a session of the absorbed account is ended, not handed to the survivor: nobody signed in to the surviving account with it.",
  ),
  SessionHandoff: step(
    "kernel.credentials",
    "an unspent hand-off code of the absorbed account is destroyed: it would open a session nobody may have.",
  ),
  RecoveryCode: step(
    "kernel.credentials",
    "second-factor recovery codes of the absorbed account are destroyed; the survivor's second factor is its own, unchanged.",
  ),
  WebAuthnCredential: step(
    "kernel.credentials",
    "a passkey registered to the absorbed account is destroyed, never moved: it was not registered to the surviving account by its holder.",
  ),
  TrustedDevice: step(
    "kernel.credentials",
    "a device trusted to skip the absorbed account's second factor is forgotten: trust in a device is not transferable to another account.",
  ),
  PasswordHistory: step(
    "kernel.credentials",
    "the absorbed account's password and the hashes of its earlier ones are destroyed with it.",
  ),
  OtpToken: stays(
    "a sign-in code is found by the address it was sent to, never by this column; a pending one for the absorbed account dies with its expiry.",
  ),
  LoginAttempt: stays(HISTORY),
  IdempotencyRecord: stays(
    "a replayed request is recognised by the account that sent it and its key; it is purged on a clock and means nothing to another account.",
  ),

  // --- 🔒 what gives power -----------------------------------------------------

  RoleAssignment: stays(
    "a role is granted to an account by somebody entitled to: the survivor gains no capability by absorbing another, and an account holding one is refused.",
  ),
  LabelOperator: stays(
    "which labels an operator may use is a grant to that operator's account, and travels with no merge.",
  ),
  Membership: stays(
    "membership of an organisation is given by that organisation; a merge of accounts of different organisations is refused, so nothing is lost by its staying.",
  ),
  DepartmentMember: stays(
    "a place on an organisation's team is given by that organisation, as its membership is, and travels with no merge (#181).",
  ),
  OrganizationInvitation: stays(
    "who sent an invitation and who redeemed it are acts of those accounts; the membership it produced is decided under `Membership`.",
  ),
  PersonIntroduction: stays(
    "says who made the absorbed account (#222). The survivor may be somebody that organisation has never dealt with; what the person did there moves with their orders and messages, and those show them.",
  ),
  InstanceBootstrap: stays(
    "names the instance's first administrator, whose account is never merged.",
  ),

  // --- the person's own choices and records ---------------------------------

  NotificationPreference: step(
    "kernel.preferences",
    "one answer per group and channel: the survivor's answer wins, and the absorbed account's fills only what the survivor never decided.",
  ),
  OnboardingProgress: step(
    "kernel.preferences",
    "one row per tour step: a step either account finished is finished for the survivor.",
  ),
  UserRelation: step(
    "kernel.preferences",
    "a favourite or a follow moves unless the survivor already has the same one.",
  ),
  TermsAcceptance: step(
    "kernel.document_acceptances",
    "the later acceptance of each document version is kept on the survivor, so consent is never dated earlier or later than it was given.",
  ),
  PushSubscription: moves,
  UserNotification: moves,
  NotificationDigestWindow: stays(
    "one open window per group and channel in the database: a digest being collected for the absorbed account is its own and closes with it.",
  ),
  NotificationDelivery: stays(
    "what was sent to the absorbed account, and where: a delivery record is history, and its address was that account's.",
  ),
  DataExportRequest: stays(
    "a copy of the absorbed account's data as it was asked for; the survivor asks for its own, which then holds what moved.",
  ),
  PendingErasure: stays(
    "an erasure the absorbed account asked for and a retention obligation postponed: it is discharged for that account's documents.",
  ),

  // --- history ----------------------------------------------------------------

  AuditLog: stays(HISTORY),
  ChangeRecord: stays(HISTORY),
  TimelineNode: stays(HISTORY),
  ModelUsage: stays(HISTORY),
  SupportVisitRead: stays(
    "what a support visit to the absorbed account read: the visit was to that account and its record says so.",
  ),
  Remark: step(
    "kernel.operator_records",
    "who wrote a remark is unchanged; a remark ABOUT the absorbed account follows the person, so what the desk knows of them is not lost.",
  ),
  LabelAssignment: step(
    "kernel.operator_records",
    "who assigned a label is unchanged; a label ON the absorbed account follows the person, so a merge cannot shed a label somebody put on them.",
  ),

  // --- the back office ----------------------------------------------------------

  DashboardWidget: stays(DESK),
  StorageMigration: stays(
    "who started a migration between storage locations, and who asked for its source to be cleared: an operator's act on the instance's files, recorded as it happened.",
  ),
  DivisionPackInstall: stays(
    "who asked for a division pack's last install or uninstall: an operator's act on the instance's place tree, recorded as it happened.",
  ),
  AdminNavPref: stays(DESK),
  SavedView: stays(DESK),
  ExportColumnPreset: stays(DESK),
  ExportDestination: stays(DESK),
  ExportSchedule: stays(DESK),
  ReportSchedule: stays(DESK),
  ReportScheduleRecipient: stays(DESK),
  TransferJob: stays(DESK),
  Asset: stays(UPLOADED),
  UploadGrant: stays(UPLOADED),
  IpBlock: stays(ACTED),
  ServiceClient: stays(ACTED),
  WebhookSubscription: stays(ACTED),
  Broadcast: stays(ACTED),
  FeatureFlag: stays(ACTED),
  MessageOverride: stays(ACTED),

  // --- linked to a person by something that is not an account ---------------

  AbuseCounter: Object.freeze({
    merge: "not_personal",
    because:
      "its link to a person is the hash of a network address and never an account: no row of it names either account of a merge.",
  }),
});
