import fp from "fastify-plugin";
import type { FastifyInstance } from "fastify";
import { countThrough, forwardedHeaders } from "../services/admin/list-count.js";

/**
 * Named counts beside a list (#222): `?counts=running,scheduled` answers how many
 * rows the list has under each name, for the figures over a table and the
 * numbers on its tabs.
 *
 * ## A count is the list's own total
 *
 * A name is a set of the LIST'S OWN filters, declared on its route:
 *
 *     config: { listCounts: { running: { state: "running" } } }
 *
 * and it is counted by calling that list with them, as the caller. So a count
 * holds to the list's permission, its organisation and its validation without
 * repeating any of them, and opening the tab shows as many rows as the number
 * said. A figure with no filter to name it gets the filter first.
 *
 * The page's own filters are not added to a count: a tab says what stands under
 * it, not what is left of it after a search.
 */

/** Name → the filters of this list it stands for. */
export type ListCounts = Readonly<
  Record<string, Readonly<Record<string, string | number | boolean>>>
>;

declare module "fastify" {
  interface FastifyContextConfig {
    /** The named counts `?counts=` may ask this list for. */
    listCounts?: ListCounts;
  }
}

/** The most counts one request may ask for: each is a read of the list. */
export const MAX_LIST_COUNTS = 8;

const NAME = /^[a-z][a-zA-Z0-9]*$/;

type Schema = { properties?: Record<string, unknown> } & Record<string, unknown>;

const withProperty = (schema: Schema, name: string, property: unknown): Schema => ({
  ...schema,
  properties: { ...schema.properties, [name]: property },
});

/** Refuses, at boot, a count that names a filter the list does not take. */
function assertDeclared(url: string, counts: ListCounts, querystring: Schema): void {
  for (const [name, filters] of Object.entries(counts)) {
    if (!NAME.test(name)) throw new Error(`${url}: "${name}" is not a name for a count.`);
    for (const filter of Object.keys(filters)) {
      if (!Object.hasOwn(querystring.properties ?? {}, filter)) {
        throw new Error(
          `${url}: the count "${name}" filters by "${filter}", which the list has not.`,
        );
      }
    }
  }
}

export default fp(
  function listCountsPlugin(app: FastifyInstance) {
    app.addHook("onRoute", (route) => {
      const counts = route.config?.listCounts;
      if (!counts) return;
      const schema = route.schema as
        { querystring?: Schema; response?: Record<string, Schema> } | undefined;
      const page = schema?.response?.["200"];
      if (!schema?.querystring || !page) {
        throw new Error(`${route.url}: named counts need the list's querystring and 200 schemas.`);
      }
      assertDeclared(route.url, counts, schema.querystring);
      const names = Object.keys(counts);
      const one = `(?:${names.join("|")})`;
      route.schema = {
        ...route.schema,
        querystring: withProperty(schema.querystring, "counts", {
          type: "string",
          pattern: `^${one}(?:,${one}){0,${MAX_LIST_COUNTS - 1}}$`,
          description:
            `Answer \`counts\` beside the page: how many rows the list has under each name. ` +
            `Comma separated, at most ${MAX_LIST_COUNTS}: ${Object.entries(counts)
              .map(
                ([name, filters]) =>
                  `\`${name}\` (\`${new URLSearchParams(asText(filters)).toString()}\`)`,
              )
              .join(", ")}. The page's own filters do not narrow them.`,
        }),
        response: {
          ...schema.response,
          200: withProperty(page, "counts", {
            type: "object",
            additionalProperties: { type: ["integer", "null"] },
            description:
              "With `counts=`: rows of this list under each name asked for. Null when one could " +
              "not be counted in time.",
          }),
        },
      };
    });

    app.addHook("preSerialization", async (request, reply, payload) => {
      const counts = request.routeOptions.config.listCounts;
      const asked = (request.query as { counts?: unknown } | undefined)?.counts;
      if (!counts || typeof asked !== "string" || reply.statusCode !== 200) return payload;
      const url = request.url.split("?", 1)[0]!;
      const headers = forwardedHeaders(request.headers);
      const names = [...new Set(asked.split(","))];
      const values = await Promise.all(
        names.map((name) => countThrough(app, url, counts[name]!, headers)),
      );
      return {
        ...(payload as Record<string, unknown>),
        counts: Object.fromEntries(names.map((name, index) => [name, values[index]])),
      };
    });
  },
  { name: "list-counts" },
);

function asText(filters: Readonly<Record<string, string | number | boolean>>) {
  return Object.fromEntries(Object.entries(filters).map(([key, value]) => [key, String(value)]));
}
