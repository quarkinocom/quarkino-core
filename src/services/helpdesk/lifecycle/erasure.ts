import { defineAccountErasureStep } from "../../privacy/erasure-steps.js";
import {
  claimForErasure,
  deleteRequesterReadStates,
  detachRequesterFiles,
  endSession,
  forgetCannedReplyAuthor,
  guestConversationIdsByAddress,
  liveSessionsOf,
  openConversationsOfRequester,
  revokeVisitor,
  visitorIdsOfUser,
} from "../../../repositories/helpdesk/lifecycle.repository.js";
import { generateOpaqueToken, hashOpaqueToken } from "../../../utils/crypto.js";
import { nextChatState } from "../chat/chat-state.js";
import { revokeGuestLinksForAddress } from "../guest/guest-link.service.js";
import { moveOf, publishTicketChanged, type TicketMove } from "../realtime/state-events.js";
import { closeOnRequesterErasure } from "../ticket/ticket.service.js";
import { removeHelpdeskFiles } from "./files.js";

/**
 * What a requester's erasure does in the helpdesk beyond the personal-data map
 * (#182 C12, D-011 §4.8). The map, which runs next in the same transaction,
 * detaches their conversations and scrubs their name, phone, locale, address
 * and preview; blanks what they wrote as the requester and their tickets'
 * subjects; deletes an operator's read states and participations; and detaches
 * their linked chat visitors. This step does what a column cannot say:
 *
 * 1. **A guest's conversations, by a proved address.** A conversation a guest
 *    opened with an address and no account (the guest routes, a form) is the
 *    person's once their account has PROVED that address, as a guest's orders
 *    are in their copy (`export-records.ts`, F-089). The step names the account
 *    on them and on what the guest wrote, so the map reaches them as it reaches
 *    the account's own; the map detaches them again before the commit.
 * 2. **Their open conversations close.** Nobody is left to answer: each open
 *    chat session ends (`system`), and each ticket closes from wherever it
 *    stands (`requester_erased`), which closes the conversation and starts its
 *    retention clock.
 * 3. **Their files go.** The files on what they wrote as the requester lose
 *    their rows here, and their assets and stored objects after the commit.
 * 4. **Their reading place goes.** The requester's read state of each
 *    conversation is keyed `requester` and names nobody, so the map cannot find it.
 * 5. **Their chat visitors are revoked.** The token hash of each visitor linked
 *    to the account becomes one of a value nobody holds, so the browser that
 *    kept the token reads none of its threads again.
 * 6. **The shared canned replies they wrote forget them.** The words are the
 *    organisation's and stay; `createdById` is nulled, as its key would do only
 *    on a deleted account. Their personal replies are deleted by the map.
 *
 * After the commit: the files are removed, every guest link sent to the proved
 * address is revoked (the map deletes the links whose address is the account's
 * exactly; a link sent to the same mailbox written differently is revoked
 * here), and the screens are told of each ticket that closed.
 *
 * What the person wrote as an operator is left as the map leaves it: the
 * organisation's answer, which keeps its words and stops naming them.
 */
export const helpdeskRequesterErased = defineAccountErasureStep({
  key: "helpdesk.requester",
  description:
    "Reaches a guest's conversations by the account's proved address, closes the person's open tickets and chats, removes the files they sent, and revokes their chat visitors and guest links.",
  async run(tx, subject) {
    const now = new Date();
    const address = subject.verifiedEmail;

    if (address) {
      await claimForErasure(tx, await guestConversationIdsByAddress(tx, address), subject.id);
    }

    const moves: { conversationId: string; moved: TicketMove | null }[] = [];
    for (const conversation of await openConversationsOfRequester(tx, subject.id)) {
      for (const session of await liveSessionsOf(tx, conversation.id)) {
        const outcome = nextChatState(session.state, { type: "end", by: "system" });
        if (outcome.kind !== "change") continue;
        await endSession(tx, session.id, session.state, {
          endedBy: "system",
          clearAgent: outcome.t.agent === "clear",
          at: now,
        });
      }
      const result = await closeOnRequesterErasure(tx, conversation.id, now);
      moves.push({ conversationId: conversation.id, moved: result ? moveOf(result) : null });
    }

    const assetIds = await detachRequesterFiles(tx, subject.id);
    await deleteRequesterReadStates(tx, subject.id);
    await forgetCannedReplyAuthor(tx, subject.id);
    for (const visitorId of await visitorIdsOfUser(tx, subject.id)) {
      await revokeVisitor(tx, visitorId, hashOpaqueToken(generateOpaqueToken()), now);
    }

    return async () => {
      await removeHelpdeskFiles(assetIds, "helpdesk: the requester was erased", "erasure");
      if (address) await revokeGuestLinksForAddress(address, now);
      for (const { conversationId, moved } of moves) {
        if (moved) await publishTicketChanged(conversationId, { moved });
      }
    };
  },
});
