import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

// Make the spec-forms provider throw so we can prove the endpoint degrades soft:
// one failing provider drops its group but never fails the whole search.
vi.mock("../../src/services/admin-search/spec-forms.search.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/services/admin-search/spec-forms.search.js")>();
  return {
    ...actual,
    specFormsSearchProvider: {
      ...actual.specFormsSearchProvider,
      run: async () => {
        throw new Error("boom");
      },
    },
  };
});

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

interface Group {
  provider: string;
  hits: { id: string; title: string; type: string; adminPath: string }[];
}

describe("GET /admin/search (M21 T21.3)", () => {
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

  async function adminCookie(adminRole: "EDITOR" | null): Promise<string> {
    const u = await prisma.user.create({
      data: { email: `a-${Math.random().toString(36).slice(2)}@x.com`, role: "ADMIN" },
    });
    await giveSystemRole(u.id, (adminRole ?? "SUPER_ADMIN").toLowerCase());
    return `access_token=${app.jwt.sign({ userId: u.id })}`;
  }

  const search = (cookie: string, qs: string) =>
    app.inject({ method: "GET", url: `/admin/search?${qs}`, headers: { cookie } });

  async function seed() {
    const type = await prisma.contentType.create({
      data: { key: "article", name: "Article", kind: "COLLECTION" },
    });
    // A DRAFT entry — must be found (admin search covers drafts; public /search doesn't).
    await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Zircon draft",
        slug: "zircon-draft",
        status: "DRAFT",
        data: {},
      },
    });
    await prisma.user.create({ data: { email: "zircon-buyer@x.com", role: "CUSTOMER" } });
    await prisma.order.create({
      data: {
        orderNumber: "DEMO-2026-ZIRCON",
        email: "someone@x.com",
        subtotalCents: 1000,
        totalCents: 1000,
        netCents: 820,
        vatCents: 180,
      },
    });
  }

  const groups = (res: Awaited<ReturnType<typeof app.inject>>) => res.json().groups as Group[];
  const providerNames = (res: Awaited<ReturnType<typeof app.inject>>) =>
    groups(res).map((g) => g.provider);

  it("empty q → 400", async () => {
    expect((await search(await adminCookie(null), "q=")).statusCode).toBe(400);
    expect((await search(await adminCookie(null), "q=%20%20")).statusCode).toBe(400);
  });

  it("SUPER_ADMIN finds a draft entry, a user, and an order — all with deep-links", async () => {
    await seed();
    const res = await search(await adminCookie(null), "q=zircon");
    expect(res.statusCode).toBe(200);
    expect(providerNames(res)).toEqual(expect.arrayContaining(["entries", "users", "orders"]));
    const entry = groups(res).find((g) => g.provider === "entries")!;
    expect(entry.hits[0]!.title).toBe("Zircon draft"); // draft is included
    // every hit is an /admin-panel deep-link, never a public URL
    for (const g of groups(res))
      for (const h of g.hits) expect(h.adminPath.startsWith("/")).toBe(true);
  });

  it("EDITOR: the users & orders providers never run (no leak)", async () => {
    await seed();
    const res = await search(await adminCookie("EDITOR"), "q=zircon");
    expect(res.statusCode).toBe(200);
    const names = providerNames(res);
    expect(names).toContain("entries");
    expect(names).not.toContain("users");
    expect(names).not.toContain("orders");
  });

  it("?types=users restricts to a single provider (still capability-checked)", async () => {
    await seed();
    const res = await search(await adminCookie(null), "q=zircon&types=users");
    expect(providerNames(res)).toEqual(["users"]);
  });

  it("fail-soft: a throwing provider drops its group, response still 200", async () => {
    await prisma.specForm.create({ data: { key: "zircon-specs", name: "Zircon specs" } });
    const res = await search(await adminCookie(null), "q=zircon");
    expect(res.statusCode).toBe(200);
    expect(providerNames(res)).not.toContain("spec_forms");
  });

  it("excludes soft-deleted users", async () => {
    await prisma.user.create({
      data: { email: "zircon-gone@x.com", role: "CUSTOMER", deletedAt: new Date() },
    });
    const res = await search(await adminCookie(null), "q=zircon-gone");
    expect(groups(res).find((g) => g.provider === "users")).toBeUndefined();
  });

  it("caps hits per provider by ?limit", async () => {
    for (let i = 0; i < 4; i += 1) {
      await prisma.user.create({ data: { email: `capuser${i}@x.com`, role: "CUSTOMER" } });
    }
    const res = await search(await adminCookie(null), "q=capuser&limit=2&types=users");
    expect(groups(res)[0]!.hits.length).toBe(2);
  });
});
