import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * `docs/migrations.md`'s marked SQL examples (M73 T73.7): a block preceded by
 * `<!-- example: <id> [<migration name>] -->`. The tests run the page's own
 * SQL, so an example that stops passing fails a test instead of misleading a
 * reader.
 */

export const MIGRATIONS_PAGE = join(import.meta.dirname, "../../docs/migrations.md");

export interface PageExample {
  name?: string;
  sql: string;
}

export function pageExamples(
  page = readFileSync(MIGRATIONS_PAGE, "utf8"),
): Map<string, PageExample> {
  const examples = new Map<string, PageExample>();
  for (const [, id, name, sql] of page.matchAll(
    /<!-- example: ([a-z-]+)(?: (\S+))? -->\s*```sql\n([\s\S]*?)```/g,
  )) {
    if (examples.has(id!)) throw new Error(`docs/migrations.md has two examples named ${id}`);
    examples.set(id!, { ...(name ? { name } : {}), sql: sql! });
  }
  return examples;
}

/** A heading's anchor as GitHub and GitLab write it. */
export function slug(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

export function pageAnchors(page = readFileSync(MIGRATIONS_PAGE, "utf8")): Set<string> {
  return new Set([...page.matchAll(/^#{1,6} (.+)$/gm)].map(([, heading]) => slug(heading!)));
}
