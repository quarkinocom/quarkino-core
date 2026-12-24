import {
  defineAccountMergeStep,
  moveRowsWhereFree,
} from "../../../modules/kernel/public/accounts.js";
import { operatorReaderKey } from "../../../repositories/helpdesk/desk.repository.js";
import { moveRequesterMessages } from "../../../repositories/helpdesk/lifecycle.repository.js";

/**
 * The helpdesk's part of a merge of two accounts (#182 C12, D-011 §4.9): the
 * rows one statement cannot simply re-point. The conversations the absorbed
 * account opened move with `requesterUserId` (`models.ts`); its chat visitors
 * move with `userId`. In each step here the survivor's row wins and the
 * absorbed account's is left with it: nothing is deleted.
 */

/**
 * What the absorbed account wrote as the REQUESTER moves with its
 * conversations. What it wrote as an operator stays: that reply is the act of
 * the operator who wrote it, in an organisation that gave them the seat, and a
 * merge of two customer accounts must not make the survivor its author.
 */
const requesterMessages = defineAccountMergeStep({
  key: "helpdesk.requester_messages",
  order: 900,
  async run(tx, { fromUserId, intoUserId }) {
    return { requesterMessagesMoved: await moveRequesterMessages(tx, fromUserId, intoUserId) };
  },
});

/**
 * An operator's place in a conversation (`user:<id>`): one per operator per
 * conversation, so it moves where the survivor has none there, and is renamed
 * to the survivor's key as it moves. Where both have one, the survivor's stands.
 * A requester's own place (`requester`) names no account and moves with nothing.
 */
const readStates = defineAccountMergeStep({
  key: "helpdesk.read_states",
  order: 910,
  async run(tx, context) {
    const { moved, stayed } = await moveRowsWhereFree(
      tx,
      "HelpdeskReadState",
      {
        column: "userId",
        unique: [["conversationId"]],
        set: { readerKey: operatorReaderKey(context.intoUserId) },
      },
      context,
    );
    return { readStatesMoved: moved, readStatesLeft: stayed };
  },
});

/** Who follows a conversation: one row per operator per conversation, moved where the survivor has none. */
const participants = defineAccountMergeStep({
  key: "helpdesk.participants",
  order: 920,
  async run(tx, context) {
    const { moved, stayed } = await moveRowsWhereFree(
      tx,
      "HelpdeskParticipant",
      { column: "userId", unique: [["conversationId"]] },
      context,
    );
    return { participantsMoved: moved, participantsLeft: stayed };
  },
});

export const HELPDESK_MERGE_STEPS = [requesterMessages, readStates, participants];
