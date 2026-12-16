import {
  LOCALES_DIR_VARIABLE,
  readLocalesDirectory,
  type DirectoryUnits,
} from "../i18n/locales-directory.js";
import { composeUnits } from "./composition.js";
import type { Composition } from "./composed.js";
import type { ModuleSelection } from "./selection.js";
import type { CompositionUnit } from "./types.js";

/**
 * The operator's locales directory, composed as one more unit (M72 T72.6).
 *
 * Its languages and catalogues fill the same two slots the kernel's and the
 * modules' do, and are held to the same rules: a locale the kernel already
 * brings is refused as twice-contributed, a catalogue in a language nobody
 * brings is refused, and a key in a namespace its unit does not own is
 * refused. It has no routes, workers or schedules, and it is not a module: an
 * operator names it by `QUARKINO_LOCALES_DIR`, not in `QUARKINO_MODULES`.
 *
 * Its id is the variable's name, so a refusal names what the operator set.
 */
export const LOCALES_DIRECTORY_UNIT = LOCALES_DIR_VARIABLE;

/**
 * What a process composes: the selection's units, then the directory's when
 * one is named. `dir` unset or empty composes the selection alone, as the
 * same array, so a composition cached for it is reused.
 */
export function unitsWithLocalesDirectory(
  selection: ModuleSelection,
  dir: string | undefined,
): readonly CompositionUnit[] {
  if (!dir) return selection.units;
  const directory = readLocalesDirectory(dir, directoryUnits(selection));
  const unit: CompositionUnit = Object.freeze({
    id: LOCALES_DIRECTORY_UNIT,
    label: "Locales directory",
    description: `The languages and catalogues in ${dir}.`,
    dependsOn: Object.freeze([]),
    brings: Object.freeze([]),
    features: Object.freeze([]),
    routes: Object.freeze([]),
    workers: Object.freeze([]),
    schedules: Object.freeze([]),
    jobs: Object.freeze([]),
    errorKeys: Object.freeze([]),
    contributes: Object.freeze({ locales: directory.locales, messages: directory.messages }),
  });
  return Object.freeze([...selection.units, unit]);
}

/**
 * What a process installs: the selection composed with its locales directory,
 * carrying every unit it knows, enabled or not, as the composition's `known`
 * (M76 D76.4). The directory's unit is known as it is enabled, so a language
 * it brings is known where it is served.
 */
export function composeSelection(selection: ModuleSelection, dir: string | undefined): Composition {
  const units = unitsWithLocalesDirectory(selection, dir);
  const directory = units.find((unit) => unit.id === LOCALES_DIRECTORY_UNIT);
  return composeUnits(units, directory ? [...selection.known, directory] : selection.known);
}

/** The units a directory may translate, and the ones whose catalogues it loads. */
export function directoryUnits(selection: ModuleSelection): DirectoryUnits {
  return {
    known: [...selection.units, ...selection.disabled].map((unit) => unit.id),
    enabled: selection.units.map((unit) => unit.id),
  };
}
