import type { TranslatableField } from "../../i18n/translatable.js";
import type { OrgScope } from "../authz/actions.js";
import type { AnyCapability, CapabilitySet } from "../authz/capabilities.js";
import type { Viewer } from "../authz/visibility.js";

/**
 * A translatable type (M28 T28.2, T28.9), as the unit that owns its table
 * contributes it (M76 T76.2, #1318): the kernel's `translatables` slot.
 *
 * The kernel keeps the translation store, the resolve helpers, the generic
 * write and the unified admin surface (`/admin/i18n/translatable`, its
 * coverage report and the dashboard's coverage tile). Which types exist, and
 * how each one's rows are read, is each owner's: the kernel contributes its
 * own (a profile field, a setting, a division, an upload policy), and content,
 * commerce and engagement theirs. A type whose module is off is not composed,
 * so the surface answers it as it answers any type nobody declared: 404
 * `translation.entity_type_not_translatable`.
 */

/** A loaded model row, generic over the concrete Prisma type. */
export type SourceRow = Record<string, unknown> & { id?: string; key?: string };

/**
 * How the unified admin surface opens a type translated FIELD BY FIELD in the
 * mapping store: read one row's source and translations side by side, write a
 * locale's values, and report coverage.
 */
export interface FieldSurface {
  readonly kind: "fields";
  /** The admin capability required to read/write this type's translations. */
  readonly capability: AnyCapability;
  /**
   * Load one row by its translation-store entity id.
   *
   * Both loaders take the acting organisation (M33 T33.5c). Most types are
   * instance-wide and simply ignore it; an organisation-owned one (`form`,
   * `coupon`) narrows by it. The argument is on the INTERFACE rather than on
   * those, so a scoped model added later is handed the organisation without
   * anyone remembering to widen a signature. Coverage reporting is the reason
   * it matters: `loadAll` feeds a per-type count of how much is translated,
   * which is an aggregate over rows.
   */
  loadOne(id: string, organizationId: string): Promise<SourceRow | null>;
  /** Load every row (id + translatable columns) for coverage. */
  loadAll(organizationId: string): Promise<SourceRow[]>;
  /** The id used as the translation store's `entityId` for a row. */
  idOf(row: SourceRow): string;
  /**
   * Whether the acting admin may see this row, beyond the type's capability
   * (F-045). A setting in a developer-only group is behind that group's own
   * capability, which `settings:manage` alone does not give. A row refused here
   * is not found, and is left out of coverage. Omitted: every row is allowed.
   */
  allows?(row: SourceRow, capabilities: CapabilitySet): boolean;
  /**
   * Set when the rows have no organisation and serve every one: the route
   * permission whose `:all_orgs` speaks for the instance (F-041). A write is
   * then refused to a caller who does not speak for the instance, as the
   * type's own endpoints refuse it. Omitted: the rows are the organisation's.
   */
  readonly instancePermission?: string;
  /**
   * A `json-labels` field's SOURCE, as a `value → label` map: what a
   * translation may relabel and nothing else. Required when a field is
   * `json-labels`; `{}` for a shape it does not recognise.
   */
  labels?(row: SourceRow, field: string): Record<string, string>;
}

/**
 * The acting admin's reach for one permission, as `adminAccess` computes it:
 * which organisations' rows, and which role-restricted ones, a read may see.
 * Written out here rather than imported, so the slot's contract names no
 * plugin type (a module's definition file type-checks on its own).
 */
export interface RowAccess {
  readonly organizationId: string;
  readonly orgScope: OrgScope;
  readonly viewer: Viewer;
}

/**
 * A type translated as whole ROWS, one per locale (an entry's sisterhood,
 * T28.4): the unified surface reads it for symmetry, and refuses to write it,
 * because its translations are written through its owner's own endpoints.
 */
export interface RowSurface {
  readonly kind: "rows";
  readonly capability: AnyCapability;
  /**
   * The route permission the read is scoped by (`content.*.view`): the surface
   * computes the acting admin's reach for it and hands it to `read`.
   */
  readonly permission: string;
  /**
   * The record's rows, one per locale: what the surface answers as
   * `sisterhood`, the one shape its route declares (#1328).
   */
  read(id: string, access: RowAccess): Promise<TranslationRowGroup>;
  /**
   * How many groups the type has across the instance, and how many have no row
   * in `locale` (D-012 D): what making `locale` the default leaves without a
   * sister to fall back to. Optional: a type that does not count is listed by
   * the impact read as not counted, never as zero.
   */
  countWithout?(locale: string): Promise<{ groups: number; without: number }>;
}

/** One row of a group: the record in one locale. */
export interface TranslationRow {
  readonly id: string;
  readonly locale: string;
  readonly slug?: string;
  readonly urlEncode?: string;
  readonly status?: string;
  readonly title?: string;
  readonly updatedAt?: string;
}

export interface TranslationRowGroup {
  readonly groupId: string;
  readonly entries: readonly TranslationRow[];
  /** The enabled locales the group has no row in. */
  readonly missingLocales: readonly string[];
}

export interface TranslatableDefinition {
  /** The translation store's `entityType`: one owner across every unit. */
  readonly type: string;
  /** The fields a translation may be stored for. None for a type translated as rows. */
  readonly fields: readonly TranslatableField[];
  /**
   * How the unified admin surface opens it. Absent for a type only its own
   * service translates (a division, an upload policy): the generic write
   * accepts its fields, and the surface does not offer it.
   */
  readonly surface?: FieldSurface | RowSurface;
}

const TYPE = /^[a-z][A-Za-z0-9]*$/;

/**
 * Validates and freezes a translatable type (fail fast at module load, and
 * again where a composition gathers it). A `json-labels` field needs the
 * surface to say what its source labels are, or a translation of it could
 * relabel values that do not exist; a type with no fields is a type translated
 * as rows, or it is nothing.
 */
export function defineTranslatable<T extends TranslatableDefinition>(definition: T): T {
  const name = `Translatable type "${String(definition?.type)}"`;
  if (typeof definition?.type !== "string" || !TYPE.test(definition.type)) {
    throw new Error(`${name}: its type must be camelCase, as the translation store keys it.`);
  }
  const seen = new Set<string>();
  for (const spec of definition.fields ?? []) {
    if (typeof spec?.field !== "string" || spec.field.trim() === "") {
      throw new Error(`${name} declares a field with no name.`);
    }
    if (seen.has(spec.field)) throw new Error(`${name} declares "${spec.field}" twice.`);
    seen.add(spec.field);
    if (spec.kind !== undefined && spec.kind !== "text" && spec.kind !== "json-labels") {
      throw new Error(`${name}: "${spec.field}" has the unknown kind "${String(spec.kind)}".`);
    }
    if (
      spec.kind === "json-labels" &&
      definition.surface?.kind === "fields" &&
      typeof definition.surface.labels !== "function"
    ) {
      throw new Error(
        `${name}: "${spec.field}" is a value → label map, and its surface does not say what ` +
          "the source labels are (`labels`).",
      );
    }
  }
  const surface = definition.surface;
  if (surface !== undefined) {
    if (surface.kind !== "fields" && surface.kind !== "rows") {
      throw new Error(`${name}: its surface is "fields" or "rows".`);
    }
    if (typeof surface.capability !== "string" || surface.capability === "") {
      throw new Error(`${name}: its surface names no capability, so nobody could be refused it.`);
    }
  }
  if (surface?.kind === "rows") {
    if (typeof surface.permission !== "string" || surface.permission === "") {
      throw new Error(`${name}: its rows are read under no permission, so no reach is scoped.`);
    }
    if (seen.size > 0) {
      throw new Error(`${name} is translated as rows, and declares fields a row does not store.`);
    }
  } else if (seen.size === 0) {
    throw new Error(`${name} declares no field, and is not translated as rows.`);
  }
  return Object.freeze(definition);
}

/**
 * A `[{ value, label }]` option list as a `value → label` map: how a setting,
 * a profile field and a form field store a choice's options, so each owner's
 * `labels` reads them the same way. Three branches saying one thing is how the
 * fourth comes to disagree.
 */
export function optionLabelMap(options: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const option of (options ?? []) as { value: string; label?: string }[]) {
    out[option.value] = option.label ?? option.value;
  }
  return out;
}
