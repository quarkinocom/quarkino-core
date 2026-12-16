import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

/**
 * `npx tsx scripts/openapi/census.ts [--file <path>] [--top <n>]` (#1133).
 *
 * How much of the OpenAPI document is the same shape written out again.
 *
 * A generated client names what the document names. A shape inlined into
 * twenty-eight operations becomes twenty-eight types that are structurally
 * identical and, to TypeScript, not the same type. So the question this
 * answers is where a named component would pay: which object shapes repeat,
 * how often, and how large each copy is.
 *
 * ## What counts as a shape
 *
 * An object schema with three or more properties, wherever it sits: in a
 * path's request or response, nested inside another shape, or in
 * `components.schemas`. Two schemas are the same shape when their JSON is equal
 * with keys sorted, `description` and `examples` included. Two copies that
 * differ only in a description are two shapes here, which is deliberate: a
 * merge has to decide which description is right, and the census should not
 * decide it silently.
 *
 * A `$ref` is not followed. A referenced component is counted once, where it
 * is defined, which is the point of making it one.
 *
 * Reads a file and prints. It does not boot the app.
 */

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const { values } = parseArgs({
  options: {
    file: { type: "string", default: "docs/endpoints/openapi.json" },
    top: { type: "string", default: "12" },
    json: { type: "boolean", default: false },
  },
});

const MIN_PROPERTIES = 3;

function canonical(value: Json): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key]!)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function isShape(value: Json): value is { [key: string]: Json } {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const properties = value.properties;
  return (
    properties !== null &&
    typeof properties === "object" &&
    !Array.isArray(properties) &&
    Object.keys(properties).length >= MIN_PROPERTIES
  );
}

interface Shape {
  occurrences: number;
  keys: string[];
  bytes: number;
}

function census(document: Json): Map<string, Shape> {
  const shapes = new Map<string, Shape>();
  const walk = (value: Json): void => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    if (value === null || typeof value !== "object") return;
    if (isShape(value)) {
      const key = canonical(value);
      const seen = shapes.get(key);
      if (seen) seen.occurrences += 1;
      else {
        shapes.set(key, {
          occurrences: 1,
          keys: Object.keys(value.properties as object).sort(),
          bytes: key.length,
        });
      }
    }
    for (const child of Object.values(value)) walk(child);
  };
  walk(document);
  return shapes;
}

const document = JSON.parse(readFileSync(values.file, "utf8")) as Json;
const shapes = census(document);
const repeated = [...shapes.values()].filter((shape) => shape.occurrences > 1);
const components =
  document !== null && typeof document === "object" && !Array.isArray(document)
    ? Object.keys(
        ((document.components as { schemas?: Record<string, Json> } | undefined)?.schemas ??
          {}) as object,
      )
    : [];
const summary = {
  file: values.file,
  bytes: readFileSync(values.file).length,
  components: components.length,
  distinctShapes: shapes.size,
  repeatedShapes: repeated.length,
  repeatedOccurrences: repeated.reduce((sum, shape) => sum + shape.occurrences, 0),
  /** What the copies beyond the first cost, in bytes of canonical JSON. */
  duplicatedBytes: repeated.reduce((sum, shape) => sum + shape.bytes * (shape.occurrences - 1), 0),
};

if (values.json) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  console.log(
    `${summary.file}: ${(summary.bytes / 1e6).toFixed(2)} MB, ${summary.components} components`,
  );
  console.log(
    `${summary.distinctShapes} distinct shapes of ${MIN_PROPERTIES}+ properties; ` +
      `${summary.repeatedShapes} repeat, ${summary.repeatedOccurrences} occurrences, ` +
      `${(summary.duplicatedBytes / 1e3).toFixed(0)} kB in the copies`,
  );
  const top = [...repeated]
    .sort((a, b) => b.occurrences * b.bytes - a.occurrences * a.bytes)
    .slice(0, Number(values.top));
  for (const shape of top) {
    console.log(
      `${String(shape.occurrences).padStart(4)} × ${(shape.bytes / 1e3).toFixed(1).padStart(5)} kB  ` +
        shape.keys.slice(0, 8).join(", ") +
        (shape.keys.length > 8 ? ", …" : ""),
    );
  }
}
