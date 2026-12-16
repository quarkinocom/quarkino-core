import type { FieldSurface } from "./types.js";

/**
 * Which types each surface accepts (M35 T35.1d's data, guarded from T35.1b).
 *
 * A rich union is only safe because of this table. Sharing one vocabulary
 * without it would mean a public form could declare a `reference` field, or a
 * setting could hold an album — the isolation the four enums provided
 * physically has to be provided deliberately instead.
 *
 * **Each of the first four lists is exactly today's enum**, with `RADIO` folded
 * into `select` and `CHECKBOX` into `boolean` (see `docs/field-registry.md`
 * D5, D6). No surface gains a type it does not already have; unification is not
 * a licence to widen.
 *
 * `profile` is new — the surface T34.5 builds, moved into this milestone on
 * 2026-08-27. It deliberately excludes `reference`, `taxonomy`, `group`,
 * `album`, `gallery`, `video` and `richtext`: a profile field pointing at a
 * content entry, or carrying arbitrary HTML, is a different feature. Widening
 * it later needs no change to a type (T35.1d AC3).
 */
export const SURFACE_TYPES: Readonly<Record<FieldSurface, readonly string[]>> = {
  content: [
    "text",
    "textarea",
    "richtext",
    "number",
    "boolean",
    "date",
    "select",
    "multiselect",
    "image",
    "video",
    "gallery",
    "album",
    "url",
    "reference",
    "group",
    "taxonomy",
  ],
  form: [
    "text",
    "textarea",
    "email",
    "phone",
    "number",
    "select",
    "multiselect",
    "boolean",
    "date",
    "file",
  ],
  // `group` is the one deliberate WIDENING in this milestone (T35.2b AC5): a
  // spec row that carries more than one typed value, which the four enums could
  // not express and which needed a key per variant before. Everything else here
  // is exactly the enum it replaced.
  spec: ["text", "textarea", "boolean", "number", "select", "multiselect", "group"],
  // `file`, not `image`: a setting stores a bare asset id in a scalar column and
  // the service checks it, which is the `file` contract, not content's
  // `{ assetId, alt }` (`docs/field-registry.md` D14).
  setting: ["text", "textarea", "number", "boolean", "url", "email", "phone", "file", "select"],
  profile: [
    "text",
    "textarea",
    "number",
    "boolean",
    "date",
    "select",
    "multiselect",
    "email",
    "phone",
    "url",
    "image",
    "file",
  ],
};

/**
 * Whether a surface accepts a type is `surfaceAccepts` in `registry.ts`: a
 * composed type may offer itself on an open surface (M72 T72.3), so the answer
 * is not this table's alone.
 */
