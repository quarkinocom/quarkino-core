import { prisma } from "../../src/database/prisma.js";
import {
  applyReferenceData,
  assertSynced,
  type SyncReport,
} from "../../src/data/reference/apply.js";
import type { ReferenceDataDefinition } from "../../src/data/reference/define.js";

/**
 * The reference data a test needs, written the way an install writes it (M71
 * T71.11).
 *
 * A test names the definitions it depends on and gets exactly their rows,
 * through the engine `data:install` runs. It never gets a hand-written copy of
 * them, which would drift from what an instance holds the day a definition
 * changes, and it never gets demo content: data a test ASSERTS on belongs in a
 * named fixture under `test/fixtures/`, where the test can see it.
 *
 * Definitions, not keys. Resolving a key reads every module's manifest, and a
 * manifest loads its module's routes and workers, so a key would cost the
 * whole app to a file that never builds one (see `src/data/reference/apply.ts`).
 * A dependency left out of the list is assumed written, as `--only` assumes it.
 *
 * Throws when anything did not apply, naming what.
 */
export async function syncReference(
  ...definitions: ReferenceDataDefinition[]
): Promise<SyncReport> {
  const report = await applyReferenceData(prisma, definitions);
  assertSynced(report);
  return report;
}
