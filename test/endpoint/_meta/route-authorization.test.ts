import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  ROUTE_AUTHORIZATION,
  routeAuthorizationOf,
} from "../../../src/services/authz/route-authorization.js";

/**
 * Every `/admin` operation says how it decides who may use it (#1465 A3).
 *
 * A panel shows a button by what the operator may do, so an operation that
 * says nothing is a button it can only guess about.
 */
const { buildApp } = await import("../../../src/app.js");

interface Operation {
  id: string;
  path: string;
  permission?: string;
  capability?: string;
  authorization?: string;
}

const METHODS = ["get", "post", "put", "patch", "delete"];
let app: FastifyInstance;
let operations: Operation[];

beforeAll(async () => {
  // Every module, the opt-in ones included: an opt-in module's /admin route
  // owes its `x-authorization` as much as the kernel's (#182 C5a).
  app = await buildApp({ modules: "all" });
  await app.ready();
  const { paths } = app.swagger() as unknown as {
    paths: Record<string, Record<string, Record<string, string>>>;
  };
  operations = Object.entries(paths).flatMap(([path, item]) =>
    METHODS.filter((method) => item[method] !== undefined).map((method) => ({
      id: `${method.toUpperCase()} ${path}`,
      path,
      permission: item[method]!["x-permission"],
      capability: item[method]!["x-capability"],
      authorization: item[method]!["x-authorization"],
    })),
  );
});
afterAll(async () => app.close());

const admin = () => operations.filter(({ path }) => path.startsWith("/admin/"));

describe("x-authorization", () => {
  it("is on every /admin operation, and on no other", () => {
    expect(admin().length).toBeGreaterThan(600);
    expect(
      admin()
        .filter((each) => each.authorization === undefined)
        .map((each) => each.id),
    ).toEqual([]);
    const elsewhere = operations.filter(
      ({ path, authorization }) => !path.startsWith("/admin/") && authorization !== undefined,
    );
    expect(elsewhere.map((each) => each.id)).toEqual([]);
  });

  it("agrees with the guard the route carries", () => {
    const wrong = admin().filter(
      ({ authorization, permission, capability }) =>
        (authorization === "permission") !== (permission !== undefined) ||
        (authorization === "capability") !== (permission === undefined && capability !== undefined),
    );
    expect(wrong).toEqual([]);
    // Both kinds exist, so the comparison above compared something.
    expect(admin().some((each) => each.authorization === "permission")).toBe(true);
    expect(admin().some((each) => each.authorization === "capability")).toBe(true);
  });

  it("has no entry that matches no operation, or only operations with a guard of their own", () => {
    const used = new Set(
      admin()
        .filter((each) => !["permission", "capability"].includes(each.authorization ?? ""))
        .map((each) => each.path.replaceAll(/\{(\w+)\}/g, ":$1"))
        .flatMap((path) =>
          Object.keys(ROUTE_AUTHORIZATION).filter(
            (prefix) => path === prefix || path.startsWith(`${prefix}/`),
          ),
        ),
    );
    expect(Object.keys(ROUTE_AUTHORIZATION).filter((prefix) => !used.has(prefix))).toEqual([]);
  });

  it("says `public` only where the operation asks for no session", async () => {
    const document = app.swagger() as unknown as {
      paths: Record<string, Record<string, { security?: unknown[] }>>;
    };
    for (const { id, path, authorization } of admin()) {
      const method = id.split(" ")[0]!.toLowerCase();
      const secured = (document.paths[path]![method]!.security ?? []).length > 0;
      if (path === "/admin/auth/logout") continue; // clears a session and asks for none
      expect
        .soft(`${id} ${secured ? "secured" : "public"}`)
        .toBe(`${id} ${authorization === "public" ? "public" : "secured"}`);
    }
  });

  it("matches by segment, and the longest prefix decides", () => {
    expect(routeAuthorizationOf("/admin/me")).toBe("session");
    expect(routeAuthorizationOf("/admin/media/")).toBeUndefined();
    expect(routeAuthorizationOf("/admin/auth/password-reset/complete")).toBe("public");
  });
});
