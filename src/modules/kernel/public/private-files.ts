import { defineStrategySlot } from "../../../services/strategies/define.js";

/**
 * A module's door to the private files of its own records (#182 C6). Part of
 * the kernel's public entry.
 *
 * The kernel's signed link (`private-link.service.ts`, #158 E) opens a private
 * file for an operator who holds the content's permission, or for the person
 * who uploaded it (#178). Neither fits a file on a module's record that a
 * third party may read: the operator's reply on a helpdesk ticket, read by the
 * ticket's requester. A module declares a door instead, keyed by the upload
 * policy its files are accepted under; the kernel then:
 *
 * - refuses its generic links to those files (an operator's `media.view` does
 *   not open a support conversation's attachment);
 * - mints a link only after asking the door whether this reader may read this
 *   file, and asks it again when the link is redeemed, so access withdrawn in
 *   between (a revoked guest link) closes it.
 *
 * The reader is the module's own opaque string (`user:<id>`, `guest:<id>`): the
 * kernel stores it in the link and hands it back, and never parses it.
 */
export interface PrivateFileDoor {
  /** May this reader open this file now? False for anything the door does not know. */
  mayRead(reader: string, assetId: string): Promise<boolean>;
}

export const PRIVATE_FILE_DOORS = defineStrategySlot<PrivateFileDoor>({
  id: "kernel.media.privateFileDoors",
  since: "1.0.0",
  contractTest: "test/contract/kernel-points.test.ts",
  description:
    "A module's own check on who may read the private files of its records, keyed by the upload policy they are accepted under. The kernel's signed link to such a file asks it when minting and again when redeeming, and its generic links refuse the file.",
  defaultKey: "none",
  implements: (candidate) =>
    typeof (candidate as Partial<PrivateFileDoor> | null)?.mayRead === "function",
});
