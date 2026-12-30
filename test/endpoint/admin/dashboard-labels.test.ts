import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * The dashboard in the reader's language (#20 D14, D-012 G; backlog 1474).
 *
 * A widget names its title, description and fixed row labels as messages of
 * the unit that contributes it, and a picker heading names its label the same
 * way. The words are resolved after the widget cache, so the claim with teeth
 * is L1 of the dashboard: one cached answer, read in two languages, is in each reader's own.
 */

const { buildApp } = await import("../../../src/app.js");
const { prisma } = await import("../../../src/database/prisma.js");
const { resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
const { bustFeatureStatesCache } = await import("../../../src/lib/cache/feature-flags-cache.js");
const { addTestWidgets, removeTestWidgets } =
  await import("../../../src/services/dashboard/widgets/registry.js");

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  await resetDatabase();
  await bustFeatureStatesCache();
  await app.close();
});
beforeEach(async () => {
  await resetDatabase();
  await bustFeatureStatesCache();
});

const PERSIAN = /[\u0600-\u06FF]/;

const get = (url: string, cookie: string, locale: string) =>
  app.inject({ method: "GET", url, headers: { cookie, "accept-language": locale } });

const putLayout = (cookie: string, widgets: unknown[]) =>
  app.inject({
    method: "PUT",
    url: "/admin/dashboard/layout",
    headers: { cookie },
    payload: { widgets },
  });

interface Tile {
  key: string;
  title: string;
  titleKey: string | null;
  stale: boolean;
  data: { kind: string; items?: { label: string; labelKey?: string }[] } | null;
}

const tile = (body: { widgets: Tile[] }, key: string): Tile => {
  const found = body.widgets.find((each) => each.key === key);
  expect(found, `${key} is not on the dashboard`).toBeDefined();
  return found!;
};

describe("PUT /admin/dashboard/layout — a refused setting in the reader's language", () => {
  it("🔴 names the widget, the setting and the choices by their labels, with the keys in `details`", async () => {
    const admin = await asAdmin(app, ["users:manage"] as never);
    const res = await app.inject({
      method: "PUT",
      url: "/admin/dashboard/layout",
      headers: { cookie: admin.cookie, "accept-language": "en" },
      payload: { widgets: [{ widgetKey: "users.count", size: "S", config: { role: "ROOT" } }] },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatchObject({
      key: "dashboard.widget_config_invalid",
      message:
        'Widget "User count" config "Accounts" must be one of: Administrators, Customers, and Everyone.',
      details: { widget: "users.count", option: "role" },
    });
    expect(await prisma.dashboardWidget.count()).toBe(0);
  });
});

describe("GET /admin/dashboard/widgets — the picker in the reader's language", () => {
  it("🔴 L1 (catalogue) — titles, descriptions and the headings are Persian in fa, English in en, with their keys", async () => {
    const admin = await asAdmin(app, ["users:manage", "content:manage"] as never);

    const fa = await get("/admin/dashboard/widgets", admin.cookie, "fa");
    expect(fa.statusCode).toBe(200);
    const signups = fa.json().widgets.find((w: { key: string }) => w.key === "users.signups");
    expect(signups).toMatchObject({
      title: "ثبت‌نام‌های تازه",
      titleKey: "dashboard_widget.users_signups.title",
      descriptionKey: "dashboard_widget.users_signups.description",
    });
    expect(signups.description).toMatch(PERSIAN);

    const role = (body: { widgets: { key: string; configSchema?: unknown }[] }) =>
      body.widgets.find((w) => w.key === "users.count")!.configSchema as {
        properties: { role: { options: { value: string; label: string }[] } };
      };
    expect(role(fa.json()).properties.role).toMatchObject({
      enum: ["ADMIN", "CUSTOMER", "all"],
      default: "all",
      label: "حساب‌ها",
      labelKey: "dashboard_widget.users_count.option.role.label",
      description: "کدام حساب‌ها شمرده شوند.",
      options: [
        { value: "ADMIN", label: "مدیران" },
        { value: "CUSTOMER", label: "مشتریان" },
        { value: "all", label: "همه" },
      ],
    });

    const headings: { key: string; label: string; labelKey: string | null }[] =
      fa.json().categories;
    const offered = new Set(fa.json().widgets.map((w: { category: string }) => w.category));
    expect(
      new Set(headings.map((h) => h.key)),
      "a heading for every category the widgets stand under, and no other",
    ).toEqual(offered);
    expect(headings.find((h) => h.key === "users")).toEqual({
      key: "users",
      label: "کاربران",
      labelKey: "dashboard_widget.category.users",
    });
    for (const heading of headings) expect(heading.label, heading.key).toMatch(PERSIAN);

    const en = await get("/admin/dashboard/widgets", admin.cookie, "en");
    expect(en.json().widgets.find((w: { key: string }) => w.key === "users.signups").title).toBe(
      "New signups",
    );
    expect(en.json().categories.find((h: { key: string }) => h.key === "users").label).toBe(
      "Users",
    );
  });

  it("L2 (catalogue) — a widget that names no message answers its literal title, and says so with a null key", async () => {
    addTestWidgets([
      {
        key: "probe.literal",
        title: "Literal probe",
        description: "Shown as it is.",
        icon: "box",
        category: "users",
        capability: null,
        kind: "stat",
        sizes: ["S"],
        configurable: false,
        resolve: async () => ({ kind: "stat", value: 1 }),
      },
    ]);
    try {
      const admin = await asAdmin(app, ["users:manage"] as never);
      const fa = await get("/admin/dashboard/widgets", admin.cookie, "fa");
      expect(
        fa.json().widgets.find((w: { key: string }) => w.key === "probe.literal"),
      ).toMatchObject({
        title: "Literal probe",
        titleKey: null,
        description: "Shown as it is.",
        descriptionKey: null,
      });
    } finally {
      removeTestWidgets(["probe.literal"]);
    }
  });
});

describe("GET /admin/dashboard/ — the tiles in the reader's language", () => {
  it("🔴 L1 (dashboard) — one cached tile, read in fa and then en, is in each reader's language", async () => {
    const admin = await asAdmin(app, ["users:manage", "content:manage"] as never);
    expect(
      (
        await putLayout(admin.cookie, [
          { widgetKey: "users.totals", size: "S" },
          { widgetKey: "content.by_status", size: "S" },
        ])
      ).statusCode,
    ).toBe(200);

    // A hard read fills the cache in Persian's request; the soft reads after it are hits.
    const fresh = (await get("/admin/dashboard/?refresh=hard", admin.cookie, "fa")).json();
    expect(tile(fresh, "users.totals").stale).toBe(false);

    const en = (await get("/admin/dashboard/", admin.cookie, "en")).json();
    const enTotals = tile(en, "users.totals");
    expect(enTotals.stale, "the English read must be the cached answer").toBe(true);
    expect(enTotals.title).toBe("Users at a glance");
    expect(enTotals.data?.items?.map((item) => item.label)).toEqual(["Total", "Active", "Admins"]);
    expect(tile(en, "content.by_status").data?.items?.map((item) => item.label)).toEqual([
      "Draft",
      "Published",
      "Scheduled",
      "Archived",
    ]);

    const fa = (await get("/admin/dashboard/", admin.cookie, "fa")).json();
    const faTotals = tile(fa, "users.totals");
    expect(faTotals.stale).toBe(true);
    expect(faTotals).toMatchObject({
      title: "کاربران در یک نگاه",
      titleKey: "dashboard_widget.users_totals.title",
    });
    expect(faTotals.data?.items?.map((item) => item.label)).toEqual(["کل", "فعال", "مدیران"]);
    expect(faTotals.data?.items?.[0]?.labelKey).toBe("dashboard_widget.users_totals.item.total");
  });

  it("🔴 what a figure's change is measured against, and a check's name, are in each reader's language (#368)", async () => {
    const admin = await asAdmin(app, [
      "users:manage",
      "audit:read",
      "orders:manage",
      "submissions:manage",
      "settings:manage",
    ] as never);
    const against = [
      "users.signups",
      "security.failed_logins",
      "security.lockouts",
      "sales.revenue",
    ];
    const saved = await putLayout(admin.cookie, [
      ...against.map((widgetKey) => ({ widgetKey, size: "M" })),
      { widgetKey: "leads.unread", size: "S" },
      { widgetKey: "system.readiness", size: "S" },
    ]);
    expect(saved.statusCode, saved.body).toBe(200);
    interface Words {
      deltaLabel?: string;
      deltaLabelKey?: string;
      checks?: { name: string; label: string; labelKey: string | null }[];
    }
    const words = (body: { widgets: Tile[] }, key: string) => tile(body, key).data as Words;

    const fa = (await get("/admin/dashboard/?refresh=hard&range=7", admin.cookie, "fa")).json();
    const en = (await get("/admin/dashboard/?range=7", admin.cookie, "en")).json();
    for (const key of against) {
      expect(words(fa, key), key).toMatchObject({
        deltaLabel: "نسبت به 7 روز پیش از آن",
        deltaLabelKey: "dashboard_widget.delta.previous_period",
      });
      expect(tile(en, key).stale, "the English read must be the cached answer").toBe(true);
      expect(words(en, key).deltaLabel, key).toBe("vs previous 7d");
    }
    expect(words(fa, "leads.unread")).toMatchObject({
      deltaLabel: "تازه",
      deltaLabelKey: "engagement_widget.leads_unread.delta",
    });
    expect(words(en, "leads.unread").deltaLabel).toBe("new");
    const checks = words(fa, "system.readiness").checks!;
    expect(checks.map(({ name, label, labelKey }) => [name, label, labelKey])).toEqual([
      ["Database", "پایگاه داده", "dashboard_widget.system_readiness.check.database"],
      ["Redis", "Redis", null],
    ]);
  });

  it("🔴 the audit feed names each action in each reader's language, beside its code (#368)", async () => {
    const admin = await asAdmin(app, ["audit:read"] as never);
    for (const action of ["user.deactivate", "gone.action"]) {
      await prisma.auditLog.create({ data: { action, targetType: "user", actorId: admin.id } });
    }
    const saved = await putLayout(admin.cookie, [{ widgetKey: "activity.audit_feed", size: "M" }]);
    expect(saved.statusCode, saved.body).toBe(200);
    const log = async (locale: string) =>
      (await get("/admin/audit-logs/?action=user.deactivate", admin.cookie, locale)).json().logs[0];
    const events = (body: { widgets: Tile[] }) =>
      (
        tile(body, "activity.audit_feed").data as unknown as {
          events: { action: string; actionLabel: string; actionLabelKey: string | null }[];
        }
      ).events;

    const fa = (await get("/admin/dashboard/?refresh=hard", admin.cookie, "fa")).json();
    const en = (await get("/admin/dashboard/", admin.cookie, "en")).json();
    expect(tile(en, "activity.audit_feed").stale, "the English read is the cached one").toBe(true);
    for (const [body, locale] of [
      [fa, "fa"],
      [en, "en"],
    ] as const) {
      const said = events(body).find(({ action }) => action === "user.deactivate")!;
      const { actionLabel, actionLabelKey } = await log(locale);
      expect(said).toMatchObject({ actionLabel, actionLabelKey });
      expect(said.actionLabelKey).toBe("kernel_audit.user.deactivate");
      expect(PERSIAN.test(said.actionLabel)).toBe(locale === "fa");
      expect(events(body).find(({ action }) => action === "gone.action")).toMatchObject({
        actionLabel: "gone.action",
        actionLabelKey: null,
      });
    }
  });

  it("L2 (dashboard) — a tile's own title is the admin's words in every language, and has no key", async () => {
    const admin = await asAdmin(app, ["users:manage"] as never);
    await putLayout(admin.cookie, [{ widgetKey: "users.totals", size: "S", title: "Our people" }]);
    const fa = (await get("/admin/dashboard/", admin.cookie, "fa")).json();
    expect(tile(fa, "users.totals")).toMatchObject({ title: "Our people", titleKey: null });
  });

  it("L1 (one widget) — the card refresh answers in the reader's language", async () => {
    const admin = await asAdmin(app, ["users:manage"] as never);
    const res = await get("/admin/dashboard/widgets/users.totals", admin.cookie, "fa");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      title: "کاربران در یک نگاه",
      titleKey: "dashboard_widget.users_totals.title",
    });
  });
});
