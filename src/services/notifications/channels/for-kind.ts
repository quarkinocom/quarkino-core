import {
  findDefaultChannel,
  listActiveChannelsOfTypes,
} from "../../../repositories/notifications/notification.repository.js";
import { typesOfKind } from "../providers/registry.js";
import { channelsAccepting } from "./destination-match.js";
import type { ChannelKind } from "./kinds.js";

/**
 * The active channels of one KIND that accept a destination (M51 T51.3b, T51.5b).
 *
 * Not `candidateChannels`: that one walks the event's configured ROUTE, and two
 * things in this milestone are addressed rather than routed — an operator's test
 * send, and a digest whose window has closed. Both want "whatever this instance
 * sends email with", which is `candidateChannels`'s own last resort reached
 * directly.
 *
 * Extracted here when the digest became the second caller. A second copy would
 * have been the second answer to "which channel carries this", and the two
 * would have disagreed the first time either was changed.
 */
export async function channelsForKind(kind: ChannelKind, destination: string) {
  const out = await listActiveChannelsOfTypes(typesOfKind(kind));
  if (out.length === 0) {
    for (const type of typesOfKind(kind)) {
      const fallback = await findDefaultChannel(type);
      if (fallback) out.push(fallback);
    }
  }
  return channelsAccepting(out, destination);
}
