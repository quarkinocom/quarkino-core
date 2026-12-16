import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../src/app.js";
import { giveSystemRole } from "../helpers/actors.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import { notesModule } from "../fixtures/modules/notes/module.js";

/**
 * `docs/modules.md`, followed once (M70 T70.9 AC1).
 *
 * `test/fixtures/modules/notes/module.ts` was written from that page alone,
 * with the sample fixture as the template. Step 6 of the page is this file:
 * compose the module, then ask it. If the page stops being enough, this is
 * where a module written from it stops booting.
 */

let app: FastifyInstance;

async function superAdmin(): Promise<string> {
  const user = await prisma.user.create({
    data: { email: `notes-${Math.random().toString(36).slice(2)}@x.com`, role: "ADMIN" },
  });
  await giveSystemRole(user.id, "super_admin");
  return `access_token=${app.jwt.sign({ userId: user.id })}`;
}

beforeAll(async () => {
  // Step 6, as the page writes it: the module it depends on by id, itself by definition.
  app = await buildApp({ modules: ["content", notesModule] });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
});

beforeEach(async () => {
  await resetDatabase();
});

describe("a module written from docs/modules.md (M70 T70.9 AC1)", () => {
  it("boots, publishes its three routes, and serves the public one", async () => {
    const paths = Object.keys((app.swagger() as { paths: object }).paths);
    expect(paths.filter((path) => path.includes("notes")).sort()).toEqual([
      "/admin/notes/",
      "/me/notes/",
      "/notes/",
    ]);
    const response = await app.inject({ method: "GET", url: "/notes" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      data: [{ id: "welcome", text: "Composed from the page." }],
    });
  });

  it("guards the account and admin routes the way the page says", async () => {
    expect((await app.inject({ method: "GET", url: "/me/notes" })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/admin/notes" })).statusCode).toBe(401);
    const cookie = await superAdmin();
    const operator = await app.inject({ method: "GET", url: "/admin/notes", headers: { cookie } });
    expect(operator.statusCode).toBe(200);
  });

  it("answers 404 on the public route while its feature is off", async () => {
    const cookie = await superAdmin();
    const off = await app.inject({
      method: "PATCH",
      url: "/admin/features/notes",
      headers: { cookie },
      payload: { enabled: false },
    });
    expect(off.statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/notes" })).statusCode).toBe(404);
  });

  it("is refused without the module it depends on, with the fix in the message", async () => {
    await expect(buildApp({ modules: [notesModule] })).rejects.toThrow(
      'notes requires content — pass modules: ["content", "notes"]',
    );
  });

  it("leaves the modules it was not composed with out", async () => {
    const paths = Object.keys((app.swagger() as { paths: object }).paths);
    expect(paths.some((path) => path.startsWith("/cart"))).toBe(false);
    expect(paths.some((path) => path.startsWith("/forms"))).toBe(false);
  });
});
