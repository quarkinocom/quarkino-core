import { defineDomainEvent } from "../../../services/events/define.js";

/**
 * The facts the kernel states (M76 T76.3). Part of the kernel's public entry: a
 * module imports an event from here to type its handler, and nothing else.
 */

export interface UserRegisteredPayload {
  readonly userId: string;
}

/**
 * A customer account was created at a sign-in door, by a code or by Google.
 * Written with the account's row, so it is stated once per account, and never
 * for an account an operator created in the back office.
 *
 * Not what gives the account its wallets: that is `ProvisionAccount`, which
 * runs before the door answers (D76.10, D76.11).
 */
export const USER_REGISTERED = defineDomainEvent<UserRegisteredPayload>({
  key: "kernel.user.registered",
  since: "1.0.0",
  contractTest: "test/integration/domain-event-emitters.test.ts",
  description: "A customer account was created at a sign-in door.",
  schema: {
    type: "object",
    required: ["userId"],
    additionalProperties: false,
    properties: { userId: { type: "string", minLength: 1, maxLength: 64 } },
  },
});

export interface UserAbsorbedPayload {
  /** The account that was absorbed: a tombstone by the time this is delivered. */
  readonly fromUserId: string;
  /** The surviving account, which holds what moved. */
  readonly intoUserId: string;
}

/**
 * Two accounts became one (M81 T81.12, D81.10). Written with the merge, so it
 * is stated once per merge and only for one that committed.
 *
 * For what a module does afterwards and OUTSIDE the merge: a cache keyed by
 * the absorbed account, a message to the person. What must be true when the
 * merge commits (a balance, a row that names the account) is a merge step
 * (`accountMergeSteps`), which runs inside it.
 */
export const USER_ABSORBED = defineDomainEvent<UserAbsorbedPayload>({
  key: "kernel.user.absorbed",
  since: "1.0.0",
  contractTest: "test/integration/account-merge.test.ts",
  description: "One account was absorbed into another, which now holds what was the person's.",
  schema: {
    type: "object",
    required: ["fromUserId", "intoUserId"],
    additionalProperties: false,
    properties: {
      fromUserId: { type: "string", minLength: 1, maxLength: 64 },
      intoUserId: { type: "string", minLength: 1, maxLength: 64 },
    },
  },
});

export interface FormSubmittedPayload {
  readonly submissionId: string;
  readonly formId: string;
  readonly organizationId: string;
}

/**
 * Somebody submitted a form (#182 C7). Stated by the unit that keeps forms
 * (engagement), with the submission's row, so it exists exactly when the
 * submission committed.
 *
 * The kernel's, and not only the keeper's: a module that reacts to a form
 * (the helpdesk opens a ticket from one) depends on the kernel and not on the
 * module that keeps forms, as it asks for a form through
 * `kernel.references.forms` and not through engagement. The keeper's own
 * `engagement.form.submitted` states the same fact, and stays: it is a
 * published webhook. 🔒 Ids only, as that one: a handler reads the submission
 * by id, through the form store, scoped to the organisation. Internal: on the
 * domain bus only, never sent to a webhook.
 */
export interface SettingChangedPayload {
  readonly key: string;
  /** The setting's group (`branding`, `contact`). */
  readonly group: string;
  /**
   * The organisation whose own answer changed (its override written or
   * removed). Absent when the instance's value changed: every organisation
   * without an override of its own now reads the new one.
   */
  readonly organizationId?: string;
}

/**
 * A setting a storefront may read without a token changed: its value, or an
 * organisation's override of it. Stated for the publicly readable keys only
 * (`PUBLIC_SETTING_KEYS`, never a secret one), so nothing an anonymous caller
 * cannot read already is told to a receiver; the key, never the value, which
 * the receiver reads back from `GET /settings/`.
 */
export const SETTING_CHANGED = defineDomainEvent<SettingChangedPayload>({
  key: "kernel.setting.changed",
  since: "1.0.0",
  contractTest: "test/integration/setting-changed-event.test.ts",
  description: "A publicly readable setting, or an organisation's override of it, changed.",
  schema: {
    type: "object",
    required: ["key", "group"],
    additionalProperties: false,
    properties: {
      key: { type: "string", minLength: 1, maxLength: 191 },
      group: { type: "string", minLength: 1, maxLength: 191 },
      organizationId: { type: "string", minLength: 1, maxLength: 64 },
    },
  },
});

export interface AssetChangedPayload {
  readonly assetId: string;
  readonly organizationId: string;
  /** What the file is: `IMAGE`, `VIDEO`, `SVG`, `RAW`. */
  readonly kind: string;
  readonly change: "updated" | "deleted";
}

/**
 * One public file of the library changed where pages show it: its focal point,
 * its alt text, title or caption, a video's poster, or it was deleted. Another
 * picture put in its place is the change of whatever names it, and is told by that.
 */
export const ASSET_CHANGED = defineDomainEvent<AssetChangedPayload>({
  key: "kernel.asset.changed",
  since: "1.0.0",
  contractTest: "test/integration/asset-changed-event.test.ts",
  description:
    "A public file's focal point, words or poster changed, or the file was deleted: pages that " +
    "show it hold the old one.",
  schema: {
    type: "object",
    required: ["assetId", "organizationId", "kind", "change"],
    additionalProperties: false,
    properties: {
      assetId: { type: "string", minLength: 1, maxLength: 64 },
      organizationId: { type: "string", minLength: 1, maxLength: 64 },
      kind: { type: "string", minLength: 1, maxLength: 32 },
      change: { type: "string", enum: ["updated", "deleted"] },
    },
  },
});

export interface AssetsRebuiltPayload {
  /** The upload policy whose pictures were cut again. */
  readonly policyKey: string;
}

/**
 * The sizes of an upload policy's pictures were made again: once, when the pass
 * is over, and never once for each picture. Any page may show one of them, of
 * any organisation, so the receiver drops what it keeps rather than one page.
 */
export const ASSETS_REBUILT = defineDomainEvent<AssetsRebuiltPayload>({
  key: "kernel.assets.rebuilt",
  since: "1.0.0",
  contractTest: "test/integration/asset-changed-event.test.ts",
  description:
    "The sizes of an upload policy's public pictures were made again: told once, at the end.",
  schema: {
    type: "object",
    required: ["policyKey"],
    additionalProperties: false,
    properties: { policyKey: { type: "string", minLength: 1, maxLength: 191 } },
  },
});

export const FORM_SUBMITTED = defineDomainEvent<FormSubmittedPayload>({
  key: "kernel.form.submitted",
  since: "1.0.0",
  contractTest: "test/integration/domain-event-emitters.test.ts",
  description: "Somebody submitted a form, to the organisation that owns it.",
  // One public event per fact: the webhook is `engagement.form.submitted`.
  internal: true,
  schema: {
    type: "object",
    required: ["submissionId", "formId", "organizationId"],
    additionalProperties: false,
    properties: {
      submissionId: { type: "string", minLength: 1, maxLength: 64 },
      formId: { type: "string", minLength: 1, maxLength: 64 },
      organizationId: { type: "string", minLength: 1, maxLength: 64 },
    },
  },
});

export interface MembershipChangedPayload {
  readonly organizationId: string;
  readonly userId: string;
}

/**
 * What somebody may do in an organisation may have narrowed (#182 C8): an
 * operator changed their membership's role, status or end date, removed the
 * membership, or took them off one of the organisation's teams. Written with
 * the change, so it is stated exactly when the change committed.
 *
 * Ids only: a handler asks again what the person may do now, as every reach
 * decision does, and does not trust a description of the change. Not stated
 * for what no operator does (an end date passing, a role's capabilities
 * edited): a module that must notice those sweeps for them. Internal: on the
 * domain bus only, never sent to a webhook.
 */
export const MEMBERSHIP_CHANGED = defineDomainEvent<MembershipChangedPayload>({
  key: "kernel.membership.changed",
  since: "1.0.0",
  contractTest: "test/integration/helpdesk-departed-events.test.ts",
  description:
    "Somebody's membership of an organisation, or their place on one of its teams, changed or ended.",
  internal: true,
  schema: {
    type: "object",
    required: ["organizationId", "userId"],
    additionalProperties: false,
    properties: {
      organizationId: { type: "string", minLength: 1, maxLength: 64 },
      userId: { type: "string", minLength: 1, maxLength: 64 },
    },
  },
});
