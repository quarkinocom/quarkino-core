import { findReadableEntry } from "../../modules/content/public/readers.js";
import {
  readContentTypeConfig,
  readUgcConfig,
  UGC_FIELD_KEYS,
  type UgcFieldKey,
  type UgcFieldRequirement,
  type UgcRatingConfig,
  type UgcTypeConfig,
} from "../../models/content/content-relations.config.js";
import { findContentTypeByKey } from "../../repositories/content/content-type.repository.js";
import { NotFoundError } from "../../utils/app-error.js";
import { localeOrDefault } from "../i18n/locale-settings.js";

/**
 * The UGC configuration layer (M24 T24.2) — the Quark `Commenting`+`Rate`
 * distillation. A content type becomes UGC-enabled purely via `config.ugc`;
 * nothing here is domain-specific. The field matrix, moderation mode, guest/login
 * rules, nesting depth, and rating are all read from config, so a project shapes
 * its comment/review form from the panel with no migration.
 */

/**
 * The active UGC config for a type, or null when the type is not UGC-enabled.
 *
 * There is no per-entry level (F-224). One was designed (Quark SETTING_IN_POST) and
 * the merge was written, but an entry has nowhere to store an override and no caller
 * ever passed one, so a type that switched `perEntryOverride` on got nothing. It was
 * removed rather than left as a switch that does nothing; a per-entry level would
 * start from where the override is stored.
 */
export function resolveUgcConfig(contentTypeConfig: unknown): UgcTypeConfig | null {
  const base = readContentTypeConfig(contentTypeConfig).ugc;
  if (!base || !base.enabled) return null;
  return base;
}

/** Assert a type is UGC-enabled, returning its resolved config (404 otherwise). */
export function assertUgcEnabled(contentTypeConfig: unknown): UgcTypeConfig {
  const config = resolveUgcConfig(contentTypeConfig);
  if (!config) throw new NotFoundError({ messageKey: "ugc.this_content_type_does_not_accept" });
  return config;
}

/** The moderation status a fresh post lands in: auto ⇒ APPROVED, manual ⇒ PENDING. */
export function initialPostStatus(
  config: Pick<UgcTypeConfig, "moderation">,
): "APPROVED" | "PENDING" {
  return config.moderation === "auto" ? "APPROVED" : "PENDING";
}

/**
 * The moderation a type's posts are judged under, read from the type's config
 * EVEN WHEN UGC has since been switched off on it (#1104). The author's own list
 * still shows those posts, and masks them in the configuration they were
 * written under; `resolveUgcConfig` answers null for a disabled type, which is
 * right for the submit path and would leave the list with nothing to mask by.
 */
export function moderationOf(contentTypeConfig: unknown): Pick<UgcTypeConfig, "moderation"> {
  const ugc = readContentTypeConfig(contentTypeConfig).ugc ?? readUgcConfig({});
  return { moderation: ugc.moderation };
}

/**
 * The viewer a collection plan is computed for. A logged-in user's identity is
 * used to pre-fill (and thus not re-ask) the matrix's identity fields.
 */
export interface UgcViewer {
  userId?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  phone?: string | null;
  isAdmin?: boolean;
}

export interface CollectionFieldPlan {
  key: UgcFieldKey;
  requirement: Exclude<UgcFieldRequirement, "off">;
  prefilled: boolean;
  value?: string;
}

export type PostDenyReason = "submit_closed" | "login_required" | "guests_not_allowed";

export interface UgcCollectionPlan {
  fields: CollectionFieldPlan[];
  rating: UgcRatingConfig;
  maxDepth: number;
  allowPrivate: boolean;
  canPost: boolean;
  canReply: boolean;
  denyReason?: PostDenyReason;
}

/**
 * The pure heart of T24.2: given the resolved config and who's viewing, decide
 * which fields to collect, which are pre-filled from the account, whether a
 * rating applies, and whether the viewer may post/reply. Keeping this one pure
 * function is what makes the API and the write-time validation agree.
 */
export function resolveCollectionPlan(
  config: UgcTypeConfig,
  viewer: UgcViewer = {},
): UgcCollectionPlan {
  const loggedIn = !!viewer.userId;
  const fullName = [viewer.firstName, viewer.lastName].filter(Boolean).join(" ").trim();
  const prefill: Partial<Record<UgcFieldKey, string>> = {};
  if (loggedIn) {
    if (fullName) prefill.name = fullName;
    if (viewer.email) prefill.email = viewer.email;
    if (viewer.phone) prefill.mobile = viewer.phone;
  }

  const fields: CollectionFieldPlan[] = [];
  for (const key of UGC_FIELD_KEYS) {
    const requirement = config.fields[key];
    if (requirement === "off") continue;
    const value = prefill[key];
    fields.push({
      key,
      requirement,
      prefilled: value !== undefined,
      ...(value !== undefined ? { value } : {}),
    });
  }

  let canPost = true;
  let denyReason: PostDenyReason | undefined;
  if (!config.submitActive) {
    canPost = false;
    denyReason = "submit_closed";
  } else if (config.requireLogin && !loggedIn) {
    canPost = false;
    denyReason = "login_required";
  } else if (!loggedIn && !config.allowGuests) {
    canPost = false;
    denyReason = "guests_not_allowed";
  }

  const canReply = viewer.isAdmin === true || (canPost && config.allowUserReplies);

  return {
    fields,
    rating: config.rating,
    maxDepth: config.maxDepth,
    allowPrivate: config.allowPrivate,
    canPost,
    canReply,
    ...(denyReason ? { denyReason } : {}),
  };
}

export interface UgcFormView {
  type: string;
  slug: string;
  displayActive: boolean;
  plan: UgcCollectionPlan;
}

/**
 * The public UGC-form view for an entry (T24.2): the resolved field matrix +
 * rating settings + pre-fill map + whether the viewer may post/reply — so the
 * frontend renders the exact form. 404 when the type isn't UGC-enabled or the
 * entry isn't a published entry of it. No internal ids leak.
 */
export async function getUgcFormView(
  typeKey: string,
  slug: string,
  viewer: UgcViewer = {},
  opts: { locale?: string; storefront?: string | null } = {},
): Promise<UgcFormView> {
  const type = await findContentTypeByKey(typeKey);
  if (!type || !type.isActive) throw new NotFoundError({ messageKey: "content.type_not_found" });
  const config = resolveUgcConfig(type.config);
  if (!config) throw new NotFoundError({ messageKey: "ugc.this_content_type_does_not_accept" });
  // 🔒 The reader's own gate (F-054): a members-only entry, or another shop's,
  // is the same 404 as one that does not exist.
  const entry = await findReadableEntry(type.id, slug, await localeOrDefault(opts.locale), {
    userId: viewer.userId ?? null,
    storefront: opts.storefront ?? null,
  });
  if (!entry) throw new NotFoundError({ messageKey: "entry.not_found" });

  return {
    type: typeKey,
    slug,
    displayActive: config.displayActive,
    plan: resolveCollectionPlan(config, viewer),
  };
}
