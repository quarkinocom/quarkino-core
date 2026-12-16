import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/lib/queue/connection.js", () => ({ createRedisConnection: () => null }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T14.3 — inheritance/override (Program inherits Method), through HTTP.

describe("content inheritance (T14.3)", () => {
  let app: FastifyInstance;
  let cookie: string;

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
    cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  });

  const H = () => ({ cookie });
  const post = (url: string, payload: Record<string, unknown>) =>
    app.inject({ method: "POST", url, headers: H(), payload });
  const patch = (url: string, payload: Record<string, unknown>) =>
    app.inject({ method: "PATCH", url, headers: H(), payload });
  const field = (key: string, type: string, config?: Record<string, unknown>) =>
    post("/admin/content-fields", { key, label: key, type, ...(config ? { config } : {}) }).then(
      (r) => r.json().field,
    );

  /** method (base) + program (inherits method) types with shared content fields. */
  async function scaffold() {
    const method = (
      await post("/admin/content-types", { key: "method", name: "Method", kind: "COLLECTION" })
    ).json().contentType;
    const program = (
      await post("/admin/content-types", {
        key: "program",
        name: "Program",
        kind: "COLLECTION",
        isRoutable: true,
      })
    ).json().contentType;

    const overview = await field("overview", "TEXT");
    const steps = await field("steps", "TEXT");
    const cost = await field("cost", "TEXT");
    const methodRef = await field("method", "REFERENCE", { refContentTypeKey: "method" });

    for (const f of [overview, steps, cost]) {
      await post(`/admin/content-types/${method.id}/fields`, { fieldId: f.id });
      await post(`/admin/content-types/${program.id}/fields`, { fieldId: f.id });
    }
    await post(`/admin/content-types/${program.id}/fields`, { fieldId: methodRef.id });
    await patch(`/admin/content-types/${program.id}`, {
      config: { inheritsFrom: { fieldKey: "method" } },
    });
    return { method, program };
  }

  const createEntry = (contentTypeId: string, slug: string, data: Record<string, unknown>) =>
    post("/admin/entries", { contentTypeId, title: slug, slug, data }).then((r) => r.json().entry);
  const publish = (id: string) => post(`/admin/entries/${id}/publish`, {});

  it("a Program inherits its Method's fields and overrides only its own", async () => {
    const { method, program } = await scaffold();
    const m = await createEntry(method.id, "study", {
      overview: "Study overview",
      steps: "Study steps",
      cost: "€1000",
    });
    await publish(m.id);
    const p = await createEntry(program.id, "study-italy", { method: m.id, cost: "€1200" });
    await publish(p.id);

    const res = await app.inject({ method: "GET", url: "/content/program/study-italy" });
    expect(res.statusCode).toBe(200);
    expect(res.json().fields).toMatchObject({
      overview: "Study overview", // inherited
      steps: "Study steps", // inherited
      cost: "€1200", // overridden
    });
  });

  it("can't publish a Program whose Method parent is still a draft", async () => {
    const { method, program } = await scaffold();
    const m = await createEntry(method.id, "draft-method", { overview: "x" }); // left DRAFT
    const p = await createEntry(program.id, "p", { method: m.id });
    const res = await publish(p.id);
    expect(res.statusCode).toBe(422);
  });

  it("rejects an edit that would form an inheritance cycle", async () => {
    // A self-referential type (a page inherits another page) is where cycles arise.
    const page = (
      await post("/admin/content-types", { key: "page", name: "Page", kind: "COLLECTION" })
    ).json().contentType;
    const parentRef = await field("parent", "REFERENCE", { refContentTypeKey: "page" });
    await post(`/admin/content-types/${page.id}/fields`, { fieldId: parentRef.id });
    await patch(`/admin/content-types/${page.id}`, {
      config: { inheritsFrom: { fieldKey: "parent" } },
    });

    const a = await createEntry(page.id, "a", {});
    const b = await createEntry(page.id, "b", { parent: a.id });
    // point a at b → a → b → a is a cycle
    const res = await patch(`/admin/entries/${a.id}`, { data: { parent: b.id } });
    expect(res.statusCode).toBe(400);
  });

  it("exposes own vs inherited vs effective to the editor", async () => {
    const { method, program } = await scaffold();
    const m = await createEntry(method.id, "m", { overview: "O", steps: "S", cost: "€1" });
    const p = await createEntry(program.id, "p", { method: m.id, cost: "€2" });

    const res = await app.inject({
      method: "GET",
      url: `/admin/entries/${p.id}/effective`,
      headers: H(),
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.own).toMatchObject({ cost: "€2" });
    expect(body.inherited).toMatchObject({ overview: "O", steps: "S", cost: "€1" });
    expect(body.effective).toMatchObject({ overview: "O", steps: "S", cost: "€2" });
  });

  it("a type without inheritsFrom reads back its own data unchanged", async () => {
    const { method } = await scaffold();
    const m = await createEntry(method.id, "solo", { overview: "just mine" });
    await publish(m.id);
    const res = await app.inject({ method: "GET", url: "/content/method/solo" });
    expect(res.json().fields).toMatchObject({ overview: "just mine" });
  });
});
