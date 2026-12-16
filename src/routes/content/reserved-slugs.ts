/**
 * Entry slugs the public content router cannot serve (#959, §6.9 option A).
 *
 * `/content/{typeKey}/filters` is a static segment and `/content/{typeKey}/{slug}`
 * is a parameterised one, and Fastify prefers the static — correctly, or the
 * discovery route would never be reachable at all. The other half was missing:
 * nothing at write time stopped an operator slugging an entry `filters`. It
 * published, the panel read it back, and its canonical address answered a
 * valid-looking JSON document of an unrelated shape. **The failure was silent in
 * both directions** — a successful publish and a successful read of two
 * different documents — which is why a low-impact collision is worth a rule.
 *
 * ## Why the paths are declared here and the router registers FROM them
 *
 * 🔴 The first version derived the set from the route table at boot, through an
 * `onRoute` hook, and made the reader throw while the set was empty so it could
 * not pass vacuously. Both halves were wrong for the same reason: `slugify` is a
 * pure function reached by unit tests, seeds and service-level integration tests
 * that never build an app, and a reservation that needs a booted Fastify is a
 * reservation most of its callers cannot have. It turned 132 green tests red.
 *
 * So the list is declared, the derivation is eager, and drift is made impossible
 * at the other end: {@link assertDeclaredContentRoute} runs from the router's
 * own `onRoute` hook and **fails the process** if a route is registered whose
 * path is not declared here. A static segment cannot reach production without
 * passing through this file — which is what AC2 asked for — and nothing has to
 * boot to read the answer.
 */

/**
 * Every path the public content router declares, exactly as registered.
 *
 * Order is the router's, for reading. The entry read and its sub-paths are what
 * a static segment can shadow, so they are as load-bearing here as the static
 * routes themselves.
 */
export const CONTENT_ROUTE_PATHS: readonly string[] = [
  "/singletons/:key",
  "/:typeKey",
  "/:typeKey/by-url/:urlEncode",
  "/:typeKey/specs/compare",
  "/:typeKey/filters",
  "/:typeKey/:slug",
  "/:typeKey/:slug/breadcrumb",
  "/:typeKey/:slug/case-form",
  "/:typeKey/:slug/depth",
  "/:typeKey/:slug/page",
  "/:typeKey/:slug/preview",
  "/:typeKey/:slug/react",
  "/:typeKey/:slug/related",
  "/:typeKey/:slug/reverse/:relationKey",
  "/:typeKey/:slug/specs",
  "/:typeKey/:slug/ugc-form",
];

const TYPE_PARAM = ":typeKey";
const SLUG_PARAM = ":slug";

/** Does a static route's tail collide with an entry route's tail? */
function tailsCollide(rest: readonly string[], tail: readonly string[]): boolean {
  if (rest.length !== tail.length) return false;
  return rest.every((segment, index) => {
    const other = tail[index]!;
    return segment.startsWith(":") || other.startsWith(":") || segment === other;
  });
}

/**
 * The names a slug may not take, derived from {@link CONTENT_ROUTE_PATHS}.
 *
 * 🔴 "Any static segment where a slug sits" is NOT the rule, because it reserves
 * words nobody needed to lose. Three segments sit there today and only two
 * shadow anything:
 *
 * | route                         | shadows                                                  | reserved |
 * | ----------------------------- | -------------------------------------------------------- | -------- |
 * | `/:typeKey/filters`           | the entry read itself, `/:typeKey/:slug`                  | yes      |
 * | `/:typeKey/by-url/:urlEncode` | every entry sub-path — the parameter swallows `page`, `related`… | yes |
 * | `/:typeKey/specs/compare`     | nothing: no entry sub-route is named `compare`             | **no**   |
 *
 * So an entry may be slugged `specs`, and §6.9's own objection to option A ("A
 * alone leaves an operator refused a legitimate word") does not apply. The rule
 * is a COLLISION between two patterns rather than a property of one: a static
 * segment is reserved when some route beneath it matches some entry route of the
 * same arity, position by position, where a parameter on either side matches
 * anything. The day somebody adds `/:typeKey/:slug/compare`, `specs` starts
 * being reserved without anybody editing this file.
 */
function deriveReserved(paths: readonly string[]): string[] {
  const candidates: { segment: string; rest: string[] }[] = [];
  const entryTails: string[][] = [];

  for (const path of paths) {
    const segments = path.split("/").filter(Boolean);
    const typeAt = segments.indexOf(TYPE_PARAM);
    if (typeAt === -1) continue;
    const slugPosition = segments[typeAt + 1];
    if (slugPosition === undefined) continue;
    if (slugPosition === SLUG_PARAM) {
      entryTails.push(segments.slice(typeAt + 2));
      continue;
    }
    if (slugPosition.startsWith(":")) continue;
    candidates.push({ segment: slugPosition, rest: segments.slice(typeAt + 2) });
  }

  const reserved = new Set<string>();
  for (const candidate of candidates) {
    if (entryTails.some((tail) => tailsCollide(candidate.rest, tail))) {
      reserved.add(candidate.segment);
    }
  }
  return [...reserved].sort();
}

const RESERVED = deriveReserved(CONTENT_ROUTE_PATHS);

/** The reserved names, sorted, for a refusal message and for the guard. */
export function reservedEntrySlugs(): readonly string[] {
  return RESERVED;
}

/** Is this slug a name the public router has taken? */
export function isReservedEntrySlug(slug: string): boolean {
  return RESERVED.includes(slug);
}

/** Test seam — run the derivation over a hypothetical route table. */
export { deriveReserved as deriveReservedEntrySlugsForTests };

/**
 * Refuse to boot if the router registers a path this file does not declare.
 *
 * The one thing that keeps a declared list from going stale, and it is not a
 * test: the process does not start. A static segment added below without a line
 * here would otherwise be a slug an operator can still take, silently, which is
 * the defect this whole file exists for.
 */
export function assertDeclaredContentRoute(url: string, prefix: string): void {
  const path = prefix && url.startsWith(prefix) ? url.slice(prefix.length) || "/" : url;
  if (CONTENT_ROUTE_PATHS.includes(path)) return;
  throw new Error(
    `The content router registered "${path}", which src/routes/content/reserved-slugs.ts does ` +
      "not declare. Add it to CONTENT_ROUTE_PATHS — a static segment that never passes through " +
      "that list is a name an entry can still be slugged, and #959 is what that costs.",
  );
}
