import { deskTileCount } from "../../helpdesk/search/desk-search.service.js";
import { defineWidgetCategory } from "./categories.js";
import { defineDashboardWidget } from "./define.js";
import type { DashboardWidgetDefinition } from "./types.js";

/**
 * The helpdesk's dashboard tiles (#182 C13), contributed by the `helpdesk`
 * module: the desk's own badges (`GET /admin/helpdesk/conversations/counts`)
 * for the operator reading them.
 *
 * Each is the operator's own (`self`): what an operator sees in the helpdesk
 * is their departments and their grants, not their organisation's, so two
 * operators of one organisation read two figures, and the cache keeps them
 * apart (`selfScoped`).
 *
 * `helpdesk:work`: a widget names one capability, and both of the kernel's
 * support roles hold it.
 */
export const helpdeskWidgetCategory = defineWidgetCategory({
  key: "helpdesk.desk",
  label: "Helpdesk",
  labelKey: "helpdesk_widget.category.desk",
});

const tile: Omit<
  DashboardWidgetDefinition,
  "key" | "title" | "titleKey" | "description" | "descriptionKey" | "resolve"
> = {
  icon: "headset",
  category: "helpdesk.desk",
  capability: "helpdesk:work",
  answersFor: { kind: "self" },
  selfScoped: true,
  kind: "stat",
  sizes: ["S", "M"],
  configurable: false,
  cacheTtlSeconds: 30,
};

export const helpdeskWidgets: DashboardWidgetDefinition[] = [
  defineDashboardWidget({
    ...tile,
    key: "helpdesk.open",
    title: "Open conversations",
    titleKey: "helpdesk_widget.open.title",
    description: "Open helpdesk conversations you may see.",
    descriptionKey: "helpdesk_widget.open.description",
    resolve: async ({ admin }) => ({
      kind: "stat",
      value: await deskTileCount("open", admin.id, admin.organizationId),
    }),
  }),
  defineDashboardWidget({
    ...tile,
    key: "helpdesk.unassigned",
    title: "Unassigned conversations",
    titleKey: "helpdesk_widget.unassigned.title",
    description: "Open helpdesk conversations you may see that nobody owns.",
    descriptionKey: "helpdesk_widget.unassigned.description",
    resolve: async ({ admin }) => ({
      kind: "stat",
      value: await deskTileCount("unassigned", admin.id, admin.organizationId),
    }),
  }),
  defineDashboardWidget({
    ...tile,
    key: "helpdesk.mine",
    title: "Assigned to me",
    titleKey: "helpdesk_widget.mine.title",
    description: "Open helpdesk conversations assigned to you.",
    descriptionKey: "helpdesk_widget.mine.description",
    resolve: async ({ admin }) => ({
      kind: "stat",
      value: await deskTileCount("mine", admin.id, admin.organizationId),
    }),
  }),
];
