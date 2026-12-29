import { ValidationError } from "../../utils/app-error.js";
import { throwMergedValidation } from "../../utils/validation-merge.js";

/**
 * Type-level relation settings stored on `ContentType.config` (M14). Two shapes:
 *
 *   reverseRelations — named incoming views. `key` is the public relation name;
 *     entries of `fromTypeKey` whose REFERENCE field `fromFieldKey` points at this
 *     type are the members (e.g. `articles` ← `blog-post.author`).
 *   inheritsFrom     — which of THIS type's REFERENCE fields designates the
 *     inheritance parent an entry inherits its content from (e.g. Program's
 *     `method` field). `null` clears it.
 *
 * The JSON is validated for **shape** here (throws {@link ValidationError}); the
 * **referential** checks (the keys point at real types/fields) live in the admin
 * service, which has DB access. Stored config is trusted and read back as-is.
 */

export interface ReverseRelationSpec {
  key: string;
  fromTypeKey: string;
  fromFieldKey: string;
  label?: string;
}

export interface InheritsFromSpec {
  fieldKey: string;
}

/** A required-document type in a case (M22 T22.2). */
export interface CaseDocTypeSpec {
  key: string;
  label: string;
  required?: boolean;
}

/**
 * The **case config** (M22): flipping a content type into a "case type". Nothing
 * is immigration-specific — the label, form, statuses, required docs, and guest
 * access are all data, changeable in the panel without a migration.
 */
export interface CaseTypeConfig {
  enabled: boolean;
  label?: string;
  /** A form-builder Form (by slug) whose fields are the per-type dynamic record. */
  formSlug?: string;
  /** The allowed status keys; `status` is validated against this set. */
  statuses: string[];
  /** The status a new case starts in (must be in `statuses`). */
  initialStatus: string;
  /** Statuses after which the case is closed (subset of `statuses`). */
  terminalStatuses?: string[];
  /**
   * Statuses in which the case is back with the CUSTOMER (subset of `statuses`).
   *
   * §6.17 answer A, spelled the way this config already spells a per-status
   * property: a subset of the status list, exactly like `terminalStatuses`
   * beside it. A convention on the status key (B) is invisible from the admin
   * screen, and "any backwards move re-opens" (C) is wrong for a backwards move
   * between two internal statuses — ordinary triage, which must not hand the
   * case back to the applicant.
   *
   * An operator moves a case here to ask a question; until #888 `submittedAt`
   * stayed stamped, editability was derived from it, and the customer could not
   * answer the question they had just been asked.
   */
  awaitsCustomerStatuses?: string[];
  /** Optional guided flow `{ from: [allowed to…] }`; absent = any → any within the set. */
  transitions?: Record<string, string[]>;
  /** The checklist of documents this case type expects. */
  requiredDocTypes?: CaseDocTypeSpec[];
  /** When true, a case may be tracked publicly by trackingCode + email. */
  guestTracking?: boolean;
}

/**
 * The UGC (reviews + comments) config (M24), the Quark `Commenting`+`Rate`
 * distillation. Turning UGC on for a content type and **shaping its form from the
 * panel** — which identity fields to collect and at what requirement — with zero
 * code, plus every behavior toggle, at the type level.
 */

/** A UGC identity field's collection requirement (Quark no_receive|optional|required). */
export type UgcFieldRequirement = "off" | "optional" | "required";

/** The collectable identity fields — the "customizable comment form" matrix. */
export const UGC_FIELD_KEYS = [
  "name",
  "title",
  "text",
  "email",
  "mobile",
  "tel",
  "website",
  "company",
  "country",
  "attachment",
] as const;
export type UgcFieldKey = (typeof UGC_FIELD_KEYS)[number];

export interface UgcRatingConfig {
  enabled: boolean;
  scale: number; // max stars (>= 2)
  required: boolean; // a review must carry a rating
}

export interface UgcTypeConfig {
  enabled: boolean;
  submitActive: boolean; // accept new posts
  displayActive: boolean; // show approved posts publicly
  moderation: "auto" | "manual"; // Quark AUTO_VERIFY — auto ⇒ APPROVED on submit
  requireLogin: boolean; // only authenticated users may post
  allowGuests: boolean; // anonymous posts allowed (ignored when requireLogin)
  allowUserReplies: boolean; // Quark REPLY_BY_USERS — users (not just admins) may reply
  allowPrivate: boolean; // Quark CAN_SEND_PRIVATE — a post visible only to admins
  maxDepth: number; // Quark MAX_LAYERS_COUNT — nesting depth 1..5
  rating: UgcRatingConfig; // Rate module, combinable
  fields: Record<UgcFieldKey, UgcFieldRequirement>; // the requirement matrix
  attachmentMime?: string[]; // allowed attachment MIME (else the media document default)
  /**
   * The upload policy governing attachments here (M36 T36.1b), by key.
   *
   * Named the same way a content IMAGE field and a form FILE field name theirs,
   * because it is the same fact. Absent means the `ugc_attachment` policy, which
   * carries exactly the rules this context had before it existed.
   */
  uploadPolicyKey?: string;
  editWindowMinutes: number; // how long an author may edit their own post (0 = never)
  notify?: string[]; // which ugc.* events fire for this type (empty = all defaults)
}

/** A stored sale-rule value (M29 T29.3) — mirrors the registry's `SaleValue`. */
/**
 * Whether a type's ratings may order a list the public sees (#65): asked of
 * them, and not withdrawn. A read that SHOWS them asks `ifDisplayed`.
 */
export function ratingsArePublic(ugc: UgcTypeConfig | undefined): boolean {
  return ugc?.enabled === true && ugc.displayActive && ugc.rating.enabled;
}

export type SaleRuleValue = string | number | boolean | string[] | null;

/**
 * The **sale rules** (M29): flipping a content type into a shop type and holding
 * its selling rules. The value bag is FLAT — one namespace across every panel,
 * exactly as Quark's `sale_settings` meta is — and its keys are validated
 * against the panel registry on write (`sale-rules/validate.ts`), never here:
 * this module owns shape, the registry owns meaning.
 */
export interface SaleTypeConfig {
  enabled: boolean;
  values: Record<string, SaleRuleValue>;
}

/**
 * The **layout config** (M46 D46.1): whether this type's entries may be laid
 * out in rows and columns rather than a flat stack.
 *
 * OPT-IN, and the default being OFF is the whole control. Every existing type
 * keeps a byte-identical payload until somebody turns layout on for it, which
 * is what makes "nothing changed for types that did not ask for this" provable
 * rather than hoped for. It is also the honest answer to the product question
 * behind T46.0a — some content genuinely should stay a single column, and a
 * type that says so should not be offered a grid.
 */
export interface LayoutTypeConfig {
  /** COLLECTION/SINGLETON types: this type's entries are laid out in rows. */
  enabled: boolean;
  /**
   * BLOCK types: this block may CONTAIN rows (M46 T46.1b).
   *
   * Declared per type rather than universal, and default false. "Any block may
   * contain any block" reads as flexibility and means every block type in the
   * instance is now a container an editor can nest into by accident — including
   * the ones whose renderer has no slot to put a child in. A container is a
   * deliberate kind of block, so it says so.
   */
  container?: boolean;
}

/**
 * Which engagement surfaces this content type offers (M44 T44.2b).
 *
 * Per TYPE rather than per instance, following the precedent, where
 * `$model->type->has(StatisticFeature::FEATURE_SLUG)` gates whether a count is
 * even shown. A storefront wants ratings on a product and not on a legal page,
 * and a global switch cannot express that.
 *
 * Everything defaults OFF. That is the conservative direction and the one that
 * changes nothing on upgrade: a type that says nothing behaves exactly as it
 * did, and a surface an instance does not want answers 404 rather than existing
 * quietly (T44.0a AC7).
 */
export interface EngagementTypeConfig {
  /** Reactions on entries of this type. Off ⇒ the reaction endpoint is 404. */
  reactions: boolean;
  /**
   * Whether the NEGATIVE value is offered.
   *
   * D44.4 keeps the negative value in the product — a rating that can only be
   * positive is a decoration rather than a measure — and this is the per-type
   * expression of that, not a contradiction of it: a type may offer a plain
   * "like" while another offers a full range.
   */
  negativeReactions: boolean;
  /** Favourites on entries of this type (T44.3a). */
  favourites: boolean;
  /** Editorial pinning on entries of this type (T44.4a). */
  pinning: boolean;
}

/**
 * Whether this content type's entries nest (M44 T44.5a).
 *
 * Separate from `engagement` on purpose: nesting is a STRUCTURAL property of
 * the content — it changes what a URL is and what a breadcrumb says — while the
 * engagement switches decide which optional surfaces exist. Folding a
 * structural fact into a bag of feature toggles is how a content type ends up
 * with one setting that means two things.
 *
 * Off by default, so a flat type stays flat and nothing acquires a tree by
 * upgrade.
 */
export interface HierarchyTypeConfig {
  enabled: boolean;
  /**
   * The deepest a chain may go, root inclusive.
   *
   * A cap rather than a preference. Cycle prevention costs a walk up the
   * ancestors, and this is what bounds it — which is why the two live in the
   * same task and why there is no "unlimited".
   */
  maxDepth: number;
  /**
   * Whether the public URL is composed from the ancestor chain (T44.5b).
   *
   * Opt-in, and the reason is a consequence rather than a preference: a
   * composed URL CHANGES when a parent moves, so switching this on means every
   * parent move mints redirects for every descendant. M47 owns that behaviour;
   * this flag is what asks for it.
   */
  composedUrls: boolean;
}

/** Six is the depth beyond which a breadcrumb stops being readable, and the trail cap already agrees. */
export const DEFAULT_HIERARCHY_MAX_DEPTH = 6;

/** The default hierarchy config: flat. */
export function defaultHierarchyConfig(): HierarchyTypeConfig {
  return { enabled: false, maxDepth: DEFAULT_HIERARCHY_MAX_DEPTH, composedUrls: false };
}

/** Tolerant read of a stored hierarchy config — never throws. */
export function readHierarchyConfig(value: Record<string, unknown>): HierarchyTypeConfig {
  const out = defaultHierarchyConfig();
  out.enabled = value.enabled === true;
  if (typeof value.maxDepth === "number" && value.maxDepth >= 1 && value.maxDepth <= 20) {
    out.maxDepth = Math.floor(value.maxDepth);
  }
  if (typeof value.composedUrls === "boolean") out.composedUrls = value.composedUrls;
  return out;
}

/** Strict shape validation on the admin write path. */
export function normalizeHierarchyConfig(input: unknown): HierarchyTypeConfig {
  if (!isObject(input)) {
    refuse("config.hierarchy", "config.config_hierarchy_must_be_an_object");
  }
  const out = defaultHierarchyConfig();
  if (input.enabled !== undefined) {
    if (typeof input.enabled !== "boolean") {
      refuse("config.hierarchy.enabled", "config.hierarchy_enabled_not_boolean");
    }
    out.enabled = input.enabled;
  }
  if (input.maxDepth !== undefined) {
    const depth = input.maxDepth;
    if (typeof depth !== "number" || !Number.isInteger(depth) || depth < 1 || depth > 20) {
      refuse("config.hierarchy.maxDepth", "config.hierarchy_max_depth_out_of_range");
    }
    out.maxDepth = depth;
  }
  if (input.composedUrls !== undefined) {
    if (typeof input.composedUrls !== "boolean") {
      refuse("config.hierarchy.composedUrls", "config.hierarchy_composed_urls_not_boolean");
    }
    out.composedUrls = input.composedUrls;
  }
  // Composed URLs on a flat type would be a promise nothing can keep: there is
  // no chain to compose from.
  if (out.composedUrls && !out.enabled) {
    refuse("config.hierarchy.composedUrls", "config.hierarchy_urls_need_hierarchy");
  }
  return out;
}

/** The default engagement config for a type that has not customised it: nothing on. */
export function defaultEngagementConfig(): EngagementTypeConfig {
  return { reactions: false, negativeReactions: false, favourites: false, pinning: false };
}

/** The engagement switches for a content type, defaulting to everything off. */
export function engagementConfigFor(config: unknown): EngagementTypeConfig {
  return readContentTypeConfig(config).engagement ?? defaultEngagementConfig();
}

export interface ContentTypeConfig {
  reverseRelations?: ReverseRelationSpec[];
  inheritsFrom?: InheritsFromSpec | null;
  /** M22 — case engine config; when `enabled`, users can open a case on this type. */
  case?: CaseTypeConfig;
  /** M24 — UGC (reviews + comments) config; when `enabled`, entries accept UGC. */
  ugc?: UgcTypeConfig;
  /** M29 — sale rules; when `enabled`, this type is a shop type. */
  sale?: SaleTypeConfig;
  /** M46 — page layout; when `enabled`, entries of this type carry rows and columns. */
  layout?: LayoutTypeConfig;
  /** M44 — which engagement surfaces this type offers. Absent means none. */
  engagement?: EngagementTypeConfig;
  /** M44 — whether this type's entries nest, and how deep. Absent means flat. */
  hierarchy?: HierarchyTypeConfig;
  /**
   * The REFERENCE field to climb for the DEFAULT breadcrumb trail (M14 T14.4).
   * When unset, the breadcrumb falls back to `inheritsFrom.fieldKey` (the hub an
   * entry inherits from is usually also its primary parent).
   */
  breadcrumbParentField?: string;
  /**
   * The DEFAULT spec form (by `SpecForm.key`) for this type's entries (M15). A
   * category (`Term.specFormId`) takes precedence; this is the type-level
   * fallback when no attached term carries a form. Validated to a real active
   * form on write.
   */
  specFormKey?: string;
  /**
   * Mint a short link for every entry of this type when it is created (M47
   * T47.2a). A section of its own since F-178: it used to be read by the
   * short-link service and known to neither the normaliser nor the reader, so
   * the API could not set it and any config or sale-rule save erased it.
   */
  autoShortLink?: boolean;
  /**
   * What a list card of this type carries besides its fixed keys: the fields
   * named here, under `fields` on the card. An allow-list, because a card is
   * read twenty-four at a time and a whole document per card is what the page
   * read is for. Read by the catalogue's product card.
   */
  card?: CardTypeConfig;
  /**
   * Where an entry of this type lives on the storefront, as a pattern:
   * `/collections/{slug}`, `/{key}/{slug}`. Absent, an entry is `/{slug}` as
   * it always was. The canonical, the sitemap and the redirect mirror read it
   * through the entry's composed address, so all three name one URL.
   */
  pathPattern?: string;
}

const TYPE_PATH_PLACEHOLDER = /\{([^}]*)\}/g;

/**
 * The messageKey of what is wrong with a type's path pattern, or null when it
 * is usable. `{slug}` must be the last segment, and appear once: a path is
 * resolved back to its entry by its last segment, so a slug anywhere else
 * would publish URLs nothing can answer. `{key}` (the type's key) is optional.
 * There is no `{locale}`: a canonical path carries none, the language is
 * negotiated per request.
 */
export function typePathPatternProblem(
  value: unknown,
):
  | "config.path_pattern_not_a_pattern"
  | "config.path_pattern_unknown_placeholder"
  | "config.path_pattern_slug_last"
  | null {
  if (typeof value !== "string") return "config.path_pattern_not_a_pattern";
  if (!value.startsWith("/") || /[\s?#%]/.test(value) || value.length > 200) {
    return "config.path_pattern_not_a_pattern";
  }
  const names = [...value.matchAll(TYPE_PATH_PLACEHOLDER)].map((match) => match[1]);
  if (names.some((name) => name !== "slug" && name !== "key")) {
    return "config.path_pattern_unknown_placeholder";
  }
  if (!value.endsWith("/{slug}") || names.filter((name) => name === "slug").length !== 1) {
    return "config.path_pattern_slug_last";
  }
  return null;
}

/** An entry's path under its type's pattern. */
export function typePathOf(pattern: string, typeKey: string, slug: string): string {
  return pattern.replaceAll("{key}", typeKey).replaceAll("{slug}", slug);
}

/** The fields a list card carries (see `ContentTypeConfig.card`). */
export interface CardTypeConfig {
  fields: string[];
}

/** At most this many fields on a card: a card is a summary, and each one is bytes on every row. */
export const MAX_CARD_FIELDS = 12;

const KEY_RE = /^[a-z][a-z0-9_-]*$/i;
const STATUS_KEY_RE = /^[a-z][a-z0-9_]*$/;

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/**
 * A content-TYPE config rejection that names the path it failed at (#1099).
 *
 * 🔴 Wave 7's #833 moved every per-FIELD config rejection to one envelope — a
 * 422 `VALIDATION_FAILED` carrying `details.fields` with the path inside the
 * config that failed — across four surfaces, and recorded the content-type
 * config as the half it deliberately left. This is that half.
 *
 * The argument is the one #833 made and it has not changed: a `BadRequestError`
 * carries a message and no `details.fields`, so a panel renders it as an
 * unattached banner — the operator is told something about their configuration
 * without being told where. `ValidationError` rather than a 400 with fields
 * bolted on, because `REQUEST_VALIDATION` is what the AJV handler produces for
 * a SCHEMA failure and this runs after the schema passed, enforcing rules AJV
 * cannot express.
 *
 * `path` reaches inside arrays — `config.reverseRelations[1].key`,
 * `config.case.requiredDocTypes[0].key` — because a config is a tree and an
 * operator editing one needs the branch, not the trunk.
 */
function refuse(path: string, messageKey: string, params?: Record<string, string | number>): never {
  throw new ValidationError(
    { [path]: messageKey },
    params ? { messageKey, params } : { messageKey },
  );
}

function requireKey(value: unknown, where: string): string {
  if (typeof value !== "string" || !value.trim()) {
    refuse(where, "config.field_required", { where });
  }
  return value.trim();
}

/**
 * Tolerant read of a stored (already-validated) config. Never throws — malformed
 * or partial rows are simply dropped, so a legacy/hand-edited row never 500s a
 * read. Use this on read paths; use {@link normalizeContentTypeConfig} on write.
 */
export function readContentTypeConfig(value: unknown): ContentTypeConfig {
  if (!isObject(value)) return {};
  const out: ContentTypeConfig = {};

  if (Array.isArray(value.reverseRelations)) {
    const relations = value.reverseRelations
      .filter(
        (r): r is Record<string, unknown> =>
          isObject(r) &&
          typeof r.key === "string" &&
          typeof r.fromTypeKey === "string" &&
          typeof r.fromFieldKey === "string",
      )
      .map((r) => ({
        key: r.key as string,
        fromTypeKey: r.fromTypeKey as string,
        fromFieldKey: r.fromFieldKey as string,
        ...(typeof r.label === "string" ? { label: r.label } : {}),
      }));
    if (relations.length > 0) out.reverseRelations = relations;
  }

  const inherits = value.inheritsFrom;
  if (isObject(inherits) && typeof inherits.fieldKey === "string") {
    out.inheritsFrom = { fieldKey: inherits.fieldKey };
  } else if (inherits === null) {
    out.inheritsFrom = null;
  }
  if (typeof value.breadcrumbParentField === "string") {
    out.breadcrumbParentField = value.breadcrumbParentField;
  }
  if (typeof value.specFormKey === "string") {
    out.specFormKey = value.specFormKey;
  }
  if (typeof value.autoShortLink === "boolean") {
    out.autoShortLink = value.autoShortLink;
  }
  if (isObject(value.card) && Array.isArray(value.card.fields)) {
    out.card = {
      fields: value.card.fields.filter((key): key is string => typeof key === "string"),
    };
  }
  // A stored pattern that is no longer usable reads as none: `/{slug}`, the
  // address every entry had before, rather than a URL nothing answers.
  if (typePathPatternProblem(value.pathPattern) === null) {
    out.pathPattern = value.pathPattern as string;
  }
  if (isObject(value.case) && typeof value.case.enabled === "boolean") {
    out.case = readCaseConfig(value.case);
  }
  if (isObject(value.ugc)) {
    out.ugc = readUgcConfig(value.ugc);
  }
  if (isObject(value.sale)) {
    out.sale = readSaleConfig(value.sale);
  }
  if (isObject(value.layout)) {
    out.layout = { enabled: value.layout.enabled === true };
    if (value.layout.container !== undefined)
      out.layout.container = value.layout.container === true;
  }
  if (isObject(value.engagement)) {
    out.engagement = readEngagementConfig(value.engagement);
  }
  if (isObject(value.hierarchy)) {
    out.hierarchy = readHierarchyConfig(value.hierarchy);
  }
  return out;
}

/**
 * Tolerant read of a stored sale config (M29 T29.3) — never throws. A value of
 * an unsupported shape is dropped rather than rejected, so a hand-edited or
 * legacy row can never 500 a storefront read; the registry decides which keys
 * still MEAN anything when the rules are resolved.
 */
export function readSaleConfig(value: Record<string, unknown>): SaleTypeConfig {
  const values: Record<string, SaleRuleValue> = {};
  if (isObject(value.values)) {
    for (const [key, raw] of Object.entries(value.values)) {
      if (
        raw === null ||
        typeof raw === "string" ||
        typeof raw === "boolean" ||
        (typeof raw === "number" && Number.isFinite(raw)) ||
        (Array.isArray(raw) && raw.every((v) => typeof v === "string"))
      ) {
        values[key] = raw;
      }
    }
  }
  return { enabled: value.enabled === true, values };
}

/** The default UGC config for a type that hasn't customized it. */
function defaultUgcConfig(): UgcTypeConfig {
  return {
    enabled: false,
    submitActive: true,
    displayActive: true,
    moderation: "manual",
    requireLogin: false,
    allowGuests: true,
    allowUserReplies: true,
    allowPrivate: false,
    maxDepth: 3,
    rating: { enabled: false, scale: 5, required: false },
    fields: {
      name: "required",
      title: "off",
      text: "required",
      email: "required",
      mobile: "off",
      tel: "off",
      website: "off",
      company: "off",
      country: "off",
      attachment: "off",
    },
    editWindowMinutes: 15,
  };
}

/**
 * The hard ceiling on comment nesting (Quark MAX_LAYERS_COUNT).
 *
 * Both the write validator and the tolerant read clamp to it, so a stored
 * config can never make a thread deeper than this however it got written —
 * which is what lets `publicUgcItemSchema` unroll the reply tree to a finite
 * depth instead of leaving it open. Raising it here without widening that
 * schema would silently truncate the deepest replies off the wire, and
 * `test/unit/ugc-nesting-depth.test.ts` fails if the two ever disagree.
 */
export const UGC_MAX_NESTING_DEPTH = 5;

const UGC_REQUIREMENTS: readonly UgcFieldRequirement[] = ["off", "optional", "required"];

/** Tolerant read of a stored (already-validated) UGC config — never throws. */
export function readUgcConfig(value: Record<string, unknown>): UgcTypeConfig {
  const out = defaultUgcConfig();
  out.enabled = value.enabled === true;
  if (typeof value.submitActive === "boolean") out.submitActive = value.submitActive;
  if (typeof value.displayActive === "boolean") out.displayActive = value.displayActive;
  if (value.moderation === "auto" || value.moderation === "manual")
    out.moderation = value.moderation;
  if (typeof value.requireLogin === "boolean") out.requireLogin = value.requireLogin;
  if (typeof value.allowGuests === "boolean") out.allowGuests = value.allowGuests;
  if (typeof value.allowUserReplies === "boolean") out.allowUserReplies = value.allowUserReplies;
  if (typeof value.allowPrivate === "boolean") out.allowPrivate = value.allowPrivate;
  if (
    typeof value.maxDepth === "number" &&
    value.maxDepth >= 1 &&
    value.maxDepth <= UGC_MAX_NESTING_DEPTH
  ) {
    out.maxDepth = Math.floor(value.maxDepth);
  }
  if (isObject(value.rating)) {
    const r = value.rating;
    out.rating = {
      enabled: r.enabled === true,
      scale: typeof r.scale === "number" && r.scale >= 2 ? Math.floor(r.scale) : 5,
      required: r.required === true,
    };
  }
  if (isObject(value.fields)) {
    for (const key of UGC_FIELD_KEYS) {
      const v = value.fields[key];
      if (v === "off" || v === "optional" || v === "required") out.fields[key] = v;
    }
  }
  if (Array.isArray(value.attachmentMime)) {
    out.attachmentMime = value.attachmentMime.filter((m): m is string => typeof m === "string");
  }
  if (typeof value.uploadPolicyKey === "string" && value.uploadPolicyKey) {
    out.uploadPolicyKey = value.uploadPolicyKey;
  }
  if (typeof value.editWindowMinutes === "number" && value.editWindowMinutes >= 0) {
    out.editWindowMinutes = Math.floor(value.editWindowMinutes);
  }
  if (Array.isArray(value.notify)) {
    out.notify = value.notify.filter((n): n is string => typeof n === "string");
  }
  return out;
}

/** Tolerant read of a stored (already-validated) case config — never throws. */
function readCaseConfig(value: Record<string, unknown>): CaseTypeConfig {
  const statuses = Array.isArray(value.statuses)
    ? value.statuses.filter((s): s is string => typeof s === "string")
    : [];
  const out: CaseTypeConfig = {
    enabled: value.enabled === true,
    statuses,
    initialStatus:
      typeof value.initialStatus === "string" ? value.initialStatus : (statuses[0] ?? ""),
  };
  if (typeof value.label === "string") out.label = value.label;
  if (typeof value.formSlug === "string") out.formSlug = value.formSlug;
  if (Array.isArray(value.terminalStatuses)) {
    out.terminalStatuses = value.terminalStatuses.filter((s): s is string => typeof s === "string");
  }
  if (Array.isArray(value.awaitsCustomerStatuses)) {
    out.awaitsCustomerStatuses = value.awaitsCustomerStatuses.filter(
      (s): s is string => typeof s === "string",
    );
  }
  if (isObject(value.transitions)) {
    const t: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(value.transitions)) {
      if (Array.isArray(v)) t[k] = v.filter((x): x is string => typeof x === "string");
    }
    out.transitions = t;
  }
  if (Array.isArray(value.requiredDocTypes)) {
    out.requiredDocTypes = value.requiredDocTypes
      .filter((d): d is Record<string, unknown> => isObject(d) && typeof d.key === "string")
      .map((d) => ({
        key: d.key as string,
        label: typeof d.label === "string" ? d.label : (d.key as string),
        ...(d.required === true ? { required: true } : {}),
      }));
  }
  if (value.guestTracking === true) out.guestTracking = true;
  return out;
}

/**
 * Strict shape validation for write. Returns a clean {@link ContentTypeConfig}
 * or throws {@link BadRequestError}. `null`/`undefined` normalize to `{}`.
 */
export function normalizeContentTypeConfig(input: unknown): ContentTypeConfig {
  if (input === null || input === undefined) return {};
  if (!isObject(input)) {
    refuse("config", "config.config_must_be_an_object");
  }

  const out: ContentTypeConfig = {};

  /*
   * 🔴 AC3 — every offender at once, not the first.
   *
   * A config is edited as a whole: an operator who mistyped three sections and
   * is told about one fixes it, resubmits, and is told about the next. Each
   * top-level section validates independently and its refusal is collected
   * rather than thrown, so one request answers with one `details.fields`
   * carrying every path that failed.
   *
   * Within a section the FIRST failure still stops that section, and the
   * distinction is deliberate: the members of a section are usually
   * interdependent — a `transitions` map is checked against the `statuses` it
   * names — so continuing past a broken one reports failures that are
   * consequences of the first rather than faults of their own.
   */
  const failures: ValidationError[] = [];
  const section = (run: () => void): void => {
    try {
      run();
    } catch (error) {
      if (!(error instanceof ValidationError)) throw error;
      failures.push(error);
    }
  };

  section(() => {
    if (input.reverseRelations !== undefined) {
      if (!Array.isArray(input.reverseRelations)) {
        refuse("config.reverseRelations", "config.config_reverserelations_must_be_an_array");
      }
      const seen = new Set<string>();
      out.reverseRelations = input.reverseRelations.map((raw, i) => {
        if (!isObject(raw)) {
          refuse(`config.reverseRelations[${i}]`, "config.reverse_relation_not_object", { i });
        }
        const key = requireKey(raw.key, `config.reverseRelations[${i}].key`);
        if (!KEY_RE.test(key)) {
          refuse(`config.reverseRelations[${i}].key`, "config.reverse_relation_invalid_key", {
            i,
            key,
          });
        }
        if (seen.has(key)) {
          refuse(`config.reverseRelations[${i}].key`, "config.reverse_relation_duplicate_key", {
            key,
          });
        }
        seen.add(key);
        const spec: ReverseRelationSpec = {
          key,
          fromTypeKey: requireKey(raw.fromTypeKey, `config.reverseRelations[${i}].fromTypeKey`),
          fromFieldKey: requireKey(raw.fromFieldKey, `config.reverseRelations[${i}].fromFieldKey`),
        };
        if (raw.label !== undefined) {
          if (typeof raw.label !== "string") {
            refuse(
              `config.reverseRelations[${i}].label`,
              "config.reverse_relation_label_not_string",
              { i },
            );
          }
          spec.label = raw.label;
        }
        return spec;
      });
    }
  });

  section(() => {
    if (input.inheritsFrom !== undefined) {
      if (input.inheritsFrom === null) {
        out.inheritsFrom = null;
      } else if (isObject(input.inheritsFrom)) {
        out.inheritsFrom = {
          fieldKey: requireKey(input.inheritsFrom.fieldKey, "config.inheritsFrom.fieldKey"),
        };
      } else {
        refuse("config.inheritsFrom", "config.config_inheritsfrom_must_be_an_object");
      }
    }
  });

  section(() => {
    if (input.breadcrumbParentField !== undefined) {
      out.breadcrumbParentField = requireKey(
        input.breadcrumbParentField,
        "config.breadcrumbParentField",
      );
    }
  });

  section(() => {
    if (input.specFormKey !== undefined) {
      const specFormKey = requireKey(input.specFormKey, "config.specFormKey");
      if (!KEY_RE.test(specFormKey)) {
        refuse("config.specFormKey", "config.spec_form_key_invalid", { key: specFormKey });
      }
      out.specFormKey = specFormKey;
    }
  });

  section(() => {
    if (input.autoShortLink !== undefined && input.autoShortLink !== null) {
      if (typeof input.autoShortLink !== "boolean") {
        refuse("config.autoShortLink", "config.auto_short_link_not_boolean");
      }
      out.autoShortLink = input.autoShortLink;
    }
  });

  section(() => {
    if (input.card !== undefined && input.card !== null) {
      if (!isObject(input.card) || !Array.isArray(input.card.fields)) {
        refuse("config.card", "config.card_must_be_an_object");
      }
      if (input.card.fields.length > MAX_CARD_FIELDS) {
        refuse("config.card.fields", "config.card_too_many_fields", { max: MAX_CARD_FIELDS });
      }
      const seen = new Set<string>();
      input.card.fields.forEach((key, i) => {
        if (typeof key !== "string" || !STATUS_KEY_RE.test(key)) {
          refuse(`config.card.fields[${i}]`, "config.card_field_invalid_key", { i });
        }
        if (seen.has(key)) {
          refuse(`config.card.fields[${i}]`, "config.card_field_duplicate", { key });
        }
        seen.add(key);
      });
      out.card = { fields: [...seen] };
    }
  });

  section(() => {
    if (input.case !== undefined && input.case !== null) {
      out.case = normalizeCaseConfig(input.case);
    }
  });

  section(() => {
    if (input.ugc !== undefined && input.ugc !== null) {
      out.ugc = normalizeUgcConfig(input.ugc);
    }
  });

  section(() => {
    if (input.sale !== undefined && input.sale !== null) {
      out.sale = normalizeSaleConfig(input.sale);
    }
  });

  section(() => {
    if (input.layout !== undefined && input.layout !== null) {
      if (!isObject(input.layout)) {
        refuse("config.layout", "config.config_layout_must_be_an_object");
      }
      out.layout = { enabled: input.layout.enabled === true };
      if (input.layout.container !== undefined) {
        out.layout.container = input.layout.container === true;
      }
    }
  });

  section(() => {
    if (input.engagement !== undefined && input.engagement !== null) {
      out.engagement = normalizeEngagementConfig(input.engagement);
    }
  });

  section(() => {
    if (input.hierarchy !== undefined && input.hierarchy !== null) {
      out.hierarchy = normalizeHierarchyConfig(input.hierarchy);
    }
  });

  section(() => {
    if (input.pathPattern !== undefined && input.pathPattern !== null) {
      // Each refusal names its key at the throw, where the message check reads it.
      const problem = typePathPatternProblem(input.pathPattern);
      if (problem === "config.path_pattern_not_a_pattern") {
        refuse("config.pathPattern", "config.path_pattern_not_a_pattern");
      }
      if (problem === "config.path_pattern_unknown_placeholder") {
        refuse("config.pathPattern", "config.path_pattern_unknown_placeholder");
      }
      if (problem === "config.path_pattern_slug_last") {
        refuse("config.pathPattern", "config.path_pattern_slug_last");
      }
      // One producer of an entry's address: a type whose URLs compose from
      // its hierarchy already has one, and two would publish two URLs.
      if (out.hierarchy?.composedUrls === true) {
        refuse("config.pathPattern", "config.path_pattern_with_composed_urls");
      }
      out.pathPattern = input.pathPattern as string;
    }
  });

  // One offender keeps its own sentence; several are merged, each field
  // carried across in the form that survives the render. See the helper.
  throwMergedValidation(failures);
  return out;
}

/** Tolerant read of a stored engagement config — never throws. */
export function readEngagementConfig(value: Record<string, unknown>): EngagementTypeConfig {
  const out = defaultEngagementConfig();
  if (typeof value.reactions === "boolean") out.reactions = value.reactions;
  if (typeof value.negativeReactions === "boolean") out.negativeReactions = value.negativeReactions;
  if (typeof value.favourites === "boolean") out.favourites = value.favourites;
  if (typeof value.pinning === "boolean") out.pinning = value.pinning;
  return out;
}

/**
 * Strict shape validation on the admin write path.
 *
 * A refusal rather than a silent coercion: an operator who typed `"true"` in a
 * panel field meant to switch a public write surface ON should be told, not
 * quietly left with it off.
 */
export function normalizeEngagementConfig(input: unknown): EngagementTypeConfig {
  if (!isObject(input)) {
    refuse("config.engagement", "config.config_engagement_must_be_an_object");
  }
  const out = defaultEngagementConfig();
  for (const key of ["reactions", "negativeReactions", "favourites", "pinning"] as const) {
    const raw = input[key];
    if (raw === undefined) continue;
    if (typeof raw !== "boolean") {
      refuse(`config.engagement.${key}`, "config.engagement_flag_not_boolean", { key });
    }
    out[key] = raw;
  }
  // A negative value on a type that offers no reactions at all is not wrong so
  // much as meaningless, and a config that stores a meaningless combination is
  // one somebody will later read as intent.
  if (out.negativeReactions && !out.reactions) {
    refuse("config.engagement.negativeReactions", "config.engagement_negative_needs_reactions");
  }
  return out;
}

/**
 * Strict SHAPE validation for a type's sale config (M29 T29.3): `enabled` is a
 * boolean and `values` is a flat bag of primitives / string lists. Whether a key
 * is a real rule, and whether its value is in range, is the panel registry's
 * call — enforced on the admin write path, which has the registry and the
 * caller's capabilities.
 */
export function normalizeSaleConfig(input: unknown): SaleTypeConfig {
  if (!isObject(input)) {
    refuse("config.sale", "config.config_sale_must_be_an_object");
  }
  if (input.enabled !== undefined && typeof input.enabled !== "boolean") {
    refuse("config.sale.enabled", "config.sale_enabled_not_boolean");
  }
  const out: SaleTypeConfig = { enabled: input.enabled === true, values: {} };
  if (input.values === undefined || input.values === null) return out;
  if (!isObject(input.values)) {
    refuse("config.sale.values", "config.config_sale_values_must_be_an_object");
  }
  for (const [key, raw] of Object.entries(input.values)) {
    if (!KEY_RE.test(key)) {
      refuse(`config.sale.values.${key}`, "config.sale_invalid_key", { key });
    }
    const ok =
      raw === null ||
      typeof raw === "string" ||
      typeof raw === "boolean" ||
      (typeof raw === "number" && Number.isFinite(raw)) ||
      (Array.isArray(raw) && raw.every((v) => typeof v === "string"));
    if (!ok) {
      refuse(`config.sale.values.${key}`, "config.sale_invalid_value", { key });
    }
    out.values[key] = raw;
  }
  return out;
}

/**
 * Strict shape validation for a type's UGC config (M24). The requirement matrix,
 * nesting depth, and rating scale are checked for internal consistency; nothing
 * here needs the DB. `null`/absent fields fall back to sane defaults.
 */
export function normalizeUgcConfig(input: unknown): UgcTypeConfig {
  if (!isObject(input)) refuse("config.ugc", "config.config_ugc_must_be_an_object");
  const out = defaultUgcConfig();

  out.enabled = input.enabled === true;

  const bool = (key: keyof UgcTypeConfig) => {
    const v = input[key];
    if (v === undefined) return;
    if (typeof v !== "boolean")
      refuse(`config.ugc.${String(key)}`, "config.ugc_flag_not_boolean", { key });
    (out[key] as boolean) = v;
  };
  bool("submitActive");
  bool("displayActive");
  bool("requireLogin");
  bool("allowGuests");
  bool("allowUserReplies");
  bool("allowPrivate");

  if (input.moderation !== undefined) {
    if (input.moderation !== "auto" && input.moderation !== "manual") {
      refuse("config.ugc.moderation", "config.ugc_moderation_enum");
    }
    out.moderation = input.moderation;
  }

  if (input.maxDepth !== undefined) {
    const d = input.maxDepth;
    if (typeof d !== "number" || !Number.isInteger(d) || d < 1 || d > UGC_MAX_NESTING_DEPTH) {
      refuse("config.ugc.maxDepth", "config.config_ugc_maxdepth_must_be_an");
    }
    out.maxDepth = d;
  }

  if (input.rating !== undefined) {
    if (!isObject(input.rating)) refuse("config.ugc.rating", "config.config_ugc_rating_must_be_an");
    const r = input.rating;
    const scale = r.scale;
    if (
      scale !== undefined &&
      (typeof scale !== "number" || !Number.isInteger(scale) || scale < 2)
    ) {
      refuse("config.ugc.rating.scale", "config.config_ugc_rating_scale_must_be");
    }
    out.rating = {
      enabled: r.enabled === true,
      scale: typeof scale === "number" ? scale : 5,
      required: r.required === true,
    };
  }

  if (input.fields !== undefined) {
    if (!isObject(input.fields)) refuse("config.ugc.fields", "config.config_ugc_fields_must_be_an");
    for (const [key, req] of Object.entries(input.fields)) {
      if (!(UGC_FIELD_KEYS as readonly string[]).includes(key)) {
        refuse(`config.ugc.fields.${key}`, "config.ugc_field_unknown", { key });
      }
      if (!UGC_REQUIREMENTS.includes(req as UgcFieldRequirement)) {
        refuse(`config.ugc.fields.${key}`, "config.ugc_field_invalid_value", { key });
      }
      out.fields[key as UgcFieldKey] = req as UgcFieldRequirement;
    }
    // The body text is the one field a post can't do without.
    if (out.fields.text === "off") {
      refuse("config.ugc.fields.text", "config.ugc_field_text_not_off");
    }
  }

  if (input.attachmentMime !== undefined) {
    if (
      !Array.isArray(input.attachmentMime) ||
      !input.attachmentMime.every((m) => typeof m === "string")
    ) {
      refuse("config.ugc.attachmentMime", "config.config_ugc_attachmentmime_must_be_an");
    }
    out.attachmentMime = input.attachmentMime;
  }

  if (input.uploadPolicyKey !== undefined) {
    const key = input.uploadPolicyKey;
    if (typeof key !== "string" || !/^[a-z][a-z0-9_]*$/.test(key)) {
      // Never stringified: an object here would become "[object Object]",
      // which tells the operator nothing about what they actually sent.
      refuse("config.ugc.uploadPolicyKey", "upload_policy.key_invalid", { key: "" });
    }
    out.uploadPolicyKey = key;
  }

  if (input.editWindowMinutes !== undefined) {
    const m = input.editWindowMinutes;
    if (typeof m !== "number" || !Number.isInteger(m) || m < 0) {
      refuse("config.ugc.editWindowMinutes", "config.config_ugc_editwindowminutes_must_be_a");
    }
    out.editWindowMinutes = m;
  }

  if (input.notify !== undefined) {
    if (!Array.isArray(input.notify) || !input.notify.every((n) => typeof n === "string")) {
      refuse("config.ugc.notify", "config.config_ugc_notify_must_be_an");
    }
    out.notify = input.notify;
  }

  return out;
}

/**
 * Strict shape validation for a type's case config (M22). Statuses/transitions
 * are validated for internal consistency; the `formSlug` reference is checked
 * against the DB by the admin service.
 */
export function normalizeCaseConfig(input: unknown): CaseTypeConfig {
  if (!isObject(input)) refuse("config.case", "config.config_case_must_be_an_object");
  const enabled = input.enabled === true;

  const rawStatuses = input.statuses;
  if (!Array.isArray(rawStatuses) || rawStatuses.length === 0) {
    refuse("config.case.statuses", "config.config_case_statuses_must_be_a");
  }
  const statuses: string[] = [];
  const seen = new Set<string>();
  for (const s of rawStatuses) {
    if (typeof s !== "string" || !STATUS_KEY_RE.test(s)) {
      refuse("config.case.statuses", "config.case_status_invalid", { status: String(s) });
    }
    if (seen.has(s)) refuse("config.case.statuses", "config.case_status_duplicate", { status: s });
    seen.add(s);
    statuses.push(s);
  }

  const initialStatus = requireKey(input.initialStatus, "config.case.initialStatus");
  if (!seen.has(initialStatus)) {
    refuse("config.case.initialStatus", "config.case_initial_status_unknown", {
      status: initialStatus,
    });
  }

  const out: CaseTypeConfig = { enabled, statuses, initialStatus };

  if (input.label !== undefined) {
    if (typeof input.label !== "string")
      refuse("config.case.label", "config.config_case_label_must_be_a");
    out.label = input.label;
  }
  if (input.formSlug !== undefined) {
    const formSlug = requireKey(input.formSlug, "config.case.formSlug");
    if (!KEY_RE.test(formSlug)) {
      refuse("config.case.formSlug", "config.case_form_slug_invalid", { slug: formSlug });
    }
    out.formSlug = formSlug;
  }
  if (input.terminalStatuses !== undefined) {
    if (!Array.isArray(input.terminalStatuses)) {
      refuse("config.case.terminalStatuses", "config.config_case_terminalstatuses_must_be_an");
    }
    const terminal: string[] = [];
    for (const s of input.terminalStatuses as unknown[]) {
      if (typeof s !== "string" || !seen.has(s)) {
        refuse("config.case.terminalStatuses", "config.case_terminal_status_unknown", {
          status: String(s),
        });
      }
      terminal.push(s);
    }
    out.terminalStatuses = terminal;
  }
  if (input.awaitsCustomerStatuses !== undefined) {
    if (!Array.isArray(input.awaitsCustomerStatuses)) {
      refuse(
        "config.case.awaitsCustomerStatuses",
        "config.config_case_awaitscustomerstatuses_must_be_an",
      );
    }
    const awaiting: string[] = [];
    for (const s of input.awaitsCustomerStatuses as unknown[]) {
      // The SAME refusal `terminalStatuses` gives, for the same reason: a
      // status nobody declared is a status no transition can reach, so the
      // flag would silently never apply (#888).
      if (typeof s !== "string" || !seen.has(s)) {
        refuse("config.case.awaitsCustomerStatuses", "config.case_awaits_customer_status_unknown", {
          status: String(s),
        });
      }
      awaiting.push(s);
    }
    out.awaitsCustomerStatuses = awaiting;
  }
  if (input.transitions !== undefined) {
    if (!isObject(input.transitions)) {
      refuse("config.case.transitions", "config.config_case_transitions_must_be_an");
    }
    const transitions: Record<string, string[]> = {};
    for (const [from, to] of Object.entries(input.transitions)) {
      if (!seen.has(from)) {
        refuse(`config.case.transitions.${from}`, "config.case_transition_unknown_from", {
          status: from,
        });
      }
      if (!Array.isArray(to)) {
        refuse(`config.case.transitions.${from}`, "config.case_transition_not_array", {
          status: from,
        });
      }
      const targets: string[] = [];
      for (const t of to as unknown[]) {
        if (typeof t !== "string" || !seen.has(t)) {
          refuse(`config.case.transitions.${from}`, "config.case_transition_unknown_to", {
            from,
            status: String(t),
          });
        }
        targets.push(t);
      }
      transitions[from] = targets;
    }
    out.transitions = transitions;
  }
  if (input.requiredDocTypes !== undefined) {
    if (!Array.isArray(input.requiredDocTypes)) {
      refuse("config.case.requiredDocTypes", "config.config_case_requireddoctypes_must_be_an");
    }
    const docSeen = new Set<string>();
    out.requiredDocTypes = (input.requiredDocTypes as unknown[]).map((raw, i) => {
      if (!isObject(raw))
        refuse(`config.case.requiredDocTypes[${i}]`, "config.case_doc_type_not_object", { i });
      const key = requireKey(raw.key, `config.case.requiredDocTypes[${i}].key`);
      if (!STATUS_KEY_RE.test(key)) {
        refuse(`config.case.requiredDocTypes[${i}].key`, "config.case_doc_type_invalid_key", {
          i,
          key,
        });
      }
      if (docSeen.has(key))
        refuse(`config.case.requiredDocTypes[${i}].key`, "config.case_doc_type_duplicate", { key });
      docSeen.add(key);
      const label = typeof raw.label === "string" && raw.label.trim() ? raw.label : key;
      return { key, label, ...(raw.required === true ? { required: true } : {}) };
    });
  }
  if (input.guestTracking !== undefined) {
    if (typeof input.guestTracking !== "boolean") {
      refuse("config.case.guestTracking", "config.config_case_guesttracking_must_be_a");
    }
    out.guestTracking = input.guestTracking;
  }

  return out;
}
