import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { layerDirs } from "../../helpers/source-layers.js";

/**
 * A route that reads its query declares it (#368).
 *
 * The download of a case's document was typed `Querystring: { token?: string }`
 * and had no `querystring` schema, so it needed a parameter the document never
 * named. A client is generated from the document, and could not send it.
 *
 * The type is what is read here: a handler cannot reach `request.query.token`
 * without naming `token` in its route's generics, or casting. A cast is the
 * blind spot.
 */
const REPO_ROOT = process.cwd();

/** Routes that read a query nobody can declare, with the reason. */
const EXEMPT: Readonly<Record<string, string>> = {
  followShortLink:
    "a shared link comes back with whatever a mail client or an ad network appended, and every " +
    "bit of it is let through; `readUtmParams` reads five keys (M65 T65.3).",
};

const VERB = /fastify\.(?:get|post|put|patch|delete)\b/g;

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return entry.name.endsWith(".routes.ts") ? [full] : [];
  });
}

/** Each registration, from its verb to the next one. */
function registrations(source: string): string[] {
  const starts = [...source.matchAll(VERB)].map((match) => match.index);
  return starts.map((start, at) => source.slice(start, starts[at + 1]));
}

const readsUndeclared = (block: string): boolean =>
  /\bQuerystring:/.test(block) && !/\bquerystring\b/.test(block);

const named = (block: string): string => /operationId: "(\w+)"/.exec(block)?.[1] ?? "?";

describe("a route declares the query it reads", () => {
  const blocks = layerDirs(REPO_ROOT, "routes")
    .flatMap((dir) => walk(dir))
    .flatMap((file) =>
      registrations(readFileSync(file, "utf8")).map((block) => ({
        file: relative(REPO_ROOT, file),
        block,
      })),
    );
  const undeclared = blocks.filter(({ block }) => readsUndeclared(block));

  it("finds the routes that read a query at all", () => {
    expect(blocks.filter(({ block }) => /\bQuerystring:/.test(block)).length).toBeGreaterThan(100);
  });

  it("names no route that reads one and declares none", () => {
    const findings = undeclared.filter(({ block }) => !(named(block) in EXEMPT));
    expect(
      findings.map(({ file, block }) => `${named(block)} (${file})`),
      "add the `querystring` schema the handler reads",
    ).toEqual([]);
  });

  it("exempts nothing that declares its query", () => {
    const live = new Set(undeclared.map(({ block }) => named(block)));
    expect(Object.keys(EXEMPT).filter((name) => !live.has(name))).toEqual([]);
  });
});
