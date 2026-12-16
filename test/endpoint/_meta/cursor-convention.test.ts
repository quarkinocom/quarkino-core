import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import Fastify from "fastify";
import fastifySwagger from "@fastify/swagger";
import { cursorConventionProblems, type SpecLike } from "./cursor-convention.js";
import { cursorPageSchema, cursorQueryProperties } from "../../../src/utils/cursor.js";
import { paginationQueryProperties } from "../../../src/models/common.schemas.js";

/**
 * A list pages by page or by cursor, never both (M80 T80.7 AC5).
 *
 * Read off the committed OpenAPI document, which `gen:inventory:check` proves
 * current, so the rule covers every route of the built app without booting it.
 * The fixtures below are built with the real fragments from `src/utils/cursor.ts`
 * through the real document generator, so the rule is held to the shape a route
 * would actually publish, not to a shape written here to satisfy it.
 */

const SPEC = JSON.parse(
  readFileSync(join(import.meta.dirname, "../../../docs/endpoints/openapi.json"), "utf8"),
) as SpecLike;

async function documentOf(
  routes: Record<string, { querystring: object; response: object }>,
): Promise<SpecLike> {
  const app = Fastify();
  await app.register(fastifySwagger, { openapi: { openapi: "3.1.0" } });
  for (const [url, schema] of Object.entries(routes)) {
    app.get(
      url,
      {
        schema: {
          querystring: { type: "object", properties: schema.querystring },
          response: { 200: schema.response },
        },
      },
      async () => ({}),
    );
  }
  await app.ready();
  const spec = app.swagger() as SpecLike;
  await app.close();
  return spec;
}

const item = { type: "object", properties: { id: { type: "string" } } } as const;
const paged = {
  type: "object",
  required: ["items", "total", "page", "pageSize"],
  properties: {
    items: { type: "array", items: item },
    total: { type: "integer" },
    page: { type: "integer" },
    pageSize: { type: "integer" },
  },
} as const;

describe("the cursor convention", () => {
  it("holds for every route of the committed document", () => {
    expect(cursorConventionProblems(SPEC)).toEqual([]);
  });

  it("reads a document that has routes and paged lists in it", () => {
    const operations = Object.values(SPEC.paths ?? {}).flatMap((entry) => Object.values(entry));
    expect(operations.length).toBeGreaterThan(500);
    const pagedLists = operations.filter((operation) =>
      (operation.parameters ?? []).some((parameter) => parameter.name === "pageSize"),
    );
    expect(pagedLists.length).toBeGreaterThan(50);
  });

  it("accepts a list that pages by cursor, and one that pages by page", async () => {
    const spec = await documentOf({
      "/feed": { querystring: cursorQueryProperties, response: cursorPageSchema(item) },
      "/table": { querystring: paginationQueryProperties, response: paged },
    });
    expect(cursorConventionProblems(spec)).toEqual([]);
  });

  it("🔴 names a route that declares the cursor fragment and also `page` (AC5)", async () => {
    const spec = await documentOf({
      "/both": {
        querystring: { ...cursorQueryProperties, ...paginationQueryProperties },
        response: cursorPageSchema(item),
      },
    });
    expect(cursorConventionProblems(spec)).toEqual([
      "GET /both: declares `cursor` and `pageSize`; a list pages one way",
      "GET /both: declares `cursor` and `page`; a list pages one way",
    ]);
  });

  it("🔴 names a route that takes a cursor and answers the page envelope, or the reverse", async () => {
    const spec = await documentOf({
      "/cursor-in-page-out": { querystring: cursorQueryProperties, response: paged },
      "/page-in-cursor-out": {
        querystring: paginationQueryProperties,
        response: cursorPageSchema(item),
      },
      "/cursor-without-limit": {
        querystring: { cursor: cursorQueryProperties.cursor },
        response: cursorPageSchema(item),
      },
    });
    expect(cursorConventionProblems(spec)).toEqual([
      "GET /cursor-in-page-out: takes a cursor and answers a `total`, which a feed has not",
      "GET /cursor-in-page-out: takes a cursor, and its 200 does not require `limit`",
      "GET /cursor-in-page-out: takes a cursor, and its 200 does not require `nextCursor`",
      "GET /cursor-without-limit: declares `cursor` without `limit`",
      "GET /page-in-cursor-out: answers `nextCursor` and takes no `cursor` to send it back in",
    ]);
  });

  it("leaves a stream that resumes from a cursor alone, and holds its JSON neighbour (M81 T81.3)", () => {
    const stream = {
      parameters: [{ in: "query", name: "cursor" }],
      responses: { "200": { content: { "text/event-stream": { schema: { type: "string" } } } } },
    };
    const feed = {
      parameters: [{ in: "query", name: "cursor" }],
      responses: { "200": { content: { "application/json": { schema: { type: "object" } } } } },
    };
    const problems = cursorConventionProblems({
      paths: { "/stream": { get: stream }, "/feed": { get: feed } },
    } as never);
    expect(problems.filter((problem) => problem.startsWith("GET /stream"))).toEqual([]);
    expect(problems).toContain("GET /feed: declares `cursor` without `limit`");
  });
});
