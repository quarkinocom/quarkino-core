/**
 * The throw sites whose key the scan cannot read, and where each one's keys are
 * written (M80 T80.6).
 *
 * `scan.ts` follows a key through literals, constants, tables, parameters and
 * helper returns. What is left is a key that travels as DATA: a rule returns
 * `{ ok: false, reasonKey: "coupon.expired" }` and a service three calls away
 * throws whatever `reasonKey` it was handed. No type says which keys those are,
 * so each such site is named here, with the place its keys can be read from.
 *
 * Both directions are held by the generator: a site the scan cannot read and
 * this file does not name fails it, and so does an entry here that matches no
 * such site, so a refactor that makes one readable removes its entry.
 *
 * A site a module outside the core can hand a key to names its `seam`
 * (`src/modules/error-key-seams.ts`, #1419). Such a module lists its keys in
 * `error-keys.declared.ts` beside its `module.ts`, never here: this file is the
 * core's, and a fork edits none of the core's files (D80.6).
 */
import type { ErrorKeySeam } from "../../src/modules/error-key-seams.js";

export type DeclaredSource =
  /** Written out. For a handful of keys with no better home. */
  | { readonly keys: readonly string[] }
  /** Every string a property of this name is given, in these files or directories. */
  | { readonly property: string; readonly under: readonly string[] }
  /** Every string a function of this name is called with first, in these files or directories. */
  | { readonly call: string; readonly under: readonly string[] }
  /** Every registered message whose key starts with this. For a key built from a template. */
  | { readonly prefix: string };

export interface DeclaredSite {
  readonly file: string;
  /** The key expression's source text, as the scan reports it. */
  readonly expression: string;
  readonly from: readonly DeclaredSource[];
  /** The seam a module outside the core hands this site its keys through. */
  readonly seam?: ErrorKeySeam;
  readonly why: string;
}

export const DECLARED_SITES: readonly DeclaredSite[] = [
  {
    file: "src/services/order/order-edit.service.ts",
    expression: "policy.amountChangesRefusedBecause",
    from: [{ keys: ["order_desk.edit_invoiced"] }],
    why: "what is asked after the lines may be edited at all, so the one reason left is the invoice; the panel is shown the policy as well",
  },
  {
    file: "src/services/import/run-job.ts",
    expression: "blocking.messageKey",
    from: [{ property: "messageKey", under: ["src/services/import/definitions"] }],
    why: "an importer whose all-or-nothing apply would make other people's writes wait names its own refusal in `blockingApply` (places: `transfer.import.division.blocking_apply`)",
  },
  {
    file: "src/services/i18n/locale-admin.service.ts",
    expression: "problem.messageKey",
    from: [{ property: "messageKey", under: ["src/services/i18n/locale-rules.ts"] }],
    why: "the instance's languages are held to one rule both doors ask (`localePairProblem`, D-012 D), which returns the key of the problem it found",
  },
  {
    file: "src/services/settings/settings.service.ts",
    expression: "problem.messageKey",
    from: [{ property: "messageKey", under: ["src/services/i18n/locale-rules.ts"] }],
    why: "the settings PATCH of the default language asks the language surface's rule (`localePairProblem`, D-012 D) and refuses with the key it returns",
  },
  {
    file: "src/services/i18n/message-admin.service.ts",
    expression: "problem.messageKey",
    from: [{ property: "messageKey", under: ["src/services/i18n/message-override-rules.ts"] }],
    why: "an override is held to decision C's rules (`overrideProblem`, D-012 C), which the write, the restore and the snapshot's load all ask, and which returns the key of the problem it found",
  },
  {
    file: "src/repositories/content/entry.repository.ts",
    expression: "refusal.messageKey",
    from: [{ keys: [] }],
    seam: "content.entry.beforePublish",
    why: "a value filter on `content.entry.beforePublish` names its own refusal. No first-party unit contributes one; a module outside the core that does declares its keys beside its module.ts",
  },
  {
    file: "src/services/cart/cart.service.ts",
    expression: "refusal.messageKey",
    from: [{ keys: [] }],
    seam: "commerce.cartLine.validate",
    why: "a value filter on `commerce.cartLine.validate` names its own refusal. No first-party unit contributes one; a module outside the core that does declares its keys beside its module.ts",
  },
  {
    file: "src/services/content/collection-admin.service.ts",
    expression: "`collection.arrangement_${error.reason}`",
    from: [{ prefix: "collection.arrangement_" }],
    why: "the reason is a member of `CollectionArrangementInvalid`'s union, joined to a prefix",
  },
  {
    file: "src/services/coupon/coupon-cart.service.ts",
    expression: "messageKey",
    from: [
      { property: "reasonKey", under: ["src/services/coupon"] },
      { keys: ["coupon.not_eligible_cart"] },
    ],
    why: "a coupon rule answers with the reason it refused for",
  },
  {
    file: "src/services/coupon/redemption.service.ts",
    expression: 'verdict.reasonKey ?? "coupon.usage_limit_reached"',
    from: [
      { property: "reasonKey", under: ["src/services/coupon"] },
      { keys: ["coupon.usage_limit_reached"] },
    ],
    why: "a coupon cap answers with the reason it refused for",
  },
  {
    file: "src/services/limits/limits.ts",
    expression: "messageKey",
    from: [{ keys: [] }],
    seam: "tooManyRequests",
    why: "`tooManyRequests` builds the 429 under the key of the module that counted (M81 T81.18). No first-party unit calls it; a module outside the core that does declares its keys beside its module.ts",
  },
  {
    file: "src/services/notifications/broadcasts/broadcast.service.ts",
    expression: "own.refusal",
    from: [{ property: "refusal", under: ["src/services/notifications/test-send.service.ts"] }],
    why: "a broadcast's preview goes to the operator's own address, found by the test send's channel check, which returns its refusal as data",
  },
  {
    file: "src/services/notifications/channel-admin.service.ts",
    expression: "own.refusal",
    from: [{ property: "refusal", under: ["src/services/notifications/test-send.service.ts"] }],
    why: "a channel's test goes to the operator's own destination, found by the test send's channel check, which returns its refusal as data",
  },
  {
    file: "src/services/notifications/test-send.service.ts",
    expression: "own.refusal",
    from: [{ property: "refusal", under: ["src/services/notifications/test-send.service.ts"] }],
    why: "the channel check returns the refusal as data, a few lines above the throw",
  },
  {
    file: "src/services/order/claim/claim-transition.service.ts",
    expression: "messageKey",
    from: [
      { property: "reasonKey", under: ["src/services/order/claim"] },
      { keys: ["claim.transition_refused"] },
    ],
    seam: "claimEffects.guard",
    why: "a claim guard answers with the reason it refused for; a module outside the core that adds one declares its reasons beside its module.ts",
  },
  {
    file: "src/services/order/claim/claim.service.ts",
    expression: 'eligibility.reasonKey ?? "claim.not_eligible"',
    from: [
      { property: "reasonKey", under: ["src/services/order/claim"] },
      { keys: ["claim.not_eligible"] },
    ],
    why: "the eligibility check answers with the reason it refused for",
  },
  {
    file: "src/services/order/order-edit.service.ts",
    expression: "policy.refusedBecause",
    from: [{ property: "refusedBecause", under: ["src/services/order/order-edit.service.ts"] }],
    why: "the edit policy is computed once and read by the desk as well as thrown",
  },
  {
    file: "src/services/order/workflow/transition.service.ts",
    expression: "messageKey",
    from: [
      { property: "reasonKey", under: ["src/services/order/workflow"] },
      { keys: ["order.transition_refused"] },
    ],
    seam: "orderEffects.guard",
    why: "an order guard answers with the reason it refused for; a module outside the core that adds one declares its reasons beside its module.ts",
  },
  {
    file: "src/services/order/workflow/workflow-admin.service.ts",
    expression: '`order_workflow.${first?.code ?? "invalid_graph"}`',
    from: [{ prefix: "order_workflow." }],
    why: "the graph validator's problem code, joined to the namespace",
  },
];

/**
 * The sites that send on a field a key the scan cannot read (#349), held both
 * ways like the list above. A site whose field carries the refusal's own key is
 * declared there, once. `from: [{ keys: [] }]` is a field that names no key: its
 * value is a sentence, and the response says `validation.invalid` for it.
 */
export const DECLARED_FIELD_SITES: readonly DeclaredSite[] = [
  {
    file: "src/services/admin/saved-view.service.ts",
    expression: "reach.refusal.key",
    from: [{ property: "key", under: ["src/services/admin/saved-view-reach.ts"] }],
    why: "a resource gated view by view names the field and the key it refuses a query with (#406)",
  },
  {
    file: "src/services/automation/provider-config.service.ts",
    expression: "key",
    from: [
      { keys: ["validation.invalid", "validation.pattern"] },
      {
        property: "patternMessageKey",
        under: ["src/services/automation/providers/setting-fields.ts"],
      },
    ],
    why: "`settingProblems` returns a key per setting: a type or a range, or the words of its pattern",
  },
  {
    file: "src/services/commerce/tax/customer-tax.service.ts",
    expression: '`tax.vat_id_${record.formatReason ?? "invalid"}`',
    from: [{ prefix: "tax.vat_id_" }],
    why: "the format check's reason, joined to a prefix",
  },
  {
    file: "src/services/coupon/coupon-admin.service.ts",
    expression: "problem.key",
    from: [{ property: "key", under: ["src/services/coupon"] }],
    why: "`findCouponRulesProblem` returns the key of the problem it found, a rule type's own among them",
  },
  {
    file: "src/services/coupon/rulebook-admin.service.ts",
    expression: "problem.key",
    from: [{ property: "key", under: ["src/services/coupon"] }],
    why: "`findCouponRulesProblem` returns the key of the problem it found, a rule type's own among them",
  },
  {
    file: "src/services/media/attachments/metadata.ts",
    expression: "outcome.messageKey",
    from: [
      { call: "reject", under: ["src/services/fields/types", "src/services/fields/capabilities"] },
      { property: "messageKey", under: ["src/services/fields/validate.ts"] },
    ],
    why: "the field registry's refusal of a value, by the field's type",
  },
  {
    file: "src/services/settings/settings.service.ts",
    expression: "result.error",
    from: [{ keys: [] }],
    why: "`validateSettingValue` answers with the sentence (`fieldMessage`)",
  },
  {
    file: "src/services/shipping/shipping-admin.service.ts",
    expression: "problem.key",
    from: [{ property: "key", under: ["src/services/shipping/rules"] }],
    why: "`validateShippingRules` returns the key of the problem it found; the other `key`s written there name a setting, and are no message's",
  },
  {
    file: "src/utils/validation-merge.ts",
    expression: "key",
    from: [{ keys: [] }],
    why: "several refusals answered as one: each field's key was read where it was first thrown",
  },
];
