export type {
  DashboardWidgetDefinition,
  WidgetCatalogItem,
  WidgetConfigSchema,
  WidgetConfigProperty,
  WidgetData,
  WidgetKind,
  WidgetSize,
  WidgetCategory,
  WidgetResolveContext,
  DashboardRange,
} from "./types.js";
export { WIDGET_SIZES, WIDGET_CATEGORIES } from "./types.js";
export { defineDashboardWidget, effectiveCacheTtl, DEFAULT_WIDGET_CACHE_TTL } from "./define.js";
export {
  getWidget,
  hasWidget,
  allWidgets,
  widgetsForAdmin,
  widgetFeatureOn,
  toCatalogItem,
  type FeatureStates,
} from "./registry.js";
