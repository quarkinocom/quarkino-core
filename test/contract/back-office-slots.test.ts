import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../src/app.js";
import { withRequestContext } from "../../src/lib/request-context.js";
import { composeUnits, slotSpecOf } from "../../src/modules/composition.js";
import { firstPartyComposition } from "../../src/modules/first-party-units.js";
import { runInComposition, type Composition } from "../../src/modules/composed.js";
import type { SlotName } from "../../src/modules/contributions.js";
import { defineModule } from "../../src/modules/define.js";
import { MODULES } from "../../src/modules/index.js";
import type { CompositionUnit } from "../../src/modules/types.js";
import { PROJECT_MODULES } from "../../src/projects/index.js";
import { selectModules } from "../../src/modules/selection.js";
import { bulkActionsForResource } from "../../src/services/admin-bulk/registry.js";
import { defineNavGroup, defineNavItem } from "../../src/services/admin-nav/define.js";
import { kernelNavGroups } from "../../src/services/admin-nav/nav-items.js";
import { allNavGroups } from "../../src/services/admin-nav/registry.js";
import { defineAdminSearchProvider } from "../../src/services/admin-search/define.js";
import { allSearchProviders } from "../../src/services/admin-search/registry.js";
import { assistActions } from "../../src/services/assist/actions.js";
import { allAssistActions } from "../../src/services/assist/registry.js";
import { allWidgets } from "../../src/services/dashboard/widgets/registry.js";
import { allExporters } from "../../src/services/export/registry.js";
import { pricesImport } from "../../src/services/import/definitions/prices.import.js";
import { allImporters } from "../../src/services/import/registry.js";
import { allReports } from "../../src/services/reports/registry.js";
import { asAdmin, asDeveloper } from "../helpers/actors.js";
import { prisma, resetDatabase } from "../helpers/db.js";

/**
 * The back office's registries, opened (M72 T72.2): the sidebar, the search
 * providers, the bulk actions, the dashboard widgets, the reports, the
 * exporters and importers, and the assistant's actions. Each is contributed by
 * the unit owning its data, and an instance holds the ones its modules bring.
 */

type Keyed = { key?: string; resource?: string; action?: string };

/**
 * Each resource's bulk actions, in the order its list answers: composition
 * order, the kernel's then each module's (M76 D76.4). Before, the kernel's list
 * put commerce's `set_customer_group` third on users; it now follows the
 * kernel's own.
 */
const BULK_ACTIONS = [
  "entries:publish",
  "entries:unpublish",
  "entries:duplicate",
  "entries:pin",
  "entries:unpin",
  "entries:delete",
  "entries:apply_label",
  "entries:remove_label",
  "users:deactivate",
  "users:reactivate",
  "users:delete",
  "users:apply_label",
  "users:remove_label",
  "users:set_customer_group",
  "media:delete",
  "submissions:mark_read",
  "submissions:mark_unread",
  "submissions:set_status",
  "orders:advance",
  "orders:apply_label",
  "orders:remove_label",
  "coupons:delete",
  "cases:set_status",
  "cases:apply_label",
  "cases:remove_label",
  "case_documents:approve",
  "case_documents:reject",
  "ugc:approve",
  "ugc:reject",
  "ugc:spam",
];
const RESOURCES = [...new Set(BULK_ACTIONS.map((key) => key.split(":")[0]!))];

/**
 * The units of the core: every registered one but a project's (#1452). The
 * lists below are what the core contributes, and a fork's module is one more
 * entry in a slot it does not change; read with the project's units, every
 * slot it adds to is red in a fork for existing. In the core the two are the
 * same list.
 */
const CORE_UNITS: readonly CompositionUnit[] = MODULES.units.filter(
  (unit) => !(PROJECT_MODULES as readonly CompositionUnit[]).includes(unit),
);

const keyOf = (slot: SlotName, entry: unknown) =>
  slotSpecOf(firstPartyComposition(), slot)!.keyOf(entry);
const keysOf = (slot: SlotName, entries: readonly unknown[]) =>
  entries.map((entry) => keyOf(slot, entry));

/**
 * A slot's entries, every module enabled, in the order a response shows them.
 * A registry with no list of its own (M76 D76.4) answers in an order its
 * entries declare, and this pins it key by key.
 */
function inOrder(slot: SlotName, keys: readonly string[]): unknown[] {
  const entries = composeUnits(CORE_UNITS).slot(slot).entries;
  return keys.map((key) => entries.find((entry) => keyOf(slot, entry) === key));
}

/** Each slot: every entry the core has, and the registry's own list where it is read. */
const SLOTS: readonly {
  slot: SlotName;
  every: readonly unknown[];
  read: () => readonly unknown[];
}[] = [
  // The sidebar answers in each group's declared order, whatever the
  // composition. The kernel keeps no list of the groups (M76 T76.2).
  {
    slot: "navGroups",
    every: inOrder("navGroups", [
      "overview",
      "content",
      "commerce",
      "engagement",
      "people",
      "data",
      "system",
    ]),
    read: allNavGroups,
  },
  {
    slot: "adminSearch",
    // The order the groups answered in before D76.4, when the kernel listed them.
    // Since #375 the shop itself comes first: what somebody types "logo" for is a place.
    every: inOrder("adminSearch", [
      "settings",
      "site_fields",
      "entries",
      "users",
      "orders",
      "coupons",
      "terms",
      "submissions",
      "media",
      "spec_forms",
      "cases",
      // #182 C13: the opt-in helpdesk's conversations, after the core's own.
      "helpdesk_conversations",
      "ugc",
    ]),
    read: allSearchProviders,
  },
  // A resource's list is what answers, resource by resource.
  {
    slot: "bulkActions",
    every: inOrder("bulkActions", BULK_ACTIONS),
    read: () => RESOURCES.flatMap(bulkActionsForResource),
  },
  {
    slot: "dashboardWidgets",
    // By category, in `WIDGET_CATEGORIES`' order, then composition order
    // (D76.4). Before, the kernel's list had appended two later batches at its
    // end; `i18n.coverage` now stands with the content widgets and the three
    // `commerce.*` with sales.
    every: inOrder("dashboardWidgets", [
      "users.signups",
      "users.count",
      "users.totals",
      "users.recent_signups",
      "security.recent_logins",
      "security.my_account",
      "security.failed_logins",
      "security.lockouts",
      // The wallet's own since M80 T80.2, so it is composed with the wallet
      // module, before commerce. Its key is the one dashboards store.
      "commerce.wallet",
      "sales.revenue",
      "orders.by_status",
      "sales.timeseries",
      "orders.recent",
      "commerce.rules",
      "commerce.tax_summary",
      "leads.unread",
      "forms.submissions_timeseries",
      "leads.recent",
      "i18n.coverage",
      "content.by_status",
      "content.recent_published",
      "system.readiness",
      "system.notification_failures",
      "system.model_spend",
      // M81 T81.4: how many live connections the instance holds.
      "kernel.realtime",
      "activity.audit_feed",
      "cases.open",
      "cases.pending_docs",
      "cases.recent",
      "ugc.pending",
      "ugc.recent",
      "ugc.top_reported",
      // #182 C13: the opt-in helpdesk's own category, after the kernel's fifteen.
      "helpdesk.open",
      "helpdesk.unassigned",
      "helpdesk.mine",
    ]),
    read: allWidgets,
  },
  {
    slot: "reports",
    // By category, in `REPORT_CATEGORIES`' order, then composition order
    // (D76.4), where the kernel's list had kept the order reports were added.
    every: inOrder("reports", [
      "commerce.sales_by_period",
      "commerce.best_sellers",
      "commerce.revenue_over_time",
      "commerce.returns_by_reason",
      "commerce.returns_by_product",
      "commerce.margin",
      "catalog.block_usage",
      "catalog.unsold_stock",
      "catalog.unmet_demand",
      "catalog.price_history",
      "people.customer_value",
      "people.cohort_retention",
      "people.membership",
      "tax.vat_by_period",
      "notifications.provider_cost",
      "notifications.delivery_analytics",
      "content.reading_depth",
      "links.short_link_campaigns",
    ]),
    read: allReports,
  },
  // Composition order: the kernel's, then each module's (D76.4). The kernel's
  // list had kept the order they were added in.
  {
    slot: "exporters",
    every: inOrder("exporters", [
      "system.audit_logs",
      // The kernel's places, which an operator loads from a spreadsheet and takes out again.
      "geo.divisions",
      "people.of_organization",
      "content.entries",
      "seo.redirects",
      "catalog.prices",
      "people.customers",
      "commerce.orders",
      "commerce.order_lines",
      "inventory.stock_movements",
      "catalog.units",
      "engagement.form_submissions",
    ]),
    read: allExporters,
  },
  {
    slot: "importers",
    every: inOrder("importers", [
      // The kernel's: an operator's own places, from a spreadsheet.
      "geo.divisions",
      "content.entries",
      "seo.redirects",
      "catalog.prices",
      "people.customers",
      "inventory.stock_movements",
      "catalog.units",
    ]),
    read: allImporters,
  },
  { slot: "assistActions", every: assistActions, read: allAssistActions },
];

/** The registry's list, read as a request of an app with this composition reads it. */
const readIn = (composition: Composition, read: () => readonly unknown[]) =>
  withRequestContext({ installedComposition: composition }, read);

/** The keys the named modules contribute to a slot, from their manifests. */
function contributedBy(ids: readonly string[], slot: SlotName): string[] {
  return CORE_UNITS.filter((unit) => ids.includes(unit.id)).flatMap((unit) =>
    keysOf(slot, (unit.contributes[slot] ?? []) as readonly Keyed[]),
  );
}

describe("every module enabled (AC1)", () => {
  const all = composeUnits(CORE_UNITS);

  it.each(SLOTS.map((entry) => [entry.slot, entry] as const))(
    "%s: the manifests contribute exactly the entries the core has, each once",
    (slot, { every }) => {
      // By identity: a manifest lists the definitions themselves.
      const composed = all.slot(slot).entries;
      expect(new Set(composed)).toEqual(new Set(every));
      expect(composed).toHaveLength(every.length);
    },
  );

  it.each(SLOTS.map((entry) => [entry.slot, entry] as const))(
    "%s: the registry answers in the core's order, so no response changes",
    (slot, { every, read }) => {
      // Composed kernel-first, then content, commerce, engagement; answered in
      // the order the core lists them, which is the order before M72.
      expect(keysOf(slot, readIn(all, read))).toEqual(keysOf(slot, every));
    },
  );
});

describe("only content enabled (AC2)", () => {
  const content = composeUnits(selectModules(["content"]).units);

  it.each(SLOTS.map((entry) => [entry.slot, entry] as const))(
    "%s: holds the kernel's and content's entries, and none of commerce's or engagement's",
    (slot, { read }) => {
      const owners = new Set(content.slot(slot).owned.map(({ owner }) => owner));
      expect([...owners].every((owner) => owner === "kernel" || owner === "content")).toBe(true);

      const held = new Set(keysOf(slot, readIn(content, read)));
      const absent = contributedBy(["commerce", "engagement"], slot);
      expect(absent.filter((key) => held.has(key))).toEqual([]);
      // And what the kernel and content own is all there.
      expect(held.size).toBe(contributedBy(["kernel", "content"], slot).length);
    },
  );
});

describe("the composition refuses what a registry cannot hold", () => {
  it("an importer without its exporter, naming the unit and the exporter", () => {
    const halfPair = defineModule({
      id: "half_pair",
      label: "Half a pair",
      description: "Contributes an importer without its exporter.",
      contributes: { importers: [pricesImport] },
    });
    expect(() => composeUnits(selectModules(["content", halfPair]).units)).toThrow(
      /"half_pair" contributes "catalog\.prices" to importers, which its registry refuses: it pairs with the exporter "catalog\.prices", which no unit composed here contributes/,
    );
  });

  it("a nav item whose key another unit's group already uses, whichever the group", () => {
    const [people] = kernelNavGroups.filter((group) => group.key === "people");
    const intruder = defineModule({
      id: "intruder",
      label: "Intruder",
      description: "Reuses a kernel item key in a group of its own.",
      contributes: {
        navGroups: [{ ...people!, key: "intruder", items: [people!.items[0]!] }],
      },
    });
    expect(() => composeUnits(selectModules(["content", intruder]).units)).toThrow(
      'navGroups, as composed, is refused: Duplicate nav item key registered: "people.users"',
    );
  });
});

describe("navItems: an item placed in a section another unit owns (#1287)", () => {
  const itemsOf = (composition: Composition, group: string) =>
    runInComposition(composition, () =>
      (allNavGroups().find((candidate) => candidate.key === group)?.items ?? []).map(
        (item) => item.key,
      ),
    );
  const vendors = (group: string, fallback?: string) =>
    defineModule({
      id: "probe_market",
      label: "Probe market",
      description: "A screen that belongs in a section it does not own.",
      contributes: {
        navItems: [
          defineNavItem({
            group,
            ...(fallback === undefined ? {} : { fallback }),
            item: {
              key: "market.vendors",
              label: "Vendors",
              icon: "store",
              path: "/people/vendors",
              capability: "users:manage",
              order: 20,
            },
          }),
        ],
      },
    });
  const compose = (...modules: (string | ReturnType<typeof defineModule>)[]) =>
    composeUnits(selectModules(modules).units);

  it("the media library is the kernel's, found under Content where content runs", () => {
    // Where it has always been: after the spec forms, before the menus.
    expect(itemsOf(firstPartyComposition(), "content")).toEqual([
      "content.entries",
      "content.types",
      "content.taxonomy",
      "content.specs",
      "content.media",
      "content.menus",
      "content.collections",
      "content.layout_templates",
      "content.translation",
      "content.links",
    ]);
    expect(itemsOf(firstPartyComposition(), "system")).not.toContain("content.media");
  });

  it("and under System on an instance that runs without content", () => {
    // The kernel and one module from outside the core (T70.8 allows it): until
    // #1287 this instance had the library and no link to it.
    const lone = defineModule({
      id: "probe_lone",
      label: "Probe lone",
      description: "A module with a section of its own, and no content beside it.",
      contributes: {
        navGroups: [
          defineNavGroup({
            key: "probe_lone",
            label: "Lone",
            icon: "flask",
            order: 90,
            items: [
              {
                key: "probe_lone.home",
                label: "Home",
                icon: "flask",
                path: "/lone",
                capability: null,
              },
            ],
          }),
        ],
      },
    });
    const composition = compose(lone);
    expect(itemsOf(composition, "system")).toContain("content.media");
    expect(itemsOf(composition, "content")).toEqual([]);
  });

  it("a module's item sits in the kernel's section, in the order it declares", () => {
    const composition = compose("content", vendors("people"));
    expect(itemsOf(composition, "people")).toEqual([
      "people.users",
      "people.people",
      "people.roles",
      "market.vendors",
      "people.organizations",
      "people.profile_fields",
    ]);
  });

  it("an item whose section is not composed is placed in its fallback", () => {
    expect(itemsOf(compose("content", vendors("commerce", "people")), "people")).toContain(
      "market.vendors",
    );
    // With the section here, the fallback is not used.
    const both = compose("content", "commerce", vendors("commerce", "people"));
    expect(itemsOf(both, "commerce")).toContain("market.vendors");
    expect(itemsOf(both, "people")).not.toContain("market.vendors");
  });

  it("refuses the boot for an item with no section composed and no fallback that is", () => {
    expect(() => compose("content", vendors("commerce"))).toThrow(
      /Nav item "market\.vendors" is placed in "commerce", and no unit composed here contributes that section/,
    );
    expect(() => compose("content", vendors("commerce", "engagement"))).toThrow(
      /is placed in "commerce", or "engagement"/,
    );
  });

  it("refuses an item whose key the sidebar already has, in whichever section", () => {
    const [people] = kernelNavGroups.filter((group) => group.key === "people");
    const squatter = defineModule({
      id: "probe_squat",
      label: "Probe squat",
      description: "Places an item under a key the kernel's own item has.",
      contributes: {
        navItems: [defineNavItem({ group: "system", item: people!.items[0]! })],
      },
    });
    expect(() => compose("content", squatter)).toThrow(
      'navItems, as composed, is refused: Duplicate nav item key registered: "people.users"',
    );
  });

  it("refuses a placement with no section, a fallback that is its section, or a malformed item", () => {
    const item = {
      key: "market.vendors",
      label: "Vendors",
      icon: "store",
      path: "/people/vendors",
      capability: null,
    };
    expect(() => defineNavItem({ group: "People", item })).toThrow(/names no section/);
    expect(() => defineNavItem({ group: "people", fallback: "people", item })).toThrow(
      /falls back to the section it names/,
    );
    expect(() => defineNavItem({ group: "people", item: { ...item, key: "vendors" } })).toThrow(
      /dotted snake_case/,
    );
    expect(() => defineNavItem({ group: "people", item: { ...item, path: "vendors" } })).toThrow(
      /must start with/,
    );
  });
});

describe("an app answers from its own composition", () => {
  const PROBE_HIT = "probe-hit-72-2";
  const probe = defineModule({
    id: "search_probe",
    label: "Search probe",
    description: "A module outside the core, contributing one search provider.",
    contributes: {
      adminSearch: [
        defineAdminSearchProvider({
          key: "probe_things",
          label: "Probe things",
          type: "probe",
          order: 55,
          capability: "media:manage",
          run: async (query) =>
            query.includes(PROBE_HIT)
              ? [{ id: "p1", title: PROBE_HIT, type: "probe", adminPath: "/probe/p1" }]
              : [],
        }),
      ],
    },
  });

  let content: FastifyInstance;
  let every: FastifyInstance;

  beforeAll(async () => {
    content = await buildApp({ modules: ["content", probe] });
    every = await buildApp();
    await Promise.all([content.ready(), every.ready()]);
  });
  afterAll(async () => {
    await content?.close();
    await every?.close();
  });
  beforeEach(async () => {
    await resetDatabase();
  });

  const get = (app: FastifyInstance, url: string, cookie: string) =>
    app.inject({ method: "GET", url, headers: { cookie } });

  it("lists no commerce or engagement entry on the back office's own screens (AC2)", async () => {
    const dev = await asDeveloper(content);
    const nav = await get(content, "/admin/navigation", dev.cookie);
    const widgets = await get(content, "/admin/dashboard/widgets", dev.cookie);
    const reports = await get(content, "/admin/reports", dev.cookie);
    for (const res of [nav, widgets, reports]) expect(res.statusCode).toBe(200);

    const navKeys = (nav.json().groups as { key: string; items: { key: string }[] }[]).flatMap(
      (group) => [group.key, ...group.items.map((item) => item.key)],
    );
    for (const group of contributedBy(["commerce", "engagement"], "navGroups")) {
      expect(navKeys.filter((key) => key === group || key.startsWith(`${group}.`))).toEqual([]);
    }
    const widgetKeys = (widgets.json().widgets as { key: string }[]).map((w) => w.key);
    expect(widgetKeys.length).toBeGreaterThan(0);
    for (const key of contributedBy(["commerce", "engagement"], "dashboardWidgets")) {
      expect(widgetKeys).not.toContain(key);
    }
    const reportKeys = (reports.json().reports as { key: string }[]).map((r) => r.key);
    expect(reportKeys.length).toBeGreaterThan(0);
    for (const key of contributedBy(["commerce", "engagement"], "reports")) {
      expect(reportKeys).not.toContain(key);
    }
  });

  it("🔒 runs a contributed search provider through the capability filter the core's use (AC5)", async () => {
    const holder = await asDeveloper(content);
    const lacking = await asAdmin(content, ["content:manage"]);
    const search = async (cookie: string) => {
      const res = await get(content, `/admin/search?q=${PROBE_HIT}`, cookie);
      expect(res.statusCode).toBe(200);
      return (res.json().groups as { provider: string }[]).map((group) => group.provider);
    };
    expect(await search(holder.cookie)).toContain("probe_things");
    expect(await search(lacking.cookie)).not.toContain("probe_things");
    // And an app that does not run the module never runs its provider.
    const other = await asDeveloper(every);
    const res = await get(every, `/admin/search?q=${PROBE_HIT}`, other.cookie);
    expect((res.json().groups as { provider: string }[]).map((g) => g.provider)).not.toContain(
      "probe_things",
    );
  });

  it("reports a saved tile of a module it does not run, and leaves it saved (AC3)", async () => {
    const dev = await asDeveloper(content);
    await prisma.dashboardWidget.createMany({
      data: [
        { adminId: dev.id, widgetKey: "sales.revenue", sortOrder: 0, size: "M", title: "Money" },
        { adminId: dev.id, widgetKey: "content.by_status", sortOrder: 1, size: "M" },
      ],
    });

    const shown = await get(content, "/admin/dashboard", dev.cookie);
    expect(shown.statusCode).toBe(200);
    expect((shown.json().widgets as { key: string }[]).map((w) => w.key)).toEqual([
      "content.by_status",
    ]);
    expect(shown.json().unavailable).toEqual([{ key: "sales.revenue", title: "Money" }]);
    expect(await prisma.dashboardWidget.count({ where: { adminId: dev.id } })).toBe(2);

    // With commerce enabled again, the tile is where the operator put it.
    const back = await get(every, "/admin/dashboard", dev.cookie);
    expect(back.statusCode).toBe(200);
    expect((back.json().widgets as { key: string }[]).map((w) => w.key)).toEqual([
      "sales.revenue",
      "content.by_status",
    ]);
    expect(back.json().unavailable).toEqual([]);
  });
});
