import { LOCALES_DIR_VARIABLE } from "../i18n/locales-directory.js";
import type { Composition } from "../modules/composed.js";
import { composeSelection } from "../modules/locales-unit.js";
import {
  MODULES_VARIABLE,
  resolveModuleSelection,
  type ModuleSelection,
} from "../modules/selection.js";

/**
 * What an entry point that builds no app runs in (M76 D76.4): the modules this
 * instance runs (`QUARKINO_MODULES`) and its locales directory
 * (`QUARKINO_LOCALES_DIR`), composed as `buildApp` and `startWorker` compose
 * theirs, the modules it does not run known beside them.
 *
 * The registries whose entries are the units' keep no list of their own, and
 * refuse where nothing is composed. A command or a script that calls a
 * service therefore composes first: `quarkino recipe` runs in this, and a
 * script installs it as its process's composition before anything else.
 */
export function instanceComposition(env: NodeJS.ProcessEnv = process.env): {
  selection: ModuleSelection;
  composition: Composition;
} {
  const selection = resolveModuleSelection(env[MODULES_VARIABLE]);
  return {
    selection,
    composition: composeSelection(selection, env[LOCALES_DIR_VARIABLE] || undefined),
  };
}
