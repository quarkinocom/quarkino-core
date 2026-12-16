import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

// The shared in-memory Redis. The page cache files each cached page under
// everything it depends on, so a double with only GET/SET/DEL makes every cache
// write throw and the page silently never caches — which looks exactly like a
// broken cache rather than a double that is behind (#668).
const fakeRedis = await vi.hoisted(async () =>
  (await import("../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T14.5 — single-request page composition + Redis cache + ETag + fan-out bust.

describe("content page composition (T14.5)", () => {
  let app: FastifyInstance;
  let cookie: string;
  let typeIds: { method: string; program: string; testimonial: string };

  const H = () => ({ cookie });
  const post = (url: string, payload: Record<string, unknown>) =>
    app.inject({ method: "POST", url, headers: H(), payload });
  const patch = (url: string, payload: Record<string, unknown>) =>
    app.inject({ method: "PATCH", url, headers: H(), payload });
  const field = (key: string, type: string, config?: Record<string, unknown>) =>
    post("/admin/content-fields", { key, label: key, type, ...(config ? { config } : {}) }).then(
      (r) => r.json().field,
    );
  const createEntry = (contentTypeId: string, slug: string, data: Record<string, unknown>) =>
    post("/admin/entries", { contentTypeId, title: slug, slug, data }).then((r) => r.json().entry);
  const publish = (id: string) => post(`/admin/entries/${id}/publish`, {});

  // Types/fields/config are built ONCE (they cost many admin requests, which the
  // rate limiter counts). Entries are recreated per test via a light reset below.
  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    await resetDatabase();
    const admin = await prisma.user.create({ data: { email: "admin@x.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;

    const mk = (payload: Record<string, unknown>) =>
      post("/admin/content-types", payload).then((r) => r.json().contentType);
    const method = await mk({ key: "method", name: "Method", kind: "COLLECTION" });
    const program = await mk({
      key: "program",
      name: "Program",
      kind: "COLLECTION",
      isRoutable: true,
    });
    const testimonial = await mk({ key: "testimonial", name: "T", kind: "COLLECTION" });

    const overview = await field("overview", "TEXT");
    const cost = await field("cost", "TEXT");
    const methodRef = await field("method", "REFERENCE", { refContentTypeKey: "method" });
    const quote = await field("quote", "TEXT");
    const programRef = await field("program", "REFERENCE", { refContentTypeKey: "program" });

    for (const f of [overview, cost]) {
      await post(`/admin/content-types/${method.id}/fields`, { fieldId: f.id });
      await post(`/admin/content-types/${program.id}/fields`, { fieldId: f.id });
    }
    await post(`/admin/content-types/${program.id}/fields`, { fieldId: methodRef.id });
    await post(`/admin/content-types/${testimonial.id}/fields`, { fieldId: quote.id });
    await post(`/admin/content-types/${testimonial.id}/fields`, { fieldId: programRef.id });
    await patch(`/admin/content-types/${program.id}`, {
      config: {
        inheritsFrom: { fieldKey: "method" },
        reverseRelations: [
          { key: "testimonials", fromTypeKey: "testimonial", fromFieldKey: "program" },
        ],
      },
    });
    typeIds = { method: method.id, program: program.id, testimonial: testimonial.id };
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    vi.clearAllMocks();
    fakeRedis.store.clear();
    // Light reset: clear entries (cascades edges/terms/blocks); keep the types.
    await prisma.entry.deleteMany({});
  });

  /** Seed the Method←Program + a testimonial referrer entries (fixed slugs). */
  async function seed() {
    const m = await createEntry(typeIds.method, "study", {
      overview: "Method overview",
      cost: "€1",
    });
    await publish(m.id);
    const p = await createEntry(typeIds.program, "study-italy", { method: m.id, cost: "€2" });
    await publish(p.id);
    const t = await createEntry(typeIds.testimonial, "t1", { program: p.id, quote: "Great!" });
    await publish(t.id);
    return { method: m, program: p, testimonial: typeIds.testimonial };
  }

  const getPage = (headers: Record<string, string> = {}) =>
    app.inject({ method: "GET", url: "/content/program/study-italy/page", headers });

  it("composes entry (inherited) + breadcrumbs + reverse in one request", async () => {
    await seed();
    const res = await getPage();
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.entry.fields).toMatchObject({ overview: "Method overview", cost: "€2" });
    expect(body.breadcrumbs.map((n: { slug: string }) => n.slug)).toEqual(["study", "study-italy"]);
    expect(body.reverse.testimonials.entries.map((e: { slug: string }) => e.slug)).toEqual(["t1"]);
    // The key gained an AUDIENCE segment in M48 T48.2c: `page:v1:<type>:<locale>:
    // <audience>:<slug>`. A guest is `public`, which is what an unauthenticated
    // read of this page is. Without the audience in the key, the first member to
    // load a page fills the cache with THEIR rendering and the next anonymous
    // visitor is handed it — a disclosure, not a performance question.
    expect(fakeRedis.store.has("page:v1:program:en:public:study-italy")).toBe(true);
  });

  it("serves the second read from cache and supports ETag / 304", async () => {
    await seed();
    const first = await getPage();
    const etag = first.headers.etag as string;
    expect(etag).toBeTruthy();
    expect((await getPage({ "if-none-match": etag })).statusCode).toBe(304);

    // mutate the entry directly (no admin bust) → still served stale from cache
    await prisma.entry.updateMany({ where: { slug: "study-italy" }, data: { title: "changed" } });
    expect((await getPage({ "if-none-match": etag })).statusCode).toBe(304);
  });

  it("busts the program page when its inherited Method parent is edited", async () => {
    const { method } = await seed();
    await getPage(); // populate
    expect(fakeRedis.store.has("page:v1:program:en:public:study-italy")).toBe(true);

    const upd = await patch(`/admin/entries/${method.id}`, {
      data: { overview: "New overview", cost: "€1" },
    });
    expect(upd.statusCode).toBe(200);
    expect(fakeRedis.store.has("page:v1:program:en:public:study-italy")).toBe(false); // fan-out busted

    expect((await getPage()).json().entry.fields.overview).toBe("New overview");
  });

  it("busts the program page when a new referrer (testimonial) is added", async () => {
    const { program, testimonial } = await seed();
    await getPage();
    expect(fakeRedis.store.has("page:v1:program:en:public:study-italy")).toBe(true);

    const t2 = await createEntry(testimonial, "t2", {
      program: program.id,
      quote: "Also great",
    });
    await publish(t2.id);
    expect(fakeRedis.store.has("page:v1:program:en:public:study-italy")).toBe(false); // busted on the referrer write

    const slugs = (await getPage())
      .json()
      .reverse.testimonials.entries.map((e: { slug: string }) => e.slug);
    expect(slugs.sort()).toEqual(["t1", "t2"]);
  });

  it("404s the page of a draft/unknown entry (never cached)", async () => {
    await seed();
    expect(
      (await app.inject({ method: "GET", url: "/content/program/ghost/page" })).statusCode,
    ).toBe(404);
    expect(fakeRedis.store.has("page:v1:program:ghost")).toBe(false);
  });
});
