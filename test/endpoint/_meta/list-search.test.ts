import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * A list that advertises `q` searches with it, on every one of them (D4 of
 * #1470).
 *
 * The contract puts `q` in the querystring schema and in the resolver at once,
 * so the two cannot disagree. What can is between them: a service that hands the
 * resolver a narrower object than the request's query, or a repository that
 * writes its own `AND` over the one the search is in. Either answers 200 with
 * every row, which looks like a search that matched everything. So each list is
 * asked, and what reaches Postgres is read: the rows AND the count are bound to
 * the text.
 */

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { giveSystemRole } = await import("../../helpers/actors.js");
const { setFeature } = await import("../../helpers/features.js");

const NEEDLE = "zqx-no-such-thing";
const bound: string[] = [];
const query = pg.Client.prototype.query;

let app: FastifyInstance;
let cookie: string;
let paths: string[];

/** The parameters a list will not answer without. */
const REQUIRED: Readonly<Record<string, string>> = {
  "/admin/saved-views/": "&resource=orders",
};

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
  await resetDatabase();
  const operator = await prisma.user.create({ data: { email: "search@x.test", role: "ADMIN" } });
  await giveSystemRole(operator.id, "super_admin");
  cookie = `access_token=${app.jwt.sign({ userId: operator.id })}`;
  await giveSystemRole(operator.id, "editor");
  for (const feature of ["wallet", "webhooks"]) await setFeature(feature, true);
  const document = app.swagger() as unknown as {
    paths: Record<string, { get?: { parameters?: { name: string; description?: string }[] } }>;
  };
  paths = Object.entries(document.paths)
    .filter(([path, item]) =>
      item.get?.parameters?.some(
        (each) =>
          each.name === "q" &&
          each.description?.includes("contains this text") &&
          path.startsWith("/admin/"),
      ),
    )
    .map(([path]) => path);
  pg.Client.prototype.query = function (this: pg.Client, ...args: unknown[]) {
    const [config, values] = args as [{ text?: string; values?: unknown[] } | string, unknown[]?];
    const params = (typeof config === "string" ? values : (config?.values ?? values)) ?? [];
    if (Array.isArray(params) && params.some((each) => String(each).includes(NEEDLE))) {
      bound.push(typeof config === "string" ? config : (config.text ?? ""));
    }
    return (query as (...all: unknown[]) => unknown).apply(this, args);
  } as typeof query;
});
afterAll(async () => {
  pg.Client.prototype.query = query;
  await app.close();
});

describe("the search of a list", () => {
  it("is advertised by the lists an operator looks a record up in", () => {
    expect(paths.length).toBeGreaterThanOrEqual(35);
    expect(paths).toEqual(
      expect.arrayContaining(["/admin/orders/", "/admin/coupons/", "/admin/submissions/"]),
    );
  });

  it("reaches the rows and the count of every list that advertises it", async () => {
    const unsearched: string[] = [];
    for (const path of paths) {
      bound.length = 0;
      const url = `${path}?q=${NEEDLE}${REQUIRED[path] ?? ""}`;
      const res = await app.inject({ method: "GET", url, headers: { cookie } });
      // The rows and their count are two statements; an export has the rows.
      const wanted = path.endsWith("/export") ? 1 : 2;
      if (res.statusCode !== 200 || bound.length < wanted) {
        unsearched.push(
          `${path}: ${res.statusCode}, ${bound.length} bound: ${res.body.slice(0, 160)}`,
        );
      }
    }
    expect(unsearched).toEqual([]);
  });

  it("finds part of a word, in any case, and a blank search is none", async () => {
    const keys = async (q: string) =>
      (
        await app.inject({
          method: "GET",
          url: `/admin/roles?q=${encodeURIComponent(q)}`,
          headers: { cookie },
        })
      )
        .json()
        .roles.map((role: { key: string }) => role.key) as string[];
    const all = await keys("");
    expect(all.length).toBeGreaterThan(1);
    expect(await keys("  ")).toEqual(all);
    expect(await keys("UPER_AD")).toEqual(["super_admin"]);
  });

  it("refuses a search longer than a name, and one on a list that has none", async () => {
    const status = async (url: string) =>
      (await app.inject({ method: "GET", url, headers: { cookie } })).statusCode;
    expect(await status(`/admin/settings/?q=${"x".repeat(121)}`)).toBe(400);
    expect(await status("/admin/divisions/?q=x")).toBe(400);
  });
});
