import { StaleRecordError } from "../database/record-version.js";
import { ConflictError } from "./app-error.js";

/** The `version` a caller sent back, when it sent one. The schema holds it to a date-time. */
export function versionRead(version: string | undefined): Date | undefined {
  return version === undefined ? undefined : new Date(version);
}

/**
 * A write based on an older version is refused, not applied over the newer one
 * (#95): 409 `common.changed_since_read`. The form reloads and the person sees
 * what the other one saved before deciding again.
 */
export async function refusingStale<T>(write: Promise<T>): Promise<T> {
  try {
    return await write;
  } catch (error) {
    if (error instanceof StaleRecordError) {
      throw new ConflictError({ messageKey: "common.changed_since_read" });
    }
    throw error;
  }
}
