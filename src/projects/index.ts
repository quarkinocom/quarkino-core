import type { ModuleDefinition } from "../modules/types.js";

/**
 * The modules of the project built on this core (D80.6).
 *
 * The core ships this list empty. A project is a fork that adds files and
 * edits none of the core's: its modules live in `src/projects/<name>/`, and
 * this file, which is the project's from the first commit, names them. The
 * core never changes it again, so taking a core release never conflicts here.
 *
 * A module listed here is known to the instance exactly as a first-party one
 * is: `QUARKINO_MODULES` may name it, unset enables it, and `quarkino install`
 * and `upgrade` sync what it declares. List each after the modules it depends
 * on. How to write one, from an empty folder to a deployed instance, is
 * `docs/building-a-project.md`.
 */
export const PROJECT_MODULES: readonly ModuleDefinition[] = [];
