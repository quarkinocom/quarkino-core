import { readFileSync } from "node:fs";
import { join } from "node:path";
import { format, resolveConfig } from "prettier";
import { COMMAND_NAMES } from "../../../src/cli/run.js";
import { envSchema } from "../../../src/config/env.schema.js";
import { installProcessComposition } from "../../../src/modules/composed.js";
import { firstPartyComposition } from "../../../src/modules/first-party-units.js";
import { everyFeature } from "../../../src/services/features/registry.js";
import { settingSpecs } from "../../../src/services/settings/setting-specs.js";
import {
  CLI,
  ENV,
  EXPERIMENTAL_ENDPOINTS,
  EXPERIMENTAL_FEATURES,
  EXPERIMENTAL_RECIPE_KINDS,
  EXPERIMENTAL_SETTINGS,
  type Mark,
} from "./marks.js";

/**
 * The 1.0 surface review's tables (M75 T75.1 AC1): every part of the public
 * surface read from where it is defined, joined to its stability mark, and the
 * disagreements between the two.
 *
 * `docs/releases/1.0-surface-review.md` carries the result between two marker
 * lines; the prose around them is written by hand. `npm run gen:surface`
 * rewrites the tables, and `test/unit/release/surface-review.test.ts` fails
 * when they are stale or when `problems()` finds anything.
 */

export const REPO = join(import.meta.dirname, "../../..");
export const REVIEW = join(REPO, "docs/releases/1.0-surface-review.md");
export const BEGIN = "<!-- generated: surface (npm run gen:surface) -->";
export const END = "<!-- /generated: surface -->";

const METHODS = ["get", "post", "put", "patch", "delete", "head", "options"];

export interface Operation {
  id: string;
  area: string;
  experimental: boolean;
}

export interface Surface {
  operations: Operation[];
  /** Rows of `INVENTORY.md` per area, the count the review is checked against. */
  inventory: Map<string, number>;
  env: string[];
  cli: string[];
  features: { key: string; group: string }[];
  settings: { key: string; group: string }[];
  recipe: { schemaVersion: unknown; kinds: string[] };
}

/** The document's operations, each with its area and its mark. */
export function operationsOf(spec: unknown): Operation[] {
  const paths = (spec as { paths?: Record<string, Record<string, Record<string, unknown>>> }).paths;
  const out: Operation[] = [];
  for (const [path, item] of Object.entries(paths ?? {})) {
    for (const method of METHODS) {
      const operation = item[method];
      if (!operation) continue;
      out.push({
        id: `${method.toUpperCase()} ${path}`,
        area: (operation.tags as string[] | undefined)?.[0] ?? "—",
        experimental: operation["x-stability"] === "experimental",
      });
    }
  }
  return out;
}

/** The inventory's rows per area: `| ID | Method | Path | Area | …`. */
export function inventoryAreas(markdown: string): Map<string, number> {
  const areas = new Map<string, number>();
  for (const line of markdown.split("\n")) {
    const cells = line.split("|").map((cell) => cell.trim());
    if (cells.length < 6 || !/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(cells[2]!)) continue;
    areas.set(cells[4]!, (areas.get(cells[4]!) ?? 0) + 1);
  }
  return areas;
}

export function readSurface(): Surface {
  installProcessComposition(firstPartyComposition());
  const read = (path: string) => readFileSync(join(REPO, path), "utf8");
  const recipe = JSON.parse(read("src/recipes/recipe.schema.json")) as {
    properties: { schemaVersion: { const: unknown } };
    $defs: Record<string, unknown>;
  };
  return {
    operations: operationsOf(JSON.parse(read("docs/endpoints/openapi.json"))),
    inventory: inventoryAreas(read("docs/endpoints/INVENTORY.md")),
    env: Object.keys(envSchema.properties),
    cli: [...COMMAND_NAMES],
    features: everyFeature().map(({ key, group }) => ({ key, group })),
    settings: settingSpecs().map(({ key, group }) => ({ key, group })),
    recipe: {
      schemaVersion: recipe.properties.schemaVersion.const,
      kinds: Object.keys(recipe.$defs)
        .filter((name) => name.startsWith("kind-"))
        .map((name) => name.slice("kind-".length)),
    },
  };
}

const sameSet = (what: string, defined: readonly string[], marked: readonly string[]): string[] => [
  ...defined.filter((name) => !marked.includes(name)).map((name) => `${what} ${name} has no mark`),
  ...marked
    .filter((name) => !defined.includes(name))
    .map((name) => `${what} ${name} is marked and does not exist`),
];

const known = (what: string, defined: readonly string[], marked: readonly string[]): string[] =>
  marked
    .filter((name) => !defined.includes(name))
    .map((name) => `${what} ${name} is marked experimental and does not exist`);

/** Every disagreement between the surface and its marks. Empty is the pass. */
export function problems(surface: Surface): string[] {
  const out: string[] = [];
  const marked = Object.keys(EXPERIMENTAL_ENDPOINTS);
  const carrying = surface.operations.filter((op) => op.experimental).map((op) => op.id);
  out.push(
    ...carrying
      .filter((id) => !marked.includes(id))
      .map((id) => `${id} carries x-stability in the spec and the review gives no reason`),
    ...marked
      .filter((id) => !carrying.includes(id))
      .map((id) => `${id} is experimental in the review and carries no x-stability in the spec`),
  );

  const perArea = new Map<string, number>();
  for (const op of surface.operations) perArea.set(op.area, (perArea.get(op.area) ?? 0) + 1);
  for (const area of new Set([...perArea.keys(), ...surface.inventory.keys()])) {
    const spec = perArea.get(area) ?? 0;
    const inventory = surface.inventory.get(area) ?? 0;
    if (spec !== inventory) {
      out.push(`area ${area}: the spec has ${spec} operation(s) and INVENTORY.md ${inventory}`);
    }
  }

  out.push(
    ...sameSet("env variable", surface.env, Object.keys(ENV)),
    ...sameSet("CLI command", surface.cli, Object.keys(CLI)),
    ...known(
      "feature",
      surface.features.map((feature) => feature.key),
      Object.keys(EXPERIMENTAL_FEATURES),
    ),
    ...known(
      "setting",
      surface.settings.map((setting) => setting.key),
      Object.keys(EXPERIMENTAL_SETTINGS),
    ),
    ...known("recipe kind", surface.recipe.kinds, Object.keys(EXPERIMENTAL_RECIPE_KINDS)),
  );
  return out;
}

const table = (head: string[], rows: string[][]): string[] => [
  `| ${head.join(" | ")} |`,
  `| ${head.map(() => "---").join(" | ")} |`,
  ...rows.map((row) => `| ${row.join(" | ")} |`),
];

const marks = (all: Readonly<Record<string, Mark>>, names: readonly string[]): string[][] =>
  names.map((name) => [`\`${name}\``, all[name]?.stability ?? "—", all[name]?.note ?? ""]);

const count = (names: readonly string[], experimental: Readonly<Record<string, string>>) => {
  const marked = names.filter((name) => name in experimental).length;
  return `${names.length} keys: ${names.length - marked} stable, ${marked} experimental`;
};

/** The generated part of the review, markers included. */
export function render(surface: Surface): string {
  const areas = [...new Set(surface.operations.map((op) => op.area))].sort();
  const experimental = surface.operations.filter((op) => op.experimental);
  const groupsOf = (items: { key: string; group: string }[]) =>
    [...new Set(items.map((item) => item.group))].map((group) => ({
      group,
      keys: items.filter((item) => item.group === group).map((item) => item.key),
    }));
  const keyed = (keys: string[], marked: Readonly<Record<string, string>>) =>
    keys.map((key) => (key in marked ? `\`${key}\` (experimental)` : `\`${key}\``)).join(", ");

  return [
    BEGIN,
    "",
    "### The HTTP API",
    "",
    `${surface.operations.length} operations in ${areas.length} groups: ` +
      `${surface.operations.length - experimental.length} stable, ${experimental.length} experimental. ` +
      "An operation's mark is in the OpenAPI document; an operation without `x-stability` is stable.",
    "",
    ...table(
      ["Group", "Operations", "Stable", "Experimental"],
      areas.map((area) => {
        const ops = surface.operations.filter((op) => op.area === area);
        const marked = ops.filter((op) => op.experimental).length;
        return [area, String(ops.length), String(ops.length - marked), String(marked)];
      }),
    ),
    "",
    "The experimental operations, each with its reason:",
    "",
    ...table(
      ["Operation", "Group", "Why it is not promised yet"],
      experimental.map((op) => [`\`${op.id}\``, op.area, EXPERIMENTAL_ENDPOINTS[op.id] ?? "—"]),
    ),
    "",
    "### Env variables",
    "",
    `${surface.env.length} variables in \`src/config/env.schema.ts\`.`,
    "",
    ...table(["Variable", "Stability", "What it is"], marks(ENV, surface.env)),
    "",
    "### CLI commands",
    "",
    `${surface.cli.length} commands of \`quarkino\`. The mark covers the name, the flags and the exit codes.`,
    "",
    ...table(["Command", "Stability", "What it is"], marks(CLI, surface.cli)),
    "",
    "### Feature keys",
    "",
    `${count(
      surface.features.map((feature) => feature.key),
      EXPERIMENTAL_FEATURES,
    )}.`,
    "",
    ...table(
      ["Group", "Keys"],
      groupsOf(surface.features).map(({ group, keys }) => [
        group,
        keyed(keys, EXPERIMENTAL_FEATURES),
      ]),
    ),
    "",
    ...Object.entries(EXPERIMENTAL_FEATURES).map(([key, why]) => `- \`${key}\`: ${why}.`),
    "",
    "### Setting keys",
    "",
    `${count(
      surface.settings.map((setting) => setting.key),
      EXPERIMENTAL_SETTINGS,
    )}.`,
    "",
    ...table(
      ["Group", "Keys"],
      groupsOf(surface.settings).map(({ group, keys }) => [
        group,
        keyed(keys, EXPERIMENTAL_SETTINGS),
      ]),
    ),
    "",
    ...Object.entries(EXPERIMENTAL_SETTINGS).map(([key, why]) => `- \`${key}\`: ${why}.`),
    "",
    "### The recipe schema",
    "",
    `Schema ${String(surface.recipe.schemaVersion)} (\`src/recipes/recipe.schema.json\`), stable: the envelope and ` +
      `${surface.recipe.kinds.length} step kinds. ${count(surface.recipe.kinds, EXPERIMENTAL_RECIPE_KINDS)}.`,
    "",
    keyed(surface.recipe.kinds, EXPERIMENTAL_RECIPE_KINDS),
    "",
    END,
  ].join("\n");
}

/** The page with its generated part replaced. */
export function withTables(page: string, tables: string): string {
  const from = page.indexOf(BEGIN);
  const to = page.indexOf(END);
  if (from === -1 || to === -1) throw new Error(`${REVIEW} has lost its generated markers`);
  return `${page.slice(0, from)}${tables}${page.slice(to + END.length)}`;
}

/** The page as `npm run gen:surface` would leave it. */
export async function rewritten(page: string, surface: Surface): Promise<string> {
  return format(withTables(page, render(surface)), {
    ...(await resolveConfig(REVIEW)),
    filepath: REVIEW,
  });
}
