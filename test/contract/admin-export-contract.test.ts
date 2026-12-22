import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

const { buildApp } = await import("../../src/app.js");

type Op = {
  parameters?: { name: string; in: string }[];
  responses: Record<string, { content?: Record<string, unknown> }>;
};

/**
 * #128: what the two synchronous CSV exports declare. A generated client reads
 * the declared content type, so a file answered as CSV must say `text/csv`.
 */
describe("GET /admin/newsletter/subscribers/export — #128: the file is declared as text/csv", () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());

  const op = (path: string): Op => {
    const spec = app.swagger() as { paths: Record<string, { get?: Op }> };
    const found = spec.paths[path]?.get;
    if (!found) throw new Error(`${path} is not in the document`);
    return found;
  };

  it("🔴 #128: the 200 declares text/csv and no application/json", () => {
    const paths = Object.keys((app.swagger() as { paths: object }).paths).filter((p) =>
      p.endsWith("/subscribers/export"),
    );
    expect(paths).toHaveLength(1);
    const content = op(paths[0]!).responses["200"]?.content ?? {};
    expect(Object.keys(content)).toEqual(["text/csv"]);
  });

  it("GET /admin/users/export declares the list's date range, as the list does (#128)", () => {
    const names = (op("/admin/users/export").parameters ?? []).map((p) => p.name);
    expect(names).toEqual(expect.arrayContaining(["createdFrom", "createdTo"]));
    const listed = (op("/admin/users/").parameters ?? []).map((p) => p.name);
    expect(names).toEqual(expect.arrayContaining(listed.filter((n) => /^created/.test(n))));
  });
});
