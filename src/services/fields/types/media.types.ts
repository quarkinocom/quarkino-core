import { defineFieldType } from "../define.js";
import { accept, configOf, numberOption, reject } from "./helpers.js";
import { validateRepeatable, type RepeatableOptions } from "../capabilities/repeatable.js";
import type { FieldSpec, FieldTypeDefinition, FieldValueResult, FieldContext } from "../types.js";

/**
 * Media, by reference (M35 T35.1c).
 *
 * A media value is an asset id, optionally wrapped with the alt text that
 * belongs to this USE of it rather than to the file. Existence and kind are
 * checked against the map the caller pre-resolved — the engine performs no I/O,
 * which is what makes all four of the validators it replaces unit-testable
 * (`docs/field-registry.md` D10).
 */

/** Max items in one album — bounds the payload and the snapshot. */
const MAX_ALBUM_ITEMS = 200;
/** Max length of an album item's title or caption. */
const MAX_ALBUM_TEXT = 500;

interface MediaValue {
  assetId: string;
  alt?: string;
}

const MEDIA_SCHEMA = {
  type: "object",
  properties: { assetId: { type: "string" }, alt: { type: "string" } },
  required: ["assetId"],
} as const;

/** A bare id, or `{ assetId, alt? }`. Both shapes have always been accepted. */
function parseMedia(raw: unknown): MediaValue | null {
  if (typeof raw === "string" && raw.trim()) return { assetId: raw.trim() };
  if (raw && typeof raw === "object") {
    const r = raw as { assetId?: unknown; alt?: unknown };
    if (typeof r.assetId === "string" && r.assetId.trim()) {
      const out: MediaValue = { assetId: r.assetId.trim() };
      if (typeof r.alt === "string") out.alt = r.alt;
      return out;
    }
  }
  return null;
}

function checkMedia(raw: unknown, wantKind: string, context: FieldContext): FieldValueResult {
  const parsed = parseMedia(raw);
  if (!parsed) return reject("field.media.invalid");
  const kind = context.resolution.assetKinds.get(parsed.assetId);
  if (!kind) return reject("field.media.not_found");
  if (kind !== wantKind) return reject("field.media.wrong_kind", { kind: wantKind.toLowerCase() });
  return accept(parsed);
}

function wantedKind(spec: FieldSpec, fallback: string): string {
  const declared = configOf(spec).assetKind;
  return typeof declared === "string" ? declared : fallback;
}

/**
 * What an album item carries beyond the photograph, unless somebody says
 * otherwise (M35 T35.2b).
 *
 * These two ARE today's fixed shape, moved from code into a declaration. An
 * album that has never been configured therefore behaves exactly as it always
 * did — there is no migration, because the default IS the old behaviour, and a
 * migration that rewrote every album to say what the code already said would be
 * risk taken for nothing.
 *
 * `alt` is not here: it belongs to the media VALUE and is shared with `image`,
 * `video` and `gallery`. Declaring it again would validate it twice.
 */
export const DEFAULT_ALBUM_ITEM_FIELDS: readonly Record<string, unknown>[] = [
  { key: "title", label: "Title", type: "text", config: { maxLength: MAX_ALBUM_TEXT } },
  { key: "caption", label: "Caption", type: "text", config: { maxLength: MAX_ALBUM_TEXT } },
];

/**
 * The half of a media field-set that is the same for albums and galleries.
 *
 * Every item is a reference to an asset of the declared kind, with whatever the
 * definition hangs off it. The reference is the item's BASE rather than one of
 * its fields — a sub-field would nest the id a level deeper and rewrite every
 * stored album.
 *
 * The declared fields are read STRICTLY and omit when unanswered, which is what
 * keeps a stored item byte-identical to the one this replaced: a title nobody
 * typed stays absent rather than becoming `null`.
 */
function itemSetOptions(
  spec: FieldSpec,
  fallbackKind: string,
  defaults: readonly Record<string, unknown>[],
): RepeatableOptions {
  const want = wantedKind(spec, fallbackKind);
  return {
    fieldsKey: "itemFields",
    fieldDefaults: defaults,
    itemFieldOverrides: { strictness: "strict", onEmpty: "omit" },
    itemBase: (item, context) => {
      const result = checkMedia(item, want, context);
      if (result.ok) return { ok: true, value: result.value as Record<string, unknown> };
      return {
        messageKey: result.messageKey,
        ...(result.params ? { params: result.params } : {}),
      };
    },
  };
}

/**
 * The upload policy a media field names (M36 T36.1b).
 *
 * Declared on the TYPE rather than repeated per surface, so a content gallery,
 * a form file field and a UGC attachment context all describe the same fact the
 * same way — which is what makes one enforcement path possible at all.
 */
const UPLOAD_POLICY_CONFIG = { uploadPolicyKey: { type: "string" } } as const;

function mediaType(key: string, label: string, kind: string): FieldTypeDefinition {
  return defineFieldType({
    key,
    label,
    kind: "reference",
    strictness: "coercing",
    onEmpty: "null",
    /**
     * The copy points at the SAME asset (M45 T45.1b). Duplicating the file
     * would multiply storage for a gallery-heavy entry and leave the operator
     * two originals to keep in step.
     */
    copyBehaviour: "share",
    /**
     * The value names an asset, and an asset id is not prose. Alt text and a
     * caption travel on the attachment rather than in this value.
     */
    translatability: "copy",
    valueSchema: MEDIA_SCHEMA,
    configSchema: {
      type: "object",
      properties: { assetKind: { type: "string" }, ...UPLOAD_POLICY_CONFIG },
      additionalProperties: true,
    },
    needs: ["assets"],
    capabilities: { sortable: false, filterable: false, searchable: false, localisable: true },
    validate: (_spec, raw, context) => checkMedia(raw, kind, context),
  });
}

export const mediaFieldTypes: FieldTypeDefinition[] = [
  mediaType("image", "Image", "IMAGE"),
  mediaType("video", "Video", "VIDEO"),

  defineFieldType({
    key: "gallery",
    label: "Gallery",
    kind: "list",
    strictness: "coercing",
    onEmpty: "null",
    /**
     * The copy points at the SAME asset (M45 T45.1b). Duplicating the file
     * would multiply storage for a gallery-heavy entry and leave the operator
     * two originals to keep in step.
     */
    copyBehaviour: "share",
    /**
     * The value names an asset, and an asset id is not prose. Alt text and a
     * caption travel on the attachment rather than in this value.
     */
    translatability: "copy",
    valueSchema: { type: "array", items: MEDIA_SCHEMA },
    configSchema: {
      type: "object",
      properties: {
        assetKind: { type: "string", enum: ["IMAGE", "VIDEO"] },
        itemFields: { type: "array", items: { type: "object" } },
        ...UPLOAD_POLICY_CONFIG,
      },
      additionalProperties: true,
    },
    needs: ["assets"],
    capabilities: { sortable: false, filterable: false, searchable: false, localisable: true },
    validate: (spec, raw, context) =>
      validateRepeatable(spec, raw, context, {
        ...itemSetOptions(spec, "IMAGE", []),
        notAList: "field.gallery.not_a_list",
        invalidItems: "field.gallery.invalid_items",
      }),
  }),

  defineFieldType({
    key: "album",
    label: "Album",
    kind: "list",
    strictness: "coercing",
    onEmpty: "null",
    /**
     * The copy points at the SAME asset (M45 T45.1b). Duplicating the file
     * would multiply storage for a gallery-heavy entry and leave the operator
     * two originals to keep in step.
     */
    copyBehaviour: "share",
    /**
     * The value names an asset, and an asset id is not prose. Alt text and a
     * caption travel on the attachment rather than in this value.
     */
    translatability: "copy",
    valueSchema: {
      type: "array",
      items: {
        type: "object",
        properties: { assetId: { type: "string" }, alt: { type: "string" } },
        required: ["assetId"],
        additionalProperties: true,
      },
    },
    configSchema: {
      type: "object",
      properties: {
        assetKind: { type: "string", enum: ["IMAGE", "VIDEO"] },
        itemFields: { type: "array", items: { type: "object" } },
        maxItems: { type: "integer" },
        ...UPLOAD_POLICY_CONFIG,
      },
      additionalProperties: true,
    },
    needs: ["assets"],
    capabilities: { sortable: false, filterable: false, searchable: false, localisable: true },
    validate: (spec, raw, context) =>
      validateRepeatable(spec, raw, context, {
        ...itemSetOptions(spec, "IMAGE", DEFAULT_ALBUM_ITEM_FIELDS),
        maxItems: numberOption(configOf(spec).maxItems) ?? MAX_ALBUM_ITEMS,
        tooMany: "field.album.too_many",
        notAList: "field.gallery.not_a_list",
        invalidItems: "field.gallery.invalid_items",
      }),
  }),

  defineFieldType({
    key: "file",
    label: "File",
    kind: "reference",
    strictness: "coercing",
    onEmpty: "null",
    /**
     * The copy points at the SAME asset (M45 T45.1b). Duplicating the file
     * would multiply storage for a gallery-heavy entry and leave the operator
     * two originals to keep in step.
     */
    copyBehaviour: "share",
    /**
     * The value names an asset, and an asset id is not prose. Alt text and a
     * caption travel on the attachment rather than in this value.
     */
    translatability: "copy",
    valueSchema: { type: "string" },
    configSchema: {
      type: "object",
      properties: { ...UPLOAD_POLICY_CONFIG },
      additionalProperties: true,
    },
    capabilities: { sortable: false, filterable: false, searchable: false, localisable: false },
    validate: (_spec, raw) => {
      // The id of an asset already uploaded through the form upload endpoint.
      // Existence is verified by the submit service, which has the database —
      // the port keeps that division rather than inventing a resolver for it.
      const value = String(raw).trim();
      return value ? accept(value) : reject("field.file.invalid");
    },
  }),
];
