import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { defineCatalogue, type MessageCatalogue } from "./catalogue.js";
import { defineLocale, isLocaleCode, type LocaleMeta } from "./locales.js";

/**
 * An operator's languages, from a directory rather than from code (M72 T72.6).
 *
 * `QUARKINO_LOCALES_DIR` names a directory with one folder per locale, named by
 * its code, holding the locale's metadata and one catalogue per unit:
 *
 * ```
 * <dir>/fr/locale.json      { "name": "French", "nativeName": "Français", "direction": "ltr" }
 * <dir>/fr/kernel.json      { "user.not_found": "Utilisateur introuvable.", … }
 * <dir>/fr/commerce.json    the commerce module's messages in French
 * ```
 *
 * `locale.json` declares a language no unit brings; a folder for one a unit
 * does bring (`fa`) holds only catalogues. A catalogue for a unit the core has
 * and this instance does not run is skipped: a disabled module's messages are
 * never loaded. Anything else the directory holds is a mistake, and the boot
 * refuses it naming the file, so a typo cannot quietly leave a language
 * untranslated. What a catalogue leaves out resolves in `en` (the parity check,
 * `npm run locales:check`, lists it).
 */

export const LOCALES_DIR_VARIABLE = "QUARKINO_LOCALES_DIR";

export interface LocalesDirectory {
  readonly locales: readonly LocaleMeta[];
  readonly messages: readonly MessageCatalogue[];
  /** The catalogues of units this instance does not run, as `<locale>/<unit>.json`. */
  readonly skipped: readonly string[];
}

export interface DirectoryUnits {
  /** Every unit the core has, enabled or not. */
  readonly known: readonly string[];
  /** The ones this instance runs. */
  readonly enabled: readonly string[];
}

export function readLocalesDirectory(dir: string, units: DirectoryUnits): LocalesDirectory {
  const root = resolve(dir);
  const at = (...parts: string[]) => join(dir, ...parts);
  const problems: string[] = [];
  const locales: LocaleMeta[] = [];
  const messages: MessageCatalogue[] = [];
  const skipped: string[] = [];

  let folders: string[];
  try {
    if (!statSync(root).isDirectory()) throw new Error("not a directory");
    folders = readdirSync(root).sort();
  } catch {
    throw new Error(`${LOCALES_DIR_VARIABLE} is "${dir}", which is not a directory this can read.`);
  }
  const known = new Set(units.known);
  const enabled = new Set(units.enabled);

  for (const folder of folders.filter(visible)) {
    if (!statSync(join(root, folder)).isDirectory()) {
      problems.push(`${at(folder)} is a file; each entry is a folder named by its locale code`);
      continue;
    }
    if (!isLocaleCode(folder)) {
      problems.push(
        `${at(folder)}: "${folder}" is not a locale code: a lower-case language subtag, then ` +
          "any subtags (de, pt-br)",
      );
      continue;
    }
    for (const file of readdirSync(join(root, folder)).filter(visible).sort()) {
      const path = at(folder, file);
      if (!file.endsWith(".json") || !statSync(join(root, folder, file)).isFile()) {
        problems.push(`${path} is not a JSON file (locale.json, or <unit>.json)`);
        continue;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(readFileSync(join(root, folder, file), "utf8"));
      } catch (error) {
        problems.push(`${path} is not valid JSON: ${(error as Error).message}`);
        continue;
      }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        problems.push(
          `${path} holds ${Array.isArray(parsed) ? "an array" : typeof parsed}, not an object`,
        );
        continue;
      }
      const object = parsed as Record<string, unknown>;
      if (file === "locale.json") {
        if ("code" in object && object.code !== folder) {
          problems.push(
            `${path} names the code "${String(object.code)}", but its folder is "${folder}"`,
          );
          continue;
        }
        try {
          locales.push(defineLocale({ ...object, code: folder } as unknown as LocaleMeta));
        } catch (error) {
          problems.push(`${path}: ${(error as Error).message}`);
        }
        continue;
      }
      const unit = file.slice(0, -".json".length);
      if (!known.has(unit)) {
        problems.push(
          `${path} is for "${unit}", which is not a unit this core has ` +
            `(${[...known].join(", ")})`,
        );
        continue;
      }
      if (!enabled.has(unit)) {
        skipped.push(`${folder}/${file}`);
        continue;
      }
      try {
        messages.push(
          defineCatalogue({ locale: folder, unit, messages: object as Record<string, string> }),
        );
      } catch (error) {
        problems.push(`${path}: ${(error as Error).message}`);
      }
    }
  }
  if (problems.length > 0) {
    throw new Error(
      `${LOCALES_DIR_VARIABLE} holds what it cannot load:\n${problems.map((p) => `  ${p}`).join("\n")}`,
    );
  }
  return Object.freeze({
    locales: Object.freeze(locales),
    messages: Object.freeze(messages),
    skipped: Object.freeze(skipped),
  });
}

/** A dotfile (`.gitkeep`, `.DS_Store`) is nobody's language. */
function visible(name: string): boolean {
  return !name.startsWith(".");
}
