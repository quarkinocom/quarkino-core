import type { SalePanelDefinition } from "./types.js";

/**
 * Declare one sale-rule panel (M29 T29.2). Identity helper — it exists so a
 * panel file reads like its siblings (`defineFeature`, `defineDashboardWidget`,
 * `defineNotificationEvent`) and gets full type-checking of its fields and
 * defaults at the definition site rather than at the call site.
 */
export function defineSalePanel(panel: SalePanelDefinition): SalePanelDefinition {
  return panel;
}
