import { isEmptyInput, resolveHiddenFields, validateFieldValue } from "../fields/validate.js";
import { preserveWithheld } from "../fields/permission.js";
import { computationOrder, evaluateComputation } from "../fields/compute.js";
import { fieldErrors, fieldMessage } from "../fields/render.js";
import { toRegistryKey } from "../fields/legacy.js";
import { findEntryTypeKeys } from "../../repositories/content/entry.repository.js";
import { findAssetKinds } from "../../repositories/media/asset.repository.js";
import type { FieldCondition, FieldResolution, FieldSpec } from "../fields/types.js";
import type { FieldComputation } from "../fields/compute.js";
import type { AssetKind, ContentFieldType } from "../../generated/prisma/enums.js";
import type {
  ContentFieldConfig,
  ResolvedContentField,
  SubFieldSpec,
} from "../../models/content/field.types.js";

/**
 * The content surface's entry point (M35 T35.1e).
 *
 * It used to be a validator. It is now an ADAPTER: it resolves what the engine
 * needs from the database, turns each stored definition into a registry spec,
 * and renders the engine's message keys into the `field-path → sentence` map its
 * callers have always received. The rules themselves — what a date is, what a
 * gallery item is, how deep a group may nest — live once, in
 * `src/services/fields/`, and are the same rules forms, spec sheets, settings
 * and profile fields now apply.
 *
 * The two things that are genuinely content's and not the engine's stay here:
 * batch-resolving reference and asset ids before validation (so the engine
 * performs no I/O and remains unit-testable), and refusing a key that is not a
 * declared field (`docs/field-registry.md` D11 — content is the only surface
 * that does this, and dropping it would let arbitrary JSON into `data`).
 */

/** Max GROUP nesting: a group, and one group inside it (e.g. footer columns → links). */
const MAX_GROUP_DEPTH = 2;

export interface ValidateContentContext {
  /**
   * Batch-resolves reference ids to their content type's `key`. Ids that don't
   * resolve are simply absent from the returned map. Injected so the engine
   * stays free of DB access.
   */
  resolveReferenceTypes: (ids: string[]) => Promise<Map<string, string>>;
  /**
   * Batch-resolves media asset ids to their kind (IMAGE/VIDEO). Ids that don't
   * exist are absent from the map — the engine treats those as invalid.
   */
  resolveAssetKinds: (ids: string[]) => Promise<Map<string, AssetKind>>;
}

/**
 * 🔒 What this write's actor may touch (M58 T58.3, #192).
 *
 * Optional, and its absence means "everything" — which is what every caller
 * meant before field permission existed, and what a system path still means.
 * The two halves travel together on purpose: refusing a submitted value
 * (AC 2) without carrying the stored one forward (AC 3) turns a permission
 * into a data-loss bug the first time a restricted operator saves.
 */
export interface ContentWriteAccess {
  /** Keys the actor may not write. Refused if submitted, preserved if omitted. */
  unwritable?: ReadonlySet<string>;
  /** The record as it is stored, so an untouchable field survives the save. */
  stored?: Record<string, unknown> | null;
}

export interface ContentValidationResult {
  /** Coerced values keyed by field key — only present for fields that validated. */
  values: Record<string, unknown>;
  /** Field-path → message (e.g. `faqs[0].question`). Empty means valid. */
  errors: Record<string, string>;
}

interface NormField {
  key: string;
  label: string;
  type: ContentFieldType;
  required: boolean;
  minLength?: number | null;
  maxLength?: number | null;
  config?: ContentFieldConfig | null;
  visibleWhen?: FieldCondition | null;
  computed?: FieldComputation | null;
}

function toNorm(spec: ResolvedContentField | SubFieldSpec): NormField {
  return {
    key: spec.key,
    label: "label" in spec && spec.label ? spec.label : spec.key,
    type: spec.type,
    required: Boolean(spec.required),
    minLength: spec.minLength,
    maxLength: spec.maxLength,
    config: spec.config ?? null,
    // Sub-fields have no condition of their own: a group's children are
    // validated against the group's item, not against the record, so there is
    // no sibling set for a condition to read. `SubFieldSpec` therefore has no
    // such property and this resolves to undefined for them.
    visibleWhen: "visibleWhen" in spec ? spec.visibleWhen : null,
    computed: "computed" in spec ? spec.computed : null,
  };
}

/**
 * A stored content definition as a registry spec.
 *
 * `minLength`/`maxLength` are COLUMNS on a content field and `config` keys on a
 * registry one, so they move; sub-fields are rewritten the same way, all the way
 * down, because a group's children are definitions too. `type` goes through the
 * same `toRegistryKey` the surface guard uses (T35.1d), so a definition can only
 * ever mean one thing.
 */
function toSpec(f: NormField): FieldSpec {
  const config: Record<string, unknown> = { ...(f.config ?? {}) };
  if (f.minLength != null) config.minLength = f.minLength;
  if (f.maxLength != null) config.maxLength = f.maxLength;
  if (f.config?.subFields) config.subFields = f.config.subFields.map((sub) => toSpec(toNorm(sub)));
  return {
    key: f.key,
    label: f.label,
    type: toRegistryKey(f.type),
    required: f.required,
    visibleWhen: f.visibleWhen ?? null,
    computed: f.computed ?? null,
    config,
    // Content coerces (D1) and writes `null` for an unprovided value, except a
    // boolean, which writes `false` (D4). Both are what is already stored.
    strictness: "coercing",
    onEmpty: f.type === "BOOLEAN" ? "false" : "null",
  };
}

/** Parse a media value: a bare assetId string or `{ assetId, alt? }`. */
function mediaAssetId(raw: unknown): string | null {
  if (typeof raw === "string" && raw.trim()) return raw.trim();
  if (raw && typeof raw === "object") {
    const r = raw as { assetId?: unknown };
    if (typeof r.assetId === "string" && r.assetId.trim()) return r.assetId.trim();
  }
  return null;
}

/** Collects every REFERENCE id in `data` (including inside GROUPs) for batch resolution. */
function collectRefIds(
  fields: NormField[],
  data: Record<string, unknown>,
  out: Set<string>,
  depth: number,
): void {
  for (const f of fields) {
    const raw = data[f.key];
    if (f.type === "REFERENCE" && typeof raw === "string" && raw.trim()) {
      out.add(raw);
    } else if (f.type === "GROUP" && Array.isArray(raw) && depth + 1 <= MAX_GROUP_DEPTH) {
      const subs = (f.config?.subFields ?? []).map(toNorm);
      for (const item of raw) {
        if (item && typeof item === "object") {
          collectRefIds(subs, item as Record<string, unknown>, out, depth + 1);
        }
      }
    }
  }
}

/** Collects every media asset id in `data` (IMAGE/VIDEO/GALLERY/ALBUM, incl. GROUPs). */
function collectAssetIds(
  fields: NormField[],
  data: Record<string, unknown>,
  out: Set<string>,
  depth: number,
): void {
  for (const f of fields) {
    const raw = data[f.key];
    if (f.type === "IMAGE" || f.type === "VIDEO") {
      const id = mediaAssetId(raw);
      if (id) out.add(id);
    } else if ((f.type === "GALLERY" || f.type === "ALBUM") && Array.isArray(raw)) {
      for (const item of raw) {
        const id = mediaAssetId(item);
        if (id) out.add(id);
      }
    } else if (f.type === "GROUP" && Array.isArray(raw) && depth + 1 <= MAX_GROUP_DEPTH) {
      const subs = (f.config?.subFields ?? []).map(toNorm);
      for (const item of raw) {
        if (item && typeof item === "object") {
          collectAssetIds(subs, item as Record<string, unknown>, out, depth + 1);
        }
      }
    }
  }
}

/**
 * The resolution context every content-data validation runs with.
 *
 * Written here, once, and used by all three callers — the entry editor, the
 * block editor and the import (M57 T57.4). It was two identical copies in
 * `entry-admin.service.ts` and `entry-block-admin.service.ts`, and the import
 * would have been the third: three places deciding what an asset id is allowed
 * to resolve to, which is exactly one more than the number of places that
 * question has an answer.
 *
 * 🔒 `resolveAssetKinds` is NARROWED by organisation — an admin in one
 * organisation attaching another's asset id is refused at write time rather
 * than validated and rendered later. `resolveReferenceTypes` stays unnarrowed:
 * it maps an id to a type key and exposes no content, which is the exemption
 * T33.3c already recorded for it.
 */
export function contentValidationContext(organizationId: string): ValidateContentContext {
  return {
    resolveReferenceTypes: findEntryTypeKeys,
    resolveAssetKinds: (ids: string[]) => findAssetKinds(ids, organizationId),
  };
}

export async function validateContentData(
  fields: ResolvedContentField[],
  data: Record<string, unknown> | null | undefined,
  ctx: ValidateContentContext,
  access: ContentWriteAccess = {},
): Promise<ContentValidationResult> {
  const norm = fields.map(toNorm);
  const safeData = data ?? {};

  const refIds = new Set<string>();
  collectRefIds(norm, safeData, refIds, 0);
  const assetIds = new Set<string>();
  collectAssetIds(norm, safeData, assetIds, 0);

  const resolution: FieldResolution = {
    referenceTypes: refIds.size
      ? await ctx.resolveReferenceTypes([...refIds])
      : new Map<string, string>(),
    assetKinds: assetIds.size
      ? await ctx.resolveAssetKinds([...assetIds])
      : new Map<string, AssetKind>(),
  };

  const values: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  const known = new Set(norm.map((f) => f.key));

  // Nothing arbitrary reaches `data` (D11). Content is alone in refusing rather
  // than ignoring, and it is the only surface whose values are authored HTML and
  // JSON rather than one scalar per key.
  for (const key of Object.keys(safeData)) {
    if (!known.has(key)) errors[key] = fieldMessage({ messageKey: "field.unknown_key" });
  }

  const specs = norm.map(toSpec);
  // Once, before any field is validated (T58.2). A hidden field's `required`
  // does not apply and a value submitted for one is refused — both decided here
  // rather than per field, because visibility is a fact about the RECORD.
  const hidden = resolveHiddenFields(specs, safeData, { resolution });

  for (const [index, f] of norm.entries()) {
    const spec = specs[index] ?? toSpec(f);
    if (spec.computed) {
      // 🔒 T58.5 AC 2 — a submitted value for a computed field is REFUSED,
      // never trusted and never quietly dropped. A total the client may set is
      // not a computed total; it is a total with an extra field on the form
      // that happens to be ignored most of the time, and the day it is not
      // ignored nothing says so. Skipped from the input loop entirely — its
      // value is produced below, from the inputs.
      if (!isEmptyInput(safeData[f.key])) {
        errors[f.key] = fieldMessage({ messageKey: "field.computed_not_writable" });
      }
      continue;
    }
    const outcome = validateFieldValue(spec, safeData[f.key], {
      resolution,
      hidden,
      unwritable: access.unwritable,
    });
    if (!outcome.ok) {
      Object.assign(errors, fieldErrors(f.key, outcome));
      continue;
    }
    if (!("omit" in outcome)) values[f.key] = outcome.value;
  }

  // AC 3 — recomputed on every write, in dependency order, AFTER input
  // validation and after visibility. A computed field reading a hidden input
  // reads the answer the record actually holds, which is nothing: that is the
  // same reading T58.2 gives everywhere else, and it is what stops a condition
  // from being routed around by a formula.
  //
  // Historical rows are deliberately NOT backfilled. A stored computed value is
  // a record of what was true when it was written, and rewriting one would
  // change what an invoice or a published page said, retroactively, for every
  // reader — including the ones who already acted on it.
  for (const key of computationOrder(specs)) {
    const computed = specs.find((s) => s.key === key)?.computed;
    if (computed) values[key] = evaluateComputation(computed, values);
  }

  // 🔴 AC 3, and the reason it is here rather than in the caller: content's
  // write REPLACES `data`, and the client sent back what it was given — which
  // had every unreadable field removed. Without this line the first save by a
  // restricted operator erases them all, silently, leaving a record that looks
  // perfectly well-formed.
  return {
    values: preserveWithheld(values, access.stored, access.unwritable ?? EMPTY_KEYS),
    errors,
  };
}

const EMPTY_KEYS: ReadonlySet<string> = new Set<string>();
