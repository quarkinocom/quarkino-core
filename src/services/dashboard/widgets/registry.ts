import { localiseFilterSchema } from "../../../i18n/filter-labels.js";
import { composedMap } from "../../../modules/composed.js";
import { CAPABILITIES, type AnyCapability } from "../../authz/capabilities.js";
import { grantsSpeakForTheInstance } from "../../authz/admin-access.js";
import { effectiveCacheTtl } from "./define.js";
import { widgetCategoryRank } from "./categories.js";
import { widgetDescription, widgetTitle } from "./labels.js";
import type { DashboardWidgetDefinition, WidgetCatalogItem } from "./types.js";

/**
 * The dashboard widgets here (M72 T72.2, M76 D76.4). Which ones an instance
 * offers is its modules': each `*.widgets.ts` batch is contributed by the
 * manifest of the module whose data it reads, and the kernel lists none of
 * them. The catalogue, and a first-time admin's starter dashboard, answer by
 * category in the order `WIDGET_CATEGORIES` gives and a module's own after them
 * (M81 T81.19), then in composition order:
 * the order is what each widget declares, not a list the kernel keeps.
 */
const categoryRank = (def: DashboardWidgetDefinition) => widgetCategoryRank(def.category);

/**
 * Builds the keyed registry, enforcing two hard guards so a mistake fails at
 * load, not at resolve time: no two widgets may share a `key`, and every
 * declared `capability` must be a real `Capability` (catches a renamed cap).
 */
function buildRegistry(
  definitions: readonly DashboardWidgetDefinition[],
): Map<string, DashboardWidgetDefinition> {
  const map = new Map<string, DashboardWidgetDefinition>();
  // A stable sort: widgets of one category keep composition order.
  for (const def of [...definitions].sort((a, b) => categoryRank(a) - categoryRank(b))) {
    if (map.has(def.key)) {
      throw new Error(`Duplicate dashboard widget key registered: "${def.key}"`);
    }
    if (def.capability !== null && !CAPABILITIES.includes(def.capability)) {
      throw new Error(
        `Dashboard widget "${def.key}" references an unknown capability: "${def.capability}"`,
      );
    }
    map.set(def.key, def);
  }
  return map;
}

const REGISTRY = composedMap("dashboardWidgets", buildRegistry);

export function getWidget(key: string): DashboardWidgetDefinition | undefined {
  return REGISTRY.get(key);
}

export function hasWidget(key: string): boolean {
  return REGISTRY.has(key);
}

export function allWidgets(): DashboardWidgetDefinition[] {
  return [...REGISTRY.values()];
}

/**
 * Pure capability filter (test seam): keep the widgets an admin holding
 * `capabilities` may use — a `null` capability is always allowed, otherwise the
 * cap must be present. This is the first of the three enforcement points
 * (catalog filter · compose skip · save 403): a forbidden widget is never even
 * listed.
 */
export function filterWidgetsForCapabilities(
  definitions: DashboardWidgetDefinition[],
  capabilities: readonly AnyCapability[],
): DashboardWidgetDefinition[] {
  return definitions.filter(
    (def) => def.capability === null || capabilities.includes(def.capability),
  );
}

/** A feature key → on/off, exactly as `getFeatureStates` answers it. */
export type FeatureStates = Readonly<Record<string, boolean>>;

/**
 * Whether a widget's white-label feature is on (#807). A widget that declares
 * no `feature` always is; one whose feature is switched off does not exist —
 * for the catalogue, the composed dashboard, a save and the card's own refresh
 * alike.
 *
 * ONE predicate, and that is the fix rather than a tidy-up: the defect was two
 * doors asking two questions. The catalogue filtered by feature in its
 * controller, and the direct read, the layout and the save never asked, so a
 * tile the catalogue swore did not exist kept answering its refresh button.
 */
export function widgetFeatureOn(def: DashboardWidgetDefinition, features: FeatureStates): boolean {
  return !def.feature || features[def.feature] !== false;
}

/** Who is looking, as far as which widgets exist for them. */
export interface WidgetViewer {
  capabilities: Iterable<AnyCapability>;
  grants: readonly string[];
  organizationId: string;
}

/**
 * Whether a widget exists for this operator: its feature is on, and one about
 * the instance is asked for by somebody who speaks for it. Asked at every door,
 * as the feature is, and before the capability: a refusal would say it is there.
 */
export function widgetExistsFor(
  def: DashboardWidgetDefinition,
  features: FeatureStates,
  viewer: Pick<WidgetViewer, "grants" | "organizationId">,
): boolean {
  if (!widgetFeatureOn(def, features)) return false;
  return (
    def.answersFor?.kind !== "instance" ||
    grantsSpeakForTheInstance(viewer, def.answersFor.permission)
  );
}

/**
 * The registered widgets this operator may use on an instance whose features
 * stand at `features`, with the capabilities and grants the auth plugin
 * resolved for the request (M33 T33.1e). `features` is required: a default
 * would be "every feature on", which is the gap #807 closed.
 */
export function widgetsForAdmin(
  viewer: WidgetViewer,
  features: FeatureStates,
): DashboardWidgetDefinition[] {
  return filterWidgetsForCapabilities([...REGISTRY.values()], [...viewer.capabilities]).filter(
    (def) => widgetExistsFor(def, features, viewer),
  );
}

/**
 * Strips a definition down to the metadata the catalog / picker exposes, its
 * words in the request's language (#20 D14).
 */
export function toCatalogItem(def: DashboardWidgetDefinition, locale: string): WidgetCatalogItem {
  return {
    key: def.key,
    ...widgetTitle(def, locale),
    ...widgetDescription(def, locale),
    icon: def.icon,
    category: def.category,
    capability: def.capability,
    kind: def.kind,
    sizes: def.sizes,
    defaultSize: def.sizes[0]!,
    configurable: def.configurable,
    ...(def.configSchema ? { configSchema: localiseFilterSchema(def.configSchema, locale) } : {}),
    defaultConfig: def.defaultConfig,
    cacheTtlSeconds: effectiveCacheTtl(def),
  };
}

/** Test seam — build a registry from arbitrary defs to assert the guards. */
export { buildRegistry as buildRegistryForTests };

/**
 * Test seam — add widgets to the live registry so a consumer that reads it (the
 * layout service, the dashboard endpoints) can be exercised before the real
 * widget batches land. Always pair with `removeTestWidgets` in teardown.
 */
export function addTestWidgets(definitions: DashboardWidgetDefinition[]): void {
  REGISTRY.addForTests(definitions, (def) => def.key);
}

export function removeTestWidgets(keys: string[]): void {
  REGISTRY.removeForTests(keys);
}
