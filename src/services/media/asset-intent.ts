/**
 * May this actor reference this asset, here? (#910, #898)
 *
 * Two doors into one room. A form submission referenced an asset by id and
 * checked only that the row EXISTED; a UGC comment checked ownership with two
 * conditional operands, each of which was a hole — a guest skipped the check
 * entirely, and a guest's upload could be claimed by any member. Both are the
 * same missing question, so there is one answer to it rather than two.
 *
 * ## The rule is a PREDICATE, and the message is the caller's
 *
 * This module returns a REASON; each surface maps it to its own vocabulary. A
 * form's FILE value is a per-field entry in a 422 validation map, and the form
 * deliberately gives one message for every reason so the refusal is not an
 * oracle for which assets exist. A UGC attachment keeps its 403
 * `ugc.that_attachment_isn_t_yours` and its 400 `ugc.invalid_attachment`, which
 * its scenarios already pin. One rule, two vocabularies — the same shape W6.16
 * used for the coupon spec: publish the operand, not the predicate's phrasing.
 *
 * ## Why an INTENT and not an ownership check
 *
 * Ownership alone cannot express it. `createdById` is null for every guest
 * upload — so it separates no two guests — and identical for every upload by
 * one member, so it does not stop that member attaching their case document to
 * a form. What an upload was FOR is a fact only the upload holds, and it is
 * recorded when the bytes are accepted.
 *
 * The intent carries the FIELD as well as the form, and that is not
 * over-specification: a per-field upload policy (#821, W6.22) is worth exactly
 * what the binding between the upload and the field it is submitted as is
 * worth. Without the field in the intent, a visitor uploads a PNG to an
 * unrestricted `photo` field and submits it as the `passport` value, and the
 * policy that refused the PNG a moment ago never sees it.
 */

import { composedDerived } from "../../modules/composed.js";

/** The surfaces that declare what an upload is for. Opaque prefixes, never parsed. */
export const ASSET_INTENT_KIND = {
  FormField: "form_field",
  UgcAttachment: "ugc_attachment",
  /** Evidence a customer sends with a return, scoped to the order (#1022). */
  ClaimEvidence: "claim_evidence",
  /** Proof of a bank transfer, scoped to the order it pays for (#1091). */
  PaymentReceipt: "payment_receipt",
} as const;

export type AssetIntentKind = (typeof ASSET_INTENT_KIND)[keyof typeof ASSET_INTENT_KIND];

declare const DECLARED: unique symbol;

/**
 * The key of an intent a module declared (M81 T81.19). A plain string is not
 * one, so an intent typed out at a call site still does not compile.
 */
export type DeclaredAssetIntentKey = string & { readonly [DECLARED]: true };

/**
 * What an upload may be for, as a unit declares it (M81 T81.19).
 *
 * The kinds were the constant above, so a module that takes a person's file
 * for a record of its own had no intent to bind the upload to, and without
 * one the rule below has nothing to compare: any asset id would attach. A unit
 * declares its intent through `assetIntents`; the kernel contributes its four
 * under the names they are stored with. A module's is `<unit>_<record>`,
 * checked where the units are composed.
 */
export interface AssetIntentDefinition {
  readonly key: AssetIntentKind | DeclaredAssetIntentKey;
  /** What the upload is for and what its parts name, in a sentence. */
  readonly description: string;
}

/** Lower-snake and no separator: the key is the first part of the stored string. */
const INTENT_KEY = /^[a-z][a-z0-9_]{1,62}$/;

export function assertAssetIntent(intent: AssetIntentDefinition): void {
  const name = `Asset intent "${String(intent?.key)}"`;
  if (typeof intent?.key !== "string" || !INTENT_KEY.test(intent.key)) {
    throw new Error(
      `${name}: its key is lower-case letters, digits and underscores, \`<unit>_<record>\` for ` +
        "a module's. It is stored as the first part of an upload's intent.",
    );
  }
  if (typeof intent.description !== "string" || intent.description.trim() === "") {
    throw new Error(`${name}: it must say what the upload is for and what its parts name.`);
  }
}

/** Declare a module's intent. Frozen, and checked again where the units are composed. */
export function defineAssetIntent(intent: {
  key: string;
  description: string;
}): AssetIntentDefinition {
  const defined = { key: intent.key as DeclaredAssetIntentKey, description: intent.description };
  assertAssetIntent(defined);
  return Object.freeze(defined);
}

/** The kernel's four, under the names their uploads are stored with. */
export const KERNEL_ASSET_INTENTS: readonly AssetIntentDefinition[] = Object.freeze([
  Object.freeze({
    key: ASSET_INTENT_KIND.FormField,
    description: "A file for one field of one form: the form's id, then the field's key.",
  }),
  Object.freeze({
    key: ASSET_INTENT_KIND.UgcAttachment,
    description: "An attachment to a comment or review on one entry: the entry's id.",
  }),
  Object.freeze({
    key: ASSET_INTENT_KIND.ClaimEvidence,
    description: "Evidence a customer sends with a return: the order's id.",
  }),
  Object.freeze({
    key: ASSET_INTENT_KIND.PaymentReceipt,
    description: "Proof of a bank transfer: the id of what it pays for.",
  }),
]);

const INTENTS = composedDerived<AssetIntentDefinition, ReadonlyMap<string, AssetIntentDefinition>>(
  "assetIntents",
  KERNEL_ASSET_INTENTS,
  (intents) => {
    const map = new Map<string, AssetIntentDefinition>();
    for (const intent of intents) {
      assertAssetIntent(intent);
      if (map.has(intent.key)) throw new Error(`Two asset intents are keyed "${intent.key}".`);
      map.set(intent.key, intent);
    }
    return map;
  },
);

/** Every intent declared here, the kernel's first: its four where nothing is composed. */
export function declaredAssetIntents(): readonly AssetIntentDefinition[] {
  return [...INTENTS().values()];
}

/**
 * Build the stored intent string.
 *
 * `:` separates the parts, and a part containing one is refused rather than
 * escaped: every part here is a cuid or a machine key, so a separator in one is
 * a programming error and not an input to sanitise. Refusing keeps the string
 * unambiguous without anybody having to trust that.
 */
export function assetIntent(
  kind: AssetIntentKind | DeclaredAssetIntentKey,
  ...parts: string[]
): string {
  // A kind no composed unit declares is refused as a malformed part is (M81
  // T81.19): an upload bound to a prefix nobody owns could be claimed by
  // whichever surface later picked the same word.
  if (!INTENTS().has(kind)) {
    throw new Error(
      `assetIntent: no unit composed here declares the kind ${JSON.stringify(kind)}. ` +
        "Declare it with `defineAssetIntent` and contribute it through `assetIntents`.",
    );
  }
  if (parts.length === 0) throw new Error("assetIntent: an intent needs at least one part");
  for (const part of parts) {
    if (!part || part.includes(":")) {
      throw new Error(`assetIntent: invalid part ${JSON.stringify(part)}`);
    }
  }
  return [kind, ...parts].join(":");
}

/** The intent a file uploaded for one form field carries. */
export function formFieldIntent(formId: string, fieldKey: string): string {
  return assetIntent(ASSET_INTENT_KIND.FormField, formId, fieldKey);
}

/** The intent an attachment uploaded for one entry carries. */
export function ugcAttachmentIntent(entryId: string): string {
  return assetIntent(ASSET_INTENT_KIND.UgcAttachment, entryId);
}

/**
 * The intent evidence uploaded against one order carries (#1022).
 *
 * The ORDER rather than the claim, because the evidence is uploaded before the
 * claim exists — a customer photographs the damage, then raises the return that
 * cites it. Scoping to the order is what keeps that possible while still
 * refusing an id from anywhere else, and the claim route already refuses an
 * order the caller does not own.
 */
export function claimEvidenceIntent(orderId: string): string {
  return assetIntent(ASSET_INTENT_KIND.ClaimEvidence, orderId);
}

/**
 * The intent a receipt uploaded against one order carries (#1091).
 *
 * 🔴 The third of the three doors #910's census found, and the last to be
 * closed. `submitOrderPaymentReceipt` checked that `receiptAssetId` named a row
 * and nothing else, so any asset id in the instance could be attached to an
 * order as its payment proof — a case document, another customer's receipt, a
 * data export — and the operator who opens the payment to confirm it is shown
 * that file. Worse than the other two in one respect: the payment record then
 * asserts a relationship that does not exist, and an operator acts on it.
 *
 * Scoped to the ORDER for the reason `claimEvidenceIntent` gives, and with one
 * difference that matters. This door is reachable by a GUEST: the submit
 * endpoint is `authenticateOptional`, and a guest holding the order's
 * `cart_token` may claim the payment. So the upload takes the same access rule
 * rather than requiring a session — a door only signed-in customers can use,
 * in front of a field guests are expected to fill, would leave the guest half
 * of the flow with nothing but the ids they were not meant to have, which is
 * the state this issue is about.
 */
export function paymentReceiptIntent(orderId: string): string {
  return assetIntent(ASSET_INTENT_KIND.PaymentReceipt, orderId);
}

/** Why a reference was refused. `null` is the only acceptance. */
export type AssetReferenceRefusal =
  /** No such asset. */
  | "missing"
  /** The asset was not uploaded for this reference — a different form, field, entry, or none. */
  | "intent"
  /** The intent has already been spent by an earlier reference. */
  | "spent"
  /** Somebody else uploaded it — including "a member claiming a guest's upload". */
  | "actor";

/** The asset columns the rule reads. A row, a DTO or a stub all satisfy it. */
export interface ReferenceableAsset {
  uploadIntent: string | null;
  uploadIntentUsedAt: Date | null;
  createdById: string | null;
}

/**
 * The whole rule, pure.
 *
 * The order is the order the reasons are worth reporting in, and each check is
 * separately reachable — which is what lets a test prove that the intent check
 * and the actor check are two guards rather than one passing for the other's
 * reason. A surface that collapses them into one message still gets to assert
 * all four here.
 */
export function assetReferenceRefusal(
  asset: ReferenceableAsset | null | undefined,
  expectedIntent: string,
  actorUserId: string | null,
): AssetReferenceRefusal | null {
  if (!asset) return "missing";
  if (asset.uploadIntent !== expectedIntent) return "intent";
  if (asset.uploadIntentUsedAt !== null) return "spent";
  // Symmetric on purpose, and both directions are a fixed hole (#898): a guest
  // (null) may reference only an unowned asset, and a member only their own. An
  // unowned asset is one a guest uploaded, so a member claiming it is the
  // second of that issue's two unguarded sides.
  if ((asset.createdById ?? null) !== (actorUserId ?? null)) return "actor";
  return null;
}

/** `true` when the reference is allowed. The same rule, read the other way. */
export function mayReferenceAsset(
  asset: ReferenceableAsset | null | undefined,
  expectedIntent: string,
  actorUserId: string | null,
): boolean {
  return assetReferenceRefusal(asset, expectedIntent, actorUserId) === null;
}
