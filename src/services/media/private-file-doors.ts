import {
  PRIVATE_FILE_DOORS,
  type PrivateFileDoor,
} from "../../modules/kernel/public/private-files.js";
import { defineStrategy } from "../strategies/define.js";
import { strategyFor } from "../strategies/registry.js";

/**
 * The doors modules declare to their own private files (#182 C6,
 * `kernel.media.privateFileDoors`), as the signed link reads them.
 */

/** The kernel's answer where no module declared a door: nothing opens through it. */
export const noPrivateFileDoor = defineStrategy(PRIVATE_FILE_DOORS, {
  key: PRIVATE_FILE_DOORS.defaultKey,
  label: "No door",
  implementation: {
    mayRead() {
      return Promise.resolve(false);
    },
  },
});

/**
 * The door a module declared for this file's upload policy, or undefined. The
 * kernel's own `none` is no policy's door and never answers here.
 */
export function moduleDoorOf(asset: {
  uploadPolicy: { key: string } | null;
}): PrivateFileDoor | undefined {
  const key = asset.uploadPolicy?.key;
  if (!key || key === PRIVATE_FILE_DOORS.defaultKey) return undefined;
  return strategyFor(PRIVATE_FILE_DOORS, key);
}
