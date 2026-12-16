import type { ExportDestinationKind } from "../../../generated/prisma/enums.js";
import { s3DestinationDriver } from "./s3.js";
import type { DestinationDriver } from "./types.js";

/**
 * Which driver delivers to which kind of destination (M57 T57.10).
 *
 * The same explicit-registration shape the exporter and importer registries
 * use: no filesystem scan, so the set is deterministic and nothing is wired in
 * by accident.
 *
 * ## The test seam is a REPLACEMENT, not a flag on the real driver
 *
 * A test must never reach a bucket, and the way to guarantee that is not a
 * `dryRun` flag inside `s3.ts` — a flag is one wrong environment away from
 * being off where it should be on, and it puts the test's concerns inside the
 * code that talks to somebody else's storage. Instead the test swaps the whole
 * driver for one that records what it was handed, exactly as
 * `addTestExporters` swaps a definition.
 */
const DRIVERS = new Map<ExportDestinationKind, DestinationDriver>([
  [s3DestinationDriver.kind, s3DestinationDriver],
]);

const DEFAULTS = new Map(DRIVERS);

export function getDestinationDriver(kind: ExportDestinationKind): DestinationDriver {
  const driver = DRIVERS.get(kind);
  // Unreachable while the enum and this map agree, and it throws rather than
  // returning undefined so that a value added to one and not the other is a
  // loud failure instead of a schedule that silently never delivers.
  if (!driver) throw new Error(`No delivery driver is registered for destination kind "${kind}".`);
  return driver;
}

/** Swap a driver for a recorder. Tests only — see the note above. */
export function setDestinationDriverForTests(driver: DestinationDriver): void {
  DRIVERS.set(driver.kind, driver);
}

/** Put the real drivers back. */
export function resetDestinationDriversForTests(): void {
  DRIVERS.clear();
  for (const [kind, driver] of DEFAULTS) DRIVERS.set(kind, driver);
}
