import { DEFAULT_REFERENCE_CONTEXT, type ReferenceTx } from "../../src/data/reference/define.js";
import { MODULES } from "../../src/modules/index.js";
import { isSettingsDefinition } from "../../src/services/settings/reference-data.js";

export interface ShippedSetting {
  key: string;
  group: string;
  isPublic: boolean;
}

/**
 * Every setting the core ships, read from the data rather than parsed from the
 * seed's source (M71 T71.3).
 *
 * The rows of every settings definition every unit contributes, walked rather
 * than listed, so a definition a module adds is covered the day it lands.
 * Parsing the source is what these checks did until the specs left the seed,
 * and it had a blind spot nobody saw: `security.ts` built two of its specs
 * where the pattern could not reach, so `sign_in_risk_admin` and
 * `sign_in_risk_customer` were never classified. The rows cannot hide a key.
 *
 * Every module's settings are its own definition since T71.4, so every unit is
 * walked, enabled or not: a check about what the core ships is about all of it.
 */
export async function shippedSettings(): Promise<ShippedSetting[]> {
  const found = new Map<string, ShippedSetting>();
  // The rows of a settings definition come from specs, never from the database.
  const noDatabase = {} as ReferenceTx;
  for (const unit of MODULES.units) {
    for (const definition of unit.contributes.referenceData ?? []) {
      if (!isSettingsDefinition(definition)) continue;
      for (const row of await definition.rows(DEFAULT_REFERENCE_CONTEXT, noDatabase)) {
        found.set(row.key, {
          key: row.key,
          group: String(row.fields.group),
          isPublic: row.fields.isPublic === true,
        });
      }
    }
  }
  return [...found.values()].sort((a, b) => a.key.localeCompare(b.key));
}
