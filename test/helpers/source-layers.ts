import { existsSync, readdirSync } from "node:fs";
import { join, sep } from "node:path";

/**
 * Where each layer's source files live, in both layouts (M70 T70.7).
 *
 * The code began in one layout, a folder per layer: `src/routes`,
 * `src/controllers`, `src/services`, `src/repositories`, `src/models`. A
 * domain moved into a module keeps the same layers as folders of its own:
 * `src/modules/<module>/<domain>/{routes,controllers,services,repositories,schemas}`
 * (the newsletter was the first, `src/modules/engagement/newsletter/`). Models
 * are `schemas/` there, which is what they hold.
 *
 * Every guard that derives its population from a layer asks here, not from a
 * hard-coded `src/<layer>`. A guard rooted at the old folder does not fail when
 * a domain moves: it stops seeing the moved files and passes over a smaller
 * population, which is the "registry blinded by its own refactor" incident.
 * `test/endpoint/_meta/source-layers.test.ts` holds this file to the tree.
 */

export type Layer = "routes" | "controllers" | "services" | "repositories" | "models";

export const LAYERS: readonly Layer[] = [
  "routes",
  "controllers",
  "services",
  "repositories",
  "models",
];

/** A layer's folder inside a moved domain. */
export const FOLDER_IN_MODULE: Readonly<Record<Layer, string>> = {
  routes: "routes",
  controllers: "controllers",
  services: "services",
  repositories: "repositories",
  models: "schemas",
};

const subdirs = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort()
    : [];

/**
 * A module's folders that hold the module's own files rather than a domain:
 * `recipes` (M71 T71.9), which holds recipe documents, `messages` (M72 T72.6),
 * which holds its catalogues, and `public` (M76 T76.4), its public entry: the
 * contracts of the extension points it declares, which a module outside it
 * imports to type its handlers (`scripts/deps/measure.ts` lets another module
 * import only this). Nothing a layer guard reads lives in any of them.
 * `source-layers.test.ts` holds each file's name to its pattern, and
 * `i18n-slots.test.ts` holds a catalogue file to being data.
 */
export const MODULE_FOLDERS: Readonly<Record<string, RegExp>> = {
  recipes: /\.recipe\.json$/,
  messages: /^[a-z][a-z0-9-]*\.ts$/,
  public: /^[a-z][a-z0-9-]*\.ts$/,
};

/** Every moved domain, as `src/modules/<module>/<domain>` (absolute). */
export function movedDomains(repoRoot: string): string[] {
  const modules = join(repoRoot, "src", "modules");
  return subdirs(modules).flatMap((module) =>
    subdirs(join(modules, module))
      .filter((domain) => !(domain in MODULE_FOLDERS))
      .map((domain) => join(modules, module, domain)),
  );
}

/** The layer's folders, absolute: `src/<layer>`, then each moved domain's. */
export function layerDirs(repoRoot: string, layer: Layer): string[] {
  const moved = movedDomains(repoRoot)
    .map((domain) => join(domain, FOLDER_IN_MODULE[layer]))
    .filter((dir) => existsSync(dir));
  return [join(repoRoot, "src", layer), ...moved];
}

/** The same, as globs relative to the repository root. */
export function layerGlobs(layer: Layer, files = "**/*.ts"): string[] {
  return [`src/${layer}/${files}`, `src/modules/*/*/${FOLDER_IN_MODULE[layer]}/${files}`];
}

const CLASSIC = /^src\/(routes|controllers|services|repositories|models)\//;
const MOVED = /^src\/modules\/[^/]+\/[^/]+\/([^/]+)\//;

/** The layer a repo-relative path belongs to, in either layout; undefined for any other file. */
export function layerOf(relativePath: string): Layer | undefined {
  const path = relativePath.split(sep).join("/");
  const classic = CLASSIC.exec(path);
  if (classic) return classic[1] as Layer;
  const moved = MOVED.exec(path);
  if (!moved) return undefined;
  return LAYERS.find((layer) => FOLDER_IN_MODULE[layer] === moved[1]);
}

/** Whether a repo-relative path is in the layer: what `path.startsWith("src/<layer>/")` meant. */
export const inLayer = (relativePath: string, layer: Layer): boolean =>
  layerOf(relativePath) === layer;
