import type { AssetKind, ContentFieldType } from "../../generated/prisma/enums.js";
import type { FieldCondition } from "../../services/fields/types.js";
import type { ChecksumAlgorithm } from "../../utils/check-digit.js";
import type { FieldComputation } from "../../services/fields/compute.js";

/** A choice for a SELECT/MULTISELECT field. */
export interface FieldOption {
  value: string;
  label?: string;
}

/**
 * Per-type extras stored as JSON on a ContentFieldDefinition (and on GROUP
 * sub-fields). Only the keys relevant to the field's `type` are meaningful:
 *   SELECT/MULTISELECT → `options`
 *   REFERENCE          → `refContentTypeKey`
 *   GROUP              → `subFields` (may itself contain one nested GROUP)
 *   IMAGE              → `accept` (advisory allow-list of extensions/mime)
 *   NUMBER             → `min` / `max`
 */
export interface ContentFieldConfig {
  options?: FieldOption[];
  /**
   * A choice field's options, read from a list a unit contributes instead of
   * stored here (`services/fields/option-sources.ts`, #1303). With it the
   * field has no `options` of its own.
   */
  optionsFrom?: string;
  refContentTypeKey?: string;
  subFields?: SubFieldSpec[];
  accept?: string[];
  min?: number;
  max?: number;
  /** TEXT/TEXTAREA only: the check digit the value ends in (`utils/check-digit.ts`). */
  checksum?: ChecksumAlgorithm;
  /** TEXT/TEXTAREA only: the expression the value matches, unanchored (`utils/safe-regex.ts`). */
  pattern?: string;
  /** GALLERY/ALBUM only: which kind of asset it holds (IMAGE|VIDEO|RAW; default IMAGE). */
  assetKind?: AssetKind;
  /** TAXONOMY only: the vocabulary `key` whose terms this field selects. */
  taxonomyKey?: string;
  /** TAXONOMY only: allow multiple terms (default true). */
  multiple?: boolean;
  /** ALBUM only (M18): who may download the album's files (default `public`). */
  access?: AlbumAccess;
  /** ALBUM `lead` only: optional Form `slug` capturing extra fields at the gate
   *  (email + consent are always required; a form adds more). Must be a real form. */
  leadFormSlug?: string;
  /** ALBUM FILE only: optional per-album MIME allow-list narrowing the global policy. */
  allowedMime?: string[];

  /**
   * IMAGE/VIDEO/GALLERY/ALBUM only (M36 T36.1b): the upload policy governing
   * files placed in this field, by key.
   *
   * Chosen once, on the field, and applied everywhere the field is used. Absent
   * means the documented fallback (`default`), which is what an unconfigured
   * field already did — before this, every context read the same two global
   * settings. Existence is checked at definition-write time by the field-admin
   * service, on the `leadFormSlug` precedent.
   */
  uploadPolicyKey?: string;

  /**
   * GALLERY/ALBUM only (M35 T35.2b): the fields each item carries.
   *
   * Absent means the type's default — for an album, `title` and `caption`,
   * which IS the shape it had in code before this existed. So an album nobody
   * has configured behaves exactly as it always did, and there is no migration
   * to get wrong.
   */
  itemFields?: SubFieldSpec[];

  /**
   * The field holds ONE value for the whole translation group — it is a
   * property of the thing, not of the language it is described in (#533).
   *
   * A product's reference code is the example: the Persian row and the English
   * row are the same product, so they are the same SKU. Writing the field on any
   * sister writes it for all of them, so the value cannot diverge between
   * languages by editing one side.
   */
  shared?: boolean;

  /**
   * SELECT only, top level only (#1286): the public catalogue filters on this
   * field and counts its values beside the list, when it is one of the
   * product type's fields.
   *
   * Declared on the definition, where Magento's "Use in Layered Navigation"
   * and a Shopify storefront filter are declared, because the catalogue READS
   * it: it is the filter's allow-list and the facet's dimension, not a hint to
   * a storefront. Absent is false, and only `true` is stored.
   */
  facet?: boolean;

  /**
   * No two DISTINCT things may carry the same value. Enforced by the database
   * through `EntryFieldClaim`, whose primary key is `(fieldKey, value)` — so the
   * guarantee survives a race, not merely a check.
   *
   * Only meaningful together with `shared`: uniqueness across translations is
   * incoherent otherwise, because a translation legitimately repeats the value.
   */
  unique?: boolean;

  /**
   * The field is an AXIS a product's units vary along - size, colour, finish
   * (M38 T38.1c).
   *
   * Declared here rather than in an inventory-owned attribute table, and that
   * is the whole design: options come from the M35 field registry, so a size
   * list is a `select` field validated by the same engine as every other
   * `select` in the instance, rendered by the same admin control, and
   * translated by the same catalog. A bespoke `product_option` /
   * `product_option_value` pair would be a second field system that only the
   * catalog can read - which is exactly what this repository spent M35
   * removing.
   *
   * A unit's `optionValues` holds one value per declared axis.
   */
  variantOption?: boolean;
}

/** M18 album access level. `members` = a logged-in customer; `lead` = email/form gate. */
export type AlbumAccess = "public" | "members" | "lead";

/** A field inside a GROUP. Same shape as a top-level field minus the join. */
export interface SubFieldSpec {
  key: string;
  label?: string;
  type: ContentFieldType;
  required?: boolean;
  minLength?: number | null;
  maxLength?: number | null;
  config?: ContentFieldConfig | null;
  /**
   * A member of a repeatable set may carry its own condition
   * (M58 T58.4 AC 8, over T58.2).
   *
   * It COMPOSES with the owner's rather than replacing it, and the composition
   * is an AND by construction: the owner's condition decides whether the group
   * is shown at all, and a member's decides whether it applies inside a row
   * that was shown. Most restrictive wins, because a member of a hidden group
   * is never reached.
   */
  visibleWhen?: FieldCondition | null;
}

/**
 * A content field resolved for validation: the definition merged with its
 * per-type override (`required`). This is what the validation engine consumes,
 * so the engine never touches Prisma or the join tables itself.
 */
export interface ResolvedContentField {
  key: string;
  label: string;
  type: ContentFieldType;
  required: boolean;
  minLength?: number | null;
  maxLength?: number | null;
  config?: ContentFieldConfig | null;
  /**
   * Shown only while a sibling field agrees (M58 T58.2, #188).
   *
   * Per ASSIGNMENT, so it arrives here rather than on the definition — the same
   * global field is attached to several types and the field it depends on is
   * not among them everywhere.
   */
  visibleWhen?: FieldCondition | null;
  /** 🔒 The permission required to read this field's value (M58 T58.3). */
  readPermission?: string | null;
  /** 🔒 The permission required to change it. The read permission is the floor. */
  writePermission?: string | null;
  /** The named shape this field's members came from (M58 T58.4). */
  fieldSetKey?: string | null;
  /** This field's value is derived from its siblings (M58 T58.5). */
  computed?: FieldComputation | null;
  /** Which tab this field sits in, per assignment (M58 T58.7). */
  group?: string | null;
}

/** Legacy IMAGE value (a raw URL); migrated to asset-backed media in T3.7. */
export interface ImageValue {
  url: string;
  alt?: string;
}

/** The normalized shape of a validated media value (IMAGE/VIDEO/GALLERY item). */
export interface MediaValue {
  assetId: string;
  alt?: string;
}

/** A validated ALBUM item (M18): a media value plus optional display title/caption. */
export interface AlbumItemValue extends MediaValue {
  title?: string;
  caption?: string;
}
