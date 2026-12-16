import SerializerSelectorDefault, {
  type SerializerCompiler,
  type SerializerFactory,
} from "@fastify/fast-json-stringify-compiler";

const SerializerSelector = SerializerSelectorDefault;

/**
 * Hand each route's serializer only the shared schemas it can actually reach
 * (#1133 follow-up).
 *
 * Fastify passes the WHOLE shared-schema bucket to every route's response
 * serializer, and `fast-json-stringify`'s `build()` then walks that bucket per
 * route: it re-validates each external against its meta-schema and re-indexes
 * it in a fresh `RefResolver`, with no cache between routes. The work is
 * therefore `routes × shared schemas`, and it is paid whether or not the route
 * references a single one of them.
 *
 * 🔴 That is how #1133 doubled the cost of building the app. Naming the
 * repeated shapes as components is right — a generated client should have one
 * `Order`, not 40 inline copies — but it took the bucket from 6 schemas to 24,
 * and **49 `$ref`s in the whole source tree** were then charged to 759 routes.
 * `buildApp()` went from ~1.7 s to ~3.5 s, every test file that builds an app
 * paid it, and CI's test time grew by 37 % — which is how it was found, as a
 * 15 s timeout in a test that happens to build a second app.
 *
 * So the externals are narrowed to the transitive closure of the route's own
 * `$ref`s. Nothing about the schemas changes: the same shared schema objects
 * are handed to the same compiler, and a route that references none gets none,
 * which is nearly all of them.
 */

/** A `$ref` names a shared schema by its `$id`: `"Order#"`, `"Order#/properties/id"`. */
function externalIdFromRef(ref: unknown): string | null {
  if (typeof ref !== "string" || ref.length === 0) return null;
  // A local pointer (`#/properties/x`) resolves inside the schema it sits in.
  if (ref.startsWith("#")) return null;
  const hash = ref.indexOf("#");
  return hash === -1 ? ref : ref.slice(0, hash);
}

/** Every `$ref` target named anywhere inside one schema, at any depth. */
function collectRefs(node: unknown, into: Set<string>, seen: Set<object>): void {
  if (node === null || typeof node !== "object") return;
  // Schemas are finite but self-referential: the four trees (#1096) each have a
  // `children` that points back at themselves.
  if (seen.has(node)) return;
  seen.add(node);

  if (Array.isArray(node)) {
    for (const item of node) collectRefs(item, into, seen);
    return;
  }

  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (key === "$ref") {
      const id = externalIdFromRef(value);
      if (id) into.add(id);
      continue;
    }
    collectRefs(value, into, seen);
  }
}

/**
 * The shared schemas reachable from `schema`, transitively.
 *
 * A component may reference another — `Order` names `OrderLine`, which names
 * `Money` — so following one level would hand the compiler a `$ref` it cannot
 * resolve. The closure is what makes the narrowing invisible to the compiler.
 */
export function reachableExternals(
  schema: unknown,
  externals: Record<string, unknown>,
): Record<string, unknown> {
  const wanted = new Set<string>();
  collectRefs(schema, wanted, new Set());

  const out: Record<string, unknown> = {};
  const queue = [...wanted];
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (id in out) continue;
    const external = externals[id];
    // An unknown id is left alone rather than dropped quietly: the compiler
    // raises its own error naming the missing reference, which is a better
    // message than anything this could invent.
    if (external === undefined) continue;
    out[id] = external;
    const nested = new Set<string>();
    collectRefs(external, nested, new Set());
    for (const next of nested) if (!(next in out)) queue.push(next);
  }
  return out;
}

/**
 * The `schemaController.compilersFactory.buildSerializer` Fastify calls.
 *
 * It defers to the stock `SerializerSelector` for every route — including its
 * own quirk of dropping a route schema's `$id` from the externals — and changes
 * exactly one thing: which externals that selector is given.
 */
export const buildNarrowedSerializer: SerializerFactory = (externalSchemas, serializerOpts) => {
  const selector = SerializerSelector();
  const cache = new Map<string, SerializerCompiler>();
  // Fastify types the bucket as `unknown`; it is a plain `{ [$id]: schema }`.
  const bucket = (
    externalSchemas && typeof externalSchemas === "object" ? externalSchemas : {}
  ) as Record<string, unknown>;

  return function narrowedSerializerCompiler(opts) {
    const needed = reachableExternals(opts.schema, bucket);
    const ids = Object.keys(needed).sort();
    // One compiler per DISTINCT set of externals, not per route: the overwhelming
    // majority of routes reference nothing and share the empty set.
    const key = ids.join(",");
    let compiler = cache.get(key);
    if (!compiler) {
      compiler = selector(needed, serializerOpts);
      cache.set(key, compiler);
    }
    return compiler(opts);
  };
};
