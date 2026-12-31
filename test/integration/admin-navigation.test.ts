import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { InjectBody } from "../helpers/http.js";
import { asAdminWithCapability, asOperatorIn, giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

// Badge counts are cached org-wide for a short TTL; no-op the cache so every
// case resolves live (the shared test Redis would otherwise serve a stale count
// from an earlier case, exactly like the widget-cache in other suites).
vi.mock("../../src/lib/cache/nav-badge-cache.js", () => ({
  getCachedNavBadge: async () => null,
  setCachedNavBadge: async () => {},
}));

// Make ONE badge's count ("orders.pending") throw so we can prove the endpoint
// degrades soft — a failing badge omits its count, never 500s. The other counts
// stay real (so "leads.unread" can prove a badge is attached). The badge counts
// what its unit's aggregate answers (M76 T76.2), so the aggregate is what throws.
vi.mock(
  "../../src/repositories/dashboard/dashboard-commerce.repository.js",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../src/repositories/dashboard/dashboard-commerce.repository.js")
      >();
    return {
      ...actual,
      pendingFulfillmentOrders: async () => {
        throw new Error("boom");
      },
    };
  },
);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

interface NavItem {
  key: string;
  path: string;
  creatable: boolean;
  badge?: number;
}
interface NavGroup {
  key: string;
  items: NavItem[];
}

describe("GET /admin/navigation (M21 T21.1)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  async function admin(
    adminRole: "SUPER_ADMIN" | "EDITOR" | "FULFILLMENT" | null,
  ): Promise<string> {
    const u = await prisma.user.create({
      data: {
        email: `${adminRole ?? "super"}-${Math.random().toString(36).slice(2)}@x.com`,
        role: "ADMIN",
      },
    });
    await giveSystemRole(u.id, (adminRole ?? "SUPER_ADMIN").toLowerCase());
    return `access_token=${app.jwt.sign({ userId: u.id })}`;
  }

  const get = (cookie: string, url = "/admin/navigation", headers: Record<string, string> = {}) =>
    app.inject({ method: "GET", url, headers: { cookie, ...headers } });

  const itemKeys = (groups: NavGroup[]) => groups.flatMap((g) => g.items.map((i) => i.key));

  it("401 without a session", async () => {
    const res = await app.inject({ method: "GET", url: "/admin/navigation" });
    expect(res.statusCode).toBe(401);
  });

  it("SUPER_ADMIN sees every group and item, ordered", async () => {
    const res = await get(await admin(null));
    expect(res.statusCode).toBe(200);
    const groups = res.json().groups as NavGroup[];
    expect(groups.map((g) => g.key)).toEqual([
      "overview",
      "content",
      "commerce",
      "engagement",
      "people",
      "data",
      "system",
    ]);
    const keys = itemKeys(groups);
    expect(keys).toContain("people.users");
    expect(keys).toContain("system.settings");
    // The model vendors are the instance's: an operator who speaks for it alone is shown them.
    expect(groups.find((g) => g.key === "system")!.items).toContainEqual(
      expect.objectContaining({ key: "system.assistant", path: "/system/assistant" }),
    );
    // quickCreate lists only creatable items (users is creatable).
    const qc = res.json().quickCreate as { key: string }[];
    expect(qc.map((q) => q.key)).toContain("people.users");
    expect(qc.map((q) => q.key)).toContain("content.entries");
  });

  it("🔴 shows the AI providers to whoever acts for the instance, and to nobody in one organisation of it", async () => {
    const keysFor = async (headers: Record<string, string>) =>
      itemKeys(
        (await app.inject({ method: "GET", url: "/admin/navigation", headers })).json().groups,
      );
    const instance = await asAdminWithCapability(app, ["settings:manage"]);
    expect(await keysFor({ cookie: instance.cookie })).toContain("system.assistant");

    const organization = await prisma.organization.create({
      data: { key: "nav-tenant", name: "Tenant" },
    });
    const tenant = await asOperatorIn(app, organization, ["settings:manage"]);
    const seen = await keysFor(tenant.headers);
    expect(seen, "the settings are there, so the menu was read").toContain("system.settings");
    expect(seen).not.toContain("system.assistant");
  });

  it("🔴 whoever only signs counts off is shown the stocktakes, and no way to open one", async () => {
    const reviewer = await asAdminWithCapability(app, ["stocktake_review:manage"]);
    const seen = (await get(reviewer.cookie)).json();
    const items = (seen.groups as NavGroup[]).find((g) => g.key === "commerce")!.items;
    expect(items).toEqual([
      expect.objectContaining({
        key: "commerce.stocktakes",
        label: "Stocktakes",
        path: "/commerce/stocktakes",
        creatable: false,
        readOnly: false,
      }),
    ]);
    // The list the item opens on answers them.
    expect((await get(reviewer.cookie, "/admin/inventory/stocktakes")).statusCode).toBe(200);
  });

  it("whoever holds both rights has the stocktakes as an item of their own, right after the stock", async () => {
    const storekeeper = await asAdminWithCapability(app, ["stocktake:manage"]);
    const seen = (await get(storekeeper.cookie)).json();
    const items = (seen.groups as NavGroup[]).find((g) => g.key === "commerce")!.items;
    expect(items.map((item) => [item.key, item.creatable])).toEqual([
      ["commerce.inventory", false],
      ["commerce.stocktakes", true],
    ]);
  });

  it("FULFILLMENT sees overview, commerce and its data (empty groups dropped)", async () => {
    const res = await get(await admin("FULFILLMENT"));
    const groups = res.json().groups as NavGroup[];
    expect(groups.map((g) => g.key)).toEqual(["overview", "commerce", "data"]);
    const keys = itemKeys(groups);
    expect(keys).toContain("commerce.orders");
    expect(keys).not.toContain("people.users");
    expect(keys).not.toContain("content.entries");
    // A FULFILLMENT admin has no submissions:manage → no leads.unread badge item.
    const qc = res.json().quickCreate as { key: string }[];
    expect(qc.map((q) => q.key)).toContain("commerce.coupons");
    expect(qc.map((q) => q.key)).not.toContain("people.users");
  });

  it("answers the labels in the language that was asked for (#1465 A2)", async () => {
    const cookie = await admin(null);
    const labels = async (language: string) => {
      const res = await get(cookie, "/admin/navigation", { "accept-language": language });
      const groups = res.json().groups as { key: string; label: string; items: NavItem[] }[];
      const item = groups.flatMap((g) => g.items).find((i) => i.key === "commerce.orders")!;
      return [
        groups.find((g) => g.key === "commerce")!.label,
        (item as never as { label: string }).label,
      ];
    };
    expect(await labels("fa")).toEqual(["فروشگاه", "سفارش‌ها"]);
    expect(await labels("en")).toEqual(["Commerce", "Orders"]);
  });

  it("resolves a live badge (leads.unread) and attaches it to the item", async () => {
    const form = await prisma.form.create({ data: { slug: "contact", title: "Contact" } });
    await prisma.formSubmission.create({
      data: { formId: form.id, contactEmail: "a@x.com", valuesJson: [], isRead: false },
    });
    const res = await get(await admin(null));
    const leads = (res.json().groups as NavGroup[])
      .flatMap((g) => g.items)
      .find((i) => i.key === "engagement.leads")!;
    expect(leads.badge).toBe(1);
  });

  it("fail-soft: a throwing badge resolver omits its count, still 200", async () => {
    const res = await get(await admin(null));
    expect(res.statusCode).toBe(200);
    const orders = (res.json().groups as NavGroup[])
      .flatMap((g) => g.items)
      .find((i) => i.key === "commerce.orders")!;
    expect(orders).toBeDefined();
    expect(orders.badge).toBeUndefined();
  });

  it("?badges=false skips badge resolution entirely", async () => {
    const form = await prisma.form.create({ data: { slug: "contact", title: "Contact" } });
    await prisma.formSubmission.create({
      data: { formId: form.id, contactEmail: "a@x.com", valuesJson: [], isRead: false },
    });
    const res = await get(await admin(null), "/admin/navigation?badges=false");
    const leads = (res.json().groups as NavGroup[])
      .flatMap((g) => g.items)
      .find((i) => i.key === "engagement.leads")!;
    expect(leads.badge).toBeUndefined();
  });

  it("carries a private ETag and revalidates to 304", async () => {
    const cookie = await admin("EDITOR");
    const first = await get(cookie);
    expect(first.statusCode).toBe(200);
    expect(first.headers["cache-control"]).toContain("private");
    const etag = first.headers.etag as string;
    expect(etag).toBeTruthy();
    const second = await get(cookie, "/admin/navigation", { "if-none-match": etag });
    expect(second.statusCode).toBe(304);
  });

  describe("preferences (T21.2)", () => {
    const putPrefs = (cookie: string, body: InjectBody) =>
      app.inject({
        method: "PUT",
        url: "/admin/navigation/preferences",
        headers: { cookie },
        payload: body,
      });

    async function adminRow(adminRole: "EDITOR" | null) {
      const __u = await prisma.user.create({
        data: { email: `p-${Math.random().toString(36).slice(2)}@x.com`, role: "ADMIN" },
      });
      await giveSystemRole(__u.id, (adminRole ?? "SUPER_ADMIN").toLowerCase());
      return __u;
    }

    it("🔴 F-228: GET /admin/navigation and the save list what the admin hid, so a panel can offer it again", async () => {
      const u = await adminRow(null);
      const cookie = `access_token=${app.jwt.sign({ userId: u.id })}`;
      const saved = await putPrefs(cookie, { hidden: ["engagement.newsletter"] });
      expect(saved.statusCode).toBe(200);
      const expected = {
        key: "engagement.newsletter",
        label: expect.any(String),
        icon: expect.any(String),
        path: expect.any(String),
        group: expect.any(String),
      };
      expect(saved.json().hidden).toEqual([expect.objectContaining(expected)]);

      const read = await app.inject({
        method: "GET",
        url: "/admin/navigation/",
        headers: { cookie },
      });
      expect(read.json().hidden.map((item: { key: string }) => item.key)).toEqual([
        "engagement.newsletter",
      ]);
      // It is still absent from the groups: `hidden` is the way back, not a leak.
      expect(itemKeys(read.json().groups as NavGroup[])).not.toContain("engagement.newsletter");

      // Showing it again is a save without it.
      const shown = await putPrefs(cookie, { hidden: [] });
      expect(shown.json().hidden).toEqual([]);
      expect(itemKeys(shown.json().groups as NavGroup[])).toContain("engagement.newsletter");
    });

    it("🔒 F-228: an item the admin may not reach is never listed as hidden", async () => {
      const u = await adminRow("EDITOR");
      const cookie = `access_token=${app.jwt.sign({ userId: u.id })}`;
      // A stale preference naming an item the role no longer reaches (a later demotion).
      await prisma.adminNavPref.create({
        data: { adminId: u.id, pinned: [], hidden: ["commerce.orders"], order: {} },
      });
      const read = await app.inject({
        method: "GET",
        url: "/admin/navigation/",
        headers: { cookie },
      });
      expect(read.json().hidden).toEqual([]);
    });

    it("saves a pref and the recomposed tree reflects hide + pin", async () => {
      const u = await adminRow(null);
      const cookie = `access_token=${app.jwt.sign({ userId: u.id })}`;
      const res = await putPrefs(cookie, {
        pinned: ["content.entries"],
        hidden: ["engagement.newsletter"],
      });
      expect(res.statusCode).toBe(200);
      const groups = res.json().groups as NavGroup[];
      expect(groups[0]!.key).toBe("pinned");
      expect(groups[0]!.items.map((i) => i.key)).toEqual(["content.entries"]);
      expect(itemKeys(groups)).not.toContain("engagement.newsletter");

      // Persisted: a fresh GET shows the same personalization.
      const after = await get(cookie);
      expect((after.json().groups as NavGroup[])[0]!.key).toBe("pinned");
    });

    it("🔴 a save of the pins alone keeps the order and what is hidden, and the read says the order", async () => {
      const cookie = `access_token=${app.jwt.sign({ userId: (await adminRow(null)).id })}`;
      const people = (await get(cookie)).json().groups as NavGroup[];
      const group = people.find((g) => g.items.length > 2)!;
      const reversed = group.items.map((item) => item.key).reverse();
      const hidden = ["engagement.newsletter"];
      expect(
        (await putPrefs(cookie, { hidden, order: { [group.key]: reversed } })).json().order,
      ).toEqual({ [group.key]: reversed });

      const pinned = await putPrefs(cookie, { pinned: [reversed[0]!] });
      expect(pinned.statusCode).toBe(200);
      const read = (await get(cookie)).json() as {
        groups: NavGroup[];
        hidden: { key: string }[];
        order: Record<string, string[]>;
      };
      expect(read.order).toEqual({ [group.key]: reversed });
      expect(read.hidden.map((item) => item.key)).toEqual(hidden);
      expect(read.groups.find((g) => g.key === group.key)!.items.map((i) => i.key)).toEqual(
        reversed.slice(1),
      );
      // An empty one clears it, and nothing beside it.
      const cleared = (await putPrefs(cookie, { order: {} })).json();
      expect(cleared.order).toEqual({});
      expect((cleared.groups as NavGroup[])[0]!.key).toBe("pinned");
    });

    it("🔒 the order names nothing the admin no longer reaches", async () => {
      const editor = await adminRow("EDITOR");
      await prisma.adminNavPref.create({
        data: {
          adminId: editor.id,
          pinned: [],
          hidden: [],
          order: { people: ["people.users"], content: ["people.users", "content.entries"] },
        },
      });
      const res = await get(`access_token=${app.jwt.sign({ userId: editor.id })}`);
      expect(res.json().order).toEqual({ content: ["content.entries"] });
    });

    it("rejects an unknown or forbidden item key with 400", async () => {
      const cookie = `access_token=${app.jwt.sign({ userId: (await adminRow(null)).id })}`;
      expect((await putPrefs(cookie, { hidden: ["nope.item"] })).statusCode).toBe(400);
      // An EDITOR can't pin a users item they can't reach.
      const editor = `access_token=${app.jwt.sign({ userId: (await adminRow("EDITOR")).id })}`;
      expect((await putPrefs(editor, { pinned: ["people.users"] })).statusCode).toBe(400);
    });

    it("fail-closed: a stored pref referencing a forbidden item never reveals it", async () => {
      const editor = await adminRow("EDITOR");
      // Directly persist a stale/hostile pref (pin a forbidden item, hide an allowed one).
      await prisma.adminNavPref.create({
        data: {
          adminId: editor.id,
          pinned: ["people.users"],
          hidden: ["content.entries"],
          order: {},
        },
      });
      const res = await get(`access_token=${app.jwt.sign({ userId: editor.id })}`);
      const keys = itemKeys(res.json().groups as NavGroup[]);
      expect(keys).not.toContain("people.users"); // forbidden pin ignored
      expect(keys).not.toContain("content.entries"); // allowed hide honored
      expect((res.json().groups as NavGroup[]).some((g) => g.key === "pinned")).toBe(false);
    });

    it("prefs are per-admin (no cross-admin leakage) and cascade on delete", async () => {
      const a = await adminRow(null);
      const b = await adminRow(null);
      await putPrefs(`access_token=${app.jwt.sign({ userId: a.id })}`, {
        hidden: ["people.users"],
      });
      // b is unaffected.
      const bKeys = itemKeys(
        (await get(`access_token=${app.jwt.sign({ userId: b.id })}`)).json().groups as NavGroup[],
      );
      expect(bKeys).toContain("people.users");
      // deleting a cascades the pref away.
      await prisma.user.delete({ where: { id: a.id } });
      expect(await prisma.adminNavPref.count({ where: { adminId: a.id } })).toBe(0);
    });
  });
});
