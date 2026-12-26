import type { ContentFieldType } from "../../generated/prisma/enums.js";
import { CHECKSUM_ALGORITHMS, isChecksumAlgorithm } from "../../utils/check-digit.js";
import { MAX_REPEATS } from "../../utils/safe-regex.js";
import { isValidPattern, MAX_PATTERN_LENGTH } from "../fields/types/helpers.js";
import { toRegistryKey } from "../fields/legacy.js";
import { getFieldType } from "../fields/registry.js";
import { isDefinedOptionSource } from "../fields/option-sources.js";
import type { ContentFieldConfig, SubFieldSpec } from "../../models/content/field.types.js";
import { ValidationError } from "../../utils/app-error.js";
import { MAX_ITEM_DEPTH, itemDepthExceeded } from "../fields/capabilities/repeatable.js";

/**
 * Structural validation for a content field's `config`, run when an admin
 * defines/edits a field (T1.4). It guarantees each field type carries the extras
 * it needs and nothing it shouldn't — the counterpart to the value-time engine
 * in field-validation.ts. Pure: no DB. Returns the normalized config to persist
 * (or null for types that take none).
 *
 *   SELECT/MULTISELECT → at least one option
 *   REFERENCE          → a refContentTypeKey
 *   GROUP              → at least one sub-field, nesting ≤ 2 levels
 *   IMAGE/NUMBER       → optional accept / min·max
 *   TEXT/TEXTAREA      → optional checksum and pattern
 *   everything else    → no config
 */

/**
 * The cap, read from the capability rather than restated (M35 T35.2a).
 *
 * It used to be a `2` here and another `2` inside the validator, which is two
 * places to change and one to forget. The write-time check and the value-time
 * check now answer to the same number.
 */
/**
 * A config rejection that names the path it failed at (#833).
 *
 * 🔴 Every refusal in this file used to be a `BadRequestError` with a message
 * key and **no `details.fields`** — so one endpoint answered a bad request two
 * ways, and only the AJV half carried the pointer a panel renders inline errors
 * from. The operator got an unattached banner: told something about the form
 * without being told where.
 *
 * `ValidationError` and not a 400 with fields bolted on, and the reason is the
 * layer rather than taste. `REQUEST_VALIDATION` is what the AJV handler
 * produces for a SCHEMA failure; this file runs after the schema passed,
 * enforcing a rule AJV cannot express because the shape depends on the field's
 * `type`. The repository states the split in `test/helpers/contract.ts`:
 * "same contract, same `details.fields`, different status and different code,
 * because they are produced in different layers". The setting surface already
 * answers 422 here — see `settings.service.ts` — so this brings three surfaces
 * to the fourth rather than inventing a shape.
 *
 * `path` is the pointer, built as the validator descends, so a member three
 * levels down reads `config.subFields[1].config.options` rather than `config`.
 */
function refuse(path: string, messageKey: string, params?: Record<string, string | number>): never {
  throw new ValidationError(
    { [path]: messageKey },
    params ? { messageKey, params } : { messageKey },
  );
}

const MAX_GROUP_DEPTH = MAX_ITEM_DEPTH;
const KEY_RE = /^[a-z][a-z0-9_]*$/;

/**
 * A range with no value in it is refused where it is DEFINED (#832).
 *
 * The file header already stated the posture — "enforced at WRITE time: by value
 * time the definition is stored and the author has gone" — and did not enforce
 * it for the one config that can contradict itself. Each bound was valid alone,
 * which is all AJV can ask.
 *
 * Absent bounds and a single-value range (`min === max`) are both fine: one
 * bound alone constrains nothing on the other side, and a field that accepts
 * exactly one number is a configuration somebody may want. Only `min > max` is
 * the empty set.
 */
export function assertRangePossible(
  min: number | null | undefined,
  max: number | null | undefined,
  messageKey: string,
  /**
   * The two properties to name in `details.fields` (#833).
   *
   * BOTH of them, and the wave-6 row that introduced this check says why:
   * "naming one field is not actionable" — an operator told `minLength` is
   * wrong has no way to know whether to raise the floor or the ceiling. The
   * message carries both numbers; the pointer carries both fields.
   */
  fields: [string, string] = ["min", "max"],
): void {
  if (min === undefined || min === null || max === undefined || max === null) return;
  if (min > max) {
    throw new ValidationError(
      { [fields[0]]: messageKey, [fields[1]]: messageKey },
      { messageKey, params: { min, max } },
    );
  }
}

/**
 * An album or gallery's declared item field-set (M35 T35.2b).
 *
 * Absent means the type's default — `title` and `caption` for an album — so
 * nothing is written where nothing was configured, and an album that has never
 * been touched keeps a `config` byte-identical to the one it had.
 *
 * The same key rules and the same nesting cap a GROUP's sub-fields answer to,
 * because they ARE the same capability. Enforced at WRITE time: by value time
 * the definition is stored and the author has gone, so a check there refuses
 * somebody's content because of somebody else's mistake.
 */
function normalizeItemFields(
  config: ContentFieldConfig | null | undefined,
  depth: number,
  path: string,
): { itemFields?: SubFieldSpec[] } {
  const itemFields = config?.itemFields;
  if (itemFields === undefined) return {};
  if (!Array.isArray(itemFields)) {
    refuse(`${path}.itemFields`, "content.field_item_fields_invalid");
  }
  if (
    depth > MAX_GROUP_DEPTH ||
    itemDepthExceeded(itemFields, depth, MAX_GROUP_DEPTH, "itemFields")
  ) {
    refuse(`${path}.itemFields`, "content.field_group_too_deep");
  }
  const seen = new Set<string>();
  return {
    itemFields: itemFields.map((sf, index) => {
      const at = `${path}.itemFields[${index}]`;
      if (!sf.key || !KEY_RE.test(sf.key)) {
        refuse(`${at}.key`, "content.subfield_key_invalid", { key: String(sf.key) });
      }
      if (seen.has(sf.key)) {
        refuse(`${at}.key`, "content.subfield_key_duplicate", { key: sf.key });
      }
      seen.add(sf.key);
      return {
        key: sf.key,
        label: sf.label ?? sf.key,
        type: sf.type,
        required: sf.required ?? false,
        minLength: sf.minLength ?? null,
        maxLength: sf.maxLength ?? null,
        config: validateFieldConfig(sf.type, sf.config, depth + 1, `${at}.config`),
      };
    }),
  };
}

/**
 * The upload policy a media-bearing field names (M36 T36.1b).
 *
 * Structural only — that the key is a string and looks like a machine key. That
 * it names a policy which EXISTS is checked by the field-admin service, which
 * has the database; this file is pure and stays that way.
 */
function normalizeUploadPolicyKey(
  config: ContentFieldConfig | null | undefined,
  path: string,
): {
  uploadPolicyKey?: string;
} {
  const key = config?.uploadPolicyKey;
  if (key === undefined) return {};
  if (typeof key !== "string" || !KEY_RE.test(key)) {
    refuse(`${path}.uploadPolicyKey`, "upload_policy.key_invalid", { key: String(key) });
  }
  return { uploadPolicyKey: key };
}

/**
 * The keys that belong to a DEFINITION rather than to a type (#877).
 *
 * 🔴 `shared` and `unique` were accepted by the body schema, reached this file
 * and were dropped on the floor — a 201 with `config: null` behind it. The
 * runtime honours both (`sharedFieldsOf` decides what a blank translation
 * inherits; `EntryFieldClaim` enforces `unique` across a translation group), so
 * the only way an instance got a shared field was a hand-written INSERT. For a
 * white-label instance that is the difference between "the part number is
 * entered once" and "the part number is entered once per language and drifts".
 *
 * They are dropped because this validator is written per TYPE and each branch
 * builds a fresh object out of its own extras. A cross-type key has no branch
 * to be named in, so it is unreachable **by construction, not by decision** —
 * and a key added to `ContentFieldConfig` tomorrow would be unreachable the
 * same way. That is why the carry happens once at the single exit below rather
 * than nine times inside the switch: a branch written later inherits it.
 *
 * `unique` without `shared` is refused rather than stored. Uniqueness across
 * translations is incoherent otherwise — a translation legitimately repeats the
 * value — so `sharedFieldsOf` filters on `shared` before it ever reads
 * `unique`, and storing the flag alone would re-create exactly the silent drop
 * this issue is about, one layer further in.
 */
function crossTypeKeys(
  config: ContentFieldConfig | null | undefined,
  depth: number,
  path: string,
): Pick<ContentFieldConfig, "shared" | "unique"> {
  const out: Pick<ContentFieldConfig, "shared" | "unique"> = {};
  if (config?.shared !== undefined) out.shared = config.shared === true;
  if (config?.unique !== undefined) out.unique = config.unique === true;
  if (out.shared === undefined && out.unique === undefined) return out;

  // A member is not a definition. The claim table is keyed by a field KEY and
  // `sharedFieldsOf` reads a content type's top-level fields, so neither flag
  // has a reader below the first level. Carrying them down would store a key
  // nothing honours, which is the defect above with a longer path.
  if (depth > 1) {
    refuse(
      `${path}.${out.shared !== undefined ? "shared" : "unique"}`,
      "content.field_shared_nested",
    );
  }
  if (out.unique === true && out.shared !== true) {
    refuse(`${path}.unique`, "content.field_unique_requires_shared");
  }
  return out;
}

/**
 * Whether a choice field is one of the catalogue's filters (#1286).
 *
 * This branch rebuilds the config from its options, so a key it does not name
 * is dropped — which is how a `facet` flag would have been stored as nothing
 * and the filter never appeared. So it is named, and refused where the
 * catalogue could not honour it: a multiple choice stores a list that an
 * equality filter and a one-value count cannot read, and a field inside a
 * group is not a key of the product's document. A refusal rather than a
 * silent drop, for the reason `crossTypeKeys` gives.
 */
function facetFlag(
  type: ContentFieldType,
  config: ContentFieldConfig | null | undefined,
  depth: number,
  path: string,
): boolean {
  const facet: unknown = config?.facet;
  if (facet === undefined || facet === false) return false;
  if (facet !== true) refuse(`${path}.facet`, "content.field_facet_not_boolean");
  if (type !== "SELECT") refuse(`${path}.facet`, "content.field_facet_single_choice");
  if (depth > 1) refuse(`${path}.facet`, "content.field_facet_nested");
  return true;
}

/**
 * Whether a choice field is one of its type's variant axes (M38 T38.1c, M79
 * T79.1): the options a product's units differ by. The flag is M38's
 * declaration, and this branch dropped it for the reason it dropped `facet`,
 * so no axis could be declared and nothing could vary.
 *
 * Refused where a unit could not hold it: a multiple choice is not the one
 * value a variant is, and a field inside a group is not a key of a unit's
 * option values. It may be a `facet` as well (M79 IDEA-79.1): the catalogue
 * then counts an axis's values on the variants a shopper can buy, where D79.8
 * refused the pair while its facets read the product's own document only.
 */
function variantOptionFlag(
  type: ContentFieldType,
  config: ContentFieldConfig | null | undefined,
  depth: number,
  path: string,
): boolean {
  const axis: unknown = config?.variantOption;
  if (axis === undefined || axis === false) return false;
  if (axis !== true) refuse(`${path}.variantOption`, "content.field_variant_not_boolean");
  if (type !== "SELECT") refuse(`${path}.variantOption`, "content.field_variant_single_choice");
  if (depth > 1) refuse(`${path}.variantOption`, "content.field_variant_nested");
  return true;
}

/**
 * What a text field's value is held to beside its length (#349): the check digit
 * it ends in and the expression it matches. Kept where the registry's type
 * declares the setting and refused anywhere else, as a profile field's are. They
 * were dropped with a 201: the author read a rule that nothing asked.
 *
 * The expression is an operator's, run on what others type, so `isValidPattern`
 * holds it to the length and the shapes that cannot backtrack for long
 * (`utils/safe-regex.ts`), and the type runs it on a bounded value only.
 */
function textSettings(
  type: ContentFieldType,
  config: ContentFieldConfig | null | undefined,
  path: string,
): ContentFieldConfig {
  const settings = (getFieldType(toRegistryKey(type))?.configSchema?.properties ?? {}) as Record<
    string,
    unknown
  >;
  const checksum: unknown = config?.checksum ?? undefined;
  const pattern: unknown = config?.pattern ?? undefined;
  if (checksum !== undefined && !("checksum" in settings && isChecksumAlgorithm(checksum))) {
    refuse(`${path}.checksum`, "content.field_checksum_invalid", {
      algorithms: CHECKSUM_ALGORITHMS.join(", "),
    });
  }
  if (pattern !== undefined && !("pattern" in settings && isValidPattern(pattern))) {
    refuse(`${path}.pattern`, "content.field_pattern_invalid", {
      max: MAX_PATTERN_LENGTH,
      repeats: MAX_REPEATS,
    });
  }
  return {
    ...(checksum !== undefined ? { checksum } : {}),
    ...(pattern !== undefined ? { pattern } : {}),
  };
}

export function validateFieldConfig(
  type: ContentFieldType,
  config: ContentFieldConfig | null | undefined,
  depth = 1,
  /** Where this config sits in the request body, for `details.fields` (#833). */
  path = "config",
): ContentFieldConfig | null {
  const cross = {
    ...crossTypeKeys(config, depth, path),
    ...textSettings(type, config, path),
  };
  const typed = validateTypeConfig(type, config, depth, path);
  if (Object.keys(cross).length === 0) return typed;
  return { ...(typed ?? {}), ...cross };
}

/** The part of a config the field TYPE owns. One branch per type, and only that. */
function validateTypeConfig(
  type: ContentFieldType,
  config: ContentFieldConfig | null | undefined,
  depth: number,
  path: string,
): ContentFieldConfig | null {
  switch (type) {
    case "SELECT":
    case "MULTISELECT": {
      const options = config?.options;
      // A list the composition decides, named instead of stored (#1303). The
      // source must be one some unit here defines, running or not: a field of
      // a module that is switched off for a while is still that module's. It
      // carries no options of its own, since none would ever be read, and it
      // is no facet: the catalogue counts and labels a field's stored options.
      const source = config?.optionsFrom;
      if (source !== undefined && source !== null) {
        if (typeof source !== "string" || !isDefinedOptionSource(source)) {
          refuse(`${path}.optionsFrom`, "content.field_option_source_unknown", {
            source: String(source),
          });
        }
        if (options && options.length > 0) {
          refuse(`${path}.options`, "content.field_options_with_source");
        }
        if (config?.facet !== undefined && config.facet !== false) {
          refuse(`${path}.facet`, "content.field_facet_needs_own_options");
        }
        // Nor an axis (M79 T79.1): a variant is one of a fixed list of values,
        // and a list a module may stop offering is not one a unit can be held to.
        if (config?.variantOption !== undefined && config.variantOption !== false) {
          refuse(`${path}.variantOption`, "content.field_variant_needs_own_options");
        }
        return { optionsFrom: source };
      }
      if (!options || options.length === 0) {
        refuse(`${path}.options`, "content.field_requires_option");
      }
      // An option's VALUE is what gets stored in `entries.data` and what every
      // later read matches on (#832). An empty one is an address nothing can
      // hold, and two options sharing a value are one option with two labels —
      // the second is unselectable and the stored value cannot say which was
      // meant. Both were accepted, and both only show up at value time.
      const seen = new Set<string>();
      options.forEach((option, index) => {
        const at = `${path}.options[${index}].value`;
        if (typeof option.value !== "string" || option.value.trim() === "") {
          refuse(at, "content.field_option_value_empty");
        }
        if (seen.has(option.value)) {
          refuse(at, "content.field_option_value_duplicate", { value: option.value });
        }
        seen.add(option.value);
      });
      return {
        options: options.map((o) => ({
          value: o.value,
          ...(o.label !== undefined ? { label: o.label } : {}),
        })),
        ...(facetFlag(type, config, depth, path) ? { facet: true } : {}),
        ...(variantOptionFlag(type, config, depth, path) ? { variantOption: true } : {}),
      };
    }
    case "REFERENCE": {
      const key = config?.refContentTypeKey;
      if (!key || typeof key !== "string") {
        refuse(`${path}.refContentTypeKey`, "content.field_reference_requires_type");
      }
      return { refContentTypeKey: key };
    }
    case "TAXONOMY": {
      const taxonomyKey = config?.taxonomyKey;
      if (!taxonomyKey || typeof taxonomyKey !== "string") {
        refuse(`${path}.taxonomyKey`, "content.field_taxonomy_requires_key");
      }
      const multiple = config?.multiple !== false; // default true
      return { taxonomyKey, multiple };
    }
    case "GROUP": {
      if (depth > MAX_GROUP_DEPTH) {
        refuse(`${path}.subFields`, "content.field_group_too_deep");
      }
      const subFields = config?.subFields;
      if (!subFields || subFields.length === 0) {
        refuse(`${path}.subFields`, "content.field_group_requires_subfield");
      }
      const seen = new Set<string>();
      const normalized: SubFieldSpec[] = subFields.map((sf, index) => {
        const at = `${path}.subFields[${index}]`;
        if (!sf.key || !KEY_RE.test(sf.key)) {
          refuse(`${at}.key`, "content.subfield_key_invalid", { key: String(sf.key) });
        }
        if (seen.has(sf.key)) {
          refuse(`${at}.key`, "content.subfield_key_duplicate", { key: sf.key });
        }
        seen.add(sf.key);
        return {
          key: sf.key,
          label: sf.label ?? sf.key,
          type: sf.type,
          required: sf.required ?? false,
          minLength: sf.minLength ?? null,
          maxLength: sf.maxLength ?? null,
          config: validateFieldConfig(sf.type, sf.config, depth + 1, `${at}.config`),
          // M58 T58.4 AC 8 — a member's own condition survives normalisation.
          // Dropping it here would make a field set's members silently plainer
          // than the same fields declared at the top level, which is the drift
          // this milestone exists to end.
          ...(sf.visibleWhen ? { visibleWhen: sf.visibleWhen } : {}),
        };
      });
      return { subFields: normalized };
    }
    case "IMAGE":
    case "VIDEO": {
      // Asset-backed; `accept` is an advisory client-side HINT only — the
      // server-side rule is the named upload policy (M36 T36.1c).
      const accept = config?.accept;
      const out: ContentFieldConfig = {
        ...(accept && accept.length ? { accept } : {}),
        ...normalizeUploadPolicyKey(config, path),
      };
      return Object.keys(out).length ? out : null;
    }
    case "GALLERY": {
      // Which kind of asset the gallery holds; defaults to IMAGE.
      const assetKind = config?.assetKind ?? "IMAGE";
      if (assetKind !== "IMAGE" && assetKind !== "VIDEO") {
        refuse(`${path}.assetKind`, "content.field_gallery_asset_kind");
      }
      const accept = config?.accept;
      return {
        assetKind,
        ...(accept && accept.length ? { accept } : {}),
        ...normalizeUploadPolicyKey(config, path),
        ...normalizeItemFields(config, depth, path),
      };
    }
    case "ALBUM": {
      // A gating-aware album (M18). assetKind IMAGE|VIDEO|RAW(files); default IMAGE.
      const assetKind = config?.assetKind ?? "IMAGE";
      if (assetKind !== "IMAGE" && assetKind !== "VIDEO" && assetKind !== "RAW") {
        refuse(`${path}.assetKind`, "content.field_album_asset_kind");
      }
      const access = config?.access ?? "public";
      if (access !== "public" && access !== "members" && access !== "lead") {
        refuse(`${path}.access`, "content.field_album_access");
      }
      const out: ContentFieldConfig = { assetKind, access };
      // A lead album may name a Form (by slug) capturing extra fields at the gate;
      // it's optional (email + consent are always required). Existence/active is
      // checked against the DB by the field-admin service.
      if (config?.leadFormSlug !== undefined) {
        if (access !== "lead") {
          refuse(`${path}.leadFormSlug`, "content.field_lead_form_slug_context");
        }
        if (typeof config.leadFormSlug !== "string" || !config.leadFormSlug.trim()) {
          refuse(`${path}.leadFormSlug`, "content.field_lead_form_slug_empty");
        }
        out.leadFormSlug = config.leadFormSlug.trim();
      }
      if (config?.allowedMime && config.allowedMime.length) {
        out.allowedMime = config.allowedMime.filter((m) => typeof m === "string" && m.trim());
      }
      Object.assign(
        out,
        normalizeUploadPolicyKey(config, path),
        normalizeItemFields(config, depth, path),
      );
      return out;
    }
    case "NUMBER": {
      const out: ContentFieldConfig = {};
      if (config?.min !== undefined) out.min = config.min;
      if (config?.max !== undefined) out.max = config.max;
      // 🔴 The bounds were copied through verbatim and checked only one at a
      // time, so `min: 100, max: 1` stored happily and no value could ever be
      // saved into the field. The author saw an error about THEIR value, days
      // later and a layer away, with nothing pointing at the definition.
      //
      // `min === max` is accepted: a single-value range is a legitimate
      // configuration, and refusing it would be this guard inventing a rule.
      assertRangePossible(out.min, out.max, "content.field_range_impossible", [
        `${path}.min`,
        `${path}.max`,
      ]);
      return Object.keys(out).length ? out : null;
    }
    default:
      // TEXT / TEXTAREA (but `textSettings`) / RICHTEXT / URL / BOOLEAN / DATE — no config.
      return null;
  }
}
