import { readFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import {
  indexSource,
  reachedFunctions,
  routeRegistrations,
  type SourceIndex,
} from "./error-reach.js";
import { tableScope } from "../../../src/services/authz/scoped-tables.js";
import {
  delegateOf,
  organizationAware,
  READ_METHODS,
  REPO_ROOT,
  withoutComments,
} from "./org-scope-predicates.js";
import { adminRouteFiles } from "./manifest-groups.js";
import { composeFirstParty } from "../../helpers/composition.js";

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * An unscoped read an OPERATOR can reach must say how the operator is kept to
 * their organisation (#1065).
 *
 * ## The gap
 *
 * `organization-scope-reads.test.ts` lets a read of an organisation-scoped model
 * skip the narrowing if it is listed in `DELIBERATELY_UNSCOPED` with a reason.
 * #1063 found three ways such an entry is wrong; the caller-count one was made
 * mechanical (`EXEMPTION_CALLERS`). **The second was not**: an entry whose own
 * justification names a back-office caller and states no control for it —
 * `findUgcPostById` ("… as well as moderation"), `findCaseById` ("the admin
 * review path …"). Both were wrong the day they were written, #1062 proved them
 * at runtime, and no caller pin or re-measurement could have caught them.
 *
 * ## The rule, and why it does not read the prose
 *
 * #1065 recorded why a classifier over the justification is the wrong tool: a
 * keyword match flags four good entries for every two bad ones, and a rule that
 * trains people to exempt the exemption rule is worse than none. So this reads
 * STRUCTURE:
 *
 * 1. **Reach** is derived from the route graph — a function-level walk from
 *    every handler registered under `src/routes/admin/`, through imports, to a
 *    depth of twelve (`reachedFunctions` in `error-reach.ts`, the walker
 *    `thrown-status-declarations` already runs on).
 * 2. **Exempt** means listed in EITHER registry: `DELIBERATELY_UNSCOPED` (a
 *    model with its own organisation column) or the parent-scoped rule's
 *    `DELIBERATELY_UNNARROWED` (a model that inherits it — `CaseDocument`
 *    through `Case`).
 * 3. **Narrowing** is judged per exempt read, and only by something about the
 *    same model: an organisation-aware function (it calls `whereForOrg`/
 *    `sqlForOrg`, or applies a received `scope`) that touches the read's model
 *    or a parent of it, or a post-fetch `organizationId` comparison next to the
 *    read. See {@link narrowsFor} for why "anywhere in the chain" was wrong.
 * 4. An exempt read reached from an admin route that nothing narrows is either
 *    declared — by the function ({@link BY_EXEMPTION}) or by the route
 *    ({@link OPERATOR_REACHED}), with a control from a closed vocabulary that
 *    is itself checked where it can be — or it fails, by name.
 *
 * ## 🔴 Its first runs were not a formality
 *
 * Every chain the measurement named was read by hand, and the ones whose
 * control was a claim rather than code were driven at runtime with two
 * organisations. EIGHT cross-organisation defects came out of it, filed the
 * same day, each standing below as a `known-defect` until its fix deletes it:
 *
 * - **#1110** — an operator in A minted a payment link on B's order, recorded a
 *   payment that moved it to `PARTIALLY_PAID`, released its coupon and
 *   confirmed its offline payment, while `GET /admin/orders/{id}` answered 404.
 * - **#1111** — A read and edited B's media by id.
 * - **#1112** — instance-wide menus, taxonomy terms, settings and content types
 *   naming one organisation's asset or form.
 * - **#1113** — a tenant operator read every organisation's audit log.
 * - **#1114** — A downloaded B's customer's PASSPORT through the case-document
 *   routes. This one was about to be declared an `access-check` via
 *   `accessibleDocument`, and reading that function is what stopped it: it
 *   checks the document against the URL's case and never the case against the
 *   organisation. It was also invisible to the first draft, which read only one
 *   of the two registries.
 * - **#1115** — A's order desk put B's unique piece on A's draft and B's unit
 *   went to `reserved`; `addLineToOrder` marks any id SOLD. Found only after
 *   narrowing became per-model: the draft IS narrowed, and that was clearing
 *   every product read the chain made.
 * - **#1116** — the permission explainer told A who works for B, and as what.
 * - **#1117** — A read B's draft form through field metadata by slug.
 *
 * ## What this cannot see — stated, because a missed path is a false CLEAR
 *
 * - **Provenance.** A narrowing of the right model still says nothing about
 *   whether the id the exempt read uses came from it. A chain that narrows the
 *   case and then reads a document by an id it never checked against that case
 *   passes. The per-model rule narrows this; only reading the code closes it.
 * - **Reads that are not exempt.** A read no registry lists is the scoped-read
 *   rules' business, not this one's. This rule audits the EXCUSES.
 * - **Handlers written inline.** A route passing an arrow function has no name
 *   to start from. Their number is pinned below as a ceiling, so it cannot grow
 *   in silence.
 * - **Dynamic calls, barrels, depth > 12** — the walker's own bounds.
 * - **Routes outside `src/routes/admin/`.** Every admin route lives there today
 *   (`adminRoutes` is mounted once, at `/admin`); a floor on the population
 *   would notice the directory emptying, not a route registered elsewhere.
 */

const REPO = REPO_ROOT;

type Control =
  /** The unscoped function takes the organisation as an argument and keys on it. */
  | "explicit-organization"
  /** The row has no tenant meaning for this question — say why. */
  | "instance-wide"
  /** A named function in the SAME chain re-checks access to this row. */
  | "access-check"
  /** A live defect, filed. Delete the row in the commit that fixes it. */
  | "known-defect";

interface Row {
  readonly control: Control;
  /**
   * `access-check`: the function that does the checking — verified to be in
   * EVERY chain the row governs. Several names mean any one of them.
   */
  readonly via?: string | readonly string[];
  /** `known-defect`: the issue that records it. */
  readonly issue?: number;
  readonly reason: string;
}

/**
 * Controls that belong to the EXEMPT FUNCTION, and so hold on every route that
 * reaches it: an organisation it takes as an argument, a row with no tenant
 * meaning, or a check that every chain reaching it passes through. Keyed by the
 * exemption as its registry spells it.
 *
 * A new admin route reaching one of these inherits the row only if it keeps the
 * row TRUE: an `access-check`'s `via` is asserted on every chain the row
 * governs, and an `explicit-organization` function is re-read. A route the
 * control does not reach needs a row of its own below.
 */
const BY_EXEMPTION: Record<string, Row> = {
  "store.ts → organizationsWithShards": {
    control: "instance-wide",
    reason:
      "the rebuild a write of content asks for, run apart from the request: which organisations have documents of their own, and each one's spare documents by its id. Nothing of it reaches the caller.",
  },
  "store.ts → dropOtherShards": {
    control: "instance-wide",
    reason:
      "the rebuild a write of content asks for, run apart from the request: which organisations have documents of their own, and each one's spare documents by its id. Nothing of it reaches the caller.",
  },
  "order.repository.ts → findCouponCodesForOrders": {
    control: "access-check",
    via: ["findOrderInOrganization", "listOrders"],
    reason:
      "the codes of the orders just read in the operator's organisation (#348), by those orders' ids: one by `findOrderInOrganization`, a page by `listOrders`.",
  },
  // #182 C9: what the desk's writes publish after they commit.
  "src/repositories/helpdesk/attachment.repository.ts → findMessageAttachments": {
    control: "access-check",
    via: ["findVisibleConversation", "insertOnBehalfConversation"],
    reason:
      "the files of the one public message the publisher says on its conversation's thread (#182 C9), and of the messages the desk reads or writes back: messages of the conversation the operator reached through `findVisibleConversation`, or of the one `insertOnBehalfConversation` made in the acting organisation.",
  },
  "automation.repository.ts → spendByCurrencySince": {
    control: "instance-wide",
    reason:
      "the instance's whole bill with its vendors, compared with the alert threshold; no figure of it reaches the caller of these routes.",
  },
  "automation.repository.ts → countUsageSince": {
    control: "instance-wide",
    reason:
      "how many calls the instance made in the hour, compared with its limit; the caller is told only that the limit is reached.",
  },
  "automation.repository.ts → countUsageForActor": {
    control: "instance-wide",
    reason:
      "the operator's own calls in the hour, whichever organisation they acted in: the limit is one person's.",
  },
  "suggestion-quality.service.ts → ownSuggestionAction": {
    control: "instance-wide",
    reason:
      "keyed on the row's id and the operator who asked for the answer; anybody else's is an unknown id.",
  },
  "suggestion-quality.service.ts → recordAnswerVerdict": {
    control: "instance-wide",
    reason:
      "an operator's own answer is keyed on its requester, and a review passes the ids recorded on an entry that `reviewableEntry` resolved in the acting organisation. It answers a verdict and nothing of the row.",
  },
  "suggestion-quality.service.ts → suggestionQualityByAction": {
    control: "instance-wide",
    reason:
      "the instance's own vendor account; `onlyForTheInstance` refuses whoever does not speak for it before the read.",
  },
  "session.service.ts → liveSupportSessions": {
    control: "instance-wide",
    reason:
      "the support visits running on one account, listed among that account's sessions. An account is the instance's, not an organisation's.",
  },
  "activity-feed.service.ts → listSecurityActivity": {
    control: "instance-wide",
    reason:
      "one account's own security history, as the person sees it themselves. An account is the instance's, not an organisation's.",
  },
  "short-link.service.ts → shortLinkQrCode": {
    control: "access-check",
    via: "getShortLink",
    reason:
      "the link is read through `getShortLink` with the caller's reach first; the entry read only asks whether that link's own target answers (F-425).",
  },
  "organization-setting.repository.ts → findOverride": {
    control: "explicit-organization",
    reason:
      "addressed by the compound key `(organizationId, key)`; the organisation is an argument, and every admin caller passes the acting one.",
  },
  "report-schedule.repository.ts → findScheduleBySignature": {
    control: "explicit-organization",
    reason:
      "keyed on `(organizationId, signature)`: a duplicate is decided inside the caller's organisation, and one filed elsewhere is invisible.",
  },
  "export-schedule.repository.ts → findExportScheduleBySignature": {
    control: "explicit-organization",
    reason:
      "keyed on `(organizationId, signature)`, the export-schedule twin of the report-schedule signature probe.",
  },
  "plan.service.ts → createPlanCategory": {
    control: "explicit-organization",
    reason:
      "the uniqueness probe on `(organizationId, key)` with `actor.organizationId`, which the controller sets from the acting organisation.",
  },
  "plan.service.ts → createPlan": {
    control: "explicit-organization",
    reason:
      "the uniqueness probe on the plan's compound key with `actor.organizationId`, set by the controller from the acting organisation.",
  },
  "shared-fields.ts → claimSharedValues": {
    control: "explicit-organization",
    reason:
      "claims are keyed `organizationId_fieldKey_value` (T33.5a); the organisation is the primary key's first column, passed in by the caller.",
  },
  "order-workflow.repository.ts → countOrdersInState": {
    control: "instance-wide",
    reason:
      "the in-use check before a workflow STATE is deleted. The workflow is the instance's, so the count must see every organisation's orders in it.",
  },
  "short-link.service.ts → resolveKey": {
    control: "instance-wide",
    reason:
      "the collision check for a key being claimed (#1006). The key namespace is the instance's (`key @unique`), so a key another organisation holds IS taken. It answers taken-or-free and returns no row.",
  },
  "order.repository.ts → nextOrderNumber": {
    control: "instance-wide",
    reason:
      "order numbers are unique across the instance; a per-organisation sequence would mint the same number twice. It returns a number, never a row.",
  },
  // `currency-admin.service.ts → usageCount` was declared here, instance-wide.
  // The count is now a check each unit contributes to `currencyUses` (#1315),
  // and the walk follows calls by name, so it does not cross a slot: the
  // currency routes reach those reads and no finding says so. Stated here
  // rather than discovered later; the reads themselves are still held by
  // `organization-scope-reads.test.ts`, where each has its row.
  "upload-policy.repository.ts → countAssetsForPolicy": {
    control: "instance-wide",
    reason:
      "upload policies are instance-wide (D36.3); the in-use count before a policy changes has to see every asset accepted under it.",
  },
  "upload-policy.repository.ts → countAssetsByPolicy": {
    control: "instance-wide",
    reason:
      "the same count for a page of policies (#222): a total per instance-wide rule, naming no file and no organisation.",
  },
  "src/repositories/form/form-field.repository.ts → countAssignmentsForField": {
    control: "instance-wide",
    reason:
      "`FormFieldDefinition` is the instance's field vocabulary; the delete guard counts every form, in any organisation, that still uses the definition.",
  },
  "content-field.repository.ts → migrateFieldValuesInEntries": {
    control: "access-check",
    via: "assertSpeaksForTheInstance",
    reason:
      "a lossless widening rewrites every value held under an instance-wide `ContentFieldDefinition`, in whichever organisation's entry it sits, and must. Who may ask for one is the instance alone (#1448): `assertSpeaksForTheInstance` refuses an operator who neither acts in the root organisation nor holds the permission with `:all_orgs`, before the definition is read. Until then a tenant's `content_types.edit` reached it.",
  },
  "transfer-job.repository.ts → findTransferJobById": {
    control: "access-check",
    via: "requireOwnTransferJob",
    reason:
      "a transfer job is one PERSON's record: `requireOwnTransferJob` refuses it unless the caller requested it, which is narrower than an organisation.",
  },
  "transfer-job.repository.ts → requestImportCancel": {
    control: "access-check",
    via: "requireOwnTransferJob",
    reason:
      "both cancel routes load the job through `requireOwnTransferJob` first, which refuses it unless the caller requested it; this marks that one job.",
  },
  "transfer-job.repository.ts → findTransferJobByTokenHash": {
    control: "access-check",
    via: "resolveDownload",
    reason:
      "found by a 256-bit digest and then bound to the requester in `resolveDownload`; a forwarded link is useless to anybody else.",
  },
  "form-submission.repository.ts → countSubmissionsForForm": {
    control: "access-check",
    via: "findFormByIdForOrg",
    reason:
      "the cascade count in `removeForm`, after the form was resolved by `findFormByIdForOrg`; it must see exactly what the cascade deletes.",
  },
  "src/repositories/media/attachment.repository.ts → listAttachments": {
    control: "access-check",
    via: "claimOrgWhere",
    reason:
      "bounded by an owner built from a claim that `claimOrgWhere` narrowed; the owner id is never taken from the request.",
  },
  "src/repositories/media/attachment.repository.ts → listAttachmentsForOwners": {
    control: "access-check",
    via: ["claimOrgWhere", "productInOrganization"],
    reason:
      "the page-of-claims form of `listAttachments`; the owner ids are the rows of a query `claimOrgWhere` narrowed. Since #1347 also a product's option images: the owners are the option rows of the product `productInOrganization` resolved in the operator's organisation, read in that product's organisation.",
  },
  "entry.repository.ts → findEntriesByIds": {
    control: "access-check",
    via: [
      "listCasesForAdmin",
      "findCaseInOrganization",
      "listForModeration",
      "findUgcPostInOrganization",
    ],
    reason:
      "hydrates entries named by rows an already-narrowed read returned: the case queue or case, the moderation list or post.",
  },
  "entry.repository.ts → findEntryPageKeys": {
    control: "access-check",
    via: "findUgcPostInOrganization",
    reason:
      "cache keys for the entry of a UGC post that `findUgcPostInOrganization` resolved; it returns keys to bust, never a row.",
  },
  "entry.repository.ts → findEntryById": {
    control: "access-check",
    via: "findUgcPostInOrganization",
    reason:
      "the reply path reads the thread's entry only for its UGC depth config, and the thread's root post came through `findUgcPostInOrganization`.",
  },
  "cart.repository.ts → findProductEntriesByIds": {
    control: "access-check",
    via: ["findOrderInOrganization", "holdOrgWhere", "findProductEntriesByIdsInOrganization"],
    reason:
      "re-prices the products ALREADY on a draft or hold resolved in scope; a product id arriving in a request goes through `findProductEntriesByIdsInOrganization` first (#1115).",
  },
  "product-unit.repository.ts → ensureImplicitUnit": {
    control: "access-check",
    via: ["findOrderInOrganization", "holdOrgWhere", "findProductEntriesByIdsInOrganization"],
    reason:
      "stock moves for a piece on a draft, order or hold resolved in scope, or one just resolved in the ORDER's organisation by `findProductEntriesByIdsInOrganization` — the check #1115 added where a product id arrives in a request.",
  },
  "product-unit.repository.ts → findUnitsForLines": {
    control: "access-check",
    via: ["findOrderInOrganization", "holdOrgWhere"],
    reason:
      "the units the lines of a draft name (#1350), read to price each line as its own variant; the draft was resolved in the operator's organisation, and a line's unit was checked against its product when the line was written.",
  },
  "variant-admin.service.ts → createVariantWithin": {
    control: "access-check",
    via: "productInOrganization",
    reason:
      "creates a variant of the product `productInOrganization` resolved in the operator's organisation, and spreads the `whereForOrg` fragment built beside it into every read and write. The scan does not see a spread fragment as the helper.",
  },
  "variant-admin.service.ts → liveVariants": {
    control: "access-check",
    via: ["productInOrganization", "unitForWrite"],
    reason:
      "the variants on sale of one product: the one `productInOrganization` resolved for a create, or the product of the unit `unitForWrite` resolved for an edit, each in the operator's organisation, with the same `whereForOrg` fragment spread into the read.",
  },
  "ledger.ts → recordMovement": {
    control: "access-check",
    via: [
      "findOrderInOrganization",
      "holdOrgWhere",
      "findProductEntriesByIdsInOrganization",
      // M79 T79.3: a product's first variant promotes its own unit, minting it
      // with its opening balance where nothing had; the product was resolved
      // in the operator's organisation first.
      "productInOrganization",
      // D5 of #1470: the units of a stocktake found in the operator's organisation.
      "stocktakeInOrganization",
    ],
    reason:
      "stock moves for a piece on a draft, order or hold resolved in scope, or one just resolved in the ORDER's organisation by `findProductEntriesByIdsInOrganization` — the check #1115 added where a product id arrives in a request.",
  },
  "ledger.ts → locationFor": {
    control: "access-check",
    via: [
      "findOrderInOrganization",
      "holdOrgWhere",
      "findProductEntriesByIdsInOrganization",
      // M79 T79.3: a product's first variant promotes its own unit, minting it
      // with its opening balance where nothing had; the product was resolved
      // in the operator's organisation first.
      "productInOrganization",
      // D5 of #1470: the units of a stocktake found in the operator's organisation.
      "stocktakeInOrganization",
    ],
    reason:
      "stock moves for a piece on a draft, order or hold resolved in scope, or one just resolved in the ORDER's organisation by `findProductEntriesByIdsInOrganization` — the check #1115 added where a product id arrives in a request.",
  },
  "invalidation.ts → reportsChangedForUnit": {
    control: "access-check",
    via: [
      "findOrderInOrganization",
      "holdOrgWhere",
      "findProductEntriesByIdsInOrganization",
      // M79 T79.3: a product's first variant promotes its own unit, minting it
      // with its opening balance where nothing had; the product was resolved
      // in the operator's organisation first.
      "productInOrganization",
      // D5 of #1470: the units of a stocktake found in the operator's organisation.
      "stocktakeInOrganization",
    ],
    reason:
      "stock moves for a piece on a draft, order or hold resolved in scope, or one just resolved in the ORDER's organisation by `findProductEntriesByIdsInOrganization` — the check #1115 added where a product id arrives in a request.",
  },
  "reservation.repository.ts → unitOf": {
    control: "access-check",
    via: ["findOrderInOrganization", "holdOrgWhere", "findProductEntriesByIdsInOrganization"],
    reason:
      "stock moves for a piece on a draft, order or hold resolved in scope, or one just resolved in the ORDER's organisation by `findProductEntriesByIdsInOrganization` — the check #1115 added where a product id arrives in a request.",
  },
  "reservation.repository.ts → moveUnitAvailability": {
    control: "access-check",
    via: ["findOrderInOrganization", "holdOrgWhere", "findProductEntriesByIdsInOrganization"],
    reason:
      "stock moves for a piece on a draft, order or hold resolved in scope, or one just resolved in the ORDER's organisation by `findProductEntriesByIdsInOrganization` — the check #1115 added where a product id arrives in a request.",
  },
  "product-unit.repository.ts → projectToSisters": {
    control: "access-check",
    via: [
      "findOrderInOrganization",
      "holdOrgWhere",
      "findProductEntriesByIdsInOrganization",
      "findEntryInOrganization",
      // D5 of #1470: the units of a stocktake found in the operator's organisation.
      "stocktakeInOrganization",
    ],
    reason:
      "stock moves for a piece on a draft, order or hold resolved in scope, or one just resolved in the ORDER's organisation by `findProductEntriesByIdsInOrganization` — the check #1115 added where a product id arrives in a request. Since M79 T79.4 an entry save reaches it too, for a product sold by variant: the save puts the product's availability back to what its units say, for the entry `findEntryInOrganization` resolved in the operator's organisation.",
  },
  "src/services/cart/reservation-admin.service.ts → pageOfHolds": {
    control: "access-check",
    via: "holdOrgWhere",
    reason:
      "reads the page of the hold desk with the `where` it is handed, and its one caller, `listHoldsForAdmin`, ANDs `holdOrgWhere` of the operator's organisation into it (#358): both parts of the page and the count carry it.",
  },
  "reservation-admin.service.ts → orderHoldHasItsOwnEnd": {
    control: "access-check",
    via: "holdOrgWhere",
    reason:
      "reads the expiry of the order a hold belongs to, by the hold's own `orderId`, after `loadActiveHold` read the hold through `holdOrgWhere` in the operator's organisation (#8: F-091).",
  },
  "reservation.repository.ts → lockIfCounted": {
    control: "access-check",
    via: ["findOrderInOrganization", "holdOrgWhere"],
    reason:
      "locks the counted units of holds being released: an order's or a hold's resolved in the operator's organisation (#8: F-092).",
  },
  "stock-adjust.service.ts → settleAvailability": {
    control: "access-check",
    via: ["stocktakeInOrganization"],
    reason:
      "sets the availability of the units on a stocktake `stocktakeInOrganization` found in the operator's organisation (#8: F-092).",
  },
  "reservation.repository.ts → settleCountedUnit": {
    control: "access-check",
    via: [
      "findOrderInOrganization",
      "holdOrgWhere",
      "findProductEntriesByIdsInOrganization",
      // A stocktake's close settles the units of a count found in the
      // operator's organisation (D5 of #1470).
      "stocktakeInOrganization",
    ],
    reason:
      "sets one counted unit's availability from its count and holds, after a hold, a sale or a count changed them: of a draft, order or hold resolved in the operator's organisation, a piece `findProductEntriesByIdsInOrganization` resolved in the order's, or a stocktake `stocktakeInOrganization` found in the operator's (#8: F-092).",
  },
  "reservation.repository.ts → afterHoldsEnded": {
    control: "access-check",
    via: ["findOrderInOrganization", "holdOrgWhere", "findProductEntriesByIdsInOrganization"],
    reason:
      "reads whether the unit of a hold that just ended counts a quantity; the hold belonged to an order or was itself resolved in the operator's organisation (#8: F-092).",
  },
  "reservation.repository.ts → restockUnit": {
    control: "access-check",
    via: "findOrderInOrganization",
    reason:
      "puts back what an order `loadEditableOrder` resolved in the operator's organisation sold, by its own consumed hold (#8: F-090).",
  },
  "src/repositories/cart/reservation.repository.ts → releaseHoldById": {
    control: "access-check",
    via: ["findOrderInOrganization", "holdOrgWhere"],
    reason:
      "lets go of one hold by its id: a hold of an order `loadEditableOrder` resolved in scope, or one `loadActiveHold` read through `holdOrgWhere` in the operator's organisation (#8: F-090).",
  },
  "reservation.repository.ts → restockSoldProduct": {
    control: "access-check",
    via: "findOrderInOrganization",
    reason:
      "returns to stock the piece of a line taken off an order `loadEditableOrder` resolved in the operator's organisation (#1350); the line names its own product and unit, written when it was added.",
  },
  "redemption.repository.ts → countRedemptionsForCoupon": {
    control: "access-check",
    via: "findCouponById",
    reason:
      "a redemption budget counted on a coupon (or its rulebook) that `findCouponById` resolved inside the organisation; a coupon belongs to exactly one.",
  },
  "redemption.repository.ts → countRedemptionsForCouponAndUser": {
    control: "access-check",
    via: "findCouponById",
    reason:
      "a redemption budget counted on a coupon (or its rulebook) that `findCouponById` resolved inside the organisation; a coupon belongs to exactly one.",
  },
  "redemption.repository.ts → countRedemptionsForRulebook": {
    control: "access-check",
    via: "findCouponById",
    reason:
      "a redemption budget counted on a coupon (or its rulebook) that `findCouponById` resolved inside the organisation; a coupon belongs to exactly one.",
  },
  "redemption.repository.ts → countRedemptionsForRulebookAndUser": {
    control: "access-check",
    via: "findCouponById",
    reason:
      "a redemption budget counted on a coupon (or its rulebook) that `findCouponById` resolved inside the organisation; a coupon belongs to exactly one.",
  },
};

/**
 * Controls that belong to a ROUTE, keyed `<VERB> <route file> <url> →
 * <exemption>`. Checked before {@link BY_EXEMPTION}, because the same read is
 * fine on one path and a leak on the next: `findAssetById` is the media
 * library's defect (#1111), the case download's (#1114) and a reference check
 * on menus (#1112) — and nowhere a control of its own.
 *
 * A `known-defect` is a live cross-organisation defect, proved at runtime and
 * filed. Its fix makes the chain narrow, the row goes STALE, and the fix has to
 * delete it — the ratchet is what stops a known defect from outliving its fix
 * as a comment.
 */
/** Why a redaction's file removal reaches the media layer's unscoped reads. */
const REDACTED_FILES =
  "the assets are those the redaction just took off one message of a conversation `writable` resolved in the operator's reach (D-011 §4.5): `detachMessageFiles` answers the asset ids of that message's own attachment rows, and the media layer's guarded delete (`removeHelpdeskFiles`) reads each one by id only to remove it, its relations and its twins counted so a file something else still holds is kept. Nothing is answered to the operator.";

const OPERATOR_REACHED: Record<string, Row> = {
  "POST orders.routes.ts /drafts/:id/finalise → reservation.repository.ts → countedAllows": {
    control: "access-check",
    via: "findOrderInOrganization",
    reason:
      "asks whether the product of a unit on the draft's own line is still live before the lost piece is held again (#337): the draft was resolved in the operator's organisation, and only yes or no comes back.",
  },
  "POST src/routes/helpdesk/admin-conversations.routes.ts /conversations/:id/messages/:mid/redact → src/repositories/helpdesk/lifecycle.repository.ts → detachMessageFiles":
    {
      control: "access-check",
      via: "writable",
      reason:
        "takes the attachment rows of the one message the redaction just updated, on a conversation `writable` resolved in the operator's reach (D-011 §4.5); keyed by that message's id, inside the redaction's transaction.",
    },
  "POST src/routes/helpdesk/admin-conversations.routes.ts /conversations/:id/messages/:mid/redact → asset.repository.ts → findAssetById":
    {
      control: "access-check",
      via: "writable",
      reason: REDACTED_FILES,
    },
  "POST src/routes/helpdesk/admin-conversations.routes.ts /conversations/:id/messages/:mid/redact → asset.repository.ts → assetRelationUsages":
    {
      control: "access-check",
      via: "writable",
      reason: REDACTED_FILES,
    },
  "POST src/routes/helpdesk/admin-conversations.routes.ts /conversations/:id/messages/:mid/redact → asset.repository.ts → countOtherAssetsWithChecksum":
    {
      control: "access-check",
      via: "writable",
      reason: REDACTED_FILES,
    },
  "POST orders.routes.ts /:id/coupons/:code/release → coupon-release.service.ts → releaseOrderCoupon":
    {
      control: "access-check",
      via: "findOrderInOrganization",
      reason:
        "the order is resolved in the operator's organisation before the transaction opens, and an order elsewhere is a 404 (#1110). The unscoped read counts that one order's own redemptions, so a second click is told apart from a code the order never had (F-113).",
    },
  "POST orders.routes.ts /:id/coupons/:code/release → redemption.repository.ts → listLiveRedemptionsForOrder":
    {
      control: "access-check",
      via: "findOrderInOrganization",
      reason:
        "reads the codes of the one order that was just resolved in the operator's organisation, by its id and under its lock (F-113).",
    },
  "GET fiscal-documents.routes.ts /:id/pdf → src/services/invoice/render.service.ts → findRenderById":
    {
      control: "access-check",
      via: "loadDocument",
      reason:
        "the render's id is the one `requestDocumentRender` returned for a document `loadDocument` resolved through its ORDER's organisation (#1470 D1): a document of another organisation is the 404 an unknown id is, before any render is asked for or read.",
    },
  "GET inventory.routes.ts /products/:entryId/option-images → asset.repository.ts → findAssetsByIds":
    {
      control: "access-check",
      via: "productInOrganization",
      reason:
        "hydrates the images of a product's option values (#1347): the ids are attachments of the option rows of the product `productInOrganization` resolved in the operator's organisation, and the write that stored them held each asset to that product's organisation.",
    },
  "GET cases.routes.ts /:id/documents/:docId/download → asset.repository.ts → findAssetById": {
    control: "access-check",
    via: "accessibleDocument",
    reason:
      "the asset id is the document's own column, read from a document `accessibleDocument` resolved in the operator's reach. This row was nearly written before #1114, when that function checked nothing of the kind.",
  },
  "GET payment-transactions.routes.ts /transactions/:id/receipt → asset.repository.ts → findAssetById":
    {
      control: "access-check",
      via: "receiptAtTheDesk",
      reason:
        "the asset id is the payment's own `receiptAssetId` column, read from a payment `receiptAtTheDesk` resolved for this operator: it refuses a payment whose kind's desk they do not hold, and one whose record is outside the reach their permission carries (`transactionInReach`, the same decision as confirm and reject, #1110). A kind that declares no desk has no organisation at the queue: `payments:review` is instance-wide for it (M81 T81.8), and so is its receipt.",
    },
};

/** A registry's keys, read from its own file: the entries of `const <name> = {`. */
function registryKeys(file: string, name: string): string[] {
  const source = readFileSync(join(REPO, "test/endpoint/_meta", file), "utf8");
  const start = source.indexOf(`const ${name}`);
  const end = source.indexOf("\n};", start);
  return [...source.slice(start, end).matchAll(/^ {2}"([^"]+)":/gm)].map((m) => m[1]!);
}

/**
 * Both exemption registries. `DELIBERATELY_UNSCOPED` excuses a read of a model
 * with its own organisation column, keyed `<basename> → <fn>`; the parent-scoped
 * rule's `DELIBERATELY_UNNARROWED` excuses a read of a model that inherits its
 * organisation (`CaseDocument` through `Case`), keyed `<path> → <fn>`.
 *
 * 🔴 The second was not in this rule's first draft, and the draft was about to
 * declare the case-document download an `access-check` via `accessibleDocument`.
 * Read by hand first, that function checks the document against the case the
 * URL names and never the case against the organisation — an operator in A
 * downloaded B's customer's passport (#1114). The route reached
 * `findCaseDocumentById`, whose parent-scoped exemption says it is "bound by
 * `case-document.service.ts`, which checks the document's case against the one
 * the caller reached it through" — the #1062 shape exactly, in the registry
 * this rule was not reading. `KNOWN_UNNARROWED` is not read: its entries are
 * filed defects already, and a chain reaching one is declared there.
 */
function exemptionKeys(): { own: string[]; parent: string[] } {
  return {
    own: registryKeys("organization-scope-reads.test.ts", "DELIBERATELY_UNSCOPED"),
    parent: registryKeys("organization-scope-parent-reads.test.ts", "DELIBERATELY_UNNARROWED"),
  };
}

interface Node {
  readonly file: string;
  readonly fn: string;
  /** `<file basename> → <function>` — `DELIBERATELY_UNSCOPED`'s spelling. */
  readonly key: string;
  /** `<repo-relative path> → <function>` — `DELIBERATELY_UNNARROWED`'s spelling. */
  readonly pathKey: string;
}

/** A walked node, in both registries' spellings. */
function spelled(node: string): Node {
  const [file, fn] = node.split("::") as [string, string];
  return {
    file,
    fn,
    key: `${basename(file)} → ${fn}`,
    pathKey: `${relative(REPO, file)} → ${fn}`,
  };
}

/** Form 3: the row's organisation compared against the acting one after the read. */
const COMPARES_ORGANIZATION = /\.organizationId\s*[!=]==|[!=]==\s*[\w.?!]*\.organizationId\b/;

/** A Prisma read on any delegate. */
const READS = new RegExp(`\\.\\w+\\.(${READ_METHODS})\\(`);

/** A walked node's source, or the empty string. */
function m_(index: SourceIndex, node: { file: string; fn: string }): string {
  return index.blocks.get(node.file)?.get(node.fn) ?? "";
}

const DELEGATES = Object.keys(tableScope()).map((model) => ({
  model,
  touches: new RegExp(`\\.${delegateOf(model)}\\.\\w+\\(`),
}));

/** The declared models a block reads or writes through a Prisma delegate. */
function modelsTouched(source: string): Set<string> {
  const code = withoutComments(source);
  return new Set(DELEGATES.filter((d) => d.touches.test(code)).map((d) => d.model));
}

/** A model and every parent it inherits its organisation through. */
function withParents(models: Set<string>): Set<string> {
  const out = new Set(models);
  for (const model of models) {
    for (let at = tableScope()[model]; at?.scope === "organization" && at.via;) {
      out.add(at.via);
      at = tableScope()[at.via];
    }
  }
  return out;
}

/**
 * Does something in the chain keep the operator inside their organisation FOR
 * THIS exempt read?
 *
 * 🔴 The first draft asked it of the chain as a whole — one organisation-aware
 * function anywhere cleared every exemption the route reached — and that hid a
 * defect proved at runtime the same day. `PATCH /admin/cases/:id/documents/
 * :docId/review` lets an operator in A reject B's customer's identity document
 * (#1114); its chain is 94 functions long, and one of them is `findOverrides`,
 * a SETTINGS read that is perfectly organisation-aware and says nothing about
 * the case. So a narrowing now counts only if it is about the same model:
 *
 * - an organisation-aware function (form 1) that touches the exempt read's
 *   model or one of its parents — `findCaseInOrganization` clears
 *   `findCaseDocumentById`, because a document's organisation is its case's;
 * - a post-fetch `organizationId` comparison (form 3) in a function that calls
 *   the exempt read directly or touches the same model — the `const row = await
 *   find(id); if (row.organizationId !== acting) throw` shape.
 *
 * It is still not provenance. A chain that narrows the case and then reads a
 * document by an id it never checked against that case passes. What it no
 * longer does is let an unrelated read vouch for a leak.
 */
function narrowsFor(index: SourceIndex, chain: Set<string>, exempt: Node): boolean {
  const targets = withParents(modelsTouched(m_(index, exempt)));
  const calls = new RegExp(`\\b${exempt.fn}\\s*\\(`);
  for (const node of chain) {
    // The exempt function itself included: under a WHOLE-FILE exemption the
    // function that reads may narrow on its own (`findRecentAuditEntry`).
    const n = spelled(node);
    const source = m_(index, n);
    if (!source) continue;
    const touched = modelsTouched(source);
    const sameModel = [...touched].some((m) => targets.has(m));
    if (sameModel && organizationAware({ name: n.fn, source })) return true;
    if (
      COMPARES_ORGANIZATION.test(withoutComments(source)) &&
      (sameModel || calls.test(withoutComments(source)))
    ) {
      return true;
    }
  }
  return false;
}

interface Finding {
  readonly key: string;
  readonly exemption: string;
  /** The exempt function itself, for the checks that read its body. */
  readonly node: Node;
  readonly chain: Set<string>;
}

function measure() {
  const index = indexSource(REPO);
  const registries = exemptionKeys();
  const exact = new Set(registries.own.filter((k) => !k.endsWith("→ *")));
  const parent = new Set(registries.parent);
  const wholeFile = new Set(
    registries.own.filter((k) => k.endsWith("→ *")).map((k) => k.split(" → ")[0]!),
  );
  /** The exemption a node falls under, spelled as its registry spells it — or null. */
  const exemptionOf = (n: Node): string | null => {
    if (exact.has(n.key)) return n.key;
    if (parent.has(n.pathKey)) return n.pathKey;
    // A WHOLE-FILE exemption (`audit-log.repository.ts → *`) covers its writes
    // too, and every admin write reaches the audit write. The rule is about
    // reads, so only a function in that file that reads a model counts —
    // otherwise the list is a census of every write route.
    if (wholeFile.has(basename(n.file)) && READS.test(m_(index, n))) {
      return `${basename(n.file)} → *`;
    }
    return null;
  };

  // Admin route files by where they are mounted, not by folder: a moved
  // domain's admin routes sit in its own `routes/` (M70 T70.7). The folder
  // test stays for any file the admin groups reach by importing it.
  const mountedUnderAdmin = adminRouteFiles(REPO);
  const admin = routeRegistrations(REPO).filter(
    (r) => r.file.startsWith("src/routes/admin/") || mountedUnderAdmin.has(r.file),
  );
  let inline = 0;
  let reaching = 0;
  const findings: Finding[] = [];
  for (const route of admin) {
    if (!route.handler) {
      inline += 1;
      continue;
    }
    const routeFile = join(REPO, route.file);
    const target = index.imports.get(routeFile)?.get(route.handler);
    const chain = target
      ? reachedFunctions(index, target.file, target.name)
      : reachedFunctions(index, routeFile, route.handler);
    const under = [...chain]
      .map(spelled)
      .map((node) => ({ node, exemption: exemptionOf(node) }))
      .filter((r): r is { node: Node; exemption: string } => r.exemption !== null);
    if (under.length === 0) continue;
    reaching += 1;
    const routeKey = `${route.verb} ${route.file.replace("src/routes/admin/", "")} ${route.url}`;
    // Per NODE, then one finding per exemption: a whole-file exemption can be
    // reached through several functions, and one narrowed read must not vouch
    // for its unnarrowed neighbour.
    const open = new Map<string, Node>();
    for (const { node, exemption } of under) {
      if (!open.has(exemption) && !narrowsFor(index, chain, node)) open.set(exemption, node);
    }
    for (const [exemption, node] of open) {
      findings.push({ key: `${routeKey} → ${exemption}`, exemption, node, chain });
    }
  }
  return { index, registries, admin, inline, reaching, findings };
}

describe("an unscoped read an operator can reach says how the operator is kept in (#1065)", () => {
  const m = measure();

  it("measures a real population — a walk that found nothing would pass everything", () => {
    // `measurement-cross-check`. Every number here is a floor under something
    // that would otherwise fail by going quiet: the registry parse, the route
    // scan, the walk.
    expect(
      m.registries.own.length,
      "DELIBERATELY_UNSCOPED parsed to almost nothing",
    ).toBeGreaterThan(150);
    expect(
      m.registries.parent.length,
      "DELIBERATELY_UNNARROWED parsed to almost nothing",
    ).toBeGreaterThan(50);
    expect(m.admin.length, "the admin route scan found almost nothing").toBeGreaterThan(450);
    expect(m.reaching, "almost no admin chain reaches an exemption").toBeGreaterThan(120);
  });

  it("does not let the inline-handler blind spot grow in silence", () => {
    // 45 when this was written, 46 with `GET /admin/inventory/items/{serial}/warranty`
    // (#8: F-215), whose handler is inline like its sibling's and reaches the
    // operator's scope through `adminAccess(...)` in the service call. An inline arrow has no name to walk from, so
    // every one is a route this rule cannot see; the ceiling makes adding one a
    // decision rather than a drift.
    expect(m.inline).toBeLessThanOrEqual(47); // 47: F-299 — the member PATCH was always inline; it was read as a named handler by accident
  });

  /** The row that governs a finding: the route's own, else the exemption's. */
  const governing = (f: Finding): Row | undefined =>
    OPERATOR_REACHED[f.key] ?? BY_EXEMPTION[f.exemption];

  it("🔴 every admin chain that reaches an unscoped read and narrows nowhere is declared", () => {
    const undeclared = m.findings.filter((f) => !governing(f)).map((f) => f.key);
    expect(
      undeclared,
      "these admin routes reach an exempt read and nothing in the chain narrows by organisation " +
        "for that read's model. Either narrow the chain (a scoped sibling, `adminAccess`, a " +
        "post-fetch `organizationId` comparison), or declare the control that keeps an operator " +
        "inside their organisation — BY_EXEMPTION if it belongs to the function, " +
        "OPERATOR_REACHED if it belongs to this route",
    ).toEqual([]);
  });

  it("no declaration is stale — every row still governs a finding", () => {
    const live = new Set(m.findings.map((f) => f.key));
    expect(
      Object.keys(OPERATOR_REACHED).filter((k) => !live.has(k)),
      "the chain now narrows, or the route/exemption is gone. For a known-defect row that is " +
        "the fix landing: delete the row in the same commit",
    ).toEqual([]);
    const used = new Set(
      m.findings.filter((f) => !OPERATOR_REACHED[f.key]).map((f) => f.exemption),
    );
    expect(
      Object.keys(BY_EXEMPTION).filter((k) => !used.has(k)),
      "no admin route falls back to this row any more — every chain reaching the exemption " +
        "narrows, or has a route row of its own",
    ).toEqual([]);
  });

  it("an `access-check` names a function that is in EVERY chain it governs", () => {
    for (const f of m.findings) {
      const row = governing(f);
      if (row?.control !== "access-check") continue;
      expect.soft(row.via, `${f.key} is an access-check with no \`via\``).toBeTruthy();
      if (!row.via) continue;
      const names = new Set([...f.chain].map((n) => spelled(n).fn));
      const vias = typeof row.via === "string" ? [row.via] : [...row.via];
      expect
        .soft(
          vias.some((v) => names.has(v)),
          `${f.key}: none of ${vias.join(", ")} is reached from this route — the check the row ` +
            "names does not stand in front of this path",
        )
        .toBe(true);
    }
  });

  it("an `explicit-organization` exemption really takes and keys on the organisation", () => {
    for (const f of m.findings) {
      if (governing(f)?.control !== "explicit-organization") continue;
      const source = m.index.blocks.get(f.node.file)?.get(f.node.fn);
      expect.soft(source, `${f.key}: the exempt function's body was not found`).toBeTruthy();
      if (!source) continue;
      const code = withoutComments(source);
      const signature = code.slice(0, code.indexOf(")"));
      const body = code.slice(signature.length);
      // Taken as an argument, or carried on one (`actor.organizationId`) —
      // either way from the caller, which is the point: an organisation the
      // function looked up for itself would be the thing this rule is for.
      const params = [...signature.matchAll(/(\w+)\s*:/g)].map((p) => p[1]!);
      const carried = params.find((p) => new RegExp(`\\b${p}\\.organizationId\\b`).test(body));
      expect
        .soft(
          /\borganizationId\b/.test(signature) || carried !== undefined,
          `${f.exemption} does not take an organisationId, directly or on a parameter`,
        )
        .toBe(true);
      expect
        .soft(body, `${f.exemption} takes an organisationId and does not use it`)
        .toMatch(/\borganizationId\b/);
    }
  });

  it("a defect is a route's, and names its issue; every reason is long enough to be one", () => {
    for (const [key, row] of Object.entries(BY_EXEMPTION)) {
      // A function is not defective on every path at once; a known defect is
      // where it was PROVED, and a fix is per route.
      expect
        .soft(row.control, `${key}: a known-defect belongs in OPERATOR_REACHED`)
        .not.toBe("known-defect");
      expect
        .soft(row.reason.length, `${key}'s reason is too short to say anything`)
        .toBeGreaterThan(60);
    }
    for (const [key, row] of Object.entries(OPERATOR_REACHED)) {
      if (row.control === "known-defect")
        expect.soft(row.issue, `${key} names no issue`).toBeGreaterThan(0);
      expect
        .soft(row.reason.length, `${key}'s reason is too short to say anything`)
        .toBeGreaterThan(60);
    }
  });
});
