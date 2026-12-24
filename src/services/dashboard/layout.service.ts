import type {} from "../../generated/prisma/enums.js";
import { type CapabilitySet } from "../authz/capabilities.js";
import { hasCapability } from "../authz/capabilities.js";
import { BadRequestError, ForbiddenError, ValidationError } from "../../utils/app-error.js";
import {
  EMPTY_LAYOUT_MARKER,
  listWidgetsForAdmin,
  replaceLayoutForAdmin,
  type DashboardWidgetInput,
} from "../../repositories/dashboard/dashboard-widget.repository.js";
import { resolveConfig, validateConfig } from "./widgets/config-schema.js";
import { getFeatureStates } from "../features/feature-flags.service.js";
import {
  getWidget,
  widgetExistsFor,
  widgetsForAdmin,
  type FeatureStates,
} from "./widgets/registry.js";
import type { DashboardWidgetDefinition, WidgetSize } from "./widgets/types.js";

/** The acting admin, as every layout operation is scoped to their own id. */
export interface ActingAdmin {
  id: string;
  capabilities: CapabilitySet;
  /** The organisation this dashboard is being rendered for (M33 T33.5b). */
  organizationId: string;
  /** The scoped grants, for a widget whose reading has a permission's reach. */
  grants: readonly string[];
}

/** One widget placed on a dashboard, resolved against the live registry. */
export interface ResolvedPlacement {
  definition: DashboardWidgetDefinition;
  size: WidgetSize;
  /** Override label, or null → the frontend falls back to `definition.title`. */
  title: string | null;
  /** Safe color token, or null → the frontend uses its default. */
  color: string | null;
  /** Merged widget-specific config (defaults ← saved). */
  config: Record<string, unknown>;
}

/** One placement as it arrives from a save request (order = array index). */
export interface LayoutItemInput {
  widgetKey: string;
  size: string;
  title?: string | null;
  color?: string | null;
  config?: Record<string, unknown> | null;
}

const MAX_WIDGETS_PER_LAYOUT = 40;
const TITLE_MAX_LENGTH = 80;
// A safe color token only: a hex value (#rgb…#rrggbbaa) or a short named/slug
// token (e.g. "emerald", "brand-2"). Never arbitrary text — the value is echoed
// to the frontend as a color, so markup/URLs must not survive validation.
const COLOR_PATTERN = /^(#[0-9a-fA-F]{3,8}|[a-z][a-z0-9-]{0,31})$/;

function validateTitle(
  def: DashboardWidgetDefinition,
  raw: string | null | undefined,
): string | null {
  if (raw == null) return null;
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  if (trimmed.length > TITLE_MAX_LENGTH) {
    throw new BadRequestError({
      messageKey: "dashboard.widget_title_too_long",
      params: { widget: def.key, max: TITLE_MAX_LENGTH },
    });
  }
  return trimmed;
}

function validateColor(
  def: DashboardWidgetDefinition,
  raw: string | null | undefined,
): string | null {
  if (raw == null) return null;
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  if (!COLOR_PATTERN.test(trimmed)) {
    throw new BadRequestError({
      messageKey: "dashboard.widget_invalid_color",
      params: { widget: def.key },
    });
  }
  return trimmed;
}

/**
 * Validate one incoming placement against the registry + the acting admin's
 * capabilities. Order of checks matters: an unknown key is refused before we
 * can reason about it; a forbidden widget is a 403 (the save-side of the three
 * permission enforcement points); size/config/title/color are 400s.
 *
 * The unknown key is a **422 naming `widgets`** and not the 400 it used to be
 * (#932). The same message key is a `NotFoundError` on
 * `GET /admin/dashboard/widgets/{key}`, where the widget is what the path
 * addressed; here the caller listed it in a body and the panel needs a field
 * to attach the message to.
 */
function validateItem(
  admin: ActingAdmin,
  item: LayoutItemInput,
  features: FeatureStates,
): DashboardWidgetInput {
  const def = getWidget(item.widgetKey);
  // A widget whose feature is off, or that is about the instance and asked for
  // by one organisation, is refused as UNKNOWN (#807), not forbidden: it does
  // not exist for them, and a 403 would say that it does.
  if (!def || !widgetExistsFor(def, features, admin))
    throw new ValidationError(
      { widgets: "dashboard.unknown_widget" },
      { messageKey: "dashboard.unknown_widget", params: { key: item.widgetKey } },
    );

  if (def.capability !== null && !hasCapability(admin.capabilities, def.capability)) {
    throw new ForbiddenError({
      messageKey: "dashboard.widget_forbidden",
      params: { widget: def.key },
    });
  }

  if (!def.sizes.includes(item.size as WidgetSize)) {
    throw new BadRequestError({
      messageKey: "dashboard.widget_invalid_size",
      params: { widget: def.key, size: item.size, sizes: def.sizes.join(", ") },
    });
  }

  const title = validateTitle(def, item.title);
  const color = validateColor(def, item.color);
  const config = validateConfig(def, item.config);

  return {
    widgetKey: def.key,
    size: item.size,
    title,
    color,
    config: Object.keys(config).length > 0 ? config : null,
  };
}

/**
 * Persist the acting admin's layout (a transactional replace). Every item is
 * validated first — so an invalid item rejects the whole save without touching
 * the stored rows — then the repo swaps the admin's rows atomically.
 */
export async function saveLayout(
  admin: ActingAdmin,
  items: LayoutItemInput[],
): Promise<ResolvedPlacement[]> {
  if (items.length > MAX_WIDGETS_PER_LAYOUT) {
    throw new BadRequestError({
      messageKey: "dashboard.too_many_widgets",
      params: { max: MAX_WIDGETS_PER_LAYOUT },
    });
  }
  const features = await getFeatureStates();
  const seen = new Set<string>();
  const validated: DashboardWidgetInput[] = [];
  for (const item of items) {
    if (seen.has(item.widgetKey)) {
      throw new BadRequestError({
        messageKey: "dashboard.widget_duplicate",
        params: { widget: item.widgetKey },
      });
    }
    seen.add(item.widgetKey);
    validated.push(validateItem(admin, item, features));
  }

  // A tile whose feature is off is not in the request (it was hidden from the
  // operator) and its row stays, so switching the feature back on restores it.
  // So does a tile about the instance, saved while acting for it: the board is
  // the operator's in every organisation, and is hidden in the others.
  // The features are read before the lock: a switch that lands in between can
  // only keep or drop a tile the operator never saw.
  await replaceLayoutForAdmin(admin.id, validated, (widgetKey) => {
    const def = getWidget(widgetKey);
    return def !== undefined && !widgetExistsFor(def, features, admin);
  });
  return getLayout(admin);
}

/** A saved tile this instance cannot show: its widget is not installed here. */
export interface UnavailablePlacement {
  key: string;
  title: string | null;
}

export interface ReadLayout {
  placements: ResolvedPlacement[];
  /**
   * Saved tiles whose widget this instance does not have: its module is not
   * enabled (M72 T72.2 AC3), or the widget was removed. Reported rather than
   * hidden, since the operator placed them, and never rewritten: re-enabling
   * the module brings each back where it was. A tile whose feature is off or
   * whose capability was revoked is not here: it is hidden, as it always was.
   */
  unavailable: UnavailablePlacement[];
}

/**
 * The acting admin's resolved layout. A saved widget that has left the registry,
 * whose feature has been switched off (#807), or that the admin no longer has
 * the capability for is filtered out (never 500s, never leaks) — and the rest of
 * the dashboard loads. The stored row is left alone, so switching the feature
 * back on restores the tile where the operator put it. With nothing saved,
 * falls back to the role default.
 */
export async function getLayout(admin: ActingAdmin): Promise<ResolvedPlacement[]> {
  return (await readLayout(admin)).placements;
}

/** `getLayout`, with the saved tiles this instance cannot show. */
export async function readLayout(admin: ActingAdmin): Promise<ReadLayout> {
  const stored = await listWidgetsForAdmin(admin.id);
  const rows = stored.filter((row) => row.widgetKey !== EMPTY_LAYOUT_MARKER);
  const features = await getFeatureStates();
  // Nothing saved at all reads as the role default; an empty save (F-315) is a
  // marker row and reads as empty.
  if (stored.length === 0) {
    return { placements: defaultLayoutFor(admin, features), unavailable: [] };
  }

  const placements: ResolvedPlacement[] = [];
  const unavailable: UnavailablePlacement[] = [];
  for (const row of rows) {
    const def = getWidget(row.widgetKey);
    if (!def) {
      // Not installed here: reported, and the row is left as it is.
      unavailable.push({ key: row.widgetKey, title: row.title });
      continue;
    }
    // Its feature is off, or it is about the instance: it does not exist here.
    if (!widgetExistsFor(def, features, admin)) continue;
    if (def.capability !== null && !hasCapability(admin.capabilities, def.capability)) {
      continue; // capability revoked since the save → hide it
    }
    const size = (def.sizes as string[]).includes(row.size)
      ? (row.size as WidgetSize)
      : def.sizes[0]!;
    placements.push({
      definition: def,
      size,
      title: row.title,
      color: row.color,
      config: resolveConfig(def, row.config as Record<string, unknown> | null),
    });
  }
  return { placements, unavailable };
}

/**
 * A sensible starter dashboard for a first-time admin (or the seed): every
 * widget the role may see, at its default size and defaults. Because it is
 * derived from `widgetsForAdmin`, it can never include a forbidden widget.
 */
export function defaultLayoutFor(
  admin: Omit<ActingAdmin, "id">,
  features: FeatureStates,
): ResolvedPlacement[] {
  return widgetsForAdmin(admin, features).map((def) => ({
    definition: def,
    size: def.sizes[0]!,
    title: null,
    color: null,
    config: resolveConfig(def, null),
  }));
}
