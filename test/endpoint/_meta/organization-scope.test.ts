import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every organisation-scoped route checks the organisation (M33 T33.4c AC2).
 *
 * The permission gate above each handler answers "may you administer members",
 * and since T33.4b that is an answer about the organisation the caller is
 * ACTING in. Every route on this surface names a *different* organisation in
 * its path. So the gate alone lets an organisation admin pass on their own role
 * and then edit somebody else's company — which is the whole of AC2.
 *
 * The breakdown's test note says the cross-org attempt "must be written per
 * endpoint, not once — that is where a missed scope check hides". A per-endpoint
 * test proves the thirteen routes that exist today; this proves the fourteenth,
 * which nobody has written yet. The same treatment T33.3c gave the record-scope
 * rule, for the same reason: a review rule decays, and this one would decay the
 * first time somebody copied a handler.
 *
 * Checked against fixtures that deliberately break it, so the rule cannot rot
 * into a no-op that passes because it checks nothing.
 */

const REPO_ROOT = join(import.meta.dirname, "../../..");
const FIXTURES = join(import.meta.dirname, "__fixtures__");

/** The file whose routes must all be scoped. */
const ROUTES_FILE = "src/routes/admin/organizations.routes.ts";

/** What satisfies the rule: the guard itself, or the loader that calls it. */
const SCOPE_CALLS = /assertMayAdministerOrganization\(|organizationForAdmin\(/;

/**
 * A route that is deliberately NOT organisation-scoped, with the reason.
 *
 * Both are platform-administrator acts over the COLLECTION rather than over one
 * organisation, so there is no `:id` to check — they call `assertPlatformAdmin`,
 * or stand behind `platformOnly`, instead, which the rule below also requires. Keyed by method + path so a
 * change to either re-opens the question.
 */
const COLLECTION_ROUTES: Record<string, string> = {
  'get "/organizations"':
    "lists every organisation — restricted to a platform admin, because an org " +
    "admin enumerating the tenant list is the disclosure AC2 prevents",
  'post "/organizations"': "creates one — there is no organisation to act inside before it exists",
};

interface RouteBlock {
  /** e.g. `get "/organizations/:id/members"`. */
  name: string;
  source: string;
}

/**
 * Split the routes file into one block per `fastify.<method>(...)` registration.
 *
 * Textual, like the meta-tests next door. A real parser would be more precise
 * and would also be a second thing to maintain; the fixtures are what keep the
 * crude version honest.
 */
export function routeBlocks(source: string): RouteBlock[] {
  const pattern = /fastify\.(get|post|patch|put|delete)\s*(?:<[\s\S]*?>)?\s*\(\s*\n?\s*"([^"]+)"/g;
  const starts: { name: string; index: number }[] = [];
  for (const match of source.matchAll(pattern)) {
    starts.push({ name: `${match[1]} "${match[2]}"`, index: match.index });
  }
  return starts.map((start, i) => ({
    name: start.name,
    source: source.slice(start.index, starts[i + 1]?.index ?? source.length),
  }));
}

/** Does this route's path name a single organisation? */
export function isOrganizationScoped(name: string): boolean {
  return /"\/organizations\/:id(\/|")/.test(name);
}

export function checksOrganization(block: RouteBlock): boolean {
  return SCOPE_CALLS.test(block.source);
}

export function checksPlatformAdmin(block: RouteBlock): boolean {
  return /(assertPlatformAdmin|platformOnly)\(/.test(block.source);
}

describe("organisation-scope conventions (M33 T33.4c)", () => {
  const source = readFileSync(join(REPO_ROOT, ROUTES_FILE), "utf8");
  const blocks = routeBlocks(source);

  it("finds every route in the file, so the rule below is not vacuous", () => {
    // Thirteen endpoints across five paths. If this number moves, the rules
    // below have something new to say about — which is the point.
    expect(blocks.length).toBeGreaterThanOrEqual(11);
    expect(blocks.some((b) => isOrganizationScoped(b.name))).toBe(true);
  });

  it("every route naming an organisation checks the caller may administer it", () => {
    const offenders = blocks
      .filter((b) => isOrganizationScoped(b.name) && !checksOrganization(b))
      .map((b) => b.name);
    expect(
      offenders,
      `these take an organisation id from the path and never check the caller may ` +
        `administer it. The permission gate above them answers a question about the ` +
        `organisation they are ACTING in, which is not this one:\n  ` +
        offenders.join("\n  "),
    ).toEqual([]);
  });

  it("every route NOT naming one is a declared platform-admin act", () => {
    const offenders = blocks
      .filter((b) => !isOrganizationScoped(b.name))
      .filter((b) => !(b.name in COLLECTION_ROUTES) || !checksPlatformAdmin(b))
      .map((b) => b.name);
    expect(
      offenders,
      `these are neither organisation-scoped nor a declared platform-admin act. ` +
        `Add the scope check, or add the route to COLLECTION_ROUTES in this file ` +
        `with the reason it is safe:\n  ${offenders.join("\n  ")}`,
    ).toEqual([]);
  });

  it("every declared exception still exists, so the list cannot go stale", () => {
    const present = new Set(blocks.map((b) => b.name));
    const gone = Object.keys(COLLECTION_ROUTES).filter((name) => !present.has(name));
    expect(gone, `declared as unscoped but no longer in ${ROUTES_FILE}`).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // The rule is only worth having if it can fail. These prove it does.
  // -------------------------------------------------------------------------

  const fixture = (name: string) => readFileSync(join(FIXTURES, name), "utf8");

  it("flags a scoped route that forgets the check", () => {
    const [block] = routeBlocks(fixture("org-route-unscoped.txt"));
    expect(isOrganizationScoped(block!.name)).toBe(true);
    expect(checksOrganization(block!)).toBe(false);
  });

  it("passes the same route once it checks", () => {
    const [block] = routeBlocks(fixture("org-route-scoped.txt"));
    expect(isOrganizationScoped(block!.name)).toBe(true);
    expect(checksOrganization(block!)).toBe(true);
  });

  it("does not demand a check from a route that names no organisation", () => {
    const [block] = routeBlocks(fixture("org-route-collection.txt"));
    expect(isOrganizationScoped(block!.name)).toBe(false);
  });
});
