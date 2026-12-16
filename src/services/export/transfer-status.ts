import { BadRequestError } from "../../utils/app-error.js";

/**
 * One status vocabulary, two directions, and the one value that belongs to
 * only one of them (M42 T42.1a AC8, D42.1).
 *
 * D42.1 chose a single `TransferJob` table with a direction rather than two
 * tables, and a single table means a single set of statuses. That is the point
 * — two vocabularies drift, and the drift is discovered on the day somebody
 * has to decide whether the export screen should show an import's state.
 *
 * `PREVIEWED` is the exception that proves it can be held to. An export has
 * nothing to preview: it reads, it does not write, so there is no "validated
 * and nothing written yet" for it to be in. The alternative to naming that was
 * to let the column hold a value nothing ever sets for half its rows, which is
 * how a status vocabulary quietly becomes two.
 *
 * So it is REFUSED AT THE WRITE rather than tolerated, in three places, on the
 * redirect-status-code precedent already in this codebase: here, wherever a
 * status is set, and a CHECK constraint in the migration so an out-of-band
 * write cannot invent one either.
 */

/** Statuses meaningful only to one direction, with the reason. */
const DIRECTION_ONLY: Record<string, { direction: "IMPORT" | "EXPORT"; because: string }> = {
  PREVIEWED: {
    direction: "IMPORT",
    because:
      "an export reads and never writes, so it has no phase in which it has been validated " +
      "and has written nothing — that state only exists for a file being applied.",
  },
};

/**
 * Refuse a status this direction cannot be in.
 *
 * Throws a `BadRequestError` rather than a plain `Error`: this is reachable
 * from a route (cancelling, confirming) and a caller asking for an impossible
 * transition deserves a 400 that says why, not a 500.
 */
export function assertTransferStatus(direction: string, status: string): void {
  const restriction = DIRECTION_ONLY[status];
  if (!restriction || restriction.direction === direction) return;
  throw new BadRequestError({
    message: `${status} is an ${restriction.direction} status: ${restriction.because}`,
    messageKey: "transfer.status_wrong_direction",
    params: { status, direction },
  });
}

/** Is this status one a job stops at? Used by the runner and by the sweep. */
export function isTerminalStatus(status: string): boolean {
  return status === "READY" || status === "FAILED" || status === "CANCELLED";
}
