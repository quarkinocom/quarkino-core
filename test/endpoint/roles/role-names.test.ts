import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

/** A system role by name in the reader's language; a name an operator wrote, as it is. */
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, giveSystemRole } = await import("../../helpers/actors.js");

let app: FastifyInstance;
let cookie: string;
let adminId: string;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  await resetDatabase();
  await app.close();
});
beforeEach(async () => {
  await resetDatabase();
  const admin = await asAdmin(app);
  ({ cookie, id: adminId } = admin);
  await giveSystemRole(adminId, "editor");
  await prisma.role.update({
    where: { key: "editor" },
    data: { name: "Editor", description: "Content, media, forms, menus, taxonomy and specs." },
  });
});

interface Role {
  id: string;
  key: string;
  name: string;
  label: string;
  labelKey: string | null;
  localizedDescription: string | null;
}
const get = async (url: string, locale: string) => {
  const res = await app.inject({
    method: "GET",
    url,
    headers: { cookie, "accept-language": locale },
  });
  expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
  return res.json();
};
const editorIn = async (locale: string) =>
  ((await get("/admin/roles?pageSize=100", locale)).roles as Role[]).find(
    (role) => role.key === "editor",
  )!;

describe("GET /admin/roles — a seeded role by name in the reader's language", () => {
  it("🔴 says it in each language, whichever one the row was seeded in", async () => {
    const fa = { label: "ویراستار", labelKey: "role.seed.editor.name" };
    expect(await editorIn("fa")).toMatchObject({
      ...fa,
      name: "Editor",
      localizedDescription: "محتوا، رسانه، فرم‌ها، منوها، طبقه‌بندی‌ها و مشخصات.",
    });
    expect(await editorIn("en")).toMatchObject({ label: "Editor", labelKey: fa.labelKey });

    // A shop installed in Persian holds the Persian word, and an English reader reads English.
    await prisma.role.update({ where: { key: "editor" }, data: { name: "ویراستار" } });
    expect(await editorIn("en")).toMatchObject({
      name: "ویراستار",
      label: "Editor",
      labelKey: fa.labelKey,
    });
  });

  it("keeps a name an operator wrote, and a role of their own, with a null key", async () => {
    await prisma.role.update({
      where: { key: "editor" },
      data: { name: "Newsroom", description: "Writes the news." },
    });
    expect(await editorIn("fa")).toMatchObject({
      label: "Newsroom",
      labelKey: null,
      localizedDescription: "Writes the news.",
    });
    const own = await prisma.role.create({ data: { key: "own-role", name: "Editor", level: 5 } });
    expect((await get(`/admin/roles/${own.id}`, "fa")).role).toMatchObject({
      label: "Editor",
      labelKey: null,
    });
  });
});

describe("GET /admin/users/{id}/roles and GET /admin/permissions/explain — the same name", () => {
  it("names the roles a person holds as the list does", async () => {
    const named = expect.objectContaining({
      key: "editor",
      name: "Editor",
      label: "ویراستار",
      labelKey: "role.seed.editor.name",
    });
    expect((await get(`/admin/users/${adminId}/roles`, "fa")).roles).toContainEqual(named);
    const explained = await get("/admin/permissions/explain?permission=orders.list", "fa");
    expect(explained.roles).toContainEqual(named);
  });
});
