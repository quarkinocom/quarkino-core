import type { PublishOutcome } from "../realtime/publisher.js";

/** A widget visitor typing, or stopping, in one conversation (#183 D3). */
export interface VisitorTyping {
  conversationId: string;
  organizationId: string;
  visitorId: string;
  active: boolean;
}

/**
 * Tell the conversation's operators that the visitor is typing (#183 D3 seam,
 * livechat-technical §4.3): the `typing` event of the live desk kind,
 * `helpdesk.deskLive`. That kind is D7's and not declared yet, so this is
 * `skipped`; D7 fills it in, publishing without `strict` (a no-op when off), as
 * `publishPresence` is filled. Never stored.
 */
export function publishVisitorTyping(_typing: VisitorTyping): Promise<PublishOutcome> {
  return Promise.resolve("skipped");
}
