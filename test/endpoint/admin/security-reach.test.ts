import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { asAdminWithCapability, asOperatorIn } from "../../helpers/actors.js";
import { expectError } from "../../helpers/contract.js";

/**
 * Whose the security page is (#222): sign-in attempts and address blocks belong
 * to no organisation, so an operator acting for one is refused every route of
 * the page and finds no such page in the menu. At the root, and with a grant
 * across organisations, nothing changes; an instance with one organisation is
 * always at the root.
 */

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => resetDatabase());

const BASE = "/admin/security";
type Headers = Record<string, string | undefined>;
const inHour = () => new Date(Date.now() + 3_600_000);

const aBlock = () =>
  prisma.ipBlock.create({
    data: { cidr: "203.0.113.0/24", action: "*", reason: "noisy", expiresAt: inHour() },
  });
const anAttempt = () =>
  prisma.loginAttempt.create({
    data: {
      email: "somebody@example.test",
      ipAddress: "203.0.113.9",
      success: false,
      method: "password",
      context: "admin",
    },
  });

/** Every route of the page, with the answer it gives to whoever may use it. */
const routes = (blockId: string) =>
  [
    ["GET", "/login-attempts", 200],
    ["GET", "/ip-blocks", 200],
    ["GET", "/ip-blocks/overview", 200],
    ["GET", "/sensitive-actions", 200],
    ["POST", "/ip-blocks", 201, { cidr: "198.51.100.0/24", reason: "r", expiresAt: inHour() }],
    ["POST", `/ip-blocks/${blockId}/lift`, 200, {}],
  ] as const;
const ask = (headers: Headers, [method, path, , payload]: ReturnType<typeof routes>[number]) =>
  app.inject({ method, url: `${BASE}${path}`, headers, ...(payload ? { payload } : {}) });
const menuHasIt = async (headers: Headers) => {
  const res = await app.inject({ method: "GET", url: "/admin/navigation", headers });
  return (res.json() as { groups: { items: { key: string }[] }[] }).groups.some((group) =>
    group.items.some((item) => item.key === "system.security"),
  );
};

describe("/admin/security — the instance's page (#222)", () => {
  it("this test knows every route of the page", () => {
    const document = app.swagger() as unknown as { paths: Record<string, object> };
    const published = Object.entries(document.paths)
      .filter(([path]) => path.startsWith(`${BASE}/`))
      .flatMap(([path, methods]) =>
        Object.keys(methods).map((method) => `${method.toUpperCase()} ${path.replace(/\/$/, "")}`),
      );
    expect(published.sort()).toEqual(
      routes("{id}")
        .map(([method, path]) => `${method} ${BASE}${path}`)
        .sort(),
    );
  });

  it("🔴 refuses an operator of one organisation every route, and changes nothing", async () => {
    const acme = await prisma.organization.create({ data: { key: "acme", name: "Acme" } });
    await anAttempt();
    const block = await aBlock();
    const operator = await asOperatorIn(app, acme, ["settings:manage", "audit:read"], {
      allOrgs: true,
    });
    for (const route of routes(block.id)) {
      const res = await ask(operator.headers, route);
      expect(expectError(res, 403).key, route[1]).toBe("security.instance_only");
      expect(res.body).not.toContain("somebody@example.test");
    }
    expect(await prisma.ipBlock.findMany()).toEqual([block]);
    expect(await menuHasIt(operator.headers)).toBe(false);

    // The same person, acting for the instance.
    expect((await ask({ cookie: operator.cookie }, routes(block.id)[0])).statusCode).toBe(200);
    expect(await menuHasIt({ cookie: operator.cookie })).toBe(true);
  });

  it("serves the instance's own operator, and a grant across organisations from inside one", async () => {
    const acme = await prisma.organization.create({ data: { key: "acme", name: "Acme" } });
    const atRoot = await asAdminWithCapability(app, ["settings:manage", "audit:read"]);
    const across = await asOperatorIn(app, acme, [
      "settings:manage@all_orgs",
      "audit:read@all_orgs",
    ]);
    for (const headers of [{ cookie: atRoot.cookie }, across.headers] as Headers[]) {
      const block = await aBlock();
      for (const route of routes(block.id)) {
        const res = await ask(headers, route);
        expect(res.statusCode, `${route[1]}: ${res.body.slice(0, 200)}`).toBe(route[2]);
      }
      expect(await menuHasIt(headers)).toBe(true);
    }
  });
});
