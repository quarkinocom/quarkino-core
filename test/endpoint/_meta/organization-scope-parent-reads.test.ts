import { describe, expect, it } from "vitest";
import { tableScope, scopingColumns } from "../../../src/services/authz/scoped-tables.js";
import { functionBlocks, type Fn } from "./function-blocks.js";
import {
  couldReadAModel,
  delegateOf,
  organizationAware,
  readSource,
  readsModel,
  sourceFiles,
  withoutComments,
} from "./org-scope-predicates.js";
import {
  ownColumnRelations,
  parentLink,
  parentScopeHelpers,
  schemaModels,
  whereRegions,
} from "./parent-scope-links.js";
import { composeFirstParty } from "../../helpers/composition.js";

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * A row that inherits its organisation through a parent is read through that
 * parent (#688).
 *
 * ## The hole this closes, and why it was invisible
 *
 * Two fail-closed guards protect organisation scoping — `organization-scope-
 * reads.test.ts` next door and `organization-leakage-matrix.test.ts` — and
 * **both build their corpus from `scopingColumns()`**, which yields only models
 * carrying their own `organization_id`. A model declared `scoped("<Parent>")`
 * has no such column, so it was in **neither** corpus: both guards passed green
 * having measured nothing about it.
 *
 * That is a fail-closed registry failing open in the way nothing catches. A
 * guard has two failure modes and only one is reachable by sabotage: it can
 * examine a thing and reach the wrong verdict, or it can **never examine the
 * thing at all** — and there is no verdict to be wrong, so the offender list is
 * empty either way and the green looks identical.
 *
 * It was not theoretical for a moment. M68 sabotaged `attemptOrgWhere` on its
 * own parent-scoped surface and produced a cross-organisation read AND a
 * cross-organisation money write; all three organisation guards — 3 files, 60
 * tests — stayed green. And every admin claim query — the queue, its total, the
 * read-one and the transition — carried no organisation clause at all (#692);
 * what stood in front of them was not a check but `claims.list` / `claims.process`,
 * a pair of permissions nothing can grant (#691). Two defects holding each
 * other shut is not a control, and the one that was about to be opened on
 * purpose was the gate.
 *
 * ## Worse than an uncovered surface
 *
 * The `do-milestone` brief told a reader the opposite, specifically enough to
 * stop them looking: *"a model scoped through a parent correctly has nothing to
 * prove there … What protects those is `organization-scope-reads.test.ts`"*. It
 * did not. **A missing guard is a gap; a guard a document says covers you is a
 * gap plus a reason not to check.** Both documents are corrected in the same
 * commit as this file.
 *
 * ## The rule
 *
 * A block that reads a parent-scoped model must narrow in one of three ways,
 * or be listed in {@link DELIBERATELY_UNNARROWED} with the reason it does not.
 *
 *   1. **it builds the organisation predicate itself** — `whereForOrg` /
 *      `sqlForOrg`, or an applied `scope.where`. The strongest form, and the
 *      same predicate the sibling rule uses; it is imported, never re-written.
 *   2. **it addresses the row through its declared parent** — the parent
 *      relation or its foreign key, as an object key, both derived from the
 *      Prisma schema.
 *   3. **it calls a parent-scope helper** — `{ <relation>: whereForOrg(…) }`,
 *      discovered by scanning rather than listed.
 *
 * ⚠️ **Form 2 is weaker than form 1 and this file does not pretend otherwise.**
 * Being addressed by a parent id is safe only if that id was itself resolved in
 * scope, and nothing in the type, the call or any test carries that provenance
 * — #688's own third note is about precisely this, and names two confirmed
 * instances of an id proved in scope at one site and re-read without the
 * predicate at another. Form 2 is accepted because the alternative is 131
 * exemptions that would each say "reached by a parent id", which is a list
 * nobody would re-read. The MR's audit table records which form every model
 * rests on, so a later lane can strengthen the form-2 rows without re-deriving
 * the corpus.
 */

const SCHEMA = schemaModels();

/** Every model whose rows belong to an organisation — BOTH kinds. */
function organizationScoped(): { model: string; via: string | null }[] {
  return Object.entries(tableScope())
    .filter(([, scope]) => scope.scope === "organization")
    .map(([model, scope]) => ({ model, via: scope.scope === "organization" ? scope.via : null }))
    .sort((a, b) => a.model.localeCompare(b.model));
}

const PARENT_SCOPED = organizationScoped().filter((m) => m.via !== null) as {
  model: string;
  via: string;
}[];

/**
 * Models whose declared parent has no link in the schema.
 *
 * 🔴 **An entry here is a defect in `scoped-tables.ts`, not an exemption from
 * this rule**, and each one must name the issue that will resolve it. A
 * classification naming a parent the row cannot reach cannot be enforced by
 * anything — not by this guard, not by a reviewer, not by the reader who meets
 * the declaration and believes it.
 */
const UNDERIVABLE_PARENT_LINK: Record<string, string> = {
  // 🔴 EMPTY, and it held exactly one entry until #703 was answered.
  //
  // `PaymentTransaction: scoped("Order")` named a relation the schema does not
  // have. It is now `global_` with its reason written beside it, so there is no
  // parent to derive and nothing for this map to record. The assertion below
  // stays: an empty map is the state to be IN, not a reason to delete the
  // check — the next model declared through a parent it cannot reach lands
  // here, and the guard that found this one is what puts it there.
};

/**
 * Reads of a parent-scoped model that are deliberately not narrowed, with the
 * reason. Keyed `file.ts → fn`, so a rename re-opens the question.
 *
 * Keyed by **repo-relative path**, never by basename. There are 87 duplicate
 * basenames under `src/` and 83 pairs of them share a top-level function name —
 * `schedule.service.ts` alone shares six between `services/export` and
 * `services/reports`, and `ledger.ts` resolves three ways. A basename key is
 * unique by accident: the day two same-named files share a block name, one
 * exemption silences two reads and **nothing catches it**, because the
 * still-exists ratchet passes on either of them.
 *
 * That is this file's own rule turned on itself — name the thing that is
 * unique, rather than the thing that usually is.
 *
 * 🔒 **A decision, never an omission.** Everything here is a read that SHOULD
 * see more than one organisation, and says why. A read that merely has not been
 * fixed yet belongs in {@link KNOWN_UNNARROWED} instead, where it carries an
 * issue number and cannot be mistaken for a settled question. Collapsing the
 * two is how a defect acquires the appearance of a design.
 */
const DELIBERATELY_UNNARROWED: Record<string, string> = {
  "src/services/cart/reservation-admin.service.ts → pageOfHolds":
    "narrowed by its only caller, though the scan cannot see it: `listHoldsForAdmin` hands it the " +
    "`where` that ANDs `holdOrgWhere(scope)`, the same one its count runs with, and each of the " +
    "two parts it reads ANDs that `where` with one condition more (#358).",
  "src/repositories/helpdesk/lifecycle.repository.ts → detachRequesterFiles":
    "a person's erasure (#182 C12): the messages they wrote as a requester, in EVERY organisation, " +
    "because erasing a person is not one organisation's act; it runs inside the account's erasure " +
    "transaction, answers nobody, and only removes the files of those messages " +
    "(`helpdesk-lifecycle.test.ts`).",
  "src/repositories/helpdesk/lifecycle.repository.ts → detachFilesOfMessages":
    "the files of messages the caller already chose (#182 C12): a person's own requester messages " +
    "for their erasure, or the messages of a conversation being purged, read by its id; it " +
    "removes those files' attachment rows and answers their asset ids to the purge, nobody else.",
  "src/repositories/helpdesk/lifecycle.repository.ts → detachMessageFiles":
    "the files of one message a redaction has just taken the text of (D-011 §4.5): the message " +
    "was read by its id on a conversation the desk resolved through `writable`, in the " +
    "operator's reach, and an attachment is keyed by its message. It removes that message's " +
    "attachment rows and answers their count and asset ids to the redaction, nobody else " +
    "(`conversation-message-redact.test.ts`).",
  "src/repositories/helpdesk/attachment.repository.ts → findMessageAttachments":
    "the files of messages the caller has already read through their conversation (#182 C6): " +
    "the ids come from `listPublicMessages` on a conversation reached by the requester's own id " +
    "or their guest link, and an attachment is keyed by its message. Joining the asset's " +
    "organisation again would narrow nothing the message has not. The realtime publisher (#182 " +
    "C9) reads the files of the one public message it is about to say on its own conversation's " +
    "thread, found by `findPublicMessage` in that conversation. The desk reads the files of the " +
    "messages it has just read on a conversation reached through `findVisibleConversation` " +
    "(the thread, a write's answer, the desk's realtime event).",
  "src/repositories/helpdesk/attachment.repository.ts → findMessagesCarryingAsset":
    "the helpdesk's door to a private file (#182 C6): every message that carries one asset, " +
    "with its conversation's requester and organisation, so the door can compare them with the " +
    "reader it was asked about. It answers yes or no to the media layer, never a row to a " +
    "person, and `requester-attachments.test.ts` proves another requester's file is a 404. An " +
    "operator reader is answered by the conversation its link names, rebuilt through " +
    "`operatorScopeIn` and `findVisibleConversation`; `conversation-attachment-link.test.ts` " +
    "proves another conversation's and another organisation's file are 404s.",
  "src/repositories/helpdesk/message.repository.ts → findUnpublishedMessages":
    "the republish sweep (#182 C3), a worker job that acts for no organisation: it takes every " +
    "message whose realtime publish has not gone out, in every organisation, oldest first, and " +
    "republishes it to its own conversation's topics. A sweep narrowed to one organisation would " +
    "leave the rest unpublished; it returns rows only to the publisher, never to a person.",
  "src/repositories/commerce/customer-group.repository.ts → countPriceListPrices":
    "the count a price list's delete is refused with (F-150). A price list is the instance's, " +
    "and its delete cascades to its prices in EVERY organisation; a count narrowed to the acting " +
    "one would understate what the delete takes, which is the one thing the refusal is for.",
  "src/services/privacy/deferred-erasure.service.ts → heldBy":
    "the scheduled erasure asks which credit notes hold ONE document by their key, so it takes them " +
    "first. It acts for nobody's organisation: a postponed erasure is the instance's obligation to a " +
    "person, and a credit note it could not see would hold the document all the same.",
  // --- 0. M81 T81.12: a merge of two accounts acts on a PERSON's rows ---------
  "src/modules/commerce/account-merge.ts → memberships.run":
    "a merge step: it reads and re-points the memberships of the two accounts being merged, by " +
    "their user ids, in whichever organisation's plan each is. An account is the instance's, a " +
    "merge of accounts of different organisations is refused before any step runs, and a step " +
    "that moved only the acting organisation's memberships would leave the rest with a tombstone.",
  // --- 1. a person's OWN rows, on a surface with no acting organisation -----
  //
  // A customer is not a member of anything. What bounds these is the account
  // the request authenticated as, which is strictly TIGHTER than an
  // organisation filter — a person's own subscription is one row, not one
  // tenant's worth. Narrowing by an organisation as well would mean choosing
  // one for a caller who has none, and refusing to show somebody their own
  // membership.
  //
  // Note which of these fetch by id and OWNER in one query rather than fetching
  // by id and comparing afterwards: `readOwnSubscription`, `setAutoRenew` and
  // `nextCharge` all say so in their own comments, because the two answer
  // "wrong customer" and "no such row" differently and the difference is an
  // enumeration oracle. That is the shape #692 has to adopt for the admin side.
  "src/services/order/claim/claim.service.ts → findOwnedClaim":
    "the customer's own claim, bounded by `claim.userId !== userId` and answered as 404 on a " +
    "mismatch. A claimant has no acting organisation; their own account is the tighter bound.",
  "src/services/inventory/waitlist.ts → listOwnWaitlist":
    "the account's own back-in-stock requests, `where: { userId }`. A storefront caller has no " +
    "acting organisation and their account bounds this more tightly than one would.",
  "src/services/membership/subscription.service.ts → listOwnSubscriptions":
    "the customer's own memberships, `where: { userId }`. A storefront caller has no acting " +
    "organisation and their account bounds this more tightly than one would.",
  "src/services/membership/subscription.service.ts → readOwnSubscription":
    "the same, by id AND owner in ONE query so another customer's subscription is " +
    "indistinguishable from one that does not exist.",
  "src/services/membership/subscription.service.ts → setAutoRenew":
    "the same shape on the write: ownership in the same query as the id.",
  "src/services/membership/next-charge.ts → nextCharge":
    "the same shape again — `where: { id, userId }`.",
  "src/services/membership/subscription.service.ts → activeSubscriptionsFor":
    "the entitlement read for one account, `where: { userId, status: ACTIVE }`.",
  "src/services/membership/entitlement.service.ts → activeRowsFor":
    "the same read behind the entitlement cache, and it already selects the plan's " +
    "`organizationId` so a caller that needs the tenant has it.",
  "src/repositories/case/case-document.repository.ts → listUserDocuments":
    "the person's own case documents, `where: { userId }`.",
  "src/repositories/content/download-grant.repository.ts → listUserEntitlements":
    "the buyer's own library (M62b T62.8), bounded by `order: { is: { userId } }` — the grant " +
    "reaches an organisation through its ENTRY, but what bounds this read is the ORDER that " +
    "issued it, which is one account's purchases and strictly tighter than one tenant's. A " +
    "storefront caller has no acting organisation, and choosing one for them would hide a file " +
    "somebody paid for.",
  "src/repositories/content/download-grant.repository.ts → countUserEntitlements":
    "the count for exactly that set, sharing its predicate through `entitlementWhere` so the " +
    "two cannot drift.",
  "src/repositories/content/download-grant.repository.ts → findUserEntitlement":
    "the same, by id AND owner in ONE query, so another buyer's entitlement is indistinguishable " +
    "from one that does not exist (T62.8 AC2).",

  // --- 2. the subject-access export, which crosses organisations BY DESIGN --
  //
  // A data-subject request is answered for a PERSON, not for a tenant. Someone
  // who bought from two organisations on one instance is owed both halves, and
  // narrowing this by an acting organisation would return a document that looks
  // complete and is not — the #693 failure, arriving through the other door.
  "src/services/privacy/export-records.ts → buildRecordSections":
    "the subject-access bundle, bounded by the person's own id and email. It must cross " +
    "organisations: a person owed their data is owed all of it, and a tenant filter would " +
    "silently return a partial document that reads as a complete one.",
  "src/services/privacy/export-bundle.ts → buildExportBundle": "the same bundle, same reason.",

  // --- 3. scheduled sweeps and worker-driven jobs --------------------------
  //
  // No request, no actor, therefore no acting organisation. Narrowing one of
  // these would mean picking an organisation arbitrarily and silently not
  // sweeping everybody else's — a job that appears to work and covers a
  // fraction of the instance, which is worse than one that does nothing. What
  // bounds each occurrence is the subject's own row.
  //
  // The `fire*Schedule` pair is the same shape one step removed: the run id is
  // a QUEUE JOB's payload, not a caller's parameter, so there is no caller to
  // be narrowed by.
  "src/repositories/cart/reservation.repository.ts → releaseHoldById":
    "lets go of ONE hold by its id (#8: F-090): an id the expiry sweep read itself, or one an " +
    "operator's `loadActiveHold` resolved in their organisation. Narrower than any parent.",
  "src/services/cart/reservation-admin.service.ts → notifyExpiringHolds":
    "the notification half of the same sweep.",
  // Keyed by the member that reads, since #1320: a scanner's `scan`, `stillDue`
  // and `message` are three blocks, and each is excused for its own reason.
  "src/services/notifications/reminders/scanners.ts → holdExpiringScanner.stillDue":
    "a reminder scanner. `stillDue` re-reads the hold named by an existing reminder row, so the " +
    "reminder is the bound.",
  "src/services/notifications/reminders/scanners.ts → membershipExpiringScanner.subjectsOf":
    "every subject of one recipient, read as ids for the frequency cap (F-245), which protects a " +
    "person's inbox: narrowed, a person written to by two shops would have two allowances. Only " +
    "a count leaves this read.",
  "src/services/notifications/reminders/scanners.ts → membershipExpiringScanner.stillDue":
    "re-reads the subscription named by an existing reminder row, so the reminder is the bound.",
  "src/services/notifications/reminders/scanners.ts → membershipExpiringScanner.uselessAfter":
    "reads the end of the subscription the reminder being deferred names (F-650); the reminder is " +
    "the bound.",
  "src/services/notifications/reminders/scanners.ts → membershipExpiringScanner.message":
    "reads the subscription the reminder being sent names, to word it; the reminder is the bound.",
  "src/services/notifications/reminders/scanners.ts → membershipExpiringScanner.recipient":
    "reads the member of the subscription the reminder being sent names, to write to them " +
    "(#1330); the reminder is the bound.",
  "src/services/membership/subscription.service.ts → sweepSubscriptionLifecycle":
    "the grace/expiry sweep, bounded by each subscription's own `endsAt`.",
  "src/services/membership/subscription.service.ts → recordSweepTransition":
    "the history write for that sweep — it re-reads the row the sweep just moved.",
  "src/services/membership/subscription.service.ts → releasePlanCustomerGroup":
    "the same sweep's group release, reached with the id it just transitioned.",
  "src/services/membership/subscription.service.ts → notifyMembership":
    "the notification for that transition, reached with the same id.",
  "src/services/membership/renewal.service.ts → sweepRenewals":
    "the renewal sweep, bounded by `endsAt <= at` and by each attempt's own `nextAttemptAt`.",
  "src/services/membership/renewal.service.ts → attemptRenewal":
    "one renewal, reached with an id the sweep above produced.",
  "src/services/membership/renewal.service.ts → notifyRenewal":
    "the notification for that attempt.",
  "src/services/membership/subscription.service.ts → extendGraceForRetry":
    "moves the grace of the one subscription a renewal try was just scheduled for, by its id.",
  "src/services/membership/renewal.service.ts → completeRenewal":
    "applies the answer of one attempt the claim above produced, by its id, under the subscription's lock.",
  "src/services/membership/quota.service.ts → refillQuotaIn":
    "the renewal's allowance step, reached with the subscription id the renewal holds locked.",
  "src/services/membership/cycle.service.ts → issueCycleInvoice":
    "the invoice of one paid cycle, reached with the id the renewal or the sweep below produced.",
  "src/services/membership/cycle.service.ts → issueCycleInvoiceSafely":
    "the same, with the ops notice for a failure, reached with that id.",
  "src/services/membership/subscription.service.ts → attachMandate":
    "the CUSTOMER's own `/me` route: the membership and the card are both read with the caller's own user id in the same query, which is a tighter bound than an organisation, and a customer has no acting organisation.",
  "src/services/membership/member-notices.ts → notifyNewMember":
    "the notice to operators about a purchase, reached with the id of the subscription the settlement has just written.",
  "src/services/membership/renewal.service.ts → announceUpcomingCharges":
    "the renewal sweep's notice ahead of a charge: every organisation's renewing memberships, bounded and ordered, as the sweep's own scan is.",
  "src/services/membership/repurchase.service.ts → applyMembershipPurchase":
    "reads the one subscription it has just locked by the buyer's user and the plan's category, by that id: the row is the buyer's own.",
  "src/services/membership/cycle.service.ts → issueMissingCycleInvoices":
    "the renewal sweep's retry of invoices not yet issued: paid cycles with no document, oldest first, bounded.",
  "src/services/membership/grant.service.ts → notifyGrant":
    "the notification for an operator grant, reached with the subscription it just wrote.",
  "src/services/order/claim/claim-sla.service.ts → sweepClaimSla":
    "the ageing sweep, bounded by each claim's own `stateSince` against a configured threshold.",
  "src/services/content/entry-coverage.service.ts → notifyStaleTranslations":
    "the staleness sweep over translation coverage; each notice is addressed from one entry.",
  "src/services/content/translate-job.service.ts → runTranslationJob":
    "a worker job. The id is the queue payload, and the job row records the entry it was " +
    "authorised for when it was created.",
  "src/services/content/translate-job.service.ts → sweepStaleTranslationJobs":
    "the sweep over jobs a dead worker left behind, bounded by age and status. It acts for nobody's " +
    "organisation: narrowed to one, it would leave the others' jobs RUNNING for ever.",
  // 🔴 `translate-job.service.ts → readTranslationJob` was exempted here as
  // "the same job read back for its status", under the heading for worker-driven
  // jobs with no request and therefore no acting organisation. That is true of
  // `runTranslationJob` directly above. It was never true of `readTranslationJob`,
  // which is reached from an admin HTTP route with an actor and an acting
  // organisation, and the entry id in that route's path was not used at all — so
  // any job id was served through any entry's path, and the response named the
  // entry it really belonged to. #991 narrows the read by both, and the exemption
  // is DELETED rather than amended: an entry that is right about one caller and
  // written as though that caller were the only one cannot be repaired by making
  // its prose longer.
  "src/repositories/export/export-schedule.repository.ts → findExportRunById":
    "a scheduled firing. `fireExportSchedule` is driven from a queue job and re-reads the " +
    "schedule behind the run before delivering anything.",
  "src/repositories/reports/report-schedule.repository.ts → findRunById":
    "the same shape for report schedules.",
  "src/services/invoice/render.service.ts → runDocumentRender":
    "the invoice-render worker. The render-row id is the queue payload; the row was created by " +
    "the request path after resolving order → document ownership, and every organisation's " +
    "renders ride the one queue.",
  "src/services/invoice/render.service.ts → sweepExpiredRenders":
    "the retention sweep for rendered artefacts, bounded by each row's own `renderedAt`/" +
    "`updatedAt` against the cutoff — a cache expires on its own clock, and sweeping one " +
    "organisation would leave every other's expired artefacts in storage for good.",

  // --- 4. instance-wide by design: fiscal, integrity and configuration ------
  //
  // A numbering series is the INSTANCE's, and a fiscal audit narrowed to one
  // tenant would answer the wrong question — a gap in a statutory sequence is a
  // gap whoever issued the document. Same for the integrity verification: it
  // asks whether any stored document has been altered.
  //
  // The counts are dashboards and badges over the whole instance, and the two
  // referential counts exist to REFUSE a deletion; a narrowed count would
  // permit deleting something another organisation still uses.
  "src/services/numbering/numbering-audit.ts → auditSeriesPeriod":
    "the statutory numbering audit. A series belongs to the instance and a gap in it is a gap " +
    "whoever issued the document; narrowing would report a hole in every tenant's view.",
  "src/services/numbering/numbering-audit.ts → seriesPeriods":
    "the period list for that audit, same reason.",
  "src/services/invoice/integrity.service.ts → verifyDocuments":
    "the fiscal integrity sweep — has any stored document been altered since it was hashed. " +
    "The question is about the instance's records, not one tenant's.",
  "src/services/invoice/integrity.service.ts → canonicalTextFor":
    "the single-document half of the same check, reached with an id that verification produced.",
  "src/repositories/catalog/entry-price.repository.ts → countEntryPricesForCurrency":
    "a REFERENTIAL count: it refuses deleting a currency that prices still name. Narrowing it " +
    "would permit deleting a currency another organisation is still pricing in.",
  // A currency's blockers (`currencyUses`, #1315, #1331): each counts what the
  // whole instance holds in one currency before it is switched off or
  // rescaled. The currency is the instance's, so a count narrowed to the
  // acting organisation would report zero over another's amounts and let them
  // be rescaled. Each returns a count, never a row. They read through a client
  // named `db`, which the corpus filter learned with them.
  "src/services/commerce/currency-uses.ts → refundAttemptCurrencyUse.find":
    "a currency blocker over refund attempts: instance-wide, a count and never a row (see above).",
  "src/services/commerce/currency-uses.ts → legalDocumentCurrencyUse.find":
    "a currency blocker over invoices and credit notes: instance-wide, a count and never a row (see above).",
  "src/services/commerce/currency-uses.ts → subscriptionCycleCurrencyUse.find":
    "counts every cycle in a currency across organisations, as the attempts' count does: a currency is the instance's.",
  "src/services/commerce/currency-uses.ts → subscriptionChargeCurrencyUse.find":
    "a currency blocker over subscription charge attempts: instance-wide, a count and never a row (see above).",
  "src/services/commerce/currency-uses.ts → entryPriceCurrencyUse.find":
    "a currency blocker over entry prices: instance-wide, a count and never a row (see above).",
  "src/services/commerce/currency-uses.ts → entryPriceHistoryCurrencyUse.find":
    "a currency blocker over the price history: instance-wide, a count and never a row (see above).",
  "src/services/commerce/currency-uses.ts → giftPackagingPriceCurrencyUse.find":
    "a currency blocker over gift packaging prices: instance-wide, a count and never a row (see above).",
  "src/services/commerce/currency-uses.ts → shipmentCurrencyUse.find":
    "a currency blocker over shipments' declared costs: instance-wide, a count and never a row (see above).",
  "src/services/commerce/currency-uses.ts → stockMovementCurrencyUse.find":
    "a currency blocker over stock movements' costs: instance-wide, a count and never a row (see above).",
  "src/repositories/form/form-field.repository.ts → countAssignmentsForField":
    "the same shape — how many forms use this field definition, which is what refuses its " +
    "deletion.",
  "src/services/inventory/reason-admin.service.ts → deleteStockReasonForAdmin":
    "the same shape again: it counts movements naming a stock reason in order to refuse " +
    "deleting one still in use. A narrowed count would delete a reason another organisation's " +
    "movements still have to explain themselves with.",
  "src/repositories/content/visit.repository.ts → earliestVisitAt":
    "the instance's first recorded visit — the lower bound of the analytics range.",
  "src/repositories/content/visit.repository.ts → firstMeasuredBotDay":
    "the first day bot traffic was measured at all, which dates a change in METHOD rather than " +
    "in anybody's data.",
  "src/services/import/ledger.ts → importsThatTouched":
    "the import ledger's reverse index: which transfer jobs touched a record. It answers a " +
    "provenance question about the instance's own imports.",
  "src/services/content/recipe-records.ts → dependents":
    "the same REFERENTIAL shape, for removing a recipe (M71 T71.9): how many entries fill in a " +
    "spec sheet the recipe made, which keeps the sheet. A sheet is instance-wide and any " +
    "organisation's entry may use it; a narrowed count would delete one another organisation " +
    "still fills in. A count, nothing of the rows.",

  // --- 5. a bare id the CALLER binds to a named parent, 404 on a mismatch ---
  //
  // The house pattern, and it is consistent enough to be recognisable:
  // `requireBlockOfEntry`, `requireRowOfEntry`, `requireColumnOfEntry`,
  // `deleteEntryPriceForAdmin` and their neighbours all read by id and then
  // compare the parent id they were given, answering 404 rather than 403 so
  // "not yours" and "no such row" are one answer.
  //
  // ⚠️ This is the WEAKEST class here and it is written down as such. The
  // binding is enforced by the caller rather than by the query, so nothing in
  // the repository function's type or signature carries it — which is #688's
  // own third note, and the shape that produced #692's `requireClaim` and
  // M57's entry importer. Each entry names the function that enforces the
  // binding, so removing that function re-opens the question here.

  "src/repositories/content/entry-block.repository.ts → findBlockById":
    "bound by `requireBlockOfEntry` / `requireContainerBlock`, which compare `parentEntryId` " +
    "against the entry the caller already resolved and answer 404 on a mismatch.",
  "src/repositories/content/entry-layout.repository.ts → findRowById":
    "bound by `requireRowOfEntry` (`row.parentEntryId !== entryId` → 404).",
  "src/repositories/content/entry-layout.repository.ts → findColumnById":
    "bound by `requireColumnOfEntry` (`column.row.parentEntryId !== entryId` → 404).",
  "src/repositories/content/entry-layout.repository.ts → countBlocksInColumns":
    "counts within columns `requireRowOfEntry` has already bound to the entry.",
  "src/repositories/content/entry-layout.repository.ts → countRowsUnderBlocks":
    "counts within blocks `requireBlockOfEntry` has already bound to the entry.",
  "src/repositories/catalog/entry-price.repository.ts → findEntryPriceById":
    "bound by `deleteEntryPriceForAdmin` (`row.entryId !== entryId` → 404).",
  "src/repositories/content/content-field.repository.ts → migrateFieldValuesInEntries":
    "the value migration a lossless widening runs (#1088/#1089). A field definition belongs to a " +
    "content type and content types are instance-wide, so the entries and versions holding that " +
    "field are spread across every organisation using the type. Narrowing it would convert one " +
    "tenant's values and leave the rest holding the old shape under a declaration that now says " +
    "otherwise — the silent corruption the widening table exists to prevent, reached from the " +
    "tenancy side. It returns only a count, runs in the same transaction as the declaration write, " +
    "and is reachable only from an operator who speaks for the instance (#1448).",
  "src/repositories/content/entry-version.repository.ts → findVersionById":
    "bound by its callers in `entry-version.service.ts` and `entry-admin.service.ts`, which " +
    "compare the version's `entryId` against the entry they resolved.",
  "src/repositories/case/case-document.repository.ts → findCaseDocumentById":
    "bound by `accessibleDocument` in `case-document.service.ts`: a customer reaches their own " +
    "document, and an operator a document whose CASE `findCaseInOrganization` finds in their " +
    'reach — `DocActor` is a union, so the reach cannot be left out. 🔴 It read "checks the ' +
    "document's case against the one the caller reached it through\", which was true and was " +
    "the defect: the case was `request.params.id`, reached through nothing, and an operator in " +
    "one organisation downloaded another's customer's passport (#1114). Form 2's own warning " +
    "above, in one entry.",
  "src/services/invoice/invoice.service.ts → findDocumentById":
    "bound by the order the document is read for; the caller resolves the order first.",
  "src/services/invoice/render.service.ts → findRenderById":
    "the download endpoint's inline-wait re-read. The id is produced by the same request after " +
    "`getMyDocumentPdf` resolves order → document ownership, and no client-supplied render id " +
    "reaches it — the 202 body exposes the id but nothing accepts one back.",
  "src/services/invoice/invoice.service.ts → heldNumber":
    "asks whether an invoice number is taken, before one is issued under it. The numbering series is " +
    "the instance's, so another organisation's invoice may hold it. A count and never a row.",
  "src/services/invoice/credit-note.service.ts → remainingCreditable":
    "reads the invoice by the id its caller resolved, and refuses anything that is not an " +
    "INVOICE.",
  "src/services/invoice/credit-note.service.ts → creditedSoFar":
    "bounded by `reversesDocumentId` — the credit notes OF one invoice, which the caller " +
    "resolved.",
  "src/services/invoice/credit-note.service.ts → listCreditNotes": "the same, for one invoice.",
  "src/services/invoice/credit-note.service.ts → issueCreditNote":
    "issues against an invoice the caller resolved, inside the same transaction.",
  "src/repositories/media/attachment.repository.ts → listAttachments":
    "bounded by an `AttachmentOwner` (`ownerType` + `ownerId`) the caller built from a record " +
    "it had already resolved — a tighter bound than the asset's organisation.",
  "src/repositories/media/attachment.repository.ts → listAttachmentsForOwners":
    "the same bound as `listAttachments`, for MANY owners of one type at once — the read a list " +
    "mapper needs so a page of claims does not query per row. 🔴 The bound is only as good as the " +
    "id list, which is the difference from the single-owner read: both callers pass ids that came " +
    "out of an already-narrowed query — `claim.mappers.ts::toClaimDTOs` maps a page of claims the " +
    "caller resolved, and `privacy/export-records.ts` maps the claims of one subject's own orders. " +
    "A third caller that assembles ids some other way would need its own narrowing, not this row.",
  "src/repositories/media/attachment.repository.ts → nextSortOrder":
    "the same owner pair, for the next sort position in one group.",
  "src/repositories/content/download-grant.repository.ts → issueOrderGrant":
    "issues a grant for an order the caller resolved; the order is the bound.",
  "src/repositories/shipping/carrier.repository.ts → findShipmentById":
    "bound by the order the shipment is read for.",
  "src/repositories/shipping/carrier.repository.ts → findShipmentByDedupeKey":
    "a carrier webhook's idempotency lookup. The dedupe key is minted by this system when the " +
    "shipment is created, so it names one shipment and nothing else.",
  "src/services/import/definitions/stock-movements.import.ts → stockMovementsImport.apply":
    "re-reads, by id, the movement `findMovement` matched in the same transaction — after the " +
    "organisation comparison, so only the caller's own movement arrives — to decide skip or " +
    "refuse.",
  "src/services/import/definitions/prices.import.ts → pricesImport.apply":
    "the price importer, whose entries were resolved through the narrowed import planning read " +
    "(the fix M57 made at the read site for the entry importer).",
  "src/services/membership/quota.service.ts → planAllowanceIn":
    "reads the plan's allowance for a subscription the quota caller already resolved, inside " +
    "the same transaction client.",
  "src/services/membership/quota.service.ts → readBalanceIn":
    "the same, for the remaining balance.",
  "src/services/membership/quota.service.ts → bustSubscriberIn":
    "re-reads the subscription just written in order to bust that user's entitlement cache.",
  "src/services/membership/subscription.service.ts → transition":
    "the shared state machine, reached with an id every caller has already resolved and " +
    "authorised — the customer paths by `{ id, userId }`, the sweep by its own query.",

  // --- 6. a capability TOKEN is the bound --------------------------------
  //
  // The token is the authority, not a name for a row: it is minted for one
  // recipient, hashed at rest, and unguessable. Narrowing by an organisation
  // would add nothing a holder of the token could not already reach, and the
  // presenter of a download link has no acting organisation to be narrowed by.
  "src/repositories/content/download-grant.repository.ts → findGrantByTokenHash":
    "a download grant looked up by the hash of the token presented. The token IS the " +
    "authorisation; the row it names is the one it was minted for.",
  "src/repositories/case/case-download-token.repository.ts → findCaseDownloadTokenByHash":
    "the same shape for a case document's download token.",
  "src/services/checkout/payment-link.service.ts → resolvePaymentLink":
    "a pay-link resolved by the hash of the token in the URL. The link is minted for one order " +
    "and handed to one payer.",
};

/**
 * Reads that are NOT narrowed and NOT deliberate — each with the issue that
 * will fix it.
 *
 * 🔴 Separate from {@link DELIBERATELY_UNNARROWED} on purpose. An omission and
 * a decision are indistinguishable once they share a list, and the whole
 * subject of #688 is a green that cannot be told apart from the green you
 * wanted. Every entry here names an issue, and the assertion below enforces
 * that — so this list is a debt register with a maturity date, not an
 * exemption.
 */
const KNOWN_UNNARROWED: Record<string, string> = {
  // --- #703: THIRTEEN ENTRIES STOOD HERE AND THE FIX DELETED THEM ----------
  //
  // Every read of `PaymentTransaction`. They could not be shown to narrow
  // through a parent and could not be shown not to, because the declared
  // parent did not exist: the model is polymorphic (`relatedType` /
  // `relatedId`), `"order"` is one value it takes and a wallet deposit is
  // another. Fixing them meant fixing the CLASSIFICATION: `global_` with its
  // reason until #222, and a column of its own since, which
  // `organization-scope-reads.test.ts` holds every read to.
  //
  // Thirteen entries and no code change is what an unenforceable declaration
  // costs: none of these reads was ever wrong, and all thirteen were logged as
  // debt for two rounds because the sentence above them was not true.
  // --- #704: TWO ENTRIES STOOD HERE, AND THEY WERE NOT THE WHOLE DEFECT -----
  //
  // 🔴 `listHoldsForAdmin` and `loadActiveHold` — found by this guard on the
  // run after its predicate was corrected to read only `where` regions, and
  // unlike #692 with nothing dead in front of them: `order_desk.list` /
  // `order_desk.edit` are granted by `order_desk:manage`, which seeded roles
  // hold. Filed at priority::critical, then fixed two commits later.
  //
  // ⚠️ **The guard that found #704 could not see all of #704.** The `convert`
  // route reads the hold in `order-desk.service.ts → convertHoldToDraft`, and
  // that block passed — its `where: { id: orderId }` put a foreign key in VALUE
  // position, which the form-2 predicate accepted as a narrowing. So the issue
  // was filed naming three routes' worth of surface and two functions, and the
  // fourth function was invisible for the same reason the whole class had been.
  // The predicate is corrected above; the lesson is recorded there.
  // --- #705: TWO ENTRIES STOOD HERE AND THE FIX DELETED THEM ---------------
  //
  // `consumeQuota` and `creditQuota`. Both ledger checks read `membershipUsage`
  // by `idempotencyKey` alone. That key is globally unique and caller-minted —
  // unlike `refundIdempotencyKey` it carries nothing about the subscription —
  // so presenting a key another organisation had used returned
  // `readBalanceIn(tx, seen.subscriptionId)`: their allowance, their remaining
  // quota, and success. Both lookups now carry `subscriptionId`, and the
  // redundancy ratchet below is what took these keys out: an exemption cannot
  // outlive its fix.
  // --- #692: THREE ENTRIES STOOD HERE AND THE NEXT COMMIT DELETED THEM ------
  //
  // `listClaimQueue`, `requireClaim` and `transitionClaim`. The guard was built
  // before the fix on purpose: its first run named them over an independently
  // filed defect, which is a stronger proof that it works than any sabotage,
  // and the redundancy ratchet below is what forced them back out the moment
  // the narrowing landed — an exemption here cannot outlive its fix, because a
  // key covering nothing unnarrowed fails the suite.
};

/** Every source file that could read a model at all, with its text. */
const SOURCES: [string, string][] = sourceFiles()
  .map((file) => [file, readSource(file)] as [string, string])
  .filter(([, source]) => couldReadAModel(source));

const HELPERS = parentScopeHelpers(SOURCES);

const OWN_COLUMN: ReadonlySet<string> = new Set(scopingColumns());

interface ParentRead {
  file: string;
  block: Fn;
  model: string;
  parent: string;
  /** Which of the three forms narrowed it, or null when none did. */
  form: 1 | "2a" | "2b" | 3 | null;
  /** For form 2b, the relation actually used — which is not the declared parent. */
  via?: string;
}

/**
 * Does the block address the row through its declared parent?
 *
 * The token must appear as an object KEY inside a `where` — `entryId:`, or the
 * shorthand `{ orderId, status }` that half the repositories use, which is why
 * a trailing `,` and `}` count as well as a `:`.
 *
 * Asked of {@link whereRegions} and never of the whole block: "mentions the
 * token anywhere" would accept a block that merely takes an `entryId` parameter
 * and never filters on it — the "a parameter is not a control" defect T33.3c
 * already had to add a second rule to catch, arriving here in a new costume.
 *
 * ## The leading `[{,]` is the THIRD correction to this predicate, and the third found by disbelieving a pass
 *
 * Without it the token matched in **value** position too. `where: { id: orderId }`
 * — an ordinary lookup by primary key, in a block that happens to hold an order
 * id in a variable — read as _"narrowed through `order`"_, and the rule went
 * green over reads bounded by nothing:
 *
 *   - `order-desk.service.ts → convertHoldToDraft`, which moves a hold onto a
 *     draft. That is **#704's own `convert` route**: the guard that found #704
 *     was blind to one of the four surfaces it was about.
 *   - `refund-claim.ts → claimOrderRefund`, and both `quota.service.ts` ledger
 *     checks — one of which turned out to be a real cross-organisation
 *     disclosure (#705).
 *
 * A key is preceded by `{` or `,`; a value is preceded by `:`. That is the whole
 * distinction, and it is the same lesson `whereRegions` records one screen up:
 * name the one position the token must occupy to mean anything, rather than
 * subtracting the positions where it means nothing.
 *
 * All three corrections have the same origin, and it is worth saying plainly.
 * **None was reachable by sabotage** — breaking correct code cannot make a
 * predicate that wrongly passes fail — and all three were found by asking why a
 * particular block PASSED.
 */
function addressedBy(code: string, tokens: string[]) {
  if (tokens.length === 0) return false;
  return new RegExp(String.raw`[{,]\s*(${tokens.join("|")})\s*[:,}]`).test(code);
}

/**
 * Does the block call a helper that narrows through one of this model's
 * organisation-bearing relations?
 *
 * The declared parent, or any relation landing on an own-column model — the
 * same two routes form 2 accepts, and for the same reason. `holdOrgWhere`
 * returns `{ productEntry: whereForOrg(…) }` because `Reservation.cartId` is
 * nullable in two different ways and a `cart` clause would hide draft-held and
 * orphaned holds from the organisation that owns them (#704). That is a
 * narrowing; refusing to see it would mean the guard forbade its own remedy,
 * which is what the form-3 note next door already says about `attemptOrgWhere`.
 */
function callsParentScopeHelper(
  code: string,
  link: { relations: string[] } | null,
  alternates: { relation: string }[],
) {
  const accepted = new Set([...(link?.relations ?? []), ...alternates.map((a) => a.relation)]);
  for (const [helper, relation] of HELPERS) {
    if (!accepted.has(relation)) continue;
    if (new RegExp(String.raw`\b${helper}\s*\(`).test(code)) return true;
  }
  return false;
}

/** Every (file, block, model) triple where a parent-scoped model is read, with its verdict. */
function parentScopedReads(): ParentRead[] {
  const out: ParentRead[] = [];
  for (const [file, source] of SOURCES) {
    for (const block of functionBlocks(source)) {
      const code = withoutComments(block.source);
      // Form 2 is asked of the WHERE regions ONLY. A relation named in a
      // `select` chooses columns rather than rows, and one named in a DTO
      // mapper chooses nothing at all — both made this rule green over
      // `listHoldsForAdmin`, which reads every organisation's holds.
      const bounding = whereRegions(code);
      for (const { model, via } of PARENT_SCOPED) {
        if (!readsModel(block, delegateOf(model))) continue;
        const link = parentLink(model, via, SCHEMA);
        const declared = link ? [...link.relations, ...link.foreignKeys] : [];
        const alternates = ownColumnRelations(model, SCHEMA, OWN_COLUMN);

        if (organizationAware(block)) {
          out.push({ file, block, model, parent: via, form: 1 });
        } else if (addressedBy(bounding, declared)) {
          out.push({ file, block, model, parent: via, form: "2a" });
        } else if (callsParentScopeHelper(code, link, alternates)) {
          out.push({ file, block, model, parent: via, form: 3 });
        } else {
          const used = alternates.filter((r) =>
            addressedBy(bounding, [r.relation, ...r.foreignKeys]),
          );
          out.push(
            used.length > 0
              ? {
                  file,
                  block,
                  model,
                  parent: via,
                  form: "2b",
                  via: used.map((r) => `${r.relation} → ${r.target}`).join(", "),
                }
              : { file, block, model, parent: via, form: null },
          );
        }
      }
    }
  }
  return out;
}

describe("a parent-scoped row is read through its parent (#688)", () => {
  const READS = parentScopedReads();

  it("derives its corpus from the classification, and reaches BOTH kinds of scoping", () => {
    // AC 1. The whole defect is a corpus that silently excluded a kind, so the
    // corpus is asserted before any verdict is trusted — and asserted by NAME,
    // never by count: a count survives one model leaving and another arriving,
    // and it is the identity of what was visited that this rule turned on.
    const all = organizationScoped();
    const own = all.filter((m) => m.via === null).map((m) => m.model);
    const parented = PARENT_SCOPED.map((m) => m.model);

    expect(own).toEqual(scopingColumns());
    expect(parented.length).toBeGreaterThan(0);
    expect(own.length).toBeGreaterThan(0);

    // The two models the two guards were each built around. `Claim` is the one
    // #692 proved leaking; `OrderRefundAttempt` is the one M68 sabotaged while
    // all three guards stayed green.
    expect(parented).toContain("Claim");
    expect(parented).toContain("OrderRefundAttempt");
    // And one from the other half, so a filter widened into nonsense — every
    // model classified as parent-scoped — fails here rather than passing.
    expect(parented).not.toContain("Order");
    expect(own).toContain("Order");
  });

  it("leaves no organisation-scoped model between the two rules", () => {
    // The gap was never that a rule was wrong. It was that the union of the
    // rules did not cover the classification, and nothing asserted the union.
    const covered = new Set([...scopingColumns(), ...PARENT_SCOPED.map((m) => m.model)]);
    const uncovered = organizationScoped()
      .map((m) => m.model)
      .filter((model) => !covered.has(model));
    expect(
      uncovered,
      "these models are classified as organisation-scoped and are examined by NEITHER rule — " +
        "the exact shape of #688:\n  " +
        uncovered.join("\n  "),
    ).toEqual([]);
  });

  it("reads the files it claims to, so a green cannot mean 'never looked'", () => {
    const files = new Set(READS.map((r) => r.file));
    expect(
      files.size,
      "the corpus shrank — a file that used to be read no longer is",
    ).toBeGreaterThan(30);
    // Named, not counted. Each is a file whose parent-scoped reads no previous
    // guard had ever examined.
    expect(files).toContain("src/services/order/claim/claim.service.ts");
    expect(files).toContain("src/services/order/refund-resolution.service.ts");
    expect(files).toContain("src/repositories/content/entry-version.repository.ts");
  });

  it("resolves every declared parent to a real relation in the schema", () => {
    // A model whose declared parent it cannot reach is a defect in the
    // CLASSIFICATION, and it fails here rather than being quietly skipped — a
    // skipped model is the thing this file exists to make impossible.
    const broken = PARENT_SCOPED.filter(
      ({ model, via }) => parentLink(model, via, SCHEMA) === null,
    ).filter(({ model }) => !UNDERIVABLE_PARENT_LINK[model]);
    expect(
      broken,
      'these are declared `scoped("<Parent>")` in scoped-tables.ts and the schema gives them no ' +
        "relation to that parent, so the classification cannot be enforced by anything. Correct " +
        "the declaration, or record it in UNDERIVABLE_PARENT_LINK WITH the issue number:\n  " +
        broken.map((b) => `${b.model} → ${b.via}`).join("\n  "),
    ).toEqual([]);
  });

  it("every parent-scoped model's declared parent is ITSELF organisation-scoped", () => {
    // The chain has to terminate. A row scoped through a parent the
    // classification calls instance-owned would inherit an organisation from
    // something that has none — a declaration that reads as an answer and is
    // not one, which is the same disease as #703 one step along.
    const dangling = PARENT_SCOPED.filter(({ via }) => {
      const parent = tableScope()[via];
      return parent === undefined || parent.scope !== "organization";
    }).map(({ model, via }) => `${model} → ${via}`);
    expect(
      dangling,
      "these inherit an organisation from a parent that has none:\n  " + dangling.join("\n  "),
    ).toEqual([]);
  });

  it("keys every exemption by a PATH, so one can never cover two files", () => {
    // The sibling rule keys by basename and defends it with a collision check.
    // That works only while no two same-named files read a scoped model; there
    // are 87 duplicate basenames under `src/` and 83 pairs of them share a
    // top-level function name, so the property is held by luck rather than by
    // construction. A path cannot collide, and this assertion is what stops the
    // next person adding a convenient short key.
    const keys = [...Object.keys(DELIBERATELY_UNNARROWED), ...Object.keys(KNOWN_UNNARROWED)];
    const bare = keys.filter((key) => !key.startsWith("src/"));
    expect(
      bare,
      "these exemptions are keyed by basename. Two files can share one, and then a single " +
        "exemption silences two reads with nothing to catch it — key by the repo-relative " +
        "path:\n  " +
        bare.join("\n  "),
    ).toEqual([]);
  });

  it("every KNOWN_UNNARROWED entry names the issue that will fix it", () => {
    // The difference between this map and DELIBERATELY_UNNARROWED is the whole
    // point of having two: one records a decision, the other records a debt.
    // A debt with no issue number is an exemption wearing a different name, and
    // it would decay into one silently.
    for (const [key, issue] of Object.entries(KNOWN_UNNARROWED)) {
      expect.soft(issue, `${key} must name the issue that resolves it`).toMatch(/#\d+/);
    }
  });

  it("every recorded underivable link names an issue and is still underivable", () => {
    // A ratchet, on M53 #680's precedent: an exemption over a link that now
    // resolves is a stale exemption, and an exemption list that only grows is a
    // list nobody re-reads.
    for (const [model, reason] of Object.entries(UNDERIVABLE_PARENT_LINK)) {
      expect
        .soft(reason, `${model}'s exemption must name the issue that resolves it`)
        .toMatch(/#\d+/);
      const entry = PARENT_SCOPED.find((m) => m.model === model);
      expect.soft(entry, `${model} is exempted here and is no longer parent-scoped`).toBeDefined();
      if (!entry) continue;
      expect
        .soft(
          parentLink(model, entry.via, SCHEMA),
          `${model}'s parent link now resolves — delete this exemption`,
        )
        .toBeNull();
    }
  });

  it("finds the parent-scope helpers it claims to, so form 3 is not vacuous", () => {
    // Form 3 exists to stop the rule flagging correct code. A form that
    // silently matched nothing would flag it anyway, and the failure would look
    // like a finding.
    expect(HELPERS.get("attemptOrgWhere")).toBe("order");
  });

  it("🔒 every read of a parent-scoped model narrows through its declared parent", () => {
    const offenders = READS.filter((r) => r.form === null)
      .filter((r) => {
        const key = `${r.file} → ${r.block.name}`;
        return !DELIBERATELY_UNNARROWED[key] && !KNOWN_UNNARROWED[key];
      })
      .map((r) => {
        const link = parentLink(r.model, r.parent, SCHEMA);
        const via = link
          ? `${link.relations.join("|")}${link.foreignKeys.length ? ` / ${link.foreignKeys.join("|")}` : ""}`
          : "(no relation in the schema)";
        return `${r.file} → ${r.block.name}  [${r.model} inherits its organisation from ${r.parent}, via ${via}]`;
      });

    expect(
      offenders,
      `these read a row that belongs to an organisation through its parent, and reach it without ` +
        `going through that parent. Any ONE of these fixes it:\n` +
        `  1. narrow with \`whereForOrg\`/\`sqlForOrg\`, or apply a \`scope.where\` you were given;\n` +
        `  2. address the row through the parent relation or its foreign key, named above;\n` +
        `  3. call a helper returning \`{ <relation>: whereForOrg(…) }\` — \`attemptOrgWhere\` in\n` +
        `     refund-resolution.service.ts is the shape.\n` +
        `Or add it to DELIBERATELY_UNNARROWED in this file WITH the reason it must see every\n` +
        `organisation. A write path is the worst case here, not the least: M68's sabotage of this\n` +
        `exact class produced a cross-organisation 200 on a money resolve, not merely a read.\n  ` +
        offenders.join("\n  "),
    ).toEqual([]);
  });

  it("no exemption is redundant — the read it covers is not already narrowed", () => {
    // Per KEY, not per read. `attemptRenewal` reads two parent-scoped models —
    // `Subscription`, which it narrows, and `SubscriptionChargeAttempt`, which
    // it does not — so an exemption keyed on the block is load-bearing for one
    // of them and would look redundant against the other. A key is stale only
    // when NOTHING under it is still unnarrowed.
    const unnarrowedKeys = new Set(
      READS.filter((r) => r.form === null).map((r) => `${r.file} → ${r.block.name}`),
    );
    const redundant = [...Object.keys(DELIBERATELY_UNNARROWED), ...Object.keys(KNOWN_UNNARROWED)]
      .filter((key) => !unnarrowedKeys.has(key))
      .filter((key) => READS.some((r) => `${r.file} → ${r.block.name}` === key));
    expect(
      [...new Set(redundant)],
      "these are exempted and narrow anyway — delete the exemption:\n  " +
        [...new Set(redundant)].join("\n  "),
    ).toEqual([]);
  });

  it("every declared exemption names a block that still exists", () => {
    const live = new Set(READS.map((r) => `${r.file} → ${r.block.name}`));
    const stale = [
      ...Object.keys(DELIBERATELY_UNNARROWED),
      ...Object.keys(KNOWN_UNNARROWED),
    ].filter((key) => !live.has(key));
    expect(
      stale,
      "these exemptions name a read that is gone — a renamed block silently carries its " +
        "exemption to whatever takes its name:\n  " +
        stale.join("\n  "),
    ).toEqual([]);
  });
});
