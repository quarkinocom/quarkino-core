/**
 * The cursor convention, read off an OpenAPI document (M80 T80.7).
 *
 * A list pages one way. `page` and `pageSize` with a `total` is the table an
 * operator sorts; `cursor` and `limit` with a `nextCursor` is the feed read
 * newest first. A route that declares both has two positions that disagree the
 * moment a row is added, and a client cannot tell which one the server honours.
 */

interface Schema {
  $ref?: string;
  type?: string | string[];
  required?: string[];
  properties?: Record<string, Schema>;
}

interface Operation {
  parameters?: Array<{ name?: string; in?: string }>;
  responses?: Record<string, { content?: Record<string, { schema?: Schema }> }>;
}

export interface SpecLike {
  paths?: Record<string, Record<string, Operation>>;
  components?: { schemas?: Record<string, Schema> };
}

const METHODS = ["get", "post", "put", "patch", "delete"] as const;
const PAGE_PARAMETERS = ["page", "pageSize"];
const CURSOR_RESPONSE = ["items", "nextCursor", "limit"];

function resolve(schema: Schema | undefined, spec: SpecLike): Schema | undefined {
  const name = schema?.$ref?.split("/").pop();
  return name ? spec.components?.schemas?.[name] : schema;
}

/** One line per route that breaks the convention, naming the route and the rule. */
export function cursorConventionProblems(spec: SpecLike): string[] {
  const problems: string[] = [];
  for (const [path, item] of Object.entries(spec.paths ?? {})) {
    for (const method of METHODS) {
      const operation = item[method];
      if (!operation) continue;
      const route = `${method.toUpperCase()} ${path}`;
      const query = new Set(
        (operation.parameters ?? [])
          .filter((parameter) => parameter.in === "query")
          .map((parameter) => parameter.name),
      );
      const body = resolve(
        operation.responses?.["200"]?.content?.["application/json"]?.schema,
        spec,
      );
      const answered = new Set(Object.keys(body?.properties ?? {}));
      // A feed is a JSON answer. A stream that resumes from a `cursor` (M81
      // T81.3, `GET /realtime/sse`) answers no page of anything, so the rule
      // has nothing to hold it to.
      const answersJson = operation.responses?.["200"]?.content?.["application/json"] !== undefined;
      const takesCursor = query.has("cursor") && answersJson;
      const answersCursor = answered.has("nextCursor");

      if (takesCursor) {
        for (const name of PAGE_PARAMETERS) {
          if (query.has(name)) {
            problems.push(`${route}: declares \`cursor\` and \`${name}\`; a list pages one way`);
          }
        }
        if (!query.has("limit")) problems.push(`${route}: declares \`cursor\` without \`limit\``);
        for (const name of CURSOR_RESPONSE) {
          if (!body?.required?.includes(name)) {
            problems.push(`${route}: takes a cursor, and its 200 does not require \`${name}\``);
          }
        }
        if (answered.has("total")) {
          problems.push(`${route}: takes a cursor and answers a \`total\`, which a feed has not`);
        }
      }
      if (answersCursor && !takesCursor) {
        problems.push(
          `${route}: answers \`nextCursor\` and takes no \`cursor\` to send it back in`,
        );
      }
    }
  }
  return problems.sort();
}
