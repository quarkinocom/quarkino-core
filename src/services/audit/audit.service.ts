import type { OrgReach } from "../authz/org-reach.js";
import type { FastifyBaseLogger } from "fastify";
import type { Prisma } from "../../generated/prisma/client.js";
import {
  createAuditLog,
  findAuditLogInReach,
  listAuditLogs,
} from "../../repositories/audit/audit-log.repository.js";
import { NotFoundError } from "../../utils/app-error.js";
import { toAuditLogDTO } from "../../models/audit/audit-log.mappers.js";
import type { AuditLogListResult } from "../../models/audit/audit-log.types.js";
import { auditListContract } from "../../models/audit/audit-log.schemas.js";
import { pageMeta } from "../../utils/pagination.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { resolveAdminActors } from "../actor/actor.js";
import { listDateContext } from "../settings/report-settings.js";
import { composedDerived } from "../../modules/composed.js";
import {
  assertAuditAction,
  type AuditActionDefinition,
  type DeclaredAuditActionKey,
} from "./define.js";

/**
 * The canonical set of audited actions. Named `<target>.<verb>` so filtering by
 * a target-type prefix stays predictable. Add a constant here when you audit a
 * new mutation.
 */
export const AuditAction = {
  /**
   * A read that crossed organisation boundaries (M33 T33.5b AC3).
   *
   * Recorded on the READ, which is unusual and deliberate: every other entry
   * here records a write. A cross-organisation read is the one power on this
   * surface that leaves no other trace — the rows are unchanged, so without
   * this there is no way to answer "who looked at another tenant's data".
   */
  CrossOrganizationRead: "authz.cross_organization_read",
  /// M35 T35.2c — an item field was removed from a repeatable field-set while
  /// entries still held values in it. Only ever recorded on the FORCED path;
  /// the unforced one is refused, so an entry here means somebody chose it.
  ContentItemFieldRemoved: "content.item_field_removed",
  /// Wave 6 #825 — a content field's `key` was renamed while entries still held
  /// values under it, and the values were MOVED to the new address in the same
  /// transaction. Only ever recorded on the FORCED path; the unforced one is
  /// refused with the count, so an entry here means somebody was told the number
  /// and chose it. `entriesMoved` is in the metadata because "a rename was
  /// forced" says nothing about how much it touched.
  ContentFieldKeyRenamed: "content.field_key_renamed",
  /// M45 T45.3d — an assist action was invoked. One entry per invocation,
  /// recording the actor, the action, the target and what it cost. The FIELD
  /// NAMES sent are recorded and their values are not: the audit log has a
  /// wider readership than the people who may run the action.
  AssistInvoked: "assist.invoked",
  /// M45 T45.3c — an editor accepted a suggestion. Recorded separately from the
  /// invocation, because "a model proposed this" and "a person chose it" are
  /// different facts and only the second makes anybody answerable.
  AssistAccepted: "assist.accepted",
  /// M61 T61.7 — a reviewer approved a machine translation into the
  /// publishable, memory-feeding state. The approving is the supervisory act
  /// AC 6 separates from requesting, so it gets its own line.
  TranslationReviewApproved: "translation_review.approved",
  /// M61 T61.7 — a reviewer rejected one. The sister stays a marked draft;
  /// the record is what says the machine text was LOOKED AT and refused.
  TranslationReviewRejected: "translation_review.rejected",
  /// M45 T45.1a — an entry was duplicated. Recorded on the SOURCE, because
  /// "what was made from this" is the question asked of the original; each copy
  /// carries its own provenance columns (T45.1d).
  EntryDuplicated: "content.entry_duplicated",
  UserCreate: "user.create",
  UserUpdate: "user.update",
  UserEmailChange: "user.email_change",
  UserRoleChange: "user.role_change",
  UserAdminRoleChange: "user.admin_role_change",
  UserActivate: "user.activate",
  UserDeactivate: "user.deactivate",
  UserDelete: "user.delete",
  UserAddressDelete: "user.address_delete",
  /// M33 T33.1c — roles as data. The grant path is the attack surface, so every
  /// change to it is recorded; T33.1d adds the before/after grant sets.
  RoleCreate: "role.create",
  RoleUpdate: "role.update",
  RoleDelete: "role.delete",
  RoleCapabilitiesChange: "role.capabilities_change",
  UserRolesChange: "user.roles_change",
  /// M34 T34.1b — a support session started and ended.
  ImpersonationStart: "impersonation.start",
  ImpersonationStop: "impersonation.stop",
  /// M34 T34.1c — a support session tried something only the owner may do.
  ImpersonationDenied: "impersonation.denied",
  /// M34 #150 — a grant given an end date, or having it removed.
  UserRoleGrantExpiry: "user.role_grant_expiry",
  /// M34 T34.2a — an operator read somebody's live sessions.
  UserSessionsRead: "user.sessions_read",
  /// #547 T547.3b — a data export was collected, and a spent link re-presented.
  DataExportCollected: "data_export.collected",
  DataExportReplayed: "data_export.replayed",
  /// M34 T34.3a — an operator read somebody's security activity.
  UserActivityRead: "user.activity_read",
  /// M34 T34.2b — an operator ended one, or all, of somebody's sessions.
  UserSessionRevoke: "user.session_revoke",
  UserSessionsRevokeAll: "user.sessions_revoke_all",
  MembershipExpiry: "membership.expiry",
  /// #1121 — a remark was pinned to the top of its record, or lifted. The
  /// words stay the author's; the pin is the record's, so a colleague may move
  /// it, and every reader's first line changes — which is why it is audited.
  RemarkPin: "remark.pin",
  RemarkUnpin: "remark.unpin",
  /// #1106 — a storefront key was issued to an organisation, or revoked.
  StorefrontKeyCreate: "storefront_key.create",
  StorefrontKeyRevoke: "storefront_key.revoke",
  /// M34 #150 — the sweep removed a grant whose date had passed.
  GrantExpired: "authz.grant_expired",
  SettingCreate: "setting.create",
  SettingUpdate: "setting.update",
  SettingDelete: "setting.delete",
  /// M34 #153 — an organisation answered a setting differently, or stopped.
  SettingOverride: "setting.override",
  SettingOverrideClear: "setting.override_clear",
  CouponCreate: "coupon.create",
  CouponUpdate: "coupon.update",
  CouponDelete: "coupon.delete",
  ShippingCreate: "shipping.create",
  ShippingUpdate: "shipping.update",
  ShippingDelete: "shipping.delete",
  /// Wave 6 #905 — a carrier credential was WITHDRAWN. Its own action rather
  /// than a shape of `shipping.update`, because "which secrets did we stop
  /// holding, and who said so" is a question asked on its own, and a filter
  /// that has to read metadata to answer it is a filter nobody writes.
  /// The row names the carrier and the field. Never the value.
  ShippingCredentialRemove: "shipping.credential_remove",
  OrderStatusChange: "order.status_change",
  OrderRefund: "order.refund",
  /// M50 T50.5a (#278) — an order was frozen into a settled period, and the
  /// reversal of that. Both are audited and not only the reversal: "who closed
  /// this and when" is the question asked of a period, and answering it from
  /// the order's own columns would lose it the moment the order was reopened.
  OrderClose: "order.close",
  OrderReopen: "order.reopen",
  /// M50 T50.7 (#280) — who physically received the goods was recorded, or
  /// corrected. Audited as well as historied because the change history is
  /// readable only by whoever holds the order's history capability, and the
  /// question "who says they gave it to that person" is an investigator's.
  OrderHandover: "order.handover",
  /// M50 T50.6 (#284) — a coupon redemption was handed back. The entry carries
  /// the code and the reason, because the question asked of it later is "why
  /// does this campaign show one fewer use than orders sold".
  CouponReleased: "coupon.released",
  /// M55 T55.4c (#555) — a rulebook's draft was made live. The entry carries
  /// the rulebook and the version number, because "who decided this code is
  /// worth that much, and when" is the question asked of a promotion after the
  /// money has moved, and the version row itself only records WHO — not the
  /// act of swapping the pointer, which is what changed every code at once.
  CouponRulebookPublish: "coupon.rulebook_publish",
  /// M39 T39.1b — an operator opened a draft order, or gave up on one. The
  /// desk composes orders at negotiated prices for people who are not present,
  /// so who built what, and who abandoned it, is part of the record.
  /// M39 T39.1d — an operator searched the customer database from the desk.
  /// Recorded on the READ, like `CrossOrganizationRead` above and for the same
  /// reason: a customer search leaves no other trace, and "who looked up whom"
  /// is the only question that makes a PII search surface answerable for.
  OrderDeskCustomerSearch: "order_desk.customer_search",
  OrderDraftCreate: "order.draft_create",
  OrderDraftAbandon: "order.draft_abandon",
  /// M39 T39.1g — a draft became a real order on an operator's word, with the
  /// customer's consent recorded on their behalf. The single most consequential
  /// act at the desk, and the one an auditor asks about first.
  OrderDraftFinalise: "order.draft_finalise",
  /// M39 T39.2a/T39.2b — an operator put a line on an order that came from
  /// nobody's catalogue, at an amount they typed. An arbitrary-amount line is
  /// an arbitrary-money endpoint; the audit row carries the amount, the class
  /// and the reason.
  OrderFreeLineAdd: "order.free_line_add",
  /// M39 T39.3 — an operator set a price nobody published. Unbounded by the
  /// owner's decision (D39.1), so the audit row IS half the control: the amount
  /// before and after, and the reason, on every use.
  OrderAdjustment: "order.adjustment",
  OrderLineOverride: "order.line_override",
  /// M39 T39.1h — an operator dated a sale to a day that is not today, and an
  /// operator decided a customer hears nothing about their order. Both are
  /// small powers with large consequences: one moves revenue between reporting
  /// periods, the other makes a receipt not arrive.
  OrderBackdated: "order.backdated",
  OrderNotificationsSuppressed: "order.notifications_suppressed",
  /// M39 T39.4b/T39.4c — an operator kept a piece off the shelf for longer, let
  /// one go, or moved one from a customer's basket onto an order they are
  /// building. Every one of them decides who gets a one-of-one piece.
  HoldExtended: "reservation.extended",
  HoldReleased: "reservation.released",
  HoldConverted: "reservation.converted",
  /// M39 T39.5a/T39.5c — a bearer capability against money was minted or taken
  /// back, and an operator declared an order paid on their own word. The token
  /// is never in the row: the audit log has a wider readership than the people
  /// who may mint one.
  PaymentLinkMinted: "payment_link.minted",
  PaymentLinkRevoked: "payment_link.revoked",
  PaymentLinkUsed: "payment_link.used",
  OrderPaymentRecorded: "order.payment_recorded",
  /// #987 — an operator said a bank transfer arrived, or said it had not. Both
  /// are recorded and not only the confirm: a rejection is what sends a paying
  /// customer back to the start, and "who refused this receipt, and why" is the
  /// question asked of it afterwards. The reason is on the entry because the
  /// transaction row's own `reason` is what the payer is shown, not the audit.
  PaymentTransactionConfirmed: "payment_transaction.confirmed",
  PaymentTransactionRejected: "payment_transaction.rejected",
  /// M39 T39.1j — an operator changed an order after it was placed. Editing a
  /// settled financial record is where an order desk becomes an accounting
  /// liability, so the row carries the field-level diff and what the change
  /// left owing in each direction.
  OrderEdited: "order.edited",
  WalletAdjust: "wallet.adjust",
  // #942 — a REFUSED self-adjustment. Recorded because an attempt to mint
  // credit for oneself is the interesting event whether or not it lands, and
  // a refusal that leaves no row is a refusal nobody can review.
  WalletAdjustSelfRefused: "wallet.adjust_self_refused",
  WalletBackfill: "wallet.backfill",
  WalletCreate: "wallet.create",
  WalletStatusChange: "wallet.status_change",
  /// M80 T80.5 — what a wallet top-up is sold as: a product says how much credit a purchase is worth.
  WalletTopUpProductCreate: "wallet_top_up_product.create",
  WalletTopUpProductUpdate: "wallet_top_up_product.update",
  OrderWorkflowChange: "order_workflow.change",
  SubmissionStatusChange: "submission.status_change",
  NotificationChannelCreate: "notification_channel.create",
  NotificationChannelUpdate: "notification_channel.update",
  NotificationChannelDelete: "notification_channel.delete",
  NotificationChannelTest: "notification_channel.test",
  NotificationEventUpdate: "notification_event.update",
  /**
   * The three route mutations, each named (#765).
   *
   * They used to share `notification_event.update` with the plain event edit,
   * so an append, a removal, a reorder and "somebody switched this event off"
   * were one string in the log. A routing change decides which gateway a
   * customer's message leaves by and what it costs, and the next message uses
   * the new order without a restart — there is no deploy record to read
   * instead, so the log is the only account there is.
   */
  NotificationEventRouteAppend: "notification_event.route_append",
  NotificationEventRouteRemove: "notification_event.route_remove",
  NotificationEventRouteReorder: "notification_event.route_reorder",
  NotificationEventTest: "notification_event.test",
  /** A reminder switched, or its offsets or batch size set (#1333): both sides are in the row. */
  NotificationReminderUpdate: "notification_reminder.update",
  NotificationTemplateUpdate: "notification_template.update",
  NotificationTemplateReset: "notification_template.reset",
  NotificationTemplateTestSend: "notification_template.test_send",
  MenuCreate: "menu.create",
  MenuUpdate: "menu.update",
  MenuDelete: "menu.delete",
  MenuItemCreate: "menu_item.create",
  MenuItemUpdate: "menu_item.update",
  MenuItemDelete: "menu_item.delete",
  MenuItemReorder: "menu_item.reorder",
  ContentTypeConfigUpdate: "content_type.config_update",
  TaxonomyCreate: "taxonomy.create",
  TaxonomyUpdate: "taxonomy.update",
  TaxonomyDelete: "taxonomy.delete",
  TermCreate: "term.create",
  TermUpdate: "term.update",
  TermDelete: "term.delete",
  TermReorder: "term.reorder",
  // The gazetteer (M54 T54.4). Audited like any other reference data, and for a
  // sharper reason than most: moving a place moves what shipping zones match and
  // what a destination-gated coupon covers, so "who changed this and when" is
  // asked about a division the first time a quote comes out wrong.
  DivisionCreate: "division.create",
  DivisionUpdate: "division.update",
  DivisionMove: "division.move",
  DivisionReorder: "division.reorder",
  DivisionDelete: "division.delete",
  SpecFormCreate: "spec_form.create",
  SpecFormUpdate: "spec_form.update",
  SpecFormDelete: "spec_form.delete",
  SpecGroupCreate: "spec_group.create",
  SpecGroupUpdate: "spec_group.update",
  SpecGroupDelete: "spec_group.delete",
  SpecGroupReorder: "spec_group.reorder",
  SpecKeyCreate: "spec_key.create",
  SpecKeyUpdate: "spec_key.update",
  SpecKeyDelete: "spec_key.delete",
  SpecKeyReorder: "spec_key.reorder",
  EntrySpecUpdate: "entry_spec.update",
  EntryRollback: "entry.rollback",
  EntryRestore: "entry.restore",
  EntrySchedule: "entry.schedule",
  TranslationWrite: "translation.write",
  SaleRulesUpdate: "sale_rules.update",
  /// M80 T80.15 — documents a person accepts: the document, a draft's text, and the publish that fixes it.
  TermsDocumentCreate: "terms_document.create",
  TermsDocumentUpdate: "terms_document.update",
  TermsVersionWrite: "terms_version.write",
  TermsVersionPublish: "terms_version.publish",
  CurrencyCreate: "currency.create",
  CurrencyUpdate: "currency.update",
  ExchangeRateCreate: "exchange_rate.create",
  TaxClassWrite: "tax_class.write",
  TaxZoneWrite: "tax_zone.write",
  TaxRateWrite: "tax_rate.write",
  CustomerTaxProfileWrite: "customer_tax_profile.write",
  VatIdConfirm: "vat_id.confirm",
  EntryPriceWrite: "entry_price.write",
  CustomerGroupWrite: "customer_group.write",
  /// M38 T38.3a — the reason vocabulary a stock movement is filed under.
  StockReasonWrite: "stock_reason.write",
  /// #1280 — a unit's low-stock and stop-sell thresholds, before and after.
  ProductUnitThresholdsWrite: "product_unit.thresholds",
  /// M79 T79.3 — a variant created (or the product's own unit promoted to
  /// one), edited with both sides of what changed, and retired with its reason.
  ProductUnitCreate: "product_unit.create",
  ProductUnitWrite: "product_unit.write",
  ProductUnitRetire: "product_unit.retire",
  CustomerGroupAssign: "customer_group.assign",
  PriceListWrite: "price_list.write",
  CampaignWrite: "campaign.write",
  /// M36 T36.1d — an upload policy IS a security boundary, so changing one is
  /// as auditable as a permission grant. The row carries the before/after
  /// limits, which is what makes a LOOSENED limit traceable rather than merely
  /// recorded: "somebody edited the policy" does not say which way.
  UploadPolicyCreate: "upload_policy.create",
  UploadPolicyUpdate: "upload_policy.update",
  UploadPolicyDelete: "upload_policy.delete",
  /// M36 T36.2c — an asset deleted while records still used it. Only ever
  /// recorded on the FORCED path; the unforced one is refused, so an entry here
  /// means somebody chose it. The same shape as `content.item_field_removed`.
  MediaForceDeleted: "media.force_deleted",
  /// M37 T37.5b — a registered purge ran, and this is how much it took. The
  /// count is recorded rather than only logged: "what did the sweep take last
  /// Tuesday" is a question a log line that rotated away cannot answer.
  RetentionPurge: "retention.purge",
  /// M37 T37.4a — an operational label was created or deleted. A delete records
  /// how many marks went with it, because that count cannot be recovered after.
  LabelWrite: "label.write",
  /// M37 T37.2b — somebody attested that a timeline step really happened.
  /// Confirmation is a claim of responsibility, so it is recorded like a grant.
  TimelineNodeConfirm: "timeline_node.confirm",
  /// M46 T46.3c — a preview link was minted, or every outstanding one for an
  /// entry was revoked. A mint DELEGATES the ability to read unpublished
  /// content to whoever ends up holding the URL, which makes it a grant rather
  /// than a read — and "who shared this draft" has no other answer. The token
  /// itself is never recorded; the audit log has a wider readership than the
  /// people who may mint one.
  PreviewTokenMinted: "entry.preview_token_minted",
  PreviewTokensRevoked: "entry.preview_tokens_revoked",
  /// M46 T46.2a — a layout template applied over an existing composition with
  /// `mode=replace`, which DISCARDS what was there. Only ever recorded on the
  /// destructive path; the unmoded one is refused, so an entry here means
  /// somebody chose it. The same shape as `media.force_deleted`, deliberately:
  /// "somebody applied a template" does not say that a page was thrown away.
  LayoutReplaced: "layout.replaced",
  // M52 T52.9 — a row copied from another page, with the source it came from.
  // The audit row is where "where did this come from" is answerable: M37's
  // `ChangeRecord` tracks column changes on `Entry`, and a composition change
  // moves no tracked column.
  LayoutRowCopied: "layout.row_copied",
  /**
   * M43 T43.1e — an UNSCOPED report was run: an aggregate over everything the
   * instance holds, taken by a caller whose other reads are narrowed.
   *
   * Recorded on the READ for the same reason `CrossOrganizationRead` is: the
   * rows are unchanged, so there is otherwise no trace that a total over the
   * whole shop was taken, or by whom.
   */
  ReportUnscopedRun: "report.unscoped_run",
  /// M47 T47.1a — an operator decided a collected broken URL is not worth
  /// fixing, or changed their mind. Audited because it is a judgement about
  /// what the site is allowed to stop noticing.
  NotFoundDismiss: "not_found.dismiss",
  NotFoundRestore: "not_found.restore",
  /// M47 T47.1b — a redirect was created, changed or removed. Audited because
  /// a redirect decides where a visitor is SENT: it is the one editorial record
  /// in this codebase that can point at another origin, so who pointed it there
  /// has to be answerable.
  RedirectCreate: "redirect.create",
  RedirectUpdate: "redirect.update",
  RedirectDelete: "redirect.delete",
  /// M47 T47.2a — a short link was created, changed or removed. Audited for
  /// the reason a redirect is: it sends somebody somewhere, and a short link
  /// to a not-yet-public page is a capability rather than a convenience.
  LinkCheckStart: "link_check.start",
  ShortLinkCreate: "short_link.create",
  ShortLinkUpdate: "short_link.update",
  ShortLinkDelete: "short_link.delete",
  /// M47 T47.3a/T47.3d — an address or range was blocked, or a block was
  /// lifted. Both are audited with the actor, and the automatic ones with no
  /// actor at all: "the system did this" is a fact somebody has to be able to
  /// establish months later when an affected customer asks.
  IpBlockCreate: "ip_block.create",
  IpBlockLift: "ip_block.lift",
  /// M42 T42.1f — the four points of one export's life, audited separately
  /// because they answer different questions. REQUESTED is who asked and for
  /// what; COMPLETED is how many rows actually left; DOWNLOADED is who
  /// collected it, and there can be several; PURGED is that the copy is gone.
  ///
  /// Collapsing them into one entry would lose the two that matter most in an
  /// investigation: an export requested and never collected is a different
  /// event from one collected three times by two people.
  TransferRequested: "transfer.requested",
  TransferCompleted: "transfer.completed",
  TransferDownloaded: "transfer.downloaded",
  TransferFilePurged: "transfer.file_purged",
  /// The disclosure itself, recorded SEPARATELY from the request that carried
  /// it (T42.1d AC4). An export including columns that identify a person is
  /// not merely an export with a flag set — it is the act a supervisory
  /// authority asks about, and it should be findable by action rather than by
  /// filtering every export on a boolean.
  TransferPersonalDisclosure: "transfer.personal_disclosure",
  /// #814 — a file of records left the building on a single request, with no
  /// transfer job behind it to carry the record.
  ///
  /// ONE action rather than the two `transfer.*` uses, and the difference is
  /// real: an export job's columns are chosen per request, so whether it
  /// disclosed personal data is a property of that run and deserves its own
  /// entry. These endpoints have a FIXED column set that has always carried
  /// email addresses and names, so a second "disclosure" row would be a
  /// duplicate of the first every single time, and "findable by action" — the
  /// property D42.4 wanted — already holds, because this action never means
  /// anything else.
  BulkExportTaken: "bulk_export.taken",
  /// M56 T56.5 (#379) — an operator's exports crossed the volume threshold in
  /// the rolling period. Recorded even though nothing was refused, because the
  /// owner chose a SOFT ceiling: the entry, and the alert beside it, ARE the
  /// control. It doubles as the alert's dedupe record — its `periodStamp` is
  /// what makes "once per operator per period" a fact somebody can look up
  /// rather than a promise the sender keeps in memory.
  ExportQuotaExceeded: "export_quota.exceeded",
  /// M56 T56.6 (#226) — somebody searched the change history by value.
  ///
  /// The tool is a forensics tool, so its own use is a thing to be able to
  /// account for. The entry names the caller, the target type and the FIELD and
  /// never the value searched for: an audit log that recorded the search terms
  /// of a forensic tool would become a second copy of the thing being
  /// investigated, readable by everyone who may read the audit log.
  HistorySearched: "history.searched",
  /// M48 T48.1a — the plan catalogue. Audited because a plan decides what a
  /// customer is entitled to AND what they are charged: widening a plan's
  /// entitlements grants access to everybody already holding it, without a
  /// single subscription being touched.
  MembershipPlanCategoryCreated: "membership_plan_category.create",
  MembershipPlanCategoryDeleted: "membership_plan_category.delete",
  /// M52 T52.3/T52.4/T52.5 — curated rails. Reordering gets its own line rather
  /// than riding on `update`: rearranging what a storefront shows first is the
  /// act an operator will be asked about, and folding it into a generic update
  /// would make "who moved this to the top" unanswerable.
  CollectionCreated: "collection.create",
  CollectionUpdated: "collection.update",
  CollectionDeleted: "collection.delete",
  CollectionMemberAdded: "collection.member_added",
  CollectionMemberRemoved: "collection.member_removed",
  CollectionReordered: "collection.reorder",
  MembershipPlanCreated: "membership_plan.create",
  MembershipPlanUpdated: "membership_plan.update",
  MembershipPlanDeleted: "membership_plan.delete",
  /// M48 T48.1d — a membership given away, and taken back. Audited on BOTH
  /// ends and with the reason, because this is the path with no order behind
  /// it: nothing else in the record says why somebody has access they did not
  /// pay for, or why it stopped.
  MembershipGranted: "subscription.grant",
  MembershipRevoked: "subscription.revoke",

  /// #803 — an administrator asked for a password reset, and completed one.
  ///
  /// Two entries and not one. A request is somebody claiming to be this account
  /// from an unauthenticated endpoint; a completion is somebody who read the
  /// mailbox. Collapsing them would lose the only distinction that matters
  /// afterwards — whether the mail was reached — and requests with no completion
  /// are exactly the pattern worth looking at.
  ///
  /// A request for an address with NO eligible admin writes nothing: there is no
  /// subject to attach it to, and inventing one would make the audit log answer
  /// a question the endpoint refuses to answer.
  AccountPasswordResetRequest: "account.password_reset.request",
  AccountPasswordResetComplete: "account.password_reset.complete",

  // --- #1071: written for years, declared for the first time ---------------
  //
  // `RecordAuditEntry.action` was typed `string`, so this registry was a
  // CONVENTION rather than a constraint, and 27 actions were being written that
  // it never declared — roughly one call site in six. Three of them gate a
  // customer's own security feed: `/me/security/log` filters on the action
  // names, so an entry the registry does not know about is an entry the person
  // it happened to cannot see.
  //
  // They are declared here in the order they were found, with their existing
  // string values kept EXACTLY — renaming one would orphan every row already
  // written under it, which is the one thing an audit log must never do.
  //
  // The field is typed below now, so the next one is a compile error.
  AccountTwoFactorEnable: "account.2fa.enable",
  AccountTwoFactorDisable: "account.2fa.disable",
  AccountTwoFactorRecoveryRegenerate: "account.2fa.recovery_regenerate",
  BulkEntriesTranslate: "bulk.entries.translate",
  CaseAssigned: "case.assigned",
  CaseStatusChanged: "case.status_changed",
  CaseDocumentUploaded: "case_document.uploaded",
  CaseDocumentDeleted: "case_document.deleted",
  CaseDocumentDownloaded: "case_document.downloaded",
  CaseDocumentTokenMinted: "case_document.token_minted",
  ContentTranslationCreated: "content.translation_created",
  ContentTranslationLinked: "content.translation_linked",
  ContentTranslationUnlinked: "content.translation_unlinked",
  ExportDestinationCreate: "export_destination.create",
  ExportDestinationUpdate: "export_destination.update",
  ExportDestinationDelete: "export_destination.delete",
  ExportScheduleCreate: "export_schedule.create",
  ExportScheduleDelete: "export_schedule.delete",
  UgcCreated: "ugc.created",
  UgcEdited: "ugc.edited",
  UgcDeleted: "ugc.deleted",
  UgcReported: "ugc.reported",
  UgcModerated: "ugc.moderated",
  UgcAdminReplied: "ugc.admin_replied",
  UgcPrivacyChanged: "ugc.privacy_changed",
  UgcProfileModerated: "ugc.profile_moderated",
  UgcAttachmentUploaded: "ugc.attachment_uploaded",
  // Reached through a ternary rather than a literal property, which is why the
  // first sweep for `action: "…"` did not see them. The TYPE does.
  ExportScheduleEnable: "export_schedule.enable",
  ExportScheduleDisable: "export_schedule.disable",
  FeatureEnabled: "feature.enabled",
  FeatureDisabled: "feature.disabled",
  /**
   * A recipe applied, failed or taken back (M71 T71.8). The actor is the
   * system, and the target the application, whose id is also the history
   * batch of every row the recipe wrote.
   */
  RecipeApplied: "recipe.applied",
  RecipeFailed: "recipe.failed",
  RecipeRemoved: "recipe.removed",
  /**
   * An outside identity of an account (M81 T81.11). The target is the account;
   * the metadata names the provider and never the provider's id for the
   * person, which is personal. A hand-off is the single-use code a module
   * asked for and the session somebody exchanged it for.
   */
  IdentityLinked: "identity.linked",
  IdentityUnlinked: "identity.unlinked",
  IdentityPhoneAttached: "identity.phone_attached",
  IdentityHandoffIssued: "identity.handoff_issued",
  IdentityHandoffUsed: "identity.handoff_used",
  /**
   * One account was absorbed into another (M81 T81.12). The target is the
   * surviving account; the metadata names both, who decided and why, what
   * moved by model, and what each merge step reported. Written inside the
   * merge's transaction: a merge is never committed without it.
   */
  UserAbsorbed: "user.absorbed",
  /**
   * A service client and its keys (M81 T81.13). The target is the client; the
   * metadata names it by its slug and a key by its PREFIX, which is public.
   * A key's secret is in no entry: it is in the one response that issued it.
   */
  ServiceClientCreated: "service_client.created",
  ServiceClientUpdated: "service_client.updated",
  ServiceClientKeyIssued: "service_client.key_issued",
  ServiceClientKeyRevoked: "service_client.key_revoked",
  /**
   * A broadcast (M81 T81.17). The target is the broadcast. `broadcast.sent`
   * names the audience by its key and parameters and holds its count when it
   * was sent, the channel and the class: who was written to, by whose
   * decision, is answerable from this entry alone. A preview is recorded too:
   * it is a real message, and on a metered channel a billed one.
   */
  BroadcastCreated: "broadcast.created",
  BroadcastUpdated: "broadcast.updated",
  BroadcastPreviewed: "broadcast.previewed",
  BroadcastSent: "broadcast.sent",
  BroadcastCancelled: "broadcast.cancelled",
  /**
   * A customer set a password, replaced it, or removed it (M81 T81.14). Three
   * entries, because they are three different things to find afterwards: an
   * account that gained a way in, one whose way in changed hands, and one
   * that went back to codes. None carries the password, its hash or its
   * length: the entry records that it happened, from where, and how many
   * other sessions it ended.
   */
  AccountPasswordSet: "account.password.set",
  AccountPasswordChange: "account.password.change",
  AccountPasswordRemove: "account.password.remove",
  /// #1347 — the images of one value of a product's option, before and after.
  /// Appended: a value's place is pinned (`audit-action-slots.test.ts`).
  ProductOptionMediaWrite: "product_option_media.write",
  /**
   * A webhook subscription (#1246). The target is the subscription; the
   * metadata names its receiver by HOST and never by the whole URL, which may
   * carry the receiver's token, and holds no secret: a secret is in the one
   * response that made it.
   */
  WebhookSubscriptionCreated: "webhook_subscription.created",
  WebhookSubscriptionUpdated: "webhook_subscription.updated",
  WebhookSubscriptionDeleted: "webhook_subscription.deleted",
  /**
   * A subscription's secret rotated, a delivery sent again, a test event sent
   * (#1246 T6). The target is the subscription, as above; a re-send's and a
   * test's metadata name the delivery and its event, never the payload. A
   * rotation's holds neither secret, only whether the old one stopped at once.
   */
  WebhookSecretRotated: "webhook_subscription.secret_rotated",
  WebhookDeliveryResent: "webhook_subscription.delivery_resent",
  WebhookTestSent: "webhook_subscription.test_sent",
  /**
   * A payment method — the row that holds a gateway's credentials — was made,
   * changed, moved to the trash or brought back (#1468). The metadata names
   * the FIELDS that changed, and for credentials only that they were replaced:
   * the audit log has a wider readership than the people who may set a key.
   */
  PaymentMethodCreate: "payment_method.create",
  PaymentMethodUpdate: "payment_method.update",
  PaymentMethodTrash: "payment_method.trash",
  PaymentMethodRestore: "payment_method.restore",
  /**
   * A failed background job put back on its queue (D9 of #1470). The target is
   * the queue; the metadata names the job and how often it had been tried, and
   * never its data.
   */
  QueueJobRetried: "queue.job_retried",
  /**
   * A stocktake was opened, counted into, closed or walked away from (D5 of
   * #1470). The target is the stocktake; its lines hold the figures, and the
   * movements a close wrote name it.
   */
  StocktakeOpened: "stocktake.opened",
  StocktakeCounted: "stocktake.counted",
  StocktakeCompleted: "stocktake.completed",
  StocktakeAbandoned: "stocktake.abandoned",
  /**
   * A return reason's rules changed, with both sides of the change, and a claim
   * an operator opened for a customer, by its number and its order (D6 of
   * #1470).
   */
  ClaimReasonCreate: "claim_reason.create",
  ClaimReasonUpdate: "claim_reason.update",
  ClaimReasonDelete: "claim_reason.delete",
  ClaimRaisedAtDesk: "claim.raised_at_desk",
  /**
   * An asset's alt text, title, caption or folder was edited (#1470). The
   * metadata names the fields, never the texts.
   */
  MediaMetadataUpdate: "media.metadata_update",
  /**
   * An operator asked for a page of an invoice or credit note to be rendered,
   * or a failed one to be tried again (#1470). Recorded only when work was
   * queued. The document is not changed by it.
   */
  FiscalDocumentRenderRequested: "fiscal_document.render_requested",
  /**
   * An operator deleted a tax zone that no rate named (#1470). The key is the
   * target; a zone a rate names, or the default one, is refused and writes none.
   */
  TaxZoneDelete: "tax_zone.delete",
  /**
   * The account holder added or removed a passkey (F-009): a second factor,
   * audited as turning the authenticator on or off is.
   */
  AccountPasskeyAdd: "account.passkey.add",
  AccountPasskeyRemove: "account.passkey.remove",
  /** An operator moved or removed an account's phone (F-068); `{ from, to }`. */
  UserPhoneChange: "user.phone_change",
  /** Money received by hand was given back by hand (F-101), with the reason. */
  OrderPaymentReturned: "order.payment_returned",
  /** An external model vendor was configured, changed or removed (F-226). */
  AutomationProviderCreate: "automation_provider.create",
  AutomationProviderUpdate: "automation_provider.update",
  AutomationProviderDelete: "automation_provider.delete",
  /// F-175 — an option was removed from a content field while entries still held
  /// it. Only recorded on the FORCED path; the values stay in the entries.
  ContentFieldOptionRemoved: "content.field_option_removed",
  /** An operator deleted a tax rate (F-213); its name, class and zone are kept here. */
  TaxRateDelete: "tax_rate.delete",
  /** An operator opened a file a visitor attached to a lead (F-222). */
  FormSubmissionFileDownloaded: "form_submission.file_downloaded",
  /// F-039: who runs a company, and who is in it. An invitation is recorded by
  /// its id and role, never by the address it was sent to.
  OrganizationCreate: "organization.create",
  OrganizationUpdate: "organization.update",
  OrganizationDelete: "organization.delete",
  OrganizationMemberRoleChange: "organization.member_role_change",
  OrganizationMemberStatusChange: "organization.member_status_change",
  OrganizationMemberRemove: "organization.member_remove",
  OrganizationInvitationCreate: "organization.invitation_create",
  OrganizationInvitationRevoke: "organization.invitation_revoke",
  OrganizationInvitationAccept: "organization.invitation_accept",
  /** F-039: an operator put a recorded value back. Which fields, never the values. */
  HistoryRestore: "history.restore",
  /** F-040: an operator decided what became of a refund the gateway never answered. */
  RefundAttemptResolve: "refund_attempt.resolve",
  /** F-040: an operator approved or rejected a case's document. */
  CaseDocumentReviewed: "case_document.reviewed",
  /** F-040: a previewed file was written into the instance. */
  ImportApply: "import.apply",
  /** An operator recorded a step on a record's timeline (F-231). */
  TimelineNodeRecord: "timeline_node.record",
  /** An operator recorded use of a member's allowance (F-151): amount, reason and key. */
  MembershipUsageRecorded: "subscription.usage",
  /** An operator deleted a report note, with the answers under it (F-572): how many, never the words. */
  ReportAnnotationDelete: "report_annotation.delete",
  /** An operator added a glossary term (F-319): the revision it moved from and to. */
  GlossaryTermCreate: "glossary_term.create",
  GlossaryTermUpdate: "glossary_term.update",
  GlossaryTermDelete: "glossary_term.delete",
  GlossaryTermImport: "glossary_term.import",
  /** An operator removed a person's lost second step (F-277): what was there, by count. */
  UserSecondFactorRemove: "user.second_factor_remove",
  /** An operator deleted a remark with the answers under it: how many, never the words. */
  RemarkDelete: "remark.delete",
  /** An operator ran every registered purge now (#134): how many rows went, per job in the metadata. */
  RetentionPurgeNow: "retention.purge_now",
  /** An operator moved a unit's stock from one location to another (#132): both ends and the quantity. */
  StockTransfer: "stock.transfer",
  /** A claim moved from one state to another: who moved it, the two states, and the note given (F-520). */
  ClaimMoved: "claim.moved",
  /** An operator widened a content field's type (F-343): from, to, and how many entries and versions were rewritten. */
  ContentFieldWidened: "content.field_widened",
  /** An operator put a failed or kept messenger update back in its chat's queue (F-545). */
  ChatBotUpdateRetried: "chat_bot.update_retried",
  /** An operator closed a failed or kept messenger update as settled (F-545). */
  ChatBotUpdateSettled: "chat_bot.update_settled",
  /** An operator deleted a file from the library (F-406): its name, and whether it was forced. */
  MediaDeleted: "media.deleted",
  /** An operator moved or cleared an image's focal point (F-412): before and after. */
  MediaFocalPointSet: "media.focal_point_set",
  /** An operator set or cleared a video's poster (F-412): before and after. */
  MediaPosterSet: "media.poster_set",
  /** A block was added to, changed on, reordered within or removed from an entry's page (F-374): the entry, the block, and the data before and after. */
  EntryBlockWrite: "entry_block.write",
  /** A row of an entry's layout was removed (F-398): the entry, the row and how many blocks went with it. */
  EntryRowWrite: "entry_row.write",
  /** An operator made, changed, published or deleted a form, or a question of its vocabulary (#20). */
  FormCreate: "form.create",
  FormUpdate: "form.update",
  /** A form's status moved to PUBLISHED: the one change that opens it to the public. Before and after in the metadata. */
  FormPublish: "form.publish",
  FormDelete: "form.delete",
  FormFieldCreate: "form_field.create",
  FormFieldUpdate: "form_field.update",
  FormFieldDelete: "form_field.delete",
  /** An operator deleted a tax class nothing named (#20). */
  TaxClassDelete: "tax_class.delete",
  /** An operator configured a storage location in the panel (#158): its settings, never the credential. */
  StorageLocationCreated: "storage_location.created",
  /** An operator changed a storage location (#158): each field from and to; a new credential only as its fingerprint. */
  StorageLocationUpdated: "storage_location.updated",
  /** An operator removed a storage location that held nothing (#158). */
  StorageLocationDeleted: "storage_location.deleted",
  /** An operator tested a storage location (#158): which step failed, if one did. */
  StorageLocationTested: "storage_location.tested",
  /** An operator chose where private files and generated files go (#158): before and after. */
  StoragePrivateLocationSet: "storage.private_location_set",
  /** An operator minted a signed link to a private file (#158 E): the variant and when it ends. */
  MediaPrivateLinkMinted: "media.private_link_minted",
  /** A private file was downloaded through a signed link (#158 E), in the name of whoever minted it. */
  MediaPrivateLinkDownloaded: "media.private_link_downloaded",
  /** An operator opened a customer's payment receipt (#158 E). */
  PaymentReceiptOpened: "payment_receipt.opened",
  /** An operator asked for a migration between storage locations (#158 C): source, target, dry run, activate. */
  StorageMigrationStarted: "storage_migration.started",
  /** An operator asked a migration to stop (#158 C). */
  StorageMigrationCancelled: "storage_migration.cancelled",
  /** A migration ended (#158 C), in the name of whoever started it: its status, its counts, what it activated. */
  StorageMigrationFinished: "storage_migration.finished",
  /** An operator asked for the source's copies of a completed migration to be removed (#158 C). */
  StorageSourceDeletionRequested: "storage_migration.source_deletion_requested",
  /** The source's copies were removed (#158 C): how many, and how many were kept because a row still names them. */
  StorageSourceDeleted: "storage_migration.source_deleted",
  /** An operator chose where reads go when an object is missing at its location (#158 B): before and after. */
  StorageFallbackSet: "storage.fallback_set",
  /** An operator chose where writes are repeated (#158 B): before and after. */
  StorageMirrorSet: "storage.mirror_set",
  /** An operator asked for a division pack to be installed, updated or uninstalled: the pack and the version. */
  DivisionPackRequested: "division_pack.requested",
  /** A division pack's job ended, in the name of whoever asked: the version, its counts, or why it failed. */
  DivisionPackFinished: "division_pack.finished",
  /** #181 — an organisation's team was made, changed or deleted: what changed. */
  DepartmentCreate: "department.create",
  DepartmentUpdate: "department.update",
  DepartmentDelete: "department.delete",
  /** #181 — a person was put on a team, made or unmade its lead, or taken off it. */
  DepartmentMemberAdd: "department.member_add",
  DepartmentMemberUpdate: "department.member_update",
  DepartmentMemberRemove: "department.member_remove",
  /// #20 D14 (D-012 C) — an operator set or replaced one catalogue message, or removed theirs.
  MessageOverrideSet: "message_override.set",
  MessageOverrideRemoved: "message_override.removed",
  /** #181 B2 — accepting an invitation with a role, or a member's change, opened `/admin` to the account. */
  AccountAdminReachGranted: "account.admin_reach_granted",
  /** #181 B2 — the account's last reason to reach `/admin` ended: why. */
  AccountAdminReachRevoked: "account.admin_reach_revoked",
  /** #182 C5b — an operator wrote to a conversation: a public reply or an internal note (never its text). */
  HelpdeskMessagePosted: "helpdesk.message.posted",
  /** #182 C5b — the author changed their own note within its ten minutes. */
  HelpdeskNoteEdited: "helpdesk.message.edited",
  /** #182 C5b — a moderator took a message's text away for good, with the reason. */
  HelpdeskMessageRedacted: "helpdesk.message.redacted",
  /** #182 C5b — a conversation was taken by its new owner. */
  HelpdeskConversationClaimed: "helpdesk.conversation.claimed",
  /** #182 C5b — a conversation went back to its team's queue: given back, or taken away. */
  HelpdeskConversationReleased: "helpdesk.conversation.released",
  /** #182 C5b — a conversation was given to somebody, or moved to another team. */
  HelpdeskConversationAssigned: "helpdesk.conversation.assigned",
  /** #182 C5b — a conversation's tags changed: before and after. */
  HelpdeskConversationUpdated: "helpdesk.conversation.updated",
  /** #182 C5b — an operator started or stopped following a conversation. */
  HelpdeskConversationFollowed: "helpdesk.conversation.followed",
  HelpdeskConversationUnfollowed: "helpdesk.conversation.unfollowed",
  /** #182 C5b — a conversation was marked spam, or the mark was taken off. */
  HelpdeskConversationSpamMarked: "helpdesk.conversation.spam_marked",
  /** #182 C5b (D-011 §8.3) — `helpdesk:oversee@all_orgs` wrote into another organisation's conversation. */
  HelpdeskConversationIntervened: "helpdesk.conversation.intervened",
  /** #182 C5b — an operator opened a ticket on a requester's behalf. */
  HelpdeskTicketCreated: "helpdesk.ticket.created",
  /** #182 C5b — an operator changed a ticket's status, priority or subject: before and after. */
  HelpdeskTicketUpdated: "helpdesk.ticket.updated",
  /**
   * A sign-in code was issued for a number on `SMS_TEST_NUMBERS`, or a sign-in
   * was made by one: no text was sent, the code is the number's fixed one.
   * Never written in production, which refuses the list at boot. The target
   * is the challenge; the metadata says which step, never the number or code.
   */
  AuthOtpTestNumber: "auth.otp.test_number",
  /** #222 — a draft broadcast removed. One that was sent is never removed. */
  BroadcastDeleted: "broadcast.deleted",
  /**
   * #252 — a new number put in force by an operator for a person who lost
   * theirs, with the reason, and without the code a change otherwise waits for.
   */
  UserPhoneOverride: "user.phone_override",
  /// The gift wrapping a shop offers, and its prices: a price written here is
  /// what every basket that chooses the option is then charged.
  GiftPackagingOptionCreated: "gift_packaging_option.create",
  GiftPackagingOptionUpdated: "gift_packaging_option.update",
  GiftPackagingOptionDeleted: "gift_packaging_option.delete",
  /** #182 C8 — how a department routes its helpdesk queue changed: the strategy before and after. */
  HelpdeskDepartmentSettingsUpdated: "helpdesk.department_settings.updated",
  /** #182 C12 — the retention backstop purged an organisation's open guest conversations, silent past the window: how many. */
  HelpdeskGuestBackstopPurged: "helpdesk.conversations.backstop_purged",
  /** #182 C11 — a shared canned reply was written, changed or deleted (a personal one is its owner's and not audited). */
  HelpdeskCannedReplyCreated: "helpdesk.canned_reply.created",
  HelpdeskCannedReplyUpdated: "helpdesk.canned_reply.updated",
  HelpdeskCannedReplyDeleted: "helpdesk.canned_reply.deleted",
  /** #182 C11 — an operator sent a guest a new link to their ticket, which ended the older ones. */
  HelpdeskGuestLinkReissued: "helpdesk.guest_link.reissued",
  /** #183 D2 — an operator created a chat widget: its name, identity mode and sites. */
  HelpdeskWidgetCreated: "helpdesk.widget.created",
  /** #183 D2 — a chat widget changed: each field before and after, and whether its config did. */
  HelpdeskWidgetUpdated: "helpdesk.widget.updated",
  /** #183 D2 — a chat widget was revoked, for good: its key. */
  HelpdeskWidgetRevoked: "helpdesk.widget.revoked",
  /** #183 D2 — a chat widget's signing secret was made anew. Never the secret. */
  HelpdeskWidgetSecretRotated: "helpdesk.widget.secret_rotated",
  /** #183 D2 — a signed-in person's widget visitor was linked to their account: how many conversations came with it. */
  HelpdeskVisitorLinked: "helpdesk.visitor.linked",
  /** #183 D6 — an operator ended a live chat: which session, and whether it was missed. */
  HelpdeskChatEnded: "helpdesk.chat.ended",
  /** #183 D6 — a live chat was handed to another agent or team: the places and the session's states, never the note. */
  HelpdeskConversationTransferred: "helpdesk.conversation.transferred",
  /** #183 D6 — a chat became a ticket on the same conversation: its number, and the session it ended. */
  HelpdeskConversationConvertedToTicket: "helpdesk.conversation.converted_to_ticket",
  /** #183 D9 — an operator banned a widget visitor: the ban, what it covers and until when. Never a digest. */
  HelpdeskVisitorBanned: "helpdesk.visitor.banned",
  /** #183 D9 — an operator lifted a visitor's ban. */
  HelpdeskVisitorUnbanned: "helpdesk.visitor.unbanned",
  /** #183 — a lead set an operator's own chat limit in the organisation: before and after (null: the team's). */
  HelpdeskOperatorChatLimitUpdated: "helpdesk.operator.chat_limit_updated",
  /// #205 (D-014) — a rotated refresh token was presented again: after its
  /// window, which ended the session, and inside it, which was answered.
  SessionReuseEnded: "account.session.reuse_ended",
  SessionReuseAnswered: "account.session.reuse_answered",
  /** #348 — a wallet's balance was set to its ledger's sum: from what, to what. */
  WalletBalanceCorrected: "wallet.balance_corrected",
  /** #341: a layout template was made, captured from a page, changed or deleted. */
  LayoutTemplateWrite: "layout_template.write",
  /** #341: a stock location was added, renamed, retired or brought back. */
  StockLocationWrite: "stock_location.write",
  /** #190: an administrator was given a one-time password from the server's console. */
  AccountPasswordResetConsole: "account.password_reset.console",
  /** #274: an operator stopped a running import. */
  ImportCancel: "import.cancel",
  /** #349 — an export schedule was pointed at another destination. */
  ExportScheduleRetarget: "export_schedule.retarget",
  /** An operator unsubscribed somebody who asked them to; `metadata.reason` says why. */
  NewsletterSubscriberUnsubscribe: "newsletter_subscriber.unsubscribe",
  /** An operator asked for a file's malware check again; `metadata.from` is the state it was in. */
  MediaRescan: "media.rescan",
  OrderExcessRefunded: "order.excess_refunded",
  /** An operator tried a model vendor's account (#367), a call the vendor may charge for. */
  AutomationProviderVerify: "automation_provider.verify",
  /// Rebuilding every rendition a policy accepted was asked for: the request,
  /// with how many assets it covers. How the pass went is the notice's.
  UploadPolicyRegenerate: "upload_policy.regenerate",
} as const;

/**
 * Every value the registry declares — the TYPE that makes it a constraint
 * (#1071).
 *
 * `RecordAuditEntry.action` was `string`, so `AuditAction` read as the
 * definitive list of what this system records and was only a convention. A
 * typo, a rename, or an action somebody simply never added went in silently,
 * and 27 of them had.
 */
export type AuditActionValue =
  | (typeof AuditAction)[keyof typeof AuditAction]
  /**
   * The ONE computed family, declared as a shape rather than enumerated.
   *
   * `bulk.<resource>.<action>` is written once, by the bulk runner, from data:
   * resources and bulk actions are registry entries, so the members cannot be
   * listed here without listing them twice. A template-literal type keeps the
   * family declared — nothing else can slip in under it, and a reader of this
   * type learns the family exists — which is the property `action: string` did
   * not have.
   */
  | `bulk.${string}.${string}`;

/** The computed family above, as a write is held to it at run time. */
const BULK_FAMILY = /^bulk\.[^.]+\.[^.]+$/;

/**
 * The kernel's actions, as it contributes them through `auditActions` (M81
 * T81.19): every value of the registry above, under the name it was first
 * written with. The label is read off the key, since the registry never held
 * one; a panel that lists actions may localise it.
 */
export const KERNEL_AUDIT_ACTIONS: readonly AuditActionDefinition[] = Object.freeze(
  Object.values(AuditAction).map((key) =>
    Object.freeze({
      key: key as string as DeclaredAuditActionKey,
      label: key.replace(/[._]+/g, " ").replace(/^./, (first) => first.toUpperCase()),
    }),
  ),
);

/** Whether the kernel's registry declares this action, whatever is composed. */
const KERNEL_KEYS: ReadonlySet<string> = new Set(Object.values(AuditAction));
export const isKernelAuditAction = (key: string): boolean => KERNEL_KEYS.has(key);

/**
 * The actions declared where this runs: the kernel's and those of the modules
 * composed here. Where nothing is composed (a script, a unit test calling a
 * service) the kernel's answer.
 */
const DECLARED = composedDerived<AuditActionDefinition, ReadonlyMap<string, AuditActionDefinition>>(
  "auditActions",
  KERNEL_AUDIT_ACTIONS,
  (actions) => {
    const map = new Map<string, AuditActionDefinition>();
    for (const action of actions) {
      assertAuditAction(action);
      if (map.has(action.key)) throw new Error(`Two audit actions are keyed "${action.key}".`);
      map.set(action.key, action);
    }
    return map;
  },
);

/** The action declared under a key here, if any (#20 D14). */
export function declaredAuditAction(key: string): AuditActionDefinition | undefined {
  return DECLARED().get(key);
}

/** Every action declared here, the kernel's first and in its registry's order. */
export function declaredAuditActions(): readonly AuditActionDefinition[] {
  return [...DECLARED().values()];
}

/**
 * Whether an action may be written here: one a composed unit declares, or one
 * of the bulk runner's family. What `recordAudit` asks before every write.
 */
export function isDeclaredAuditAction(action: string): boolean {
  return DECLARED().has(action) || BULK_FAMILY.test(action);
}

export const AuditTargetType = {
  /** M81 T81.13: a caller that is not a person. */
  ServiceClient: "service_client",
  /** M81 T81.17: one message an operator sent to an audience. */
  Broadcast: "broadcast",
  Organization: "organization",
  /** #181: one of an organisation's teams. */
  Department: "department",
  User: "user",
  Setting: "setting",
  /// #20 D14 (D-012 C) — one catalogue message in one locale, addressed `<locale>:<key>`.
  MessageOverride: "message_override",
  Coupon: "coupon",
  /// M55 T55.4c — the promotion behind a code, as opposed to the code itself.
  CouponRulebook: "coupon_rulebook",
  Shipping: "shipping",
  Order: "order",
  Submission: "submission",
  NotificationChannel: "notification_channel",
  AutomationProvider: "automation_provider",
  NotificationEvent: "notification_event",
  NotificationReminder: "notification_reminder",
  Menu: "menu",
  MenuItem: "menu_item",
  ContentType: "content_type",
  ContentField: "content_field",
  Entry: "entry",
  Taxonomy: "taxonomy",
  Term: "term",
  /// M54 T54.4 — a place in the division tree.
  Division: "division",
  SpecForm: "spec_form",
  SpecGroup: "spec_group",
  SpecKey: "spec_key",
  EntrySpec: "entry_spec",
  Translation: "translation",
  /// F-319 — a term of the glossary; every write of it advances the revision.
  GlossaryTerm: "glossary_term",
  TermsDocument: "terms_document",
  WalletTopUpProduct: "wallet_top_up_product",
  Currency: "currency",
  ExchangeRate: "exchange_rate",
  TaxClass: "tax_class",
  TaxZone: "tax_zone",
  TaxRate: "tax_rate",
  CustomerTaxProfile: "customer_tax_profile",
  CustomerGroup: "customer_group",
  Campaign: "campaign",
  /// M38 T38.3a — why stock moved.
  StockReason: "stock_reason",
  /** #341: a place an organisation keeps stock. */
  StockLocation: "stock_location",
  /** #341: a reusable page structure. */
  LayoutTemplate: "layout_template",
  /// #1280 — one unit of a product: its stock policy.
  ProductUnit: "product_unit",
  /// #1347 — one value of a product's option, as the images it carries.
  ProductOptionMedia: "product_option_media",
  /// M33 T33.1a-c — roles as data; a grant change is an audited act.
  Role: "role",
  /// M36 T36.1d — the rules an upload is accepted under.
  UploadPolicy: "upload_policy",
  /// M36 T36.2c — a stored file.
  Asset: "asset",
  NewsletterSubscriber: "newsletter_subscriber",
  /// M37 T37.2b — the node somebody confirmed.
  TimelineNode: "timeline_node",
  /// M37 T37.4a — an operational label.
  Label: "label",
  /// M37 T37.5b — a registered purge job.
  Retention: "retention",
  /// M43 T43.1e — a report definition, addressed by its key.
  Report: "report",
  /// M47 T47.1a — a collected broken URL.
  NotFoundPath: "not_found_path",
  /// M47 T47.1b — a redirect from an old path to a new one.
  Redirect: "redirect",
  /// M47 T47.2a — a short, shareable path.
  ShortLink: "short_link",
  /// #1121 — an internal note on a record.
  Remark: "remark",
  LinkCheckRun: "link_check_run",
  /// M47 T47.3a — a persistent block against an address or a range.
  IpBlock: "ip_block",
  /// M42 T42.1a — one import or export run.
  Transfer: "transfer",
  /// #814 — a synchronous export, addressed by WHAT left rather than by a
  /// record: a file of every customer in the instance has no single subject,
  /// which is exactly what makes it worth recording. Same shape as `History`,
  /// and for the same reason.
  BulkExport: "bulk_export",
  /// M57 T57.10 — somewhere files may be delivered, outside this system.
  ExportDestination: "export_destination",
  /// M57 T57.10 — a standing instruction to export on a cadence.
  ExportSchedule: "export_schedule",
  /// M48 T48.1a — a family of plans, at most one of which may be held at once.
  /// M56 T56.6 — a change-history search, addressed by the target TYPE it
  /// searched rather than by a record: the search has no single target, which
  /// is what makes it worth recording.
  History: "history",
  MembershipPlanCategory: "membership_plan_category",
  /// A way the shop wraps a basket as a gift, with its prices.
  GiftPackagingOption: "gift_packaging_option",
  /// M48 T48.1a — what is sold: a term, an allowance, or both.
  MembershipPlan: "membership_plan",
  /// M48 T48.1b — what a customer holds.
  Subscription: "subscription",
  /// M52 T52.3 — a curated, ordered set an editor assembled by hand.
  Collection: "collection",
  /// #987 — one payment attempt in the ledger, as opposed to the order it is
  /// against. The confirm and the reject are addressed by the ATTEMPT: an order
  /// can carry several, and "which receipt did they refuse" is unanswerable
  /// from an entry filed against the order.
  PaymentTransaction: "payment_transaction",
  /// M71 T71.8 — one recipe, as applied to this instance.
  RecipeApplication: "recipe_application",
  /// #1246 — a URL subscribed to domain events.
  WebhookSubscription: "webhook_subscription",
  /// #1468 — a gateway binding and its credentials, as the admin edits it.
  PaymentMethod: "payment_method",
  /// A background queue, by its name.
  Queue: "queue",
  /// D5 of #1470 — one count of the shelf.
  Stocktake: "stocktake",
  /// D6 of #1470 — a return, and a reason for one by its key.
  Claim: "claim",
  ClaimReason: "claim_reason",
  /// #1470 — an invoice or a credit note.
  LegalDocument: "legal_document",
  /// F-631 — a price list, which is not a customer group.
  PriceList: "price_list",
  /// F-348 — a named shape of members, as opposed to the fields that follow it.
  FieldSet: "field_set",
  /// F-545 — one update a messenger posted to a bot.
  ChatBotUpdate: "chat_bot_update",
  /// #20 — a form, and a question of the form vocabulary.
  Form: "form",
  FormField: "form_field",
  /// #158 — a storage location, by its name; and the instance's storage state.
  StorageLocation: "storage_location",
  Storage: "storage",
  StorageMigration: "storage_migration",
  /// Division packs — a pack installed on, or removed from, the place tree, by its key.
  DivisionPackInstall: "division_pack",
} as const;

export interface RecordAuditEntry {
  actorId?: string | null;
  /**
   * A value the REGISTRY declares (#1071).
   *
   * This was `string`, which made `AuditAction` a convention rather than a
   * constraint — 27 actions were written that it never declared, roughly one
   * call site in six, and three of them gate a customer's own security feed.
   * Typed, the next one is a compile error at the call site rather than a row
   * nobody can query for.
   *
   * A module's action is the key `defineAuditAction` returned (M81 T81.19): a
   * branded string, so a typed-out one still does not compile, and one no
   * composed unit declares is refused where it would be written.
   */
  action: AuditActionValue | DeclaredAuditActionKey;
  targetType: string;
  targetId?: string | null;
  /** Small, non-sensitive context only — ids/flags, never PII or secrets. */
  metadata?: Prisma.InputJsonValue;
  /**
   * The organisation the entry belongs to. Passed explicitly by acts whose
   * organisation is not the request's — an expired membership belongs in that
   * company's log. Absent, it is the organisation the operator's request acts
   * in (#1113), and the root outside one: it used to be the root always, which
   * left a tenant's own log nothing to be narrowed to.
   */
  organizationId?: string;
  /** The operator acting AS `actorId`; read from the request context when absent. */
  impersonatorId?: string | null;
  /** The support VISIT this act belongs to (M64 T64.2); likewise from context. */
  impersonationVisitId?: string | null;
}

/**
 * Best-effort audit write. It NEVER throws: a failed audit insert must not fail
 * the privileged action it records (the mutation has already succeeded by the
 * time this runs). A failure is logged, not surfaced.
 *
 * 🔒 An action nobody declared is not written (M81 T81.19). The type refuses
 * the kernel's own at compile time; a module's key is checked here, against
 * the units composed where this runs, because opening the registry must not
 * bring back the rows #1071 found: written under a name nothing declares, so
 * nobody can filter for them and the person they happened to cannot see them.
 * The refusal is said in the log (the process's, where the caller passed
 * none) and nothing is thrown into the act.
 */
export async function recordAudit(
  entry: RecordAuditEntry,
  logger?: FastifyBaseLogger,
  /**
   * What to throw when the row cannot be written, for an act that must not
   * happen unrecorded (#356). Left out, a lost row is logged and the act stands:
   * it has happened already, and an answer that says otherwise would be wrong.
   */
  unrecorded?: () => Error,
): Promise<void> {
  try {
    if (!isDeclaredAuditAction(entry.action)) {
      const log = logger ?? (await import("../../lib/logger.js")).logger;
      log.error(
        { action: entry.action, targetType: entry.targetType },
        "audit action is not declared by any composed unit; nothing was written",
      );
      if (unrecorded) throw new Error(`audit action ${entry.action} is not declared`);
      return;
    }
    await createAuditLog(entry);
  } catch (err) {
    // The process's own where the caller handed none: a row that is lost is always said.
    const log = logger ?? (await import("../../lib/logger.js")).logger;
    // The error's name and code, never the error: a refused write of Prisma's
    // quotes the row it was given, and a database's quotes the value, so the
    // metadata, an address or an email would land in the log.
    log.warn(
      {
        error: err instanceof Error ? err.name : "unknown",
        code: (err as { code?: unknown } | null)?.code ?? null,
        action: entry.action,
        targetType: entry.targetType,
      },
      "audit log write failed",
    );
    if (unrecorded) throw unrecorded();
  }
}

export interface ListAuditLogsQuery extends ListQueryInput {
  actorId?: string;
  action?: string;
  targetType?: string;
  targetId?: string;
}

/** What the log may be filtered by: the actions declared here, and the kernel's kinds of record. */
export function auditVocabulary(): { actions: string[]; targetTypes: string[] } {
  return {
    actions: declaredAuditActions()
      .map((action) => action.key)
      .sort(),
    targetTypes: Object.values(AuditTargetType).sort(),
  };
}

/**
 * The audit list, for an operator (#1113).
 *
 * `reach` is the operator's — and the ROOT organisation reaches every row,
 * whatever its grant's scope says, because the audit log belongs to the
 * instance (T33.5a): the point of it is that nobody it records can filter
 * themselves out of the instance's view. What T33.5a never said is that a
 * TENANT sees every other tenant's rows, and until #1113 every tenant did — an
 * operator in A read B's actions, targets and metadata. Acting anywhere else,
 * the list is the reach of the `audit.list` grant.
 */
/**
 * One entry, in the reach the list has (#1113). An entry outside it is the 404
 * an unknown id is, so the answer discloses nothing about another organisation.
 */
export async function getAuditLogForAdmin(id: string, reach: OrgReach) {
  const row = await findAuditLogInReach(id, reach);
  if (!row) throw new NotFoundError({ messageKey: "audit.log_not_found" });
  const actors = await resolveAdminActors([row.actorId, row.impersonatorId]);
  return { ...toAuditLogDTO(row, actors), organizationId: row.organizationId };
}

export async function listAuditLogsForAdmin(
  query: ListAuditLogsQuery,
  reach: OrgReach,
): Promise<AuditLogListResult> {
  // The calendar context is fetched only when the caller actually asked for
  // one, so an ordinary ISO-bounded read costs no settings lookup.
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = auditListContract.resolve(query, dateContext);
  const { rows, total } = await listAuditLogs({
    reach,
    actorId: query.actorId,
    action: query.action,
    targetType: query.targetType,
    targetId: query.targetId,
    filter: where,
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  // One lookup for the page's distinct actors, then a synchronous map.
  const actors = await resolveAdminActors(rows.flatMap((row) => [row.actorId, row.impersonatorId]));
  return { logs: rows.map((row) => toAuditLogDTO(row, actors)), ...pageMeta(total, page) };
}
