/**
 * The arithmetic behind `test/contract/boot-cost.test.ts` (#1148, M70 T70.0),
 * kept apart from the app build so each failure message can be driven by a
 * small hand-made input as well as by the real app.
 *
 * Two things are counted while the app is built, and neither is a duration:
 *
 * - **Serializer pairs.** Every response schema a route declares (one per
 *   status, one per content type) is compiled by `fast-json-stringify`'s
 *   `build()`, and that build is handed a set of shared ("external") schemas.
 *   It validates and indexes every one of them, with no cache between builds.
 *   A pair is one external handed to one build, and the pairs are the work.
 * - **Routes per prefix.** What each route plugin registered, keyed by the
 *   prefix it was registered under. A plugin registered a second time under a
 *   different prefix is a whole second copy of its routes, and Fastify says
 *   nothing, because no path collides.
 */

/** One `fast-json-stringify` build, as the instrument saw it. */
export interface SerializerBuild {
  /** The response schema being compiled — the object the route declared. */
  root: object;
  /** The ids of the shared schemas the build was handed, in the order handed. */
  externals: string[];
}

/** A route as Fastify's `onRoute` hook hands it over. */
export interface RecordedRoute {
  method: string | string[];
  url: string;
  prefix?: string;
  schema?: { summary?: string; response?: Record<string, unknown> };
}

// ── Serializer pairs ────────────────────────────────────────────────────────

/** How many pairs each shared schema accounts for: the pin's members. */
export function pairsByExternal(builds: readonly SerializerBuild[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const build of builds) {
    for (const id of build.externals) counts[id] = (counts[id] ?? 0) + 1;
  }
  return sortedRecord(counts);
}

export function totalPairs(builds: readonly SerializerBuild[]): number {
  return builds.reduce((sum, build) => sum + build.externals.length, 0);
}

/**
 * Every response schema a route declared, as the objects Fastify compiles: a
 * status with `content` compiles one schema per media type.
 */
export function declaredResponseSchemas(routes: readonly RecordedRoute[]): object[] {
  const out: object[] = [];
  for (const route of routes) {
    const response = route.schema?.response;
    if (!response) continue;
    for (const declared of Object.values(response)) {
      if (declared === null || typeof declared !== "object") continue;
      const content = (declared as { content?: Record<string, { schema?: unknown }> }).content;
      if (content) {
        for (const media of Object.values(content)) {
          if (media.schema && typeof media.schema === "object") out.push(media.schema);
        }
      } else {
        out.push(declared);
      }
    }
  }
  return out;
}

/** The pin the pair count is held to, and the members it was taken from. */
export interface PairPin {
  pinnedOn: string;
  /** The count when it was pinned. The sum of `members`, by construction. */
  pairs: number;
  /** The count the guard fails above. */
  ceiling: number;
  members: Record<string, number>;
}

/**
 * The failure message for a pair count above its ceiling, or `null` when it is
 * at or under it. It names the count and the pin, lists what moved per shared
 * schema — so a rise in one and a fall in another cannot hide inside a total —
 * and says what usually causes it.
 */
export function pairCeilingFailure(
  observed: { pairs: number; builds: number; members: Record<string, number> },
  pin: PairPin,
): string | null {
  if (observed.pairs <= pin.ceiling) return null;
  const moved: string[] = [];
  for (const id of [
    ...new Set([...Object.keys(pin.members), ...Object.keys(observed.members)]),
  ].sort()) {
    const before = pin.members[id] ?? 0;
    const after = observed.members[id] ?? 0;
    if (before !== after) moved.push(`  ${id}: ${before} → ${after} (${signed(after - before)})`);
  }
  const perBuild = observed.builds === 0 ? 0 : observed.pairs / observed.builds;
  return [
    `Building the app handed ${observed.pairs} (route, shared schema) pairs to the response ` +
      `serializer, against a pin of ${pin.ceiling} (${pin.pairs} on ${pin.pinnedOn}, plus headroom).`,
    `That is ${perBuild.toFixed(2)} shared schemas per serializer build, over ${observed.builds} builds.`,
    "What moved, per shared schema (pinned → now):",
    ...(moved.length > 0
      ? moved
      : ["  (nothing per schema: the count grew with no member changing)"]),
    "",
    "The usual cause is that every route is being handed the WHOLE shared-schema bucket again:",
    "`schemaController.compilersFactory.buildSerializer` is missing from `src/app.ts`, or",
    "`buildNarrowedSerializer` stopped narrowing. That is #1133, and it doubled `buildApp()`.",
    "If instead the growth is routes that really do reference these schemas, it is legitimate:",
    "re-pin `SERIALIZER_PAIRS` in `test/contract/boot-cost.test.ts` with today's members and date.",
  ].join("\n");
}

// ── Routes per prefix ───────────────────────────────────────────────────────

/**
 * The routes a plugin declared. Fastify adds a `HEAD` twin for every `GET`
 * (`exposeHeadRoutes`), and a twin is not something anyone registered.
 */
export function declaredRoutes<R extends RecordedRoute>(routes: readonly R[]): R[] {
  return routes.filter((route) => route.method !== "HEAD");
}

export function routesByPrefix(routes: readonly RecordedRoute[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const route of declaredRoutes(routes)) {
    const prefix = route.prefix ?? "";
    counts[prefix] = (counts[prefix] ?? 0) + 1;
  }
  return sortedRecord(counts);
}

/**
 * The routes each unit's manifest declared (M70 T70.4 AC5). `ownerOf` names the
 * unit; a route no group declared, a plugin's own, counts as `(plugin)`.
 */
export function routesByOwner(
  routes: readonly RecordedRoute[],
  ownerOf: (route: RecordedRoute) => string | undefined,
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const route of declaredRoutes(routes)) {
    const owner = ownerOf(route) ?? "(plugin)";
    counts[owner] = (counts[owner] ?? 0) + 1;
  }
  return sortedRecord(counts);
}

/** Each difference between the pinned and the observed routes per prefix (or module), as a line. */
export function routeCountDifferences(
  pinned: Record<string, number>,
  observed: Record<string, number>,
  noun: "prefix" | "module" = "prefix",
): string[] {
  const lines: string[] = [];
  for (const prefix of [...new Set([...Object.keys(pinned), ...Object.keys(observed)])].sort()) {
    const before = pinned[prefix];
    const after = observed[prefix];
    const shown = JSON.stringify(prefix);
    if (before === undefined) {
      lines.push(`${shown}: ${after} routes under a ${noun} the pin does not know`);
    } else if (after === undefined) {
      lines.push(`${shown}: pinned at ${before}, and nothing is registered under it now`);
    } else if (before !== after) {
      lines.push(`${shown}: pinned at ${before}, now ${after} (${signed(after - before)})`);
    }
  }
  return lines;
}

/** A route as the plugin wrote it: method, path below the prefix, and summary. */
function localSignature(route: RecordedRoute): string {
  const method = ([] as string[]).concat(route.method).join(",");
  const prefix = route.prefix ?? "";
  const local = route.url.startsWith(prefix) ? route.url.slice(prefix.length) : route.url;
  return `${method} ${local || "/"} — ${route.schema?.summary ?? ""}`;
}

export interface DuplicatedPlugin {
  /** The two prefixes, in sort order. */
  prefixes: [string, string];
  /** The routes both serve: method, path below the prefix, summary. */
  shared: string[];
}

/**
 * Prefixes serving the same routes as another prefix: every one of either's
 * routes, or at least two, with the same method, the same path below the prefix
 * and the same summary. That is one plugin registered twice.
 *
 * One shared route is not enough, and the live app shows why: `/me/cases` and
 * `/admin/cases` each serve the same document download, written once and
 * mounted in both. A plugin registered twice shares ALL of its routes.
 *
 * Which of the two is the copy cannot be read off the routes; the per-prefix
 * pin can, because the copy is the prefix it does not know.
 */
export function duplicatedPlugins(routes: readonly RecordedRoute[]): DuplicatedPlugin[] {
  const byPrefix = new Map<string, Set<string>>();
  for (const route of declaredRoutes(routes)) {
    const prefix = route.prefix ?? "";
    let set = byPrefix.get(prefix);
    if (!set) byPrefix.set(prefix, (set = new Set()));
    set.add(localSignature(route));
  }
  const prefixes = [...byPrefix.keys()].sort();
  const found: DuplicatedPlugin[] = [];
  for (const [i, a] of prefixes.entries()) {
    for (const b of prefixes.slice(i + 1)) {
      const setA = byPrefix.get(a)!;
      const setB = byPrefix.get(b)!;
      const shared = [...setA].filter((signature) => setB.has(signature)).sort();
      const whollyContained = shared.length === setA.size || shared.length === setB.size;
      if (shared.length >= 2 || (shared.length > 0 && whollyContained)) {
        found.push({ prefixes: [a, b], shared });
      }
    }
  }
  return found;
}

/**
 * The route that accounts for the most pairs: its response schemas' builds,
 * with its `HEAD` twin's (the twin compiles the same schema objects). A schema
 * object several routes share is split evenly between them.
 */
export function heaviestRouteShare(
  routes: readonly RecordedRoute[],
  builds: readonly SerializerBuild[],
): { route: string; pairs: number } {
  const pairsByRoot = new Map<object, number>();
  for (const build of builds) {
    pairsByRoot.set(build.root, (pairsByRoot.get(build.root) ?? 0) + build.externals.length);
  }
  const declared = declaredRoutes(routes).map((route) => ({
    route,
    schemas: new Set(declaredResponseSchemas([route])),
  }));
  const users = new Map<object, number>();
  for (const { schemas } of declared) {
    for (const schema of schemas) users.set(schema, (users.get(schema) ?? 0) + 1);
  }
  let heaviest = { route: "(no route)", pairs: 0 };
  for (const { route, schemas } of declared) {
    let pairs = 0;
    for (const schema of schemas) pairs += (pairsByRoot.get(schema) ?? 0) / users.get(schema)!;
    if (pairs > heaviest.pairs) {
      const method = ([] as string[]).concat(route.method).join(",");
      heaviest = { route: `${method} ${route.url}`, pairs: Math.ceil(pairs) };
    }
  }
  return heaviest;
}

// ── shared ──────────────────────────────────────────────────────────────────

function sortedRecord(record: Record<string, number>): Record<string, number> {
  return Object.fromEntries(
    Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

function signed(n: number): string {
  return n > 0 ? `+${n}` : String(n);
}
