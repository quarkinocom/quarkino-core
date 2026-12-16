import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { hashOpaqueToken } = await import("../../src/utils/crypto.js");

// T7.5 — admin newsletter: subscriber list (filter by source/status) + CSV export.

describe("admin newsletter API (T7.5)", () => {
  let app: FastifyInstance;
  let adminCookie: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    const admin = await prisma.user.create({ data: { email: "admin@x.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  });

  const H = () => ({ cookie: adminCookie });

  async function seedSubscribers() {
    await prisma.newsletterSubscriber.createMany({
      data: [
        {
          email: "a@x.com",
          source: "FOOTER",
          consentStatus: "SUBSCRIBED",
          confirmationToken: hashOpaqueToken("secret-a"),
          unsubscribeToken: hashOpaqueToken("unsub-a"),
        },
        { email: "b@x.com", source: "JOURNAL", consentStatus: "SUBSCRIBED" },
        { email: "c@x.com", source: "JOURNAL", consentStatus: "PENDING" },
        { email: "d@x.com", source: "CHECKOUT", consentStatus: "UNSUBSCRIBED" },
      ],
    });
  }

  it("guards the surface (401 no token, 403 customer)", async () => {
    const c = await prisma.user.create({ data: { email: "c@x.com" } });
    expect(
      (await app.inject({ method: "GET", url: "/admin/newsletter/subscribers" })).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/admin/newsletter/subscribers",
          headers: { cookie: `access_token=${app.jwt.sign({ userId: c.id })}` },
        })
      ).statusCode,
    ).toBe(403);
  });

  it("lists subscribers and filters by source + consent status", async () => {
    await seedSubscribers();

    const all = await app.inject({
      method: "GET",
      url: "/admin/newsletter/subscribers",
      headers: H(),
    });
    expect(all.json().total).toBe(4);

    const journal = await app.inject({
      method: "GET",
      url: "/admin/newsletter/subscribers?source=JOURNAL",
      headers: H(),
    });
    expect(journal.json().total).toBe(2);

    const journalSubscribed = await app.inject({
      method: "GET",
      url: "/admin/newsletter/subscribers?source=JOURNAL&consentStatus=SUBSCRIBED",
      headers: H(),
    });
    expect(journalSubscribed.json().total).toBe(1);
    expect(journalSubscribed.json().subscribers[0].email).toBe("b@x.com");
  });

  it("paginates and never leaks token hashes", async () => {
    await seedSubscribers();
    const page = await app.inject({
      method: "GET",
      url: "/admin/newsletter/subscribers?page=1&pageSize=2",
      headers: H(),
    });
    expect(page.json().subscribers).toHaveLength(2);
    expect(page.json().total).toBe(4);
    // No confirmation/unsubscribe token in the payload.
    expect(page.body).not.toContain(hashOpaqueToken("secret-a"));
    expect(page.body).not.toContain(hashOpaqueToken("unsub-a"));
    expect(page.body).not.toMatch(/token/i);
  });

  it("exports a CSV of the filtered set with safe columns only", async () => {
    await seedSubscribers();
    const res = await app.inject({
      method: "GET",
      url: "/admin/newsletter/subscribers/export?source=JOURNAL",
      headers: H(),
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/csv");
    const csv = res.body;
    expect(csv).toContain("email,source,consentStatus,confirmedAt,unsubscribedAt,createdAt");
    expect(csv).toContain("b@x.com");
    expect(csv).toContain("c@x.com");
    expect(csv).not.toContain("a@x.com"); // filtered out (FOOTER)
    expect(csv).not.toMatch(/token/i);
  });

  it("returns an empty page for a filter that matches nothing", async () => {
    await seedSubscribers();
    const res = await app.inject({
      method: "GET",
      url: "/admin/newsletter/subscribers?source=REGISTRATION",
      headers: H(),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().total).toBe(0);
    expect(res.json().subscribers).toHaveLength(0);
  });
});
