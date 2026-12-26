import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  buildErrorKeys,
  keyRows,
  type BuildInput,
  type BuildResult,
  type ErrorKeyRow,
} from "./render.js";
import type { ScanResult, ThrowSite } from "./scan.js";
import type { DeclaredSite } from "./declared.js";
import { ERROR_KEY_SEAMS } from "../../src/modules/error-key-seams.js";

/**
 * The list of error keys of a module that is not part of the core (#1381).
 *
 * The core's list is read from `src/` and written into three files of the
 * core's. A project is a fork that edits none of them (D80.6), and a module
 * under `test/fixtures/modules/` is not in `src/` at all, so neither had a
 * list: its refusals carried keys nothing published. Each such module now has
 * its own, written beside its `module.ts` by the same scan and held by the same
 * `--check`, and its definition hands it to the instance as `errorKeys`.
 */

/** Where a module outside the core may live, repository-relative. */
export const MODULE_HOMES = ["src/projects", "test/fixtures/modules"] as const;

/** The list for the app, which the module's definition imports. */
export const MODULE_LIST = "error-keys.generated.ts";
/** The list for a reader: each key with its statuses and codes. */
export const MODULE_LIST_JSON = "error-keys.json";
/**
 * The keys the module hands the core as data, by seam (#1419): written by
 * hand, read by the generator, exported as `DECLARED_ERROR_KEYS`.
 */
export const MODULE_DECLARED = "error-keys.declared.ts";

/** How the core throws a key handed to it through a seam. */
export interface SeamThrow {
  readonly status: number;
  readonly code: string;
}

/**
 * Each seam with the status and code its core sites throw with, read off the
 * core's scan through the declared sites that name it (#1419). A seam no
 * declared site names, or whose site the scan does not find, is a problem: a
 * module's key declared under it would be listed with nothing to say how it
 * arrives.
 */
export function seamThrows(
  declared: readonly DeclaredSite[],
  scan: ScanResult,
): { seams: Map<string, SeamThrow[]>; problems: string[] } {
  const seams = new Map<string, SeamThrow[]>();
  const problems: string[] = [];
  for (const seam of ERROR_KEY_SEAMS) {
    const sites = declared.filter((entry) => entry.seam === seam);
    const throws = new Map<string, SeamThrow>();
    for (const entry of sites) {
      for (const site of scan.sites) {
        if (site.file !== entry.file || site.expression !== entry.expression) continue;
        throws.set(`${site.status} ${site.code}`, { status: site.status, code: site.code });
      }
    }
    if (throws.size === 0) {
      problems.push(
        `src/modules/error-key-seams.ts names the seam "${seam}", and no site in ` +
          "scripts/error-keys/declared.ts that the scan finds names it. Name its site's seam, " +
          "or remove the seam.",
      );
      continue;
    }
    seams.set(seam, [...throws.values()]);
  }
  return { seams, problems };
}

/** Every folder under `homes` that holds a `module.ts`, repository-relative, sorted. */
export function moduleFolders(repo: string, homes: readonly string[] = MODULE_HOMES): string[] {
  const found: string[] = [];
  const walk = (path: string): void => {
    const full = resolve(repo, path);
    if (!existsSync(full)) return;
    const entries = readdirSync(full, { withFileTypes: true });
    if (entries.some((entry) => entry.isFile() && entry.name === "module.ts")) {
      // A module's folder is one unit: nothing below it is another's.
      found.push(path);
      return;
    }
    for (const entry of entries) if (entry.isDirectory()) walk(join(path, entry.name));
  };
  for (const home of homes) walk(home);
  return found.sort();
}

/** Whether a repository-relative file is inside the folder. */
export const isUnder = (file: string, folder: string): boolean => file.startsWith(`${folder}/`);

export interface ModuleListInput extends Pick<
  BuildInput,
  "repo" | "defaults" | "defaultNamespace"
> {
  /** The module's folder, repository-relative. */
  readonly folder: string;
  /** The module's id: the unit its keys are published under. */
  readonly unit: string;
  /** Every key the module's own catalogues give a message. */
  readonly messages: ReadonlySet<string>;
  /** The scan that read the folder (`scanErrorKeys(repo, [folder])`, or a wider one). */
  readonly scan: ScanResult;
  /** The core's list: a key in it is published already and is not the module's to list. */
  readonly core: readonly ErrorKeyRow[];
  /** Every key the core gives a message, and who owns each namespace there. */
  readonly coreRegistered: ReadonlySet<string>;
  readonly coreOwners: ReadonlyMap<string, string>;
  /** The module's `DECLARED_ERROR_KEYS`, when it has the file (#1419). */
  readonly declared?: Readonly<Record<string, readonly string[] | undefined>>;
  /** Each seam's throws, from {@link seamThrows}. */
  readonly seams?: ReadonlyMap<string, readonly SeamThrow[]>;
}

/**
 * The keys thrown in a module's folder that the core's list does not have.
 *
 * Built by the core's own builder, so the refusals are the same ones: a key
 * with no message, a sentence thrown as a key, a site the scan cannot read. A
 * site that names no key answers with its class's default, which is the core's
 * and is left out here with every other key the core lists. What remains is
 * the module's own, and each must be in a namespace the module's catalogues
 * own: a key of another unit's namespace that the core does not list would be
 * published by whoever happened to throw it.
 */
export function buildModuleErrorKeys(input: ModuleListInput): BuildResult {
  const owners = new Map(input.coreOwners);
  for (const key of input.messages) {
    const namespace = key.includes(".") ? key.slice(0, key.indexOf(".")) : key;
    if (!owners.has(namespace)) owners.set(namespace, input.unit);
  }
  // A key declared under a seam is a throw of the core's site, made with the
  // module's key: read as one, it meets every rule a key thrown in the folder
  // meets, and arrives with the status and code the core throws it with.
  const declaredAt = `${input.folder}/${MODULE_DECLARED}`;
  const declaredSites: ThrowSite[] = [];
  const seamProblems: string[] = [];
  for (const [seam, keys] of Object.entries(input.declared ?? {})) {
    const throws = input.seams?.get(seam);
    if (!throws) {
      seamProblems.push(
        `${declaredAt}: "${seam}" is not a seam the core throws a module's key at. The seams: ` +
          `${[...(input.seams?.keys() ?? [])].join(", ")}.`,
      );
      continue;
    }
    for (const key of keys ?? []) {
      for (const at of throws) {
        declaredSites.push({
          file: declaredAt,
          line: 1,
          className: seam,
          status: at.status,
          code: at.code,
          keys: [key],
          expression: JSON.stringify(key),
          mayDefault: false,
        });
      }
    }
  }
  const built = buildErrorKeys({
    repo: input.repo,
    scan: {
      ...input.scan,
      sites: [
        ...input.scan.sites.filter((site) => isUnder(site.file, input.folder)),
        ...declaredSites,
      ],
    },
    declared: [],
    defaults: input.defaults,
    defaultNamespace: input.defaultNamespace,
    handler: [],
    registered: new Set([...input.coreRegistered, ...input.messages]),
    owners,
    unreadableAdvice:
      "Pass a literal, or a value whose type is a union of literals: a module outside the core " +
      "has no list of declared sites.",
  });
  const listed = new Set(input.core.map((row) => row.key));
  const rows = built.rows.filter((row) => !listed.has(row.key));
  const problems = [...built.problems, ...seamProblems];
  for (const row of keyRows(rows)) {
    if (row.unit !== input.unit) {
      problems.push(
        `${input.folder}: "${row.key}" is in a namespace of "${row.unit}", and the core's list ` +
          `does not have it. A key of the module "${input.unit}" begins with a namespace its own ` +
          "catalogues own.",
      );
    }
  }
  return { rows: rows.filter((row) => row.unit === input.unit), problems: problems.sort() };
}

/** The module's keys alone, for its definition to hand over as `errorKeys`. */
export function renderModuleList(unit: string, rows: readonly ErrorKeyRow[]): string {
  return [
    "// Generated by `npm run gen:error-keys`. Do not edit: change the throw site and regenerate.",
    "",
    `/** Every key a refusal of the module \`${unit}\` carries in \`error.key\`, beyond the core's (#1381). */`,
    "export const ERROR_KEYS: readonly string[] = [",
    ...keyRows(rows).map((row) => `  ${JSON.stringify(row.key)},`),
    "];",
    "",
  ].join("\n");
}
