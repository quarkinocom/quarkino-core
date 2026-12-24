import { governed } from "../../data/models/govern.js";
import type { OwnedModel } from "../../data/models/define.js";
import { fromKnownModels } from "../../data/models/known.js";

/**
 * Which model each section of the export answers for (#547, T547.2a).
 *
 * The bundle is hand-written — every field is picked deliberately, because a
 * spread of a Prisma row is how a password hash reaches a download. But
 * hand-written is also how a model gets forgotten, so the map decides WHAT must
 * appear and this decides WHERE it appears. A model classified `export: "full"`
 * or `"summary"` and named in neither table below fails
 * `test/integration/export-bundle.test.ts`.
 */

/** The kernel's models → the bundle section that renders each. */
export const KERNEL_SECTION_OF: Readonly<Record<string, string>> = {
  User: "profile",
  Address: "addresses",
  // M54 T54.1 — beside the addresses rather than folded into `profile`, because
  // it is a LIST the person built and `profile` is the single row about them.
  // Filing it in `profile` would render one number and lose the rest, which is
  // the exact thing this model exists to stop.
  UserPhone: "contactNumbers",
  // M81 T81.11 — who they are to another system. A section of its own and not
  // a line of `signIn`: an identity is not a way in by itself (a module that
  // verified the other system's word is), and it carries that system's id for
  // the person, which `signIn` never does for any method.
  //
  // M81 T81.22 — a Google link is one of these rows. It is ALSO the `google`
  // line of `signIn`, which `export-bundle.ts` composes from the same row, as
  // it did from `GoogleIdentity` (now a copy the map withholds).
  ExternalIdentity: "identities",
  WebAuthnCredential: "signIn",
  TrustedDevice: "signIn",
  RefreshToken: "signIn",
  LoginAttempt: "securityActivity",
  AuditLog: "securityActivity",
  // M64 T64.3 — that a support operator viewed this person's data. Its own
  // section rather than folded into `securityActivity`, which is the allow-listed
  // T34.3a feed and deliberately narrow: adding a second, differently-shaped
  // record to it would mean the feed no longer has one definition. And it is a
  // thing the person is plainly entitled to know — "somebody looked at my
  // account and here is what they opened" is the whole reason the record exists.
  SupportVisitRead: "supportVisitReads",
  // M80 T80.15 — what they agreed to. A section of its own: it is neither how
  // they sign in nor something that happened TO the account, and it is the
  // first thing a person asks an operator to show them in a dispute.
  TermsAcceptance: "documentAcceptances",
  ChangeRecord: "changeHistory",
  ChangeField: "changeHistory",
  TimelineNode: "timeline",
  Remark: "remarksAboutYou",
  Membership: "organizations",
  RoleAssignment: "organizations",
  // M56 T56.7 — beside the roles, because it is the same kind of fact: what
  // this person was permitted to do in the back office.
  LabelOperator: "organizations",
  OrganizationInvitation: "organizations",
  PersonIntroduction: "organizations",
  // #181 — the teams of an organisation they were put on, beside the
  // membership those places stand on.
  DepartmentMember: "organizations",
  UserNotification: "notifications",
  // M41: what was SENT to them, and which of their browsers may be pushed to.
  // Both belong beside the inbox rather than in `signIn`, because the question
  // they answer is "what did you send me and how", not "how do I get in".
  NotificationDelivery: "notifications",
  PushSubscription: "notifications",
  // M51 T51.2a — the standing instructions they gave us about what to send.
  // Beside the messages rather than in a section of its own, because the
  // question a reader is asking is "what did you send me, and what did I tell
  // you to send" — and an answer that separates the two makes them compare
  // sections to learn whether a message they did not want was one they had
  // already switched off.
  NotificationDigestItem: "notifications",
  NotificationDigestWindow: "notifications",
  NotificationPreference: "notifications",
  // M51 T51.4c — what the tracking recorded about them. Beside the messages it
  // was collected from, because a person asking "what do you know about how I
  // read your email" is asking about the email.
  NotificationTrackingEvent: "notifications",
  // M60 T60.2 — every direct upload this person asked permission for. Its own
  // section rather than folded into `adminWorkspace` or `dataExports`: a grant
  // is neither a preference nor a request for a copy of one's data, and the
  // question it answers — "what did you try to upload in my name, and what
  // became of it" — is one a person asks when they suspect an attempt that was
  // not theirs.
  UploadGrant: "uploads",
  DataExportRequest: "dataExports",
  // M40 — a person who asked to be forgotten and was partly refused is entitled
  // to see the refusal, what it covers, and when it lapses. Its own section
  // rather than folded into `dataExports`: asking for a copy and asking to be
  // removed are different requests, and a reader should not have to tell them
  // apart by which fields are populated.
  PendingErasure: "erasureRequests",
  SavedView: "adminWorkspace",
  ExportColumnPreset: "adminWorkspace",
  AdminNavPref: "adminWorkspace",
  DashboardWidget: "adminWorkspace",
  // M44 T44.3b — the section keeps its name because an export a person already
  // downloaded and one they download tomorrow should describe the same thing
  // the same way, whatever the storage did in between.
  UserRelation: "savedArticles",
  // M62b T62.7 — how far this person got through the first-run tour. Its own
  // section rather than folded into `securityActivity` or `contentRead`: it is
  // neither how they signed in nor what they read, it is what the product
  // showed them and what they dismissed, and a person asking what is held about
  // them is entitled to see that somebody recorded it.
  OnboardingProgress: "onboarding",
};

/** Model → section, the kernel's and those `owned` declare; refuses a model classified twice. */
export function buildSectionOf(owned: readonly OwnedModel[]): Readonly<Record<string, string>> {
  return governed(
    "export-sections",
    KERNEL_SECTION_OF,
    owned,
    (declaration) => declaration.exportSection,
  );
}

/**
 * Model → the bundle section that renders it: the kernel's, and the
 * `exportSection` of each module the composition knows, enabled or not (M72
 * T72.7, M76 D76.4).
 */
export const sectionOf = fromKnownModels(buildSectionOf);

/**
 * Models whose section is not written yet, with the task that writes it.
 *
 * An explicit deferral rather than an omission: the test lists these, so the
 * second half of the bundle cannot be quietly dropped. Emptying this table is
 * how T547.2b finishes.
 */
export const DEFERRED_SECTIONS: Readonly<Record<string, string>> = {
  // Empty, and that is what T547.2b finishing looks like. The table stays so
  // the next model that cannot be rendered yet has somewhere honest to go: an
  // entry here is a deferral on the record, and an absence is a model nobody
  // decided about.
};
