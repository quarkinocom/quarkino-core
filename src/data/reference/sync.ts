import type { PrismaClient } from "../../generated/prisma/client.js";
import { moduleSelectionFor } from "../../modules/selection.js";
import type { ModuleChoice, ModuleSelection } from "../../modules/selection.js";
import { applyReferenceData, type ApplyOptions, type SyncReport } from "./apply.js";
import { runInComposition } from "../../modules/composed.js";
import { composeSelection } from "../../modules/locales-unit.js";
import { LOCALES_DIR_VARIABLE } from "../../i18n/locales-directory.js";
import { keptForDisabledModules } from "./kept.js";
import { buildReferenceRegistry } from "./registry.js";

export { assertSynced, installedContext, type DefinitionReport, type SyncReport } from "./apply.js";

/**
 * `syncReferenceData`: every install and every upgrade runs it (M71 T71.2,
 * D-003 decision 2).
 *
 * It runs every definition the enabled units contribute, in dependency order.
 * What happens to each row, and to a definition that fails, is `apply.ts`'s:
 * this chooses the definitions, and that applies them.
 */

export interface SyncOptions extends ApplyOptions {
  /** The units whose definitions run. Default: what `QUARKINO_MODULES` selects, as at boot. */
  modules?: ModuleChoice | ModuleSelection;
  /** Run only these definitions (their dependencies are assumed applied). */
  only?: readonly string[];
  /**
   * The operator's locales directory (M72 T72.6). Default: what
   * `QUARKINO_LOCALES_DIR` says, as at boot. A setting that offers the known
   * locales offers the directory's too.
   */
  localesDir?: string;
}

export async function syncReferenceData(
  client: PrismaClient,
  options: SyncOptions = {},
): Promise<SyncReport> {
  const selection = moduleSelectionFor(options.modules);
  const registry = buildReferenceRegistry(selection.units);

  const unknown = (options.only ?? []).filter((key) => !registry.get(key));
  if (unknown.length > 0) {
    throw new Error(
      `No enabled unit contributes reference data ${unknown.map((k) => `"${k}"`).join(", ")}.`,
    );
  }
  const chosen = registry.definitions.filter(
    (definition) => !options.only || options.only.includes(definition.key),
  );
  // Inside the selection's composition: a definition whose rows are what the
  // modules contribute (the notification catalogue) mirrors these modules.
  const composition = composeSelection(
    selection,
    options.localesDir ?? process.env[LOCALES_DIR_VARIABLE],
  );
  const report = await runInComposition(composition, () =>
    applyReferenceData(client, chosen, options),
  );
  // What the modules this instance does not run left behind, kept (M72 T72.3).
  return { ...report, kept: await keptForDisabledModules(client, selection.disabled) };
}
