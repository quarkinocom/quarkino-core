import type { ExistingWork } from "./existing-work.js";
import type { EndpointRow } from "./lib.js";

/**
 * The bundle map (M30 T30.7) — how 404 endpoints are cut into units of work
 * that 2–3 sessions can execute in parallel worktrees without colliding.
 *
 * ## Why the map is a program and not a list
 *
 * Writing 404 endpoint ids into the milestone document by hand would have
 * produced the same problem T30.3 solved for `INVENTORY.md`: a file that every
 * parallel session wants to edit and that silently drifts from the real
 * surface. So a bundle claims endpoints by **rule** — an area, narrowed by path
 * prefixes — and the checklist a reviewer reads is derived from the live
 * OpenAPI document.
 *
 * The consequence worth stating: if someone adds an endpoint that no bundle
 * claims, `resolveBundles` reports it as orphaned and the check fails. A new
 * endpoint cannot quietly escape the QA programme, which is the whole point of
 * doing the cut mechanically.
 *
 * Kept pure — no filesystem, no app boot — so the coverage and disjointness
 * rules are unit-testable against stub rows.
 */

/** Lanes are ownership groups. Bundles in different lanes may run concurrently. */
export const LANES = {
  L1: "public-read",
  L2: "storefront-commerce",
  L3: "identity",
  L4: "member-services",
  L5: "content-back-office",
  L6: "commerce-back-office",
  L7: "platform-back-office",
} as const;

export type LaneId = keyof typeof LANES;

export interface BundleDef {
  /** `T30.8` — the task id in the breakdown and the GitLab issue title. */
  id: string;
  title: string;
  lane: LaneId;
  phase: 1 | 2 | 3;
  effort: "S" | "M" | "L";
  /** Areas (OpenAPI tags) this bundle claims. */
  areas: string[];
  /** Narrow the area claim to endpoints whose path starts with one of these. */
  include?: string[];
  /** Hand these path prefixes to a sibling bundle in the same area. */
  exclude?: string[];
  /** Claim individual endpoints by id, overriding any area claim elsewhere. */
  ids?: string[];
  /** Route files that serve this bundle — the surface a concurrent lane must not touch. */
  routes: string[];
  /** Why these endpoints are one unit of work. */
  focus: string;
  /** Scenarios that are specific to this bundle, on top of the inherited contract. */
  extraAcs: string[];
  /**
   * Personas, when the derivation gets this bundle wrong.
   *
   * `personaEmoji`'s doc comment has described this override since the field
   * was designed; the field itself was never added, so the escape hatch it
   * promises did not exist (M52 T52.6). The case that needed it: a bundle whose
   * endpoints are all PUBLIC and whose entire specification is a security
   * requirement — the derivation adds 🔒 for a GUARDED endpoint, which is the
   * opposite reading. A lane letter cannot express it either, because the
   * letter is a semantic ownership group and inventing one silently opts the
   * bundle out of the lenses the letter carries.
   *
   * Additive to the derivation, never a replacement: an override that could
   * REMOVE a persona would be a way to quietly drop the security lens, which is
   * the failure this field exists to prevent one instance of.
   */
  personas?: string[];
}

export interface Assignment {
  bundle: BundleDef;
  endpoints: EndpointRow[];
}

export interface ResolveResult {
  assignments: Assignment[];
  /** Endpoints no bundle claims — the map is incomplete. */
  orphans: string[];
  /** Endpoints more than one bundle claims, with the claimants. */
  duplicates: { id: string; bundles: string[] }[];
}

const startsWithSegment = (path: string, prefix: string): boolean =>
  path === prefix || path.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`);

/** Does this bundle's area/prefix rule claim the endpoint? (Ignores `ids`.) */
function ruleClaims(bundle: BundleDef, row: EndpointRow): boolean {
  if (!bundle.areas.includes(row.area)) return false;
  if (bundle.include && !bundle.include.some((p) => startsWithSegment(row.path, p))) return false;
  if (bundle.exclude?.some((p) => startsWithSegment(row.path, p))) return false;
  return true;
}

/**
 * Assign every endpoint to exactly one bundle.
 *
 * An explicit `ids` claim wins over every area rule — that is how a single
 * endpoint gets moved to the bundle it actually belongs with (`GET /settings/`
 * reads as infrastructure, not as an account surface) without carving a
 * one-element area out of the tag vocabulary. Two explicit claims on the same
 * endpoint are still a conflict, because then nobody decided.
 */
export function resolveBundles(rows: EndpointRow[], bundles: BundleDef[]): ResolveResult {
  const byBundle = new Map<string, EndpointRow[]>(bundles.map((b) => [b.id, []]));
  const orphans: string[] = [];
  const duplicates: { id: string; bundles: string[] }[] = [];

  for (const row of rows) {
    const claimed = bundles.filter((b) => b.ids?.includes(row.id));
    const owners = claimed.length > 0 ? claimed : bundles.filter((b) => ruleClaims(b, row));

    if (owners.length === 0) {
      orphans.push(row.id);
      continue;
    }
    if (owners.length > 1) {
      duplicates.push({ id: row.id, bundles: owners.map((b) => b.id) });
      continue;
    }
    // Exactly one owner here: the zero and the many cases both `continue`d above.
    byBundle.get(owners[0]!.id)?.push(row);
  }

  return {
    assignments: bundles.map((bundle) => ({
      bundle,
      endpoints: byBundle.get(bundle.id) ?? [],
    })),
    orphans,
    duplicates,
  };
}

export interface RouteCollision {
  route: string;
  bundles: string[];
  lanes: LaneId[];
}

/**
 * Route files claimed by bundles in **different** lanes.
 *
 * This is the collision that actually costs anything: two lanes are two
 * worktrees editing the same file at the same time. Bundles inside one lane run
 * one after another on one branch, so they may share a file freely — an earlier
 * draft of T30.7's AC2 asked for disjointness *within* a lane, which protects
 * the case that was never at risk and leaves the real one unchecked. Corrected
 * here and in the milestone document rather than implemented as written.
 */
export function crossLaneRouteCollisions(bundles: BundleDef[]): RouteCollision[] {
  const byRoute = new Map<string, BundleDef[]>();
  for (const bundle of bundles) {
    for (const route of bundle.routes) {
      const list = byRoute.get(route) ?? [];
      list.push(bundle);
      byRoute.set(route, list);
    }
  }
  const collisions: RouteCollision[] = [];
  for (const [route, claimants] of byRoute) {
    const lanes = [...new Set(claimants.map((b) => b.lane))];
    if (lanes.length > 1) {
      collisions.push({ route, bundles: claimants.map((b) => b.id), lanes });
    }
  }
  return collisions.sort((a, b) => a.route.localeCompare(b.route));
}

/** Structural problems in the map itself, independent of any spec. */
export function validateBundleDefs(bundles: BundleDef[]): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const bundle of bundles) {
    if (seen.has(bundle.id)) problems.push(`${bundle.id}: duplicate bundle id`);
    seen.add(bundle.id);
    if (!/^T30\.\d+$/.test(bundle.id)) problems.push(`${bundle.id}: id must look like "T30.12"`);
    if (bundle.routes.length === 0) problems.push(`${bundle.id}: declares no route file`);
    if (bundle.extraAcs.length === 0) {
      problems.push(`${bundle.id}: needs at least one bundle-specific acceptance criterion`);
    }
    if (!bundle.focus.trim()) problems.push(`${bundle.id}: needs a focus sentence`);
  }
  return problems;
}

/**
 * Bundles outside the 5–10 endpoint band.
 *
 * Under-sized is a warning, not an error: a few genuinely distinct classes
 * (the three signed machine webhooks) have nothing to merge with, and padding
 * them with unrelated endpoints would make a worse unit of work than a small
 * one. Over-sized is an error — the cap exists because a bundle cut too large
 * silently becomes a week-long task.
 */
export function sizeWarnings(assignments: Assignment[]): string[] {
  const notes: string[] = [];
  for (const { bundle, endpoints } of assignments) {
    if (endpoints.length === 0) notes.push(`${bundle.id}: claims no endpoint at all`);
    else if (endpoints.length > 10) {
      notes.push(`${bundle.id}: ${endpoints.length} endpoints — over the cap of 10, split it`);
    } else if (endpoints.length < 5) {
      notes.push(`${bundle.id}: ${endpoints.length} endpoints — under the floor of 5 (justify it)`);
    }
  }
  return notes;
}

// ---------------------------------------------------------------------------
// Rendering the breakdown sections
// ---------------------------------------------------------------------------

export const BUNDLE_SECTION_START = "<!-- BEGIN GENERATED BUNDLES -->";
export const BUNDLE_SECTION_END = "<!-- END GENERATED BUNDLES -->";

const laneLabel = (lane: LaneId) => `${lane} ${LANES[lane]}`;

/**
 * The personas a bundle carries, as the emoji `personasFrom` in
 * `scripts/gitlab/parse-breakdown.mjs` reads to derive `persona::*` labels.
 *
 * Derived rather than hand-listed 57 times, because the rules are genuinely
 * mechanical: every bundle is QA and API work; anything with a guarded endpoint
 * is security work; the two commerce lanes move money. An explicit `personas`
 * on a bundle overrides the derivation when the shape is unusual.
 */
function personaEmoji({ bundle, endpoints }: Assignment): string[] {
  const emoji = new Set(["🧪", "🌐"]);
  if (bundle.lane === "L3" || endpoints.some((e) => e.auth !== "public")) emoji.add("🔒");
  if (bundle.lane === "L2" || bundle.lane === "L6") emoji.add("💰");
  if (bundle.lane === "L5") emoji.add("🌍");
  for (const persona of bundle.personas ?? []) emoji.add(persona);
  return [...emoji];
}

const PERSONA_NAME: Record<string, string> = {
  "🧪": "QA",
  "🌐": "API",
  "🔒": "Security",
  "💰": "Finance",
  "🌍": "i18n",
};

/**
 * What already exists for this milestone's surface, so a bundle section can
 * state its starting point instead of asserting one.
 *
 * Both halves are read from disk by the caller: the scenario documents that
 * exist, and the test files that reach each path. See `existing-work.ts` for
 * what "reaches" means and what it deliberately does not.
 */
export interface ExistingWorkView {
  /** Endpoint ids that already have a scenario document. */
  documented: ReadonlySet<string>;
  /** Endpoint path → the files that reach it. Absent means nothing does. */
  byPath: ReadonlyMap<string, ExistingWork>;
}

/**
 * 🔴 The `Current state` line, derived (2026-09-09).
 *
 * It used to read "N endpoints, none of which has a scenario document or an
 * endpoint test yet" — a sentence true on the day the map was cut and printed
 * unchanged for nine milestones afterwards. It sent T30.8 to re-test three
 * endpoints that were already covered. Nothing here is claimed that is not
 * counted.
 */
function currentState(assignment: Assignment, work: ExistingWorkView): string {
  const { bundle, endpoints } = assignment;
  const head = `Phase ${bundle.phase} · lane ${laneLabel(bundle.lane)} · ${endpoints.length} endpoints.`;

  const documented = endpoints.filter((e) => work.documented.has(e.id)).length;
  const docs =
    documented === 0
      ? "None has a scenario document yet."
      : documented === endpoints.length
        ? "Every one already has a scenario document."
        : `${documented} of them already have a scenario document.`;

  return `${head} ${docs}`;
}

/**
 * What the suite already reaches of a bundle: `npm run gen:bundles -- --reach`
 * prints it, and the document does not carry it.
 *
 * It was part of the `Current state` line until 2026-12-25. Counted from the
 * test files, it made any new test able to turn the document stale, so a pull
 * request that was right on its own was refused in the merge queue because the
 * one before it had added a test. Asked for when a bundle is taken up, it is
 * also never older than the question.
 */
export function reachOf(assignment: Assignment, work: ExistingWorkView): string {
  const { endpoints } = assignment;
  let inTree = 0;
  let elsewhere = 0;
  for (const endpoint of endpoints) {
    const found = work.byPath.get(endpoint.path);
    if (!found) continue;
    if (found.endpointTests.length > 0) inTree += 1;
    else elsewhere += 1;
  }
  const untouched = endpoints.length - inTree - elsewhere;

  if (inTree + elsewhere === 0) {
    return "No test file in the suite reaches any of them — this bundle writes the first.";
  }

  const reached = [
    inTree > 0 ? `${inTree} already reached by a test under \`test/endpoint/\`` : "",
    elsewhere > 0 ? `${elsewhere} reached only from elsewhere in the suite` : "",
    untouched > 0 ? `${untouched} reached by nothing` : "",
  ].filter(Boolean);

  // Deliberately short: what this bundle still owes is § _The bundle contract_,
  // stated once. Repeating it 124 times is how a generated document stops being
  // read at all.
  // 🔴 "Reached" is what is measured and "covered" is what a reader hears.
  // `reachedBy` is a URL-literal match inside a file that drives the app, so a
  // sweep asserting one thing about many routes — an impersonation denylist, an
  // ordering check — reaches every path it names and exercises none of their
  // behaviour. T30.15's line said six of its nine were "already reached by a
  // test under test/endpoint/"; the only such file enumerates those routes to
  // prove a support session is refused on them. True, and read as "already
  // done" by a lane that then has to go and disprove it. The qualifier costs
  // one clause and is printed 124 times.
  return (
    `${sentenceJoin(reached)} — read those before writing new files. ` +
    `Reaching a path is not covering it: a sweep that asserts one thing about many routes reaches ` +
    `every route it names.`
  );
}

/** `a`, `a and b`, `a, b and c` — the counts read as prose, not as a list. */
function sentenceJoin(parts: string[]): string {
  if (parts.length <= 1) return parts[0] ?? "";
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/**
 * One task section, in the shape the `milestone-breakdown` template mandates —
 * `Goal / why`, `Personas`, `Affected files (likely)`, `Sub-tasks`,
 * `Acceptance Criteria (AC)`, `Definition of Done (DoD)`. The field names are
 * load-bearing: `scripts/gitlab/create-issues.mjs` parses them into the issue
 * body and `lintTask` warns on anything missing, so a bundle rendered with
 * prettier-looking headings would generate half-empty issues.
 */
function renderBundle(assignment: Assignment, work: ExistingWorkView): string {
  const { bundle, endpoints } = assignment;
  const checklist = endpoints.map((e) => `- [ ] \`${e.id}\``).join("\n");
  const acs = bundle.extraAcs.map((ac, i) => `${i + 1}. ${ac}`).join("\n");
  const routes = bundle.routes.map((r) => `\`${r}\``).join(" · ");
  const personas = personaEmoji(assignment)
    .map((e) => `${e} ${PERSONA_NAME[e]}`)
    .join(" · ");

  return `### ${bundle.id} — ${bundle.title} \`effort:${bundle.effort}\` · deps: T30.6

**Goal / why:** ${bundle.focus}

**Personas:** ${personas}

**Current state:** ${currentState(assignment, work)}

**Target state:** every endpoint below has a scenario document satisfying § _The scenario contract_, a test file under \`test/endpoint/\`, and either a bench record or a stated \`not-benchable\` reason.

**Affected files (likely):** ${routes} — plus new files under \`test/endpoint/\`, \`docs/endpoints/scenarios/\` and \`docs/endpoints/perf/\`.

**Sub-tasks:**

${checklist}

**Acceptance Criteria (AC):**

The whole of § _The bundle contract_ (B-AC1 … B-AC7) applies to every endpoint above and is not
repeated here. On top of it, this bundle must show:

${acs}

**Definition of Done (DoD):**

- [ ] § _The bundle contract_ B-DoD satisfied: full green gate, branch pushed, MR opened with this issue linked.
- [ ] Every acceptance criterion above verified by a named test, or skipped with a linked issue.
- [ ] \`npm run gen:inventory\` re-run leaves this bundle's rows complete and produces no further diff.
- [ ] No file outside lane ${bundle.lane} was touched (§ _Parallel execution policy_ rule 2).

**Test notes:** work through § _The scenario contract_ class by class; use the T30.6 kit
(\`asAdmin\`, \`expectPersisted\`, \`describeCrud\`) rather than re-deriving the setup per file.

**Risks / edge cases:** a 2xx is not proof — every write needs its round-trip; a scenario that only
passes because a fixture happens to be present is worse than no scenario.
`;
}

function renderLaneTable(assignments: Assignment[]): string {
  const lanes = new Map<LaneId, { bundles: number; endpoints: number; phases: Set<number> }>();
  for (const { bundle, endpoints } of assignments) {
    const entry = lanes.get(bundle.lane) ?? { bundles: 0, endpoints: 0, phases: new Set<number>() };
    entry.bundles += 1;
    entry.endpoints += endpoints.length;
    entry.phases.add(bundle.phase);
    lanes.set(bundle.lane, entry);
  }
  const rows = [...lanes.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(
      ([lane, e]) =>
        `| ${laneLabel(lane)} | ${[...e.phases].sort().join(", ")} | ${e.bundles} | ${e.endpoints} |`,
    );
  return ["| Lane | Phase(s) | Bundles | Endpoints |", "| --- | --- | --- | --- |", ...rows].join(
    "\n",
  );
}

/** The generated block: a lane summary, then one section per bundle, phase by phase. */
export function renderBundleSections(assignments: Assignment[], work: ExistingWorkView): string {
  const total = assignments.reduce((sum, a) => sum + a.endpoints.length, 0);
  const parts: string[] = [
    BUNDLE_SECTION_START,
    "",
    "<!-- Generated by `npm run gen:bundles` from scripts/endpoint-inventory/bundle-map.ts.",
    "     Do not hand-edit between the markers: `npm run gen:bundles -- --check` fails on drift,",
    "     and the endpoint checklists are derived from the live OpenAPI document. -->",
    "",
    "## Phases 1–3 — the bundles",
    "",
    `**${assignments.length} bundles · ${total} endpoints · ${new Set(assignments.map((a) => a.bundle.lane)).size} lanes.**`,
    "Every bundle inherits § _The bundle contract_ and § _Parallel execution policy_.",
    "",
    renderLaneTable(assignments),
    "",
  ];

  for (const phase of [1, 2, 3] as const) {
    const inPhase = assignments.filter((a) => a.bundle.phase === phase);
    if (inPhase.length === 0) continue;
    const endpoints = inPhase.reduce((sum, a) => sum + a.endpoints.length, 0);
    parts.push(
      `---`,
      ``,
      `## Phase ${phase} bundles — ${inPhase.length} bundles, ${endpoints} endpoints`,
      ``,
    );
    for (const assignment of inPhase) parts.push(renderBundle(assignment, work), "---", "");
  }

  parts.push(BUNDLE_SECTION_END);
  return parts.join("\n");
}

/** Replace the generated block in the milestone document, leaving the rest alone. */
export function spliceBundleSections(document: string, block: string): string {
  const start = document.indexOf(BUNDLE_SECTION_START);
  const end = document.indexOf(BUNDLE_SECTION_END);
  if (start === -1 || end === -1 || end < start) {
    throw new Error(
      `milestone document has no generated-bundle block; add\n${BUNDLE_SECTION_START}\n${BUNDLE_SECTION_END}\nwhere the bundles belong`,
    );
  }
  return document.slice(0, start) + block + document.slice(end + BUNDLE_SECTION_END.length);
}
