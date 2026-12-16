import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { globSync } from "node:fs";
import { join } from "node:path";
import { layerGlobs } from "../../helpers/source-layers.js";

/**
 * A path that names a parent must read the parent (#946).
 *
 * `/admin/cases/{id}/documents/{docId}/review` read `request.params.docId` and
 * dropped `request.params.id`, so a document was reviewed, tokened and
 * downloaded through ANY case's URL and answered 200. It was not an escalation —
 * an admin holding `cases.process` may already reach every case document by its
 * CORRECT url — but the URL asserted something nothing checked, which is a lie a
 * client cannot detect, and it becomes a security bug on the day per-case
 * assignment becomes a rule: that rule would be written on `params.id`, and
 * these handlers ignored it.
 *
 * ## What this checks, and what it cannot
 *
 * It checks that the handler for every nested, id-shaped route MENTIONS its
 * parent parameter. That is a floor, not a proof: a handler could read the
 * parent and pass it to a service that ignores it. What it does catch is the
 * exact shape #946 had — a parameter that exists in the route's type, is
 * required to build the URL, and appears nowhere in the code that answers it.
 *
 * It is deliberately mechanical about the population too. The set is derived
 * from the route files rather than listed here, so a new
 * `/{parent}/{child-id}` route is in scope the moment it is written, which is
 * the property a census is worth having for.
 *
 * ## Why only id-shaped children
 *
 * A child segment like `{locale}`, `{channelKind}` or `{variant}` is not a row
 * with its own primary key — it is part of the composite address, and there is
 * no "the same locale under a different parent" to confuse. The shape that goes
 * wrong is a child addressable on its own, which is what an `…Id` name marks.
 */

const ROUTE_GLOB = layerGlobs("routes");
const CONTROLLER_GLOB = layerGlobs("controllers");

interface NestedRoute {
  file: string;
  method: string;
  path: string;
  parent: string;
  child: string;
  handler: string;
}

/**
 * Handlers whose parent parameter is NOT a scope, with the reason. An entry here
 * is a claim that the two segments are one address rather than a parent and a
 * child, so there is nothing to check one against the other.
 */
const EXEMPT: Readonly<Record<string, string>> = {};

function readAll(pattern: readonly string[]): { file: string; source: string }[] {
  return globSync([...pattern], { cwd: process.cwd() })
    .filter((f) => !f.endsWith(".test.ts"))
    .map((f) => ({ file: f, source: readFileSync(join(process.cwd(), f), "utf8") }));
}

/** Every route in the tree with at least two path parameters. */
function nestedRoutes(): NestedRoute[] {
  const out: NestedRoute[] = [];
  for (const { file, source } of readAll(ROUTE_GLOB)) {
    const re = /fastify\.(get|post|put|patch|delete)(?:<[^>]*>)?\(\s*\n?\s*"([^"]+)"/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(source)) !== null) {
      const params = [...m[2]!.matchAll(/:(\w+)/g)].map((p) => p[1]!);
      if (params.length < 2) continue;
      const child = params[params.length - 1]!;
      // Only a child that is a row of its own — see the doc comment.
      if (!/[Ii]d$/.test(child)) continue;
      const tail = source.slice(m.index, m.index + 9000);
      const named = /\n {4}([A-Za-z_][\w]*),\n {2}\);/.exec(tail);
      out.push({
        file,
        method: m[1]!.toUpperCase(),
        path: m[2]!,
        parent: params[params.length - 2]!,
        child,
        handler: named?.[1] ?? "<inline>",
      });
    }
  }
  return out;
}

/**
 * Does this body read `name` off the request's parameters?
 *
 * 🔴 Two spellings, because the first version of this check knew only one.
 * `params.entityType` is the obvious one; `const { entityType, id } =
 * request.params` is the one four handlers use, and they were reported as
 * offenders while doing exactly the right thing. A structural check that knows
 * one idiom measures the idiom rather than the property.
 */
function readsParam(body: string, name: string): boolean {
  if (body.includes(`params.${name}`)) return true;
  for (const m of body.matchAll(/const\s*\{([^}]*)\}\s*=\s*request\.params/g)) {
    const named = m[1]!.split(",").map((part) => part.split(":")[0]!.trim());
    if (named.includes(name)) return true;
  }
  return false;
}

/** The body of `export function <name>` / `export async function <name>`. */
function handlerBody(name: string): string | null {
  for (const { source } of readAll(CONTROLLER_GLOB)) {
    const at = new RegExp(`export (?:async )?function ${name}\\b`).exec(source);
    if (!at) continue;
    const end = source.indexOf("\n}\n", at.index);
    return source.slice(at.index, end > 0 ? end : source.length);
  }
  return null;
}

describe("a path that names a parent reads the parent (#946)", () => {
  const routes = nestedRoutes();

  it("finds a non-empty population — the derivation is not silently matching nothing", () => {
    // 🔴 The failure this exists for: a regex that stops matching answers "no
    // offenders" in exactly the same words as a clean tree. Wave 3 lost 78 test
    // files to a glob that matched nothing and exited 0.
    expect(routes.length, "the route scan found no nested id-shaped routes at all").toBeGreaterThan(
      20,
    );
    expect(
      routes.some((r) => r.path.includes("documents/:docId")),
      "the case-document routes #946 is about are not in the population",
    ).toBe(true);
  });

  it("every nested handler mentions its parent parameter", () => {
    const offenders: string[] = [];
    for (const route of routes) {
      if (route.handler in EXEMPT) continue;
      if (route.handler === "<inline>") {
        // Answered in the route file itself; check there instead.
        const source = readFileSync(join(process.cwd(), route.file), "utf8");
        if (!readsParam(source, route.parent)) {
          offenders.push(`${route.method} ${route.path} (inline, ${route.file})`);
        }
        continue;
      }
      const body = handlerBody(route.handler);
      if (body === null) {
        offenders.push(`${route.method} ${route.path} → ${route.handler} (handler not found)`);
        continue;
      }
      if (!readsParam(body, route.parent)) {
        offenders.push(
          `${route.method} ${route.path} → ${route.handler} drops \`${route.parent}\``,
        );
      }
    }

    expect(
      offenders,
      "a handler whose URL names a parent and never reads it — #946's shape. Resolve the child " +
        "WITHIN the parent and refuse with the same 404 an unknown child id gives, or add the " +
        "handler to EXEMPT in this file WITH the reason the two segments are one address.\n" +
        offenders.join("\n"),
    ).toEqual([]);
  });
});
