import { NO, global_, purgeable, retained, scoped } from "../../data/models/classify.js";
import { defineModel, type ModelDeclaration } from "../../data/models/define.js";

/**
 * Why a column does not move when two accounts are merged (M81 T81.12), where
 * the reason is the same for many models.
 */
const MERGE_ACTED =
  "names the operator who acted, not whose the row is: who did a thing does not change when their account is absorbed.";
const MERGE_HIST =
  "a record of what that account did: it stays the history of the absorbed account and is not rewritten to name another.";

/**
 * The tables the engagement module owns, each classified in every registry that
 * governs data (M72 T72.7): who owns a row, whether it is about a person, when
 * it may be deleted, and, where those decide so, its export section, its purge
 * job and its change history. `defineModel` refuses a declaration whose parts
 * disagree.
 *
 * The registries read these whether or not the module is enabled: its tables
 * exist either way, and hold what they hold. The comments are each registry's
 * reasoning, moved here with the decision it explains.
 */
export const ENGAGEMENT_MODELS: readonly ModelDeclaration[] = Object.freeze([
  defineModel({
    model: "Case",
    merge: "moves",
    scope: scoped(),
    personalData: {
      holds: "personal",
      link: { by: "column", via: "userId" },
      export: "full",
      erase: "retain",
      reason:
        "an immigration case is a service record with a statutory retention behind it, and deleting one is not reversible — a later dispute would have no record of what was filed on whose behalf. Owner-confirmed 2026-08-26. It survives without naming anybody: the account it belonged to is scrubbed to a tombstone.",
    },
    retention: retained(
      "a service record with a statutory retention behind it (see `privacy.md`).",
    ),
    exportSection: "cases",
  }),
  defineModel({
    model: "CaseDocument",
    merge: "moves",
    mergeColumns: ["userId"],
    scope: scoped("Case"),
    personalData: {
      holds: "personal",
      link: { by: "parent", via: "Case", through: "case" },
      export: "full",
      erase: "retain",
      reason:
        "the documents ARE the case — a filing without them is a record of nothing. Follows `Case`, owner-confirmed 2026-08-26.",
      note: "exported by signed reference, never as embedded bytes.",
    },
    retention: retained(),
    exportSection: "cases",
  }),
  defineModel({
    model: "CaseDownloadToken",
    merge: "stays",
    mergeBecause: MERGE_ACTED,
    scope: scoped("CaseDocument"),
    personalData: {
      holds: "personal",
      link: { by: "parent", via: "CaseDocument", through: "document" },
      export: "none",
      reason: "a single-use credential for fetching a document, minutes long.",
      erase: "delete",
    },
    retention: purgeable(
      "a single-use link to one case document. Spent or expired it opens nothing; the document and " +
        "the case event that produced it are both retained.",
      { by: "age", days: 30, floorDays: 1 },
    ),
    purge: {
      key: "case_download_tokens",
      model: "CaseDownloadToken",
      column: "createdAt",
      description:
        "Single-use links to one case document. Spent or expired it opens nothing; the document " +
        "and the case event that produced it are both retained.",
    },
  }),
  defineModel({
    model: "CaseEvent",
    merge: "stays",
    mergeBecause: MERGE_HIST,
    scope: scoped("Case"),
    personalData: {
      holds: "personal",
      link: { by: "column", via: "actorId" },
      export: "full",
      erase: "detach",
      note: "the case history survives with the actor unlinked, as the audit log does.",
    },
    retention: retained("the case's timeline — the record of what was done on somebody's behalf."),
    exportSection: "cases",
  }),
  defineModel({
    model: "Form",
    scope: scoped(),
    personalData: NO,
    retention: retained(),
  }),
  defineModel({
    model: "FormField",
    scope: scoped("Form"),
    personalData: NO,
    retention: retained(),
  }),
  defineModel({
    model: "FormSubmission",
    merge: "moves",
    scope: scoped(),
    personalData: {
      holds: "personal",
      // A guest's lead that gave only a phone is found through the account's
      // VERIFIED phone, never an unverified one.
      link: { by: "column", via: "userId", and: "contactEmail", verifiedPhone: "contactPhone" },
      export: "full",
      erase: "detach",
      // Owner-confirmed 2026-08-26: keep the enquiry, scrub what the person
      // typed. Detaching alone was not enough — the row carries their name,
      // address and phone in their own columns and their answers in
      // `valuesJson`, so an erasure that only nulled `userId` left all of it
      // sitting there. What survives is the SHAPE of the enquiry: which form,
      // when, and what became of it, so counts and reports stay meaningful.
      columns: ["contactName", "contactPhone", "ipAddress", "userAgent"],
      // Both NOT NULL, and both hold what the person typed.
      replace: { contactEmail: "@tombstone", valuesJson: "@empty-json" },
    },
    retention: retained("somebody's enquiry, and the reply thread hangs off it."),
    exportSection: "enquiries",
  }),
  defineModel({
    model: "FormSubmissionReply",
    merge: "stays",
    mergeBecause: MERGE_ACTED,
    scope: scoped("FormSubmission"),
    personalData: {
      holds: "personal",
      link: { by: "column", via: "adminUserId" },
      export: "full",
      erase: "detach",
      note: "the reply belongs to the enquiry; only the operator link is personal.",
    },
    retention: retained(),
    exportSection: "enquiries",
  }),
  defineModel({
    model: "NewsletterSubscriber",
    merge: { step: "engagement.profiles" },
    mergeBecause:
      "one subscription per account, found by its address: it follows the person where the survivor has none linked, and stays an address's subscription where it has.",
    scope: global_(
      "owner decision (2026-08-24): one list, sent by the operator rather than by each organisation. Note for a future marketplace: merging per-tenant lists later is a CONSENT problem, not a migration.",
    ),
    personalData: {
      holds: "personal",
      link: { by: "email", via: "email", and: "userId" },
      export: "full",
      erase: "delete",
      note: "reached by ADDRESS as well as by account — somebody may have subscribed before they ever registered.",
      // The erasure takes the whole row, so it enumerates nothing; the EXPORT
      // engine needs the per-column answer and this is it (M42 T42.3a AC3).
      //
      // What identifies a person here is the ADDRESS and the tokens that reach
      // it. `consent_status` and `source` do not: "somebody unsubscribed via the
      // footer" names nobody, and it is exactly the fact a marketing report is
      // built from. Without this list the fail-closed default would treat every
      // column as a person's, and an operator without the personal-data
      // capability would get an export with no consent column at all — which is
      // the marketing report the export exists for.
      personalColumns: ["email", "confirmationToken", "unsubscribeToken", "userId"],
    },
    retention: retained(
      "consent evidence — the record of an opt-in is what makes the sending lawful.",
    ),
    exportSection: "consents",
  }),
  defineModel({
    model: "UgcPost",
    merge: "moves",
    scope: scoped(),
    personalData: {
      holds: "personal",
      link: { by: "column", via: "userId" },
      export: "full",
      erase: "delete",
      note: "including the moderation outcome — a decision made about a person is data about them.",
    },
    retention: retained(),
    exportSection: "posts",
  }),
  defineModel({
    model: "UgcReaction",
    merge: { step: "engagement.reactions" },
    mergeBecause:
      "a person reacts to a post once: the absorbed account's reaction moves unless the survivor reacted to the same post, and then stays so no count changes.",
    // M44 T44.2a gave a reaction a SECOND possible parent: it points at a post or
    // at an entry, never both. `via` names one, and the one named is the post
    // because that is the older path and the one an operator recognises — but
    // both bottom out in the same organisation, since a post belongs to an entry
    // and an entry carries the column. There is no case where the two disagree,
    // which is why this stays one line rather than becoming a third scope kind.
    scope: scoped("UgcPost"),
    personalData: {
      holds: "personal",
      link: { by: "column", via: "userId" },
      export: "full",
      erase: "delete",
    },
    retention: retained(),
    exportSection: "reactions",
  }),
  defineModel({
    model: "UgcReport",
    merge: { step: "engagement.reactions" },
    mergeBecause:
      "a person reports a post once: the absorbed account's report moves unless the survivor reported the same post.",
    scope: scoped("UgcPost"),
    personalData: {
      holds: "personal",
      link: { by: "column", via: "reporterId" },
      export: "full",
      erase: "delete",
      note: "what a person reported is their own act; the post they reported is not theirs to remove.",
    },
    retention: retained("a moderation record — why something was taken down, and who said so."),
    exportSection: "reportsMade",
  }),
  defineModel({
    model: "FormFieldDefinition",
    scope: global_("the reusable field vocabulary."),
    personalData: NO,
    retention: retained(),
  }),
  defineModel({
    model: "PublicProfile",
    merge: { step: "engagement.profiles" },
    mergeBecause:
      "one public profile per account: it moves where the survivor has none, and where it has one the absorbed account's is removed, since a public page must not outlive its account.",
    scope: global_("one public identity per person, whichever organisation they posted under."),
    personalData: {
      holds: "personal",
      link: { by: "column", via: "userId" },
      export: "full",
      erase: "delete",
      note: "a handle, a bio and an avatar — PUBLISHED personal data. It survived erasure until #548.",
    },
    retention: retained(),
    exportSection: "publicProfile",
  }),
]);
