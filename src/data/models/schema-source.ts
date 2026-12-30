import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * The Prisma schema, as text (M73 T73.2).
 *
 * The schema is a folder, `prisma/schema/`, split by owner:
 * `kernel/<domain>.prisma` and `<module>/<domain>.prisma`, with the generator
 * and the datasource in `schema.prisma` at its root (D-004 rule 1). Prisma reads
 * every `.prisma` file under the folder `prisma.config.ts` names, and so does
 * everything in this repository that reads the schema: through this function,
 * so no reader can keep reading one file while the models move to another.
 *
 * The files are concatenated in one fixed order: the root file first, then the
 * rest by path. A reader that parses a range between two banners (M46's, in
 * `copy-behaviour.ts`) sees the range as the file that holds it wrote it.
 */

/** `prisma/schema/`, from here or from the built `dist/`. */
export const SCHEMA_DIR = join(import.meta.dirname, "../../../prisma/schema");

/** Every `.prisma` file under `dir`, root file first, then by path. */
export function schemaFiles(dir: string = SCHEMA_DIR): string[] {
  const found: string[] = [];
  const walk = (at: string) => {
    for (const name of readdirSync(at).sort()) {
      const path = join(at, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name.endsWith(".prisma")) found.push(path);
    }
  };
  walk(dir);
  const root = (path: string) => relative(dir, path) === "schema.prisma";
  return [...found.filter(root), ...found.filter((path) => !root(path))];
}

/**
 * A schema's text as the client has it: without a model marked `@@ignore`, and
 * without a field marked `@ignore`. Such a table waits for its drop
 * (docs/migrations.md): the database holds it, no code can ask for it, and a
 * registry that classifies what the code holds has nothing to say of it.
 */
export function withoutIgnored(source: string): string {
  return source
    .replace(/^model\s+\w+\s*\{[\s\S]*?^\}/gm, (model) =>
      /^\s*@@ignore\b/m.test(model) ? "" : model,
    )
    .replace(/^[^/\n]*[^@]@ignore\b.*\n/gm, "");
}

/**
 * The schema's text, as the client has it ({@link withoutIgnored}): the
 * folder's files joined, or one file's text when `path` names a file (a
 * fixture schema in a test).
 */
export function readSchemaSources(path: string = SCHEMA_DIR): string {
  return withoutIgnored(readWholeSchema(path));
}

/** The schema's text with what the client ignores: every table the database holds. */
export function readWholeSchema(path: string = SCHEMA_DIR): string {
  if (!statSync(path).isDirectory()) return readFileSync(path, "utf8");
  return schemaFiles(path)
    .map((file) => readFileSync(file, "utf8"))
    .join("\n");
}
