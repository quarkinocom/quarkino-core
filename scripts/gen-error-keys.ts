import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { format, resolveConfig } from "prettier";
import { applyPlaceholderSecrets } from "../test/setup/hermetic-env.js";
import { DECLARED_FIELD_SITES, DECLARED_SITES } from "./error-keys/declared.js";
import {
  MODULE_DECLARED,
  MODULE_LIST,
  MODULE_LIST_JSON,
  buildModuleErrorKeys,
  isUnder,
  moduleFolders,
  renderModuleList,
  seamThrows,
} from "./error-keys/modules.js";
import { buildErrorKeys, renderJson, renderMarkdown, renderModule } from "./error-keys/render.js";
import { scanErrorKeys } from "./error-keys/scan.js";
import type { ModuleDefinition } from "../src/modules/types.js";

/**
 * Writes the list of error keys (M80 T80.6): `docs/endpoints/error-keys.json`
 * and `.md` for a reader, and `src/i18n/error-keys.generated.ts` for the app,
 * which publishes the keys in the OpenAPI document so `spec:diff` can hold them.
 * The first two list the keys sent on a field too (`error.details.fieldKeys`,
 * #349), marked so; the third holds `error.key` alone, which is what the
 * document's `x-error-keys` promises.
 * With `--check`, fails when any is stale. It writes nothing while a throw site
 * names a key it cannot read, and lists each one.
 *
 * A module that is not part of the core (#1381: a project's, under
 * `src/projects/`, or a fixture's, under `test/fixtures/modules/`) has a list
 * of its own, written beside its `module.ts` as `error-keys.generated.ts` and
 * `error-keys.json`. The core's three files are read from the core alone, so a
 * fork that adds a module regenerates none of them.
 *
 * A key such a module hands the core as data (a value filter's refusal, a
 * guard's reason, the key given to `tooManyRequests`) is thrown by the core
 * and read by no scan; the module lists it in `error-keys.declared.ts`, by
 * the seam it travels through, and it joins the module's list (#1419).
 *
 *     npm run gen:error-keys
 *     npm run gen:error-keys:check   # the gate's generators group
 */
const REPO = resolve(import.meta.dirname, "..");

/** A value `defineModule` returned, among whatever else a `module.ts` exports. */
function isModuleDefinition(value: unknown): value is ModuleDefinition {
  const unit = value as Partial<ModuleDefinition> | null;
  return (
    typeof unit === "object" &&
    unit !== null &&
    typeof unit.id === "string" &&
    Array.isArray(unit.routes) &&
    Array.isArray(unit.errorKeys) &&
    typeof unit.contributes === "object"
  );
}

async function main(): Promise<void> {
  applyPlaceholderSecrets();
  const { installProcessComposition } = await import("../src/modules/composed.js");
  const { firstPartyComposition } = await import("../src/modules/first-party-units.js");
  installProcessComposition(firstPartyComposition());
  const { allCatalogKeys, messageNamespaceOwners } = await import("../src/i18n/message-catalog.js");
  const { DEFAULT_ERROR_KEYS, DEFAULT_ERROR_KEY_NAMESPACE } =
    await import("../src/i18n/error-keys.js");
  const { HANDLER_ERROR_KEYS, HANDLER_FIELD_KEYS } =
    await import("../src/plugins/errorHandler.plugin.js");
  const { FALLBACK_LOCALE } = await import("../src/i18n/locales.js");

  const folders = moduleFolders(REPO);
  // One program for every module outside the core, and the core's list from a
  // program of the core alone. A core helper that throws the key it is handed
  // (`tooManyRequests`, M81 T81.18) would otherwise read a module's literal
  // through the module's call and put that module's key in the core's list.
  // A project's modules are under `src/`, so "alone" leaves `src/projects`
  // out by name (#1453): without it a fork's call was read into the core's
  // site, and the gate failed in every fork whose module counts.
  const scan = scanErrorKeys(
    REPO,
    folders.filter((folder) => !isUnder(folder, "src")),
  );
  const coreScan = scanErrorKeys(REPO, [], ["src/projects"]);
  const registered = new Set(allCatalogKeys());
  const owners = messageNamespaceOwners();

  const core = buildErrorKeys({
    repo: REPO,
    scan: {
      ...coreScan,
      sites: coreScan.sites.filter(
        (site) => isUnder(site.file, "src") && !isUnder(site.file, "src/projects"),
      ),
    },
    declared: DECLARED_SITES,
    fieldsDeclared: DECLARED_FIELD_SITES,
    handlerFields: HANDLER_FIELD_KEYS,
    defaults: DEFAULT_ERROR_KEYS,
    defaultNamespace: DEFAULT_ERROR_KEY_NAMESPACE,
    handler: HANDLER_ERROR_KEYS,
    registered,
    owners,
  });
  const rows = core.rows;
  const problems = [...core.problems];
  const { seams, problems: seamProblems } = seamThrows(DECLARED_SITES, coreScan);
  problems.push(...seamProblems);
  const pages: Array<[string, string]> = [
    ["docs/endpoints/error-keys.json", renderJson(rows)],
    ["docs/endpoints/error-keys.md", renderMarkdown(rows)],
    ["src/i18n/error-keys.generated.ts", renderModule(rows)],
  ];

  for (const site of scan.sites) {
    if (isUnder(site.file, "src/projects") && !folders.some((f) => isUnder(site.file, f))) {
      problems.push(
        `${site.file}:${site.line}: this ${site.className} is thrown outside every module's ` +
          "folder, so no module's list can carry its key. Throw it from a folder that holds a module.ts.",
      );
    }
  }

  let moduleKeys = 0;
  for (const folder of folders) {
    const manifest = resolve(REPO, folder, "module.ts");
    const list = resolve(REPO, folder, MODULE_LIST);
    const check = process.argv.includes("--check");
    // A definition that already imports a list nobody has written yet could
    // not be loaded to write it.
    if (
      !existsSync(list) &&
      !check &&
      readFileSync(manifest, "utf8").includes(MODULE_LIST.replace(/\.ts$/, ""))
    ) {
      writeFileSync(list, renderModuleList("…", []));
    }
    const definitions = Object.values(
      (await import(pathToFileURL(manifest).href)) as Record<string, unknown>,
    ).filter(isModuleDefinition);
    // A folder holds one module. A test fixture may export several variants of
    // it (the same id, one route changed, to be refused at boot); each is that
    // module, and each hands over the same list.
    const definition = definitions[0];
    const ids = new Set(definitions.map((candidate) => candidate.id));
    if (!definition || ids.size > 1) {
      problems.push(
        `${folder}/module.ts exports ${definitions.length} module definitions of ${ids.size} ids; ` +
          "a module's folder holds one module, and variants of it share its id.",
      );
      continue;
    }
    const messages = new Set(
      (definition.contributes.messages ?? [])
        .filter((catalogue) => catalogue.locale === FALLBACK_LOCALE)
        .flatMap((catalogue) => Object.keys(catalogue.messages)),
    );
    const declaredFile = resolve(REPO, folder, MODULE_DECLARED);
    const declared = existsSync(declaredFile)
      ? (
          (await import(pathToFileURL(declaredFile).href)) as {
            DECLARED_ERROR_KEYS?: Record<string, readonly string[] | undefined>;
          }
        ).DECLARED_ERROR_KEYS
      : undefined;
    if (existsSync(declaredFile) && !declared) {
      problems.push(
        `${folder}/${MODULE_DECLARED} exports no DECLARED_ERROR_KEYS: the keys the module hands ` +
          "the core, by seam (`DeclaredErrorKeys`, src/modules/error-key-seams.ts).",
      );
    }
    const own = buildModuleErrorKeys({
      declared,
      seams,
      repo: REPO,
      folder,
      unit: definition.id,
      messages,
      scan,
      core: rows,
      coreRegistered: registered,
      coreOwners: owners,
      defaults: DEFAULT_ERROR_KEYS,
      defaultNamespace: DEFAULT_ERROR_KEY_NAMESPACE,
    });
    problems.push(...own.problems);
    // The list the definition was loaded with is the file as it is now; a
    // definition that hands over anything else publishes something else.
    const onDisk = existsSync(list)
      ? ((await import(pathToFileURL(list).href)) as { ERROR_KEYS: readonly string[] }).ERROR_KEYS
      : [];
    if (definitions.some((variant) => variant.errorKeys.join("\n") !== onDisk.join("\n"))) {
      problems.push(
        `${folder}/module.ts does not hand over ${folder}/${MODULE_LIST}: import ERROR_KEYS from ` +
          "it and write `errorKeys: ERROR_KEYS` in the definition, so an instance that runs the " +
          "module publishes its keys.",
      );
    }
    // A module with no key of its own has no list, until it has had one.
    if (own.rows.length === 0 && !existsSync(list)) continue;
    moduleKeys += own.rows.length;
    pages.push(
      [`${folder}/${MODULE_LIST}`, renderModuleList(definition.id, own.rows)],
      [`${folder}/${MODULE_LIST_JSON}`, renderJson(own.rows)],
    );
  }

  if (problems.length > 0) {
    console.error("The list of error keys is not written:");
    for (const problem of [...new Set(problems)].sort()) console.error(`  ${problem}`);
    process.exit(1);
  }

  const beside = moduleKeys > 0 ? `, and ${moduleKeys} of modules outside the core` : "";
  const stale: string[] = [];
  for (const [name, rendered] of pages) {
    const file = resolve(REPO, name);
    const current = existsSync(file) ? readFileSync(file, "utf8") : "";
    const next = await format(rendered, { ...(await resolveConfig(file)), filepath: file });
    if (next === current) continue;
    stale.push(name);
    if (!process.argv.includes("--check")) writeFileSync(file, next);
  }

  if (process.argv.includes("--check")) {
    if (stale.length > 0) {
      for (const name of stale) {
        console.error(`${name} is out of date — run \`npm run gen:error-keys\`.`);
      }
      console.error(
        "  A throw site names a key the list does not have, or the list has one nothing throws.",
      );
      process.exit(1);
    }
    console.log(`The list of error keys is up to date (${rows.length} keys${beside}).`);
    process.exit(0);
  }
  console.log(
    stale.length > 0
      ? `Wrote ${stale.join(", ")} (${rows.length} keys${beside}).`
      : `Nothing changed: ${rows.length} keys${beside}.`,
  );
  process.exit(0);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
