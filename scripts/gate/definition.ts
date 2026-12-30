/**
 * The gate, defined once (#698).
 *
 * ## What went wrong
 *
 * The gate lived in three places that could disagree: the CI file, the lane
 * playbook, and whatever each session had in its head. The documented list said
 * six commands; CI ran eight; two of them, `spec:diff` among them, had reached
 * CI and nothing else, and it took a pipeline going red for anybody to
 * notice — which is not a discovery, it is the absence of one until the cost
 * was paid.
 *
 * Every command a change must pass is listed here, exactly once, with WHERE it
 * runs and WHY it runs there.
 *
 * ## Where matters, and a definition that ignored it would look simpler
 *
 * These steps genuinely do not all run in the same places, and flattening that
 * would be a regression wearing a simplification's clothes:
 *
 * - `format:check` is **local only**. CI does not run it and should not: the
 *   fix is `npm run format`, which is a local edit, and failing a pipeline over
 *   whitespace costs fifteen minutes to say what a local run says instantly.
 * - `npm test` is **sharded** in CI — two jobs, each with its own Postgres and
 *   Redis — and whole locally. The command differs, so the definition carries
 *   both forms rather than pretending one is the other.
 * - The generator checks and the static steps run on **node 1 only**. Each
 *   answers a question about the WHOLE tree, which no shard has a partial view
 *   of, and most `gen:*:check` steps boot the app: running them per-shard would
 *   be the same answer at twice the cost.
 * - `spec:diff` runs only where `CI_MERGE_REQUEST_DIFF_BASE_SHA` exists, which
 *   is the only place the question means anything — on `main` there is nothing
 *   to compare against.
 * - `deps:check` is static and runs on every pipeline (M76 T76.1). It reads the
 *   merge base's ratchet where there is one, fetching the commit itself when
 *   the clone is too shallow, and says so when it cannot.
 * - `db:check` is a group of its own, on node 1, on EVERY pipeline (M73 T73.3).
 *   In the `contract` group it would have run only on merge requests, never on
 *   `main`, and been read as part of `spec:diff`'s question.
 *
 * ## The chain is load-bearing
 *
 * `gen:inventory:check` → `gen:bundles:check` → `gen:collection:check` run in
 * that order, joined by `&&`, because a downstream generator reads what an
 * upstream one wrote and **succeeds on stale input**. Running them
 * independently would produce a green from a generator that answered a question
 * about yesterday's tree. `chained: true` records that, and the runner honours
 * it by stopping at the first failure in the group.
 */

export type GateGroup = "static" | "generators" | "contract" | "database" | "suite";

export interface GateStep {
  /** The npm script, which is also the id used in messages. */
  id: string;
  /** How it is invoked locally. */
  local: string | null;
  /** How it is invoked in CI, or null when CI does not run it. */
  ci: string | null;
  group: GateGroup;
  /** CI runs it on the first shard only (a question about the whole tree). */
  ciNodeOneOnly: boolean;
  /** A condition CI applies before running it at all. */
  ciCondition?: string;
  /** Stops the group at the first failure — a later step reads its output. */
  chained?: boolean;
  why: string;
}

export const GATE: readonly GateStep[] = [
  {
    id: "typecheck",
    local: "npm run typecheck",
    ci: "npm run typecheck",
    group: "static",
    ciNodeOneOnly: true,
    why: "four tsconfigs — build, seed, scripts and test. A change can typecheck in one and not the others",
  },
  {
    id: "lint",
    local: "npm run lint",
    ci: "npm run lint",
    group: "static",
    ciNodeOneOnly: true,
    why: "`--max-warnings=0`, so a warning is a failure here rather than a habit",
  },
  {
    id: "build",
    local: "npm run build",
    ci: "npm run build",
    group: "static",
    ciNodeOneOnly: true,
    why: "the emit differs from the typecheck: an import that resolves under `--noEmit` can still fail to emit",
  },
  {
    id: "licences:check",
    local: "npm run licences:check",
    ci: "npm run licences:check",
    group: "static",
    ciNodeOneOnly: true,
    why: "an instance is DISTRIBUTED, so a copyleft licence on anything `dependencies` reaches attaches to us (#749). Reads the lockfile and each package's licence file — #711 was found by eye a milestone late",
  },
  {
    id: "neutrality:check",
    local: "npm run neutrality:check",
    ci: "npm run neutrality:check",
    group: "static",
    ciNodeOneOnly: true,
    why: "no client identity in the core (M69). The core is the product every client's instance is built from, so one client's name here ships to all of them. Reads `git ls-files` only — `.env` is never opened",
  },
  {
    id: "deps:check",
    local: "npm run deps:check -- --base $(git merge-base HEAD origin/main)",
    ci: 'npm run deps:check -- --base "$CI_MERGE_REQUEST_DIFF_BASE_SHA"',
    group: "static",
    ciNodeOneOnly: true,
    why: "the module boundaries may only improve (M76 T76.1): a new runtime import cycle, kernel → module import or module → module-internal import fails, and so does a ratchet that grew since the merge base. Every pipeline; the base comparison only where there is a base",
  },
  {
    id: "gen:admin-panel:check",
    local: "npm run gen:admin-panel:check",
    ci: "npm run gen:admin-panel:check",
    group: "static",
    ciNodeOneOnly: true,
    why: "the admin panel's operation index in `docs/admin-panel/endpoints.md`, read from the committed API document and `screens.json`. A new admin route without the index generated again fails here, and so does an admin route that belongs to no screen. It reads committed files only, so it stays in the static group; when `gen:inventory:check` says the document is stale, regenerate that first",
  },
  {
    id: "journeys:check",
    local: "npm run journeys:check",
    ci: "npm run journeys:check",
    group: "static",
    ciNodeOneOnly: true,
    why: "every operation of the committed API document is told in exactly one user journey (`docs/journeys/`), in the folder `manifest.json` gives it, and no journey links to a file that is not there. A new route without its journey fails here. It cannot see a change of meaning: a journey that still describes yesterday's behaviour passes, so the rule in `AGENTS.md` asks the change itself to correct its journey",
  },
  {
    id: "release:hygiene",
    local: "npm run release:hygiene -- --base $(git merge-base HEAD origin/main)",
    ci: 'npm run release:hygiene -- --base "$CI_MERGE_REQUEST_DIFF_BASE_SHA"',
    group: "static",
    ciNodeOneOnly: true,
    why: "a change that adds a migration, an environment variable or a module's dependency carries its upgrade note, a stable extension point does not vanish, and a breaking commit marker goes with the label. The labels are on a pull request only: in the queue, and in a local run without `--labels`, the label is not compared and the run says so",
  },
  {
    id: "format:check",
    local: "npm run format:check",
    ci: null,
    group: "static",
    ciNodeOneOnly: false,
    why: "LOCAL ONLY on purpose. The fix is `npm run format`, a local edit — failing a pipeline over whitespace spends fifteen minutes saying what a local run says at once",
  },
  {
    id: "gen:inventory:check",
    local: "npm run gen:inventory:check",
    ci: "npm run gen:inventory:check",
    group: "generators",
    ciNodeOneOnly: true,
    chained: true,
    why: "boots the app and regenerates the endpoint inventory and `openapi.json`. FIRST in the chain: the three below read what it writes",
  },
  {
    id: "gen:bundles:check",
    local: "npm run gen:bundles:check",
    ci: "npm run gen:bundles:check",
    group: "generators",
    ciNodeOneOnly: true,
    chained: true,
    why: "the milestone bundle map, derived from the inventory above — it succeeds on a stale one, which is why the order is `&&` and not a list",
  },
  {
    id: "gen:collection:check",
    local: "npm run gen:collection:check",
    ci: "npm run gen:collection:check",
    group: "generators",
    ciNodeOneOnly: true,
    chained: true,
    why: "the API collection, read out of the committed spec that `gen:inventory:check` has just proved current",
  },
  {
    id: "gen:modules:check",
    local: "npm run gen:modules:check",
    ci: "npm run gen:modules:check",
    group: "generators",
    ciNodeOneOnly: true,
    why: "the module table in `docs/modules.md` (M70 T70.2): which unit owns every route group, worker, schedule and feature, read off the manifests. Independent of the chain — it reads `src/modules/`, not the spec",
  },
  {
    id: "gen:extension-points:check",
    local: "npm run gen:extension-points:check",
    ci: "npm run gen:extension-points:check",
    group: "generators",
    ciNodeOneOnly: true,
    why: "the extension-point catalogue in `docs/extension-points.md` (M72 T72.1): every slot, and each entry with the unit that contributes it, composed from the manifests. Independent of the chain, like `gen:modules:check`",
  },
  {
    id: "gen:realtime:check",
    local: "npm run gen:realtime:check",
    ci: "npm run gen:realtime:check",
    group: "generators",
    ciNodeOneOnly: true,
    why: "the stream kinds in `docs/realtime-kinds.md` (M81 T81.3): every kind a first-party unit declares, with who may subscribe and its events, composed from the manifests. Independent of the chain, like `gen:modules:check`",
  },
  {
    id: "gen:data-contract:check",
    local: "npm run gen:data-contract:check",
    ci: "npm run gen:data-contract:check",
    group: "generators",
    ciNodeOneOnly: true,
    why: "the data contract in `docs/data-contract.md` (M73 T73.4): the kernel columns a module may reference, read off the schema's `/// @contract` annotations. Independent of the chain — it reads `prisma/schema/`",
  },
  {
    id: "gen:error-keys:check",
    local: "npm run gen:error-keys:check",
    ci: "npm run gen:error-keys:check",
    group: "generators",
    ciNodeOneOnly: true,
    why: "the list of error keys in `docs/endpoints/error-keys.md` (M80 T80.6): every key a response can carry in `error.key`, read off the throw sites by the type checker. Independent of the chain — it reads `src/`, and fails on a key it cannot read rather than leaving it out",
  },
  {
    id: "gen:client:check",
    local: "npm run gen:client:check",
    ci: "npm run gen:client:check",
    group: "generators",
    ciNodeOneOnly: true,
    why: "a typed client generates from the committed API document and compiles under `strict` (M82 T82.4, D82.4): `@hey-api/openapi-ts`, pinned, with its SDK functions and fetch client. Nothing re-checked #1131's claim that the document generates; a change that makes it unusable to a generator fails here. Reads the committed document, so it is independent of the chain's order but trusts `gen:inventory:check` for the file being current. About 4 s on a developer's machine, so well inside the 60 s the breakdown allowed it on the runner",
  },
  {
    id: "spec:release",
    local: "npm run spec:release -- --merge-base $(git merge-base HEAD origin/main)",
    ci: "npm run spec:release -- --merge-base $CI_MERGE_REQUEST_DIFF_BASE_SHA",
    group: "contract",
    ciNodeOneOnly: true,
    ciCondition: "CI_MERGE_REQUEST_DIFF_BASE_SHA is set, as for `spec:diff`",
    why: "what has changed since the document the last release promised, read from its git tag in under a second. A break the merge base already has is listed apart and is not this branch's",
  },
  {
    id: "spec:diff",
    local: "npm run spec:diff -- --base $(git merge-base HEAD origin/main)",
    ci: "npm run spec:diff -- --base $CI_MERGE_REQUEST_DIFF_BASE_SHA",
    group: "contract",
    ciNodeOneOnly: true,
    ciCondition:
      "CI_MERGE_REQUEST_DIFF_BASE_SHA is set — a merge request pipeline, the only place the question means anything",
    why: "does this branch break the API contract? Compared against the MERGE BASE, so somebody else's merged change is not reported as this branch's breakage",
  },
  {
    id: "db:check",
    local: "npm run db:check -- --base $(git merge-base HEAD origin/main)",
    ci: 'npm run db:check -- --base "$CI_MERGE_REQUEST_DIFF_BASE_SHA"',
    group: "database",
    ciNodeOneOnly: true,
    why: "the migrations apply to an empty database, build exactly what `prisma/schema/` says, and keep D-004's rules: names, the lock (every migration in it, and one on the merge base unchanged, #1355), the contract header, `ANALYZE` after a rewrite, which way a foreign key points (M73 T73.3). One disposable `_dbcheck` database, created and dropped",
  },
  {
    id: "test",
    local: "npm test",
    ci: "npm test -- --shard=$CI_NODE_INDEX/$CI_NODE_TOTAL",
    group: "suite",
    ciNodeOneOnly: false,
    why: "the whole suite locally; sharded across two CI jobs, each with its own Postgres and Redis, because the runner caps a job at two hours",
  },
];

/** The steps a local `npm run gate` runs, in order. */
export const LOCAL_GATE = GATE.filter((step) => step.local !== null);

/** The steps CI runs, in order. */
export const CI_GATE = GATE.filter((step) => step.ci !== null);

export function stepsInGroup(group: GateGroup): readonly GateStep[] {
  return GATE.filter((step) => step.group === group);
}
