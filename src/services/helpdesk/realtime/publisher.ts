import type { HelpdeskMessageRow } from "../../../repositories/helpdesk/message.repository.js";

/**
 * What became of one message's realtime publish (D-011 §5.6):
 *
 * - `published`: the layer took it;
 * - `skipped`: nobody is to be told (no kind, the feature is off, too old), and
 *   it never will be, so it counts as done;
 * - `failed`: the layer could not take it now; the republish sweep tries again.
 */
export type PublishOutcome = "published" | "skipped" | "failed";

/**
 * Publish one message to the conversation's realtime topics (#182 C3 seam).
 *
 * The helpdesk declares no realtime kinds yet, so there is nothing to publish
 * to and every message is `skipped`. C9 fills this in; the append and the
 * sweep already call it and already act on its answer.
 */
export function publishMessage(_message: HelpdeskMessageRow): Promise<PublishOutcome> {
  return Promise.resolve("skipped");
}
