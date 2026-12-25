/** What the walks over the admin's operations read of the published document. */
interface Schema {
  $ref?: string;
  type?: string | string[];
  enum?: unknown[];
  const?: unknown;
  format?: string;
  minLength?: number;
  minimum?: number;
  minItems?: number;
  minProperties?: number;
  items?: Schema;
  required?: string[];
  properties?: Record<string, Schema>;
  oneOf?: Schema[];
  anyOf?: Schema[];
  allOf?: Schema[];
}
export interface Operation {
  parameters?: { name: string; in: string; required?: boolean; schema?: Schema }[];
  requestBody?: { content?: Record<string, { schema?: Schema }> };
}
export interface Document {
  paths: Record<string, Record<string, Operation>>;
  components?: { schemas?: Record<string, Schema> };
}

/** The smallest value a schema takes. */
export function sample(document: Document, given: Schema | undefined): unknown {
  if (!given) return undefined;
  if (given.$ref) {
    return sample(document, document.components?.schemas?.[given.$ref.split("/").pop()!]);
  }
  if (given.const !== undefined) return given.const;
  if (given.enum) return given.enum[0];
  const type = Array.isArray(given.type) ? given.type[0] : given.type;
  if (given.properties || type === "object") {
    const required = new Set([
      ...(given.required ?? []),
      ...(given.anyOf?.[0]?.required ?? []),
      ...(given.oneOf?.[0]?.required ?? []),
    ]);
    // A change that names nothing is refused before the record is looked for.
    const names = Object.keys(given.properties ?? {});
    if (required.size === 0 && names.length > 0) required.add(names[0]!);
    return Object.fromEntries(
      [...required].map((name) => [
        name,
        name === "locale" ? "en" : sample(document, given.properties?.[name]),
      ]),
    );
  }
  const first = given.oneOf?.[0] ?? given.anyOf?.[0] ?? given.allOf?.[0];
  if (first) return sample(document, first);
  if (given.format === "uuid") return "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
  if (type === "array") {
    return Array.from({ length: given.minItems ?? 0 }, () => sample(document, given.items));
  }
  if (type === "integer" || type === "number") return Math.max(given.minimum ?? 1, 1);
  if (type === "boolean") return true;
  if (type === "null") return null;
  if (given.format === "date-time") return "2027-01-01T00:00:00.000Z";
  if (given.format === "date") return "2027-01-01";
  if (given.format === "email") return "someone@example.test";
  if (given.format === "uri") return "https://example.test/";
  return "x".repeat(Math.max(given.minLength ?? 1, 1));
}

/** What a `{parameter}` is called in {@link SLOTS}. */
export const slotOf = (parts: string[], at: number) =>
  `${parts
    .slice(2, at)
    .filter((part) => !part.startsWith("{"))
    .join("/")} ${parts[at]}`;
