import { defineNavGroup, defineNavItem } from "./define.js";

/**
 * Content's section of the sidebar (M21 T21.1), contributed by content's
 * manifest (M72 T72.2). A module's group lives beside its unit's other
 * back-office contributions rather than in the kernel's `nav-items.ts`
 * (M76 T76.2), so the sidebar has no list of every unit's items.
 */
export const contentNavGroup = defineNavGroup({
  key: "content",
  label: "Content",
  labelKey: "content_nav.group.content",
  icon: "file-text",
  order: 20,
  items: [
    {
      key: "content.entries",
      label: "Entries",
      labelKey: "content_nav.item.content_entries",
      icon: "file-text",
      path: "/content/entries",
      creates: "POST /admin/entries",
      capability: null,
      permission: "content.*.list",
      creatable: true,
      createPermission: "content.*.create",
      order: 10,
    },
    {
      key: "content.types",
      label: "Content types",
      labelKey: "content_nav.item.content_types",
      icon: "layers",
      path: "/content/types",
      changes: "POST /admin/content-types",
      capability: null,
      permission: "content_types.list",
      order: 20,
    },
    {
      key: "content.taxonomy",
      label: "Taxonomy",
      labelKey: "content_nav.item.content_taxonomy",
      icon: "tags",
      path: "/content/taxonomy",
      changes: "POST /admin/taxonomies",
      capability: null,
      permission: "taxonomy.list",
      order: 30,
    },
    {
      key: "content.specs",
      feature: "specs",
      label: "Spec forms",
      labelKey: "content_nav.item.content_specs",
      icon: "table",
      path: "/content/spec-forms",
      changes: "POST /admin/spec-forms",
      capability: null,
      permission: "specs.list",
      order: 40,
    },
    // Media sits here at order 50 and is not content's: the library is the
    // kernel's screen, placed in this section by the kernel (`nav-items.ts`,
    // #1287), so an instance without content still has a link to it.
    {
      key: "content.menus",
      feature: "menus",
      label: "Menus",
      labelKey: "content_nav.item.content_menus",
      icon: "menu",
      path: "/content/menus",
      changes: "POST /admin/menus",
      capability: null,
      permission: "menus.list",
      order: 60,
    },
    {
      key: "content.collections",
      label: "Collections",
      labelKey: "content_nav.item.content_collections",
      icon: "grid",
      path: "/content/collections",
      creates: "POST /admin/collections",
      capability: null,
      permission: "collections.list",
      creatable: true,
      createPermission: "collections.create",
      order: 70,
    },
    {
      key: "content.layout_templates",
      label: "Layout templates",
      labelKey: "content_nav.item.content_layout_templates",
      icon: "layout",
      path: "/content/layout-templates",
      changes: "POST /admin/layout-templates",
      capability: null,
      permission: "layout_templates.view",
      order: 80,
    },
    {
      key: "content.translation",
      label: "Translation",
      labelKey: "content_nav.item.content_translation",
      icon: "languages",
      path: "/content/translation",
      changes: "POST /admin/i18n/bulk-translate",
      capability: null,
      permission: "content.*.view",
      order: 90,
    },
    {
      key: "content.links",
      label: "Links and redirects",
      labelKey: "content_nav.item.content_links",
      icon: "link",
      path: "/content/links",
      // The redirects are the instance's, the short links an organisation's own.
      changes: ["POST /admin/links/redirects", "POST /admin/links/short-links"],
      capability: null,
      permission: "links.list",
      order: 100,
    },
  ],
});

/**
 * The model vendors translation, suggestions and image descriptions work
 * through. Among the system's screens, and content's own, as its routes are:
 * an instance without content has neither.
 */
export const aiProvidersNavItem = defineNavItem({
  group: "system",
  item: {
    key: "system.assistant",
    label: "AI providers",
    labelKey: "content_nav.item.system_assistant",
    icon: "sparkles",
    path: "/system/assistant",
    changes: "POST /admin/automation/providers",
    capability: null,
    permission: "settings.list",
    instanceOnly: "settings.list",
    order: 15,
  },
});
