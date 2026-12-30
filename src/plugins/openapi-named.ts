import { schemaNameOf } from "../models/named-schema.js";

/**
 * The document's half of `namedSchema`: a named shape is written once, under
 * `components.schemas`, and every operation that carries it says `$ref`.
 *
 * Two steps, because the generator copies what it reads. `withNameMarks` runs
 * on a route's schema, where the objects are still the ones that were named,
 * and leaves the name in a COPY; `withNamedComponents` runs on the finished
 * document and lifts what is marked. No route schema is changed, so nothing
 * here reaches a validator or a serializer.
 */

type Json = Record<string, unknown>;

/** Only ever inside the generator: `withNamedComponents` removes every one. */
const MARK = "x-schema-name";
const REF = "#/components/schemas/";

/** `node`, with each named object marked; the same object where nothing below it is named. */
function marked<T>(node: T): T {
  if (node === null || typeof node !== "object") return node;
  if (Array.isArray(node)) {
    const items = node.map(marked);
    return items.some((item, at) => item !== node[at]) ? (items as T) : node;
  }
  const name = schemaNameOf(node);
  const copy = { ...node, ...(name === undefined ? {} : { [MARK]: name }) } as Json;
  let changed = name !== undefined;
  for (const [key, value] of Object.entries(node)) {
    copy[key] = marked(value);
    changed ||= copy[key] !== value;
  }
  return (changed ? copy : node) as T;
}

/** A route's schema with the names of its body's and its answers' shapes in it. */
export function withNameMarks<S>(schema: S): S {
  if (!schema || typeof schema !== "object") return schema;
  const { body, response } = schema as Json;
  const next = { body: marked(body), response: marked(response) };
  if (next.body === body && next.response === response) return schema;
  return {
    ...schema,
    ...(body === undefined ? {} : { body: next.body }),
    ...(response === undefined ? {} : { response: next.response }),
  };
}

const sorted = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(sorted)
    : value !== null && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([key, child]) => [key, sorted(child)]),
        )
      : value;

/**
 * Lift every marked shape of `document` into `components.schemas`. Changes the
 * document it is given. Refuses two different shapes under one name: a client
 * would be handed the first for both.
 */
export function withNamedComponents(document: Json): Json {
  const components = (document.components ??= {}) as Json;
  const schemas = (components.schemas ??= {}) as Json;
  const lifted = new Map<string, string>();
  /** The generator may hang one object from two places (one answer, two media types). */
  const done = new Map<object, unknown>();

  const lift = (node: unknown, where: string): unknown => {
    if (node === null || typeof node !== "object") return node;
    if (done.has(node)) return done.get(node);
    const result = Array.isArray(node)
      ? node.map((item) => lift(item, where))
      : liftObject(node as Json, where);
    done.set(node, result);
    return result;
  };

  const liftObject = (object: Json, where: string): Json => {
    // Innermost first, so a named shape inside another is a `$ref` in it.
    for (const [key, value] of Object.entries(object)) object[key] = lift(value, where);
    const name = object[MARK];
    if (typeof name !== "string") return object;
    delete object[MARK];
    const text = JSON.stringify(sorted(object));
    const held = lifted.get(name);
    if (held === undefined && schemas[name] !== undefined) {
      throw new Error(`${where}: "${name}" is a shared schema's name already.`);
    }
    if (held !== undefined && held !== text) {
      throw new Error(
        `${where}: "${name}" names a shape that differs from the one it named before. ` +
          "Two shapes need two names (src/models/named-schema.ts).",
      );
    }
    lifted.set(name, text);
    schemas[name] = object;
    return { $ref: `${REF}${name}` };
  };

  const paths = (document.paths ?? {}) as Json;
  for (const [path, item] of Object.entries(paths)) paths[path] = lift(item, path);
  // By name, as the shared schemas are listed: not by which route came first.
  components.schemas = Object.fromEntries(
    Object.entries(schemas).sort(([a], [b]) => (a < b ? -1 : 1)),
  );
  return document;
}
