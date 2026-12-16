import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);
// Resolve nav badges live (the shared test Redis would otherwise serve stale counts).
vi.mock("../../src/lib/cache/nav-badge-cache.js", () => ({
  getCachedNavBadge: async () => null,
  setCachedNavBadge: async () => {},
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T21.6 — the milestone anchor: one flow across navigation, nav prefs, global
// search, saved views, and bulk actions, for a SUPER_ADMIN then an EDITOR.

interface NavGroup {
  key: string;
  items: { key: string }[];
}

describe("M21 admin-panel e2e (T21.6)", () => {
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

  const cookieFor = (id: string) => `access_token=${app.jwt.sign({ userId: id })}`;
  const itemKeys = (groups: NavGroup[]) => groups.flatMap((g) => g.items.map((i) => i.key));

  async function seedContent(): Promise<string[]> {
    const type = await prisma.contentType.create({
      data: { key: "guide", name: "Guide", kind: "COLLECTION" },
    });
    const ids: string[] = [];
    for (const t of ["Rome relocation", "Milan relocation"]) {
      const e = await prisma.entry.create({
        data: {
          contentTypeId: type.id,
          title: t,
          slug: t.toLowerCase().replace(/\s+/g, "-"),
          status: "DRAFT",
          data: {},
        },
      });
      ids.push(e.id);
    }
    return ids;
  }

  it("SUPER_ADMIN drives navigation → prefs → search → saved views → bulk", async () => {
    const su = await prisma.user.create({
      data: { email: "super@x.com", role: "ADMIN" },
    });
    await giveSystemRole(su.id, "super_admin");
    const cookie = cookieFor(su.id);
    const entryIds = await seedContent();
    await prisma.user.create({ data: { email: "rome-customer@x.com", role: "CUSTOMER" } });
    // an unread submission → a leads badge
    const form = await prisma.form.create({ data: { slug: "contact", title: "Contact" } });
    await prisma.formSubmission.create({
      data: { formId: form.id, contactEmail: "x@x.com", valuesJson: [], isRead: false },
    });

    // 1. navigation: full tree + the leads badge
    const nav = await app.inject({ method: "GET", url: "/admin/navigation", headers: { cookie } });
    const navGroups = nav.json().groups as (NavGroup & {
      items: { key: string; badge?: number }[];
    })[];
    expect(navGroups.map((g) => g.key)).toContain("people");
    const leads = navGroups.flatMap((g) => g.items).find((i) => i.key === "engagement.leads");
    expect(leads?.badge).toBe(1);

    // 2. nav prefs: pin one, hide one → recomposed
    const prefs = await app.inject({
      method: "PUT",
      url: "/admin/navigation/preferences",
      headers: { cookie },
      payload: { pinned: ["content.entries"], hidden: ["engagement.newsletter"] },
    });
    expect(prefs.statusCode).toBe(200);
    expect((prefs.json().groups as NavGroup[])[0]!.key).toBe("pinned");
    expect(itemKeys(prefs.json().groups as NavGroup[])).not.toContain("engagement.newsletter");

    // 3. global search finds a DRAFT entry + a user
    const search = await app.inject({
      method: "GET",
      url: "/admin/search?q=rome",
      headers: { cookie },
    });
    const providers = (search.json().groups as { provider: string }[]).map((g) => g.provider);
    expect(providers).toEqual(expect.arrayContaining(["entries", "users"]));

    // 4. saved view: shared + team default
    const view = await app.inject({
      method: "POST",
      url: "/admin/saved-views",
      headers: { cookie },
      payload: {
        resource: "entries",
        name: "Team drafts",
        query: { status: "DRAFT" },
        scope: "ALL",
        isDefault: true,
      },
    });
    expect(view.statusCode).toBe(201);
    expect(view.json()).toMatchObject({ scope: "ALL", isDefault: true });

    // 5. bulk publish (one bad id → partial success)
    const bulk = await app.inject({
      method: "POST",
      url: "/admin/bulk/entries",
      headers: { cookie },
      payload: { action: "publish", ids: [...entryIds, "ghost"] },
    });
    expect(bulk.statusCode).toBe(200);
    expect(bulk.json()).toMatchObject({ processed: 3, succeeded: 2, failed: 1 });
    expect(await prisma.entry.count({ where: { status: "PUBLISHED" } })).toBe(2);
  });

  it("EDITOR is correctly narrowed across every surface (fail-closed)", async () => {
    const editor = await prisma.user.create({
      data: { email: "editor@x.com", role: "ADMIN" },
    });
    await giveSystemRole(editor.id, "editor");
    const cookie = cookieFor(editor.id);
    await seedContent();
    await prisma.user.create({ data: { email: "rome-buyer@x.com", role: "CUSTOMER" } });

    // Stale/hostile pref: pin a forbidden item — it must never surface.
    await prisma.adminNavPref.create({
      data: { adminId: editor.id, pinned: ["people.users"], hidden: [], order: {} },
    });

    // navigation: no people/system groups, and the pinned forbidden item is gone
    const nav = await app.inject({ method: "GET", url: "/admin/navigation", headers: { cookie } });
    const keys = itemKeys(nav.json().groups as NavGroup[]);
    expect(keys).toContain("content.entries");
    expect(keys).not.toContain("people.users");
    expect((nav.json().groups as NavGroup[]).some((g) => g.key === "pinned")).toBe(false);

    // search: users/orders providers don't run
    const search = await app.inject({
      method: "GET",
      url: "/admin/search?q=rome",
      headers: { cookie },
    });
    const providers = (search.json().groups as { provider: string }[]).map((g) => g.provider);
    expect(providers).toContain("entries");
    expect(providers).not.toContain("users");
    expect(providers).not.toContain("orders");

    // saved views + bulk on a forbidden resource → 403
    const view = await app.inject({
      method: "POST",
      url: "/admin/saved-views",
      headers: { cookie },
      payload: { resource: "users", name: "x", query: {} },
    });
    expect(view.statusCode).toBe(403);
    const bulk = await app.inject({
      method: "POST",
      url: "/admin/bulk/users",
      headers: { cookie },
      payload: { action: "deactivate", ids: ["x"] },
    });
    expect(bulk.statusCode).toBe(403);
  });
});
