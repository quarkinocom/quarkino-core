import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/** Round 2 of #13, layout templates. */
vi.mock("../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../helpers/queue-mocks.js");
  return makeQueueMocks();
});
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

/** Holds each caller of the key check until both have asked: the exact moment of the race. */
const rendezvous = vi.hoisted(() => ({
  armed: false,
  arrived: 0,
  release: null as null | (() => void),
  gate: null as null | Promise<void>,
}));
vi.mock("../../src/repositories/content/layout-template.repository.js", async (importOriginal) => {
  const real =
    await importOriginal<
      typeof import("../../src/repositories/content/layout-template.repository.js")
    >();
  return {
    ...real,
    templateKeyTaken: async (key: string) => {
      const taken = await real.templateKeyTaken(key);
      if (rendezvous.armed) {
        rendezvous.arrived += 1;
        if (rendezvous.arrived === 2) rendezvous.release?.();
        await rendezvous.gate;
      }
      return taken;
    },
  };
});

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asAdmin } = await import("../helpers/actors.js");
const { removeContentType } =
  await import("../../src/services/content/content-type-admin.service.js");

let app: FastifyInstance;
let cookie: string;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  rendezvous.armed = false;
  rendezvous.arrived = 0;
  cookie = (await asAdmin(app)).cookie;
});

const unique = () => Math.random().toString(36).slice(2, 10);
const call = (method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, payload?: object) =>
  app.inject({ method, url, headers: { cookie }, payload });

const laidOutType = (layout = true) =>
  prisma.contentType.create({
    data: {
      key: `landing_${unique()}`,
      name: "Landing",
      kind: "COLLECTION",
      isRoutable: true,
      config: layout ? { layout: { enabled: true } } : {},
    },
  });
const blockType = (extra: Record<string, unknown> = {}) =>
  prisma.contentType.create({
    data: { key: `hero_${unique()}`, name: "Hero", kind: "BLOCK", ...extra },
  });
const template = (body: Record<string, unknown>) =>
  call("POST", "/admin/layout-templates", { key: `t_${unique()}`, name: "T", ...body });

describe("POST /admin/layout-templates — F-352: every block is checked", () => {
  it("🔴 F-352: a block without default data still has to be an active BLOCK type, at save and at apply", async () => {
    const type = await laidOutType();
    const page = await prisma.contentType.create({
      data: { key: `page_${unique()}`, name: "Page", kind: "COLLECTION" },
    });
    for (const badId of [type.id, "no-such-type"]) {
      const res = await template({
        rows: [{ shape: "12", columns: [{ blocks: [{ blockTypeId: badId }] }] }],
      });
      expect(res.statusCode, `${badId}: ${res.body}`).toBe(400);
      expect(res.json().error.key).toBe("block.type_invalid");
    }
    const inactive = await blockType({ isActive: false });
    const refused = await template({
      rows: [{ shape: "12", columns: [{ blocks: [{ blockTypeId: inactive.id }] }] }],
    });
    expect(refused.statusCode, refused.body).toBe(400);
    expect(await prisma.layoutTemplate.count()).toBe(0);
    void page;

    // At apply: a type that was a block when the template was saved and is not now.
    const block = await blockType();
    const saved = await template({
      rows: [{ shape: "12", columns: [{ blocks: [{ blockTypeId: block.id }] }] }],
    });
    expect(saved.statusCode, saved.body).toBe(201);
    await prisma.contentType.update({ where: { id: block.id }, data: { isActive: false } });
    const entry = await prisma.entry.create({
      data: { contentTypeId: type.id, slug: "home", title: "Home", data: {} },
    });
    const applied = await call("POST", `/admin/entries/${entry.id}/layout/apply`, {
      templateId: saved.json().template.id,
    });
    expect(applied.statusCode, applied.body).toBe(400);
    expect(await prisma.entryBlock.count({ where: { parentEntryId: entry.id } })).toBe(0);
  });
});

describe("removeContentType — F-353: a pinned template is a dependant", () => {
  it("🔴 F-353: removing a type a template is pinned to is refused with the count", async () => {
    const type = await laidOutType();
    const made = await template({ contentTypeId: type.id, rows: [{ shape: "12" }] });
    expect(made.statusCode, made.body).toBe(201);
    const refusal = await removeContentType(type.id).catch((error: unknown) => error);
    expect(refusal).toMatchObject({
      code: "CONFLICT",
      messageKey: "content.type_in_use",
      messageParams: { templates: 1 },
    });
    expect(await prisma.layoutTemplate.count()).toBe(1);
    await prisma.layoutTemplate.deleteMany();
    await removeContentType(type.id);
    expect(await prisma.contentType.count({ where: { id: type.id } })).toBe(0);
  });
});

describe("GET /admin/layout-templates — F-354: which may I use here", () => {
  it("🔴 F-354: the list for a type includes the templates made for any type", async () => {
    const mine = await laidOutType();
    const other = await laidOutType();
    await template({ name: "Mine", contentTypeId: mine.id, rows: [{ shape: "12" }] });
    await template({ name: "Theirs", contentTypeId: other.id, rows: [{ shape: "12" }] });
    await template({ name: "Anywhere", rows: [{ shape: "12" }] });
    const res = await call("GET", `/admin/layout-templates?contentTypeId=${mine.id}`);
    const names = (res.json().templates as { name: string }[]).map((t) => t.name).sort();
    expect(names).toEqual(["Anywhere", "Mine"]);
  });
});

describe("POST /admin/layout-templates — F-355: the key", () => {
  it("🔴 F-355: a key outside the pattern is refused", async () => {
    for (const key of ["Has Space", "UPPER", "9lives", "a/b"]) {
      const res = await template({ key });
      expect(res.statusCode, `${key}: ${res.body}`).toBe(400);
    }
    expect((await template({ key: "hero-and-sidebar" })).statusCode).toBe(201);
  });

  it("🔴 F-355: two creates of one key that both passed the check answer 201 and 409, never 500", async () => {
    rendezvous.armed = true;
    rendezvous.gate = new Promise<void>((resolve) => (rendezvous.release = resolve));
    const key = `race_${unique()}`;
    const [a, b] = await Promise.all([template({ key }), template({ key })]);
    expect(rendezvous.arrived, "both must have passed the key check").toBe(2);
    expect([a.statusCode, b.statusCode].sort()).toEqual([201, 409]);
    const loser = a.statusCode === 409 ? a : b;
    expect(loser.json().error.key).toBe("layout.template_key_taken");
  });
});

describe("POST /admin/layout-templates — F-602: the type must have layout on", () => {
  it("🔴 F-602: pinning a template to a type without layout is refused, on create and update", async () => {
    const flat = await laidOutType(false);
    const res = await template({ contentTypeId: flat.id });
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().error.key).toBe("layout.not_enabled");

    const free = await template({ rows: [{ shape: "12" }] });
    const upd = await call("PATCH", `/admin/layout-templates/${free.json().template.id}`, {
      contentTypeId: flat.id,
    });
    expect(upd.statusCode, upd.body).toBe(422);
    const ok = await laidOutType();
    expect((await template({ contentTypeId: ok.id })).statusCode).toBe(201);
  });
});
