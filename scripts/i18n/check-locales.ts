#!/usr/bin/env tsx
import { pathToFileURL } from "node:url";
import { catalogueParity, describeParityGaps, type ParityGap } from "../../src/i18n/catalogue.js";
import type { MessageCatalogue } from "../../src/i18n/catalogue.js";
import { LOCALES_DIR_VARIABLE, readLocalesDirectory } from "../../src/i18n/locales-directory.js";
import type { LocaleMeta } from "../../src/i18n/locales.js";
import { composeUnits } from "../../src/modules/composition.js";
import { directoryUnits, unitsWithLocalesDirectory } from "../../src/modules/locales-unit.js";
import {
  MODULES_VARIABLE,
  resolveModuleSelection,
  type ModuleSelection,
} from "../../src/modules/selection.js";

/**
 * `npm run locales:check [-- <dir>]`: an operator's locales directory, held to
 * what the boot holds it to, and to parity (M72 T72.6).
 *
 * The directory is composed with the modules `QUARKINO_MODULES` selects, as
 * the API and the worker compose it, so an entry the boot would refuse fails
 * here first, naming it. Then every unit's catalogue in every known locale is
 * held to its `en` baseline, key for key. The boot only warns about a missing
 * key, since it still answers in English; this exits non-zero, naming the
 * unit, the locale and the key, so a deployment can refuse an incomplete
 * translation before anyone reads it.
 */

export interface LocalesCheck {
  /** Every locale known with the directory: the kernel's, the modules', its own. */
  readonly locales: readonly string[];
  readonly gaps: readonly ParityGap[];
  /** Catalogues of modules this instance does not run, which are not loaded. */
  readonly skipped: readonly string[];
}

export function checkLocales(dir: string, selection: ModuleSelection): LocalesCheck {
  // What the boot would refuse, refused here, naming the entry.
  const composition = composeUnits(unitsWithLocalesDirectory(selection, dir));
  const locales = composition.slot<LocaleMeta>("locales").entries.map((locale) => locale.code);
  return {
    locales,
    gaps: catalogueParity(composition.slot<MessageCatalogue>("messages").entries, locales),
    skipped: readLocalesDirectory(dir, directoryUnits(selection)).skipped,
  };
}

function main(): void {
  const dir = process.argv[2] ?? process.env[LOCALES_DIR_VARIABLE];
  if (!dir) {
    console.error(`usage: npm run locales:check -- <dir>   (or set ${LOCALES_DIR_VARIABLE})`);
    process.exit(2);
  }
  const selection = resolveModuleSelection(process.env[MODULES_VARIABLE]);
  const { locales, gaps, skipped } = checkLocales(dir, selection);
  console.log(`${dir}: loads, with modules [${selection.ids.join(",")}].`);
  console.log(`Known locales: ${locales.join(", ")}.`);
  for (const file of skipped) console.log(`  skipped (its module is not enabled): ${file}`);
  if (gaps.length > 0) {
    console.error("\nNot every message is translated; each resolves in English until it is:");
    for (const line of describeParityGaps(gaps, 10)) console.error(`  ✖ ${line}`);
    process.exit(1);
  }
  console.log("Every unit's catalogue is complete in every known locale.");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
