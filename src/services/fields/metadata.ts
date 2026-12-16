import { getFieldType } from "./registry.js";
import { sourcedOptions } from "./option-sources.js";
import { toRegistryKey } from "./legacy.js";
import { resolveField, resolveOptionLabels } from "../../i18n/translatable.js";
import type { EntityTranslations } from "../i18n/translation-store.js";
import type { FieldCondition, FieldKind, FieldSurface } from "./types.js";
import { groupFor, orderGroups, type FieldGroupDefinition } from "./field-groups.js";

/**
 * One shape that describes any field, on any surface (M35 T35.3a).
 *
 * The panel generates an editor, a filter row and a list column from this
 * instead of hardcoding a screen per resource. That is only true if there is
 * exactly ONE shape: a per-surface variation is a second screen the panel has to
 * know about, and five of them is the field system this milestone spent itself
 * merging.
 *
 * ## What is deliberately NOT here
 *
 * **Presentation.** No widths, colours, icons, modal sizes or column orders. The
 * backend owning the panel's appearance is how a CMS acquires a UI it cannot
 * change, and one hint ("just the icon") is the whole slide. `control` is the
 * closest thing and it is not presentation: it records that the AUTHOR chose a
 * radio group over a dropdown, which is a fact about the definition.
 *
 * **A default.** No definition model in this codebase carries one — not
 * `ContentFieldDefinition`, not `FormFieldDefinition`, not `SpecKey`, not
 * `Setting`. Emitting a key that is always null would tell a panel nothing and
 * would have to be kept null by hand forever.
 *
 * **Localised copy** is not omitted any more — see {@link localiseMetadataInput}.
 * The mechanism landed with T34.5c, whose first client is profile fields;
 * T35.3c widens it to the other four surfaces, which is one bundle-load per
 * emitter and no change here.
 */

/** What a field of this TYPE can support. A ceiling, not a promise. */
export interface FieldCapabilityReport {
  sortable: boolean;
  filterable: boolean;
  searchable: boolean;
  localisable: boolean;
}

export interface FieldMetadata {
  key: string;
  /** The registry key — `text`, `date`, `select`. Never a legacy enum value. */
  type: string;
  /** The primitive the value is STORED as, so a client can parse before it renders. */
  kind: FieldKind;
  label: string;
  help: string | null;
  /** The author's presentation CHOICE, not the panel's (`radio`, `checkbox`). */
  control: string | null;
  required: boolean;
  unique: boolean;
  /**
   * The caller may read this field but not write it.
   *
   * Derived, never declared: a setting an organisation may not override is
   * read-only to that organisation (#153), and that rule is already enforced on
   * the write path. A flag that is merely asserted here would be a second
   * source of truth about permission — the exact failure this milestone exists
   * to end.
   */
  readOnly: boolean;
  /**
   * The field's type is not installed on this instance (M72 T72.3): a module's
   * type, and the module is not enabled. The stored value is kept and read; a
   * write to the field is refused, and `readOnly` is set alongside so a panel
   * that knows nothing about modules still renders it uneditable.
   *
   * Always present, like every other key here: one shape, whatever the field.
   */
  unavailable: boolean;
  /**
   * When this field is shown, so the panel evaluates the SAME rule the server
   * does, from the same declaration (M58 T58.2 AC 7).
   *
   * Reported rather than re-derived: a panel that hides a field by its own
   * reading of the definition is a second implementation of the rule, and the
   * day the two disagree the author sees a field the server will refuse.
   *
   * 🔒 Not a permission. Its presence tells a reader that the field exists and
   * when it applies, which is a fact about the FORM. Whether they may read its
   * VALUE is a different question and is T58.3's.
   */
  visibleWhen: FieldCondition | null;
  /**
   * The named shape this field's members came from (M58 T58.4 AC 6, #193).
   *
   * Reported BESIDE the expansion rather than instead of it: `config.subFields`
   * still carries the members, so a panel that knows nothing about field sets
   * renders the group exactly as it always did, and one that does can group the
   * members under the set's name without a second request. Null means the shape
   * is this definition's own.
   */
  fieldSet: string | null;
  /**
   * This field's value is DERIVED, and from what (M58 T58.5 AC 8, #191).
   *
   * The INPUTS are reported, not the expression: a panel needs to know which
   * fields to watch so it can refresh the preview, and it does not need — and
   * must not depend on — the shape of a calculator that is deliberately allowed
   * to change. `readOnly` is set alongside, so a panel that knows nothing about
   * computation still renders the field uneditable rather than offering an
   * input whose value the server will overwrite.
   */
  computedFrom: string[] | null;
  /**
   * Which tab this field belongs to (M58 T58.7 AC 1, #175).
   *
   * The KEY only — its label and its order are on the resource's `groups` list,
   * once, rather than repeated on every field. A definition with no group
   * resolves to the declared default rather than to null, so nothing sorts into
   * an accidental bucket whose position depends on sort stability (AC 2).
   */
  group: string;
  /** The type's own configuration, as the definition stored it. */
  config: Record<string, unknown>;
  /** A JSON Schema fragment describing the STORED value — the validation summary. */
  valueSchema: Record<string, unknown>;
  capabilities: FieldCapabilityReport;
}

export interface ResourceFieldMetadata {
  /** Which surface this resource belongs to, so a client can route by it. */
  surface: FieldSurface;
  /** The resource's own address — a content-type key, a form slug, a settings group. */
  resource: string;
  fields: FieldMetadata[];
  /**
   * The tabs a panel can draw, ordered (M58 T58.7, #175).
   *
   * 🔴 Derived from the fields that SURVIVED this document, so a group whose
   * every field is hidden by a condition or withheld by a permission is not
   * offered as an empty tab (AC 5). The panel is handed the tabs it can draw,
   * never the tabs the instance declared.
   */
  groups: FieldGroupDefinition[];
}

/** Everything a surface has to supply about one of its definitions. */
export interface FieldMetadataInput {
  key: string;
  /** A registry key, or a legacy enum value — both resolve through one map. */
  type: string;
  label: string;
  help?: string | null;
  control?: string | null;
  config?: Record<string, unknown> | null;
  required: boolean;
  unique?: boolean;
  readOnly?: boolean;
  /** The stored condition, already parsed. Absent means always shown. */
  visibleWhen?: FieldCondition | null;
  /** The named shape the members came from (M58 T58.4). */
  fieldSet?: string | null;
  /** The sibling keys this field is derived from (M58 T58.5). */
  computedFrom?: string[] | null;
  /** The stored group key, if the surface has one (M58 T58.7). */
  group?: string | null;
  /** The surface this definition was written on, where the same word means two types. */
  surface?: FieldSurface;
}

/**
 * Which translation-store fields carry this surface's copy.
 *
 * The names differ by model — a setting's is `label`, a content type's is
 * `name` — so the caller says which, and everything below is the same for all
 * five. That is what makes T35.3c a bundle-load per emitter rather than a
 * second localiser.
 */
export interface LocalisableFieldNames {
  label: string;
  help?: string;
  options?: string;
  /**
   * The translation-store field holding an ITEM field-set's labels, as a
   * `itemFieldKey → label` map (M35 T35.2c).
   *
   * A field-set's labels are `{ key, label, type }[]` rather than the
   * `{ value, label }[]` an option list uses, so they are named separately —
   * but they resolve through the same `resolveOptionLabels`, because "relabel
   * without touching what is stored" is one idea however the array is shaped.
   */
  itemLabels?: string;
  /** Which config key holds the item field-set — `itemFields` or `subFields`. */
  itemFieldsKey?: string;
}

const DEFAULT_LOCALISABLE: LocalisableFieldNames = {
  label: "label",
  help: "helpText",
  options: "options",
};

/**
 * One definition's copy, in the reader's language (M35 T34.5c).
 *
 * The fallback is `resolveField`'s and is deliberately not re-invented here:
 * **requested locale → default locale → the stored column**, with a blank
 * translation treated as absent. A reader always sees something; a half-finished
 * translation shows the default rather than an empty label, which is the failure
 * mode that makes a form unusable rather than merely untranslated.
 *
 * Values are never translated — only the copy that names them. A choice field's
 * option VALUES are what is stored, and translating one would change the answer
 * rather than what it is called.
 */
export function localiseMetadataInput(
  input: FieldMetadataInput,
  translations: EntityTranslations,
  locale: string,
  defaultLocale: string,
  names: LocalisableFieldNames = DEFAULT_LOCALISABLE,
): FieldMetadataInput {
  const label = resolveField(input.label, translations, names.label, locale, defaultLocale);
  const help =
    names.help && typeof input.help === "string"
      ? resolveField(input.help, translations, names.help, locale, defaultLocale)
      : (input.help ?? null);

  let config = input.config ?? null;
  const options = config?.[names.options ?? "options"];
  if (names.options && Array.isArray(options) && options.length > 0) {
    const source: Record<string, string> = {};
    for (const option of options) {
      if (option && typeof option === "object") {
        const o = option as { value?: unknown; label?: unknown };
        if (typeof o.value === "string") {
          source[o.value] = typeof o.label === "string" ? o.label : o.value;
        }
      }
    }
    const localised = resolveOptionLabels(
      source,
      translations,
      names.options,
      locale,
      defaultLocale,
    );
    config = {
      ...config,
      [names.options]: Object.keys(source).map((value) => ({
        value,
        label: localised[value] ?? value,
      })),
    };
  }

  if (names.itemLabels && names.itemFieldsKey) {
    const itemFields = config?.[names.itemFieldsKey];
    if (Array.isArray(itemFields) && itemFields.length > 0) {
      const source: Record<string, string> = {};
      for (const itemField of itemFields) {
        if (itemField && typeof itemField === "object") {
          const f = itemField as { key?: unknown; label?: unknown };
          if (typeof f.key === "string") {
            source[f.key] = typeof f.label === "string" ? f.label : f.key;
          }
        }
      }
      const localised = resolveOptionLabels(
        source,
        translations,
        names.itemLabels,
        locale,
        defaultLocale,
      );
      config = {
        ...config,
        [names.itemFieldsKey]: itemFields.map((itemField) => {
          const f = (itemField ?? {}) as Record<string, unknown>;
          const key = typeof f.key === "string" ? f.key : "";
          // The KEY is the address of every stored value and is never
          // translated; only what it is called changes.
          return key in localised ? { ...f, label: localised[key] } : f;
        }),
      };
    }
  }

  return { ...input, label, help, config };
}

/**
 * What a resource's QUERY LAYER actually offers (M35 T35.3b).
 *
 * Metadata that promises a filter the query layer does not have is worse than
 * no metadata, because the panel renders a filter that silently returns
 * everything. So a flag is never declared here — it is the type's ceiling
 * INTERSECTED with what some real declaration already says: a
 * `defineListContract` alias (#544), or an admin-search provider that matches
 * on the field.
 *
 * A flag cannot lie when there is nothing for it to disagree with. Most
 * surfaces pass an empty layer, and that is the honest answer rather than an
 * omission: a content type's list sorts entry COLUMNS — title, slug, createdAt
 * — never the fields inside `data`, so no content field is sortable and saying
 * otherwise would draw a control that does nothing.
 */
export interface ResourceQueryLayer {
  /** Sort aliases the resource's list contract declares. */
  sortAliases?: readonly string[];
  /** Field keys the resource's list genuinely filters on. */
  filterKeys?: readonly string[];
  /** Field keys an admin-search provider genuinely matches on. */
  searchKeys?: readonly string[];
}

export const NO_QUERY_LAYER: ResourceQueryLayer = {};

/**
 * Surfaces whose query layer offers nothing at the FIELD level (T35.3b).
 *
 * Not an omission — the honest answer. A content type's list sorts entry
 * columns (title, slug, createdAt) and its search matches the entry's search
 * vector; neither reaches inside `data`. A form's submissions are listed by
 * status and date, not by answer. Reporting `sortable` on those fields would
 * draw a control that does nothing, which is the exact failure this task exists
 * to prevent. When a field-level sort or filter is built, it is declared where
 * the query is and this reads it — never the other way round. Shared by every
 * surface's emitter, the kernel's and the modules' (M76 T76.2).
 */
export const NO_FIELD_LEVEL_QUERIES: ResourceQueryLayer = {};

const UNKNOWN_CAPABILITIES: FieldCapabilityReport = {
  sortable: false,
  filterable: false,
  searchable: false,
  localisable: false,
};

/**
 * A choice field that names a source is rendered with the source's options
 * (#1303), the list a write is validated against. `optionsFrom` stays beside
 * them, so a panel can tell a list it may not edit from one it may.
 */
function withSourcedOptions(config: Record<string, unknown>): Record<string, unknown> {
  const options = sourcedOptions(config);
  return options === undefined ? config : { ...config, options: [...options] };
}

/**
 * One definition as metadata. Every surface calls THIS.
 *
 * There is no surface parameter in the body and no branch on one — `surface` is
 * used only to resolve the type key, because `IMAGE` means two different types
 * (`docs/field-registry.md` D14). Everything else comes from the registry.
 */
export function toFieldMetadata(
  input: FieldMetadataInput,
  query: ResourceQueryLayer = NO_QUERY_LAYER,
): FieldMetadata {
  const typeKey = toRegistryKey(input.type, input.surface);
  const definition = getFieldType(typeKey);
  // Not installed here: a module's type, and the module is off (M72 T72.3).
  // The field is listed with its stored value, marked, and read-only.
  const unavailable = definition === undefined;
  return {
    key: input.key,
    type: typeKey,
    // A definition naming a type nobody registered is reported as it is rather
    // than hidden: a panel that renders nothing for it is a visible problem,
    // and omitting the field would make the row invisible instead.
    kind: definition?.kind ?? "string",
    label: input.label,
    help: input.help ?? null,
    control: input.control ?? null,
    required: input.required,
    unique: input.unique ?? false,
    // A computed field is read-only by definition, whatever the surface said:
    // the flag is derived rather than declared, which is the rule this document
    // has followed since M35.
    readOnly: unavailable || (input.computedFrom?.length ?? 0) > 0 || (input.readOnly ?? false),
    unavailable,
    visibleWhen: input.visibleWhen ?? null,
    fieldSet: input.fieldSet ?? null,
    computedFrom: input.computedFrom ?? null,
    group: groupFor(input.group).key,
    config: withoutPresentation(withSourcedOptions(input.config ?? {})) as Record<string, unknown>,
    valueSchema: definition?.valueSchema ?? {},
    // The type's CEILING, intersected with what the resource's query layer
    // actually declares. `localisable` is not intersected: it is a property of
    // the value — whether it may differ per locale — and no query layer has an
    // opinion about it.
    capabilities: definition?.capabilities
      ? {
          sortable:
            (definition.capabilities.sortable ?? false) &&
            (query.sortAliases?.includes(input.key) ?? false),
          filterable:
            (definition.capabilities.filterable ?? false) &&
            (query.filterKeys?.includes(input.key) ?? false),
          searchable:
            (definition.capabilities.searchable ?? false) &&
            (query.searchKeys?.includes(input.key) ?? false),
          localisable: definition.capabilities.localisable ?? false,
        }
      : UNKNOWN_CAPABILITIES,
  };
}

/**
 * Keys a metadata document may never contain (T35.3a AC2).
 *
 * Exported so the guard test reads the same list the reviewer does. It is
 * asserted against the SERIALISED document, so a presentation hint cannot hide
 * inside `config` either.
 */
export const FORBIDDEN_PRESENTATION_KEYS: readonly string[] = [
  "width",
  "colour",
  "color",
  "icon",
  "modalSize",
  "columnOrder",
  "cssClass",
  "className",
  "style",
  "variant",
  "theme",
];

/**
 * The stored config, with every presentation key removed at every depth (#1015).
 *
 * 🔴 `config` was the one hole in a schema that is `additionalProperties: false`
 * everywhere else, and three of the five emitters spread a stored row into it
 * wholesale. On the profile surface a presentation key got in through an
 * ordinary `POST /admin/profile-fields` — an admin holding `settings:manage`,
 * nothing exotic — and was served back to every panel.
 *
 * Stripped on the way OUT rather than only refused on the way in, and the
 * reason is coverage: out here every surface inherits it, including the rows
 * already in the database and the emitter somebody writes next. The front door
 * refuses it too, so an author learns immediately rather than wondering where
 * their key went — the two are not alternatives, they answer different people.
 *
 * Recursive, because AC2 says "at any depth" and a GROUP's `subFields[].config`
 * is a stored object of exactly the same kind.
 */
function withoutPresentation(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutPresentation);
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_PRESENTATION_KEYS.includes(key)) continue;
    out[key] = withoutPresentation(child);
  }
  return out;
}

/**
 * The ordered tab list for a finished field list (M58 T58.7 AC 5).
 *
 * Called by each emitter with the fields it is about to serve — after
 * visibility and after permission have removed what this reader does not get —
 * so an empty tab cannot be offered.
 */
export function groupsOf(fields: readonly FieldMetadata[]): FieldGroupDefinition[] {
  return orderGroups(fields.map((field) => field.group));
}
