/** Reading an OpenAPI document's shapes: what `census.ts`, `same-shapes.ts` and the naming guard share. */

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };

const REF = "#/components/schemas/";

/** The JSON of a value with its keys sorted, so two equal shapes have one text. */
export function canonical(value: Json): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key]!)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * `node` with every `$ref` to a component schema replaced by the schema. A
 * component that contains itself is left as its `$ref` the second time.
 */
export function resolved(node: Json, schemas: JsonObject, inside: readonly string[] = []): Json {
  if (Array.isArray(node)) return node.map((item) => resolved(item, schemas, inside));
  if (node === null || typeof node !== "object") return node;
  const ref = node.$ref;
  if (typeof ref === "string" && ref.startsWith(REF)) {
    const name = ref.slice(REF.length);
    const target = schemas[name];
    if (target === undefined) throw new Error(`${ref} is not in the document`);
    if (inside.includes(name)) return node;
    const { $ref: _ref, ...beside } = node;
    return { ...(resolved(target, schemas, [...inside, name]) as JsonObject), ...beside };
  }
  return Object.fromEntries(
    Object.entries(node).map(([key, value]) => [key, resolved(value, schemas, inside)]),
  );
}

export interface OpenApiFile {
  paths: { [path: string]: JsonObject };
  components: { schemas: JsonObject; [kind: string]: JsonObject };
  webhooks?: JsonObject;
}

/**
 * Where two documents say different things once their names are set aside: an
 * operation, a webhook, a shared parameter or response, or a component of the
 * first. A component only the second has is not a difference, since whatever
 * names it is compared resolved.
 */
export function differences(before: OpenApiFile, after: OpenApiFile): string[] {
  const parts = (doc: OpenApiFile): Map<string, string> => {
    const { schemas, ...others } = doc.components;
    const out = new Map<string, string>();
    const put = (key: string, node: Json) => out.set(key, canonical(resolved(node, schemas)));
    for (const [path, item] of Object.entries(doc.paths))
      for (const [method, operation] of Object.entries(item))
        put(`${method.toUpperCase()} ${path}`, operation);
    for (const [name, hook] of Object.entries(doc.webhooks ?? {})) put(`webhook ${name}`, hook);
    for (const [kind, entries] of Object.entries(others))
      for (const [name, entry] of Object.entries(entries)) put(`${kind} ${name}`, entry);
    for (const [name, schema] of Object.entries(before.components.schemas))
      put(`schema ${name}`, schemas[name] ?? `absent: ${canonical(schema).length}`);
    return out;
  };
  const [old, now] = [parts(before), parts(after)];
  return [...new Set([...old.keys(), ...now.keys()])].filter(
    (key) => old.get(key) !== now.get(key),
  );
}

export interface Repeated {
  /** Where the copies are, `GET /path responses.200…`. */
  at: string[];
  properties: string[];
  bytes: number;
}

/** The object shapes written out more than once in the answers of a document's operations. */
export function repeatedAnswerShapes(doc: OpenApiFile, minProperties = 3): Repeated[] {
  const found = new Map<string, Repeated>();
  const visit = (node: Json, at: string): void => {
    if (Array.isArray(node)) return node.forEach((item, index) => visit(item, `${at}.${index}`));
    if (node === null || typeof node !== "object") return;
    const properties = node.properties;
    if (properties && typeof properties === "object" && !Array.isArray(properties) && node.type) {
      const names = Object.keys(properties);
      if (names.length >= minProperties) {
        const text = canonical(node);
        const held = found.get(text) ?? { at: [], properties: names, bytes: text.length };
        held.at.push(at);
        found.set(text, held);
      }
    }
    for (const [key, value] of Object.entries(node)) visit(value, `${at}.${key}`);
  };
  for (const [path, item] of Object.entries(doc.paths))
    for (const [method, operation] of Object.entries(item)) {
      const answers = (operation as JsonObject | null)?.responses;
      if (answers) visit(answers, `${method.toUpperCase()} ${path} responses`);
    }
  return [...found.values()].filter((shape) => shape.at.length > 1);
}
