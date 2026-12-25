import { defineAccountMergeStep } from "../../../modules/kernel/public/accounts.js";
import { moveRequesterMessages } from "../../../repositories/helpdesk/lifecycle.repository.js";

/**
 * The helpdesk's part of a merge of two accounts (#182 C12): what one
 * statement cannot simply re-point. The conversations the absorbed account
 * opened move with `requesterUserId`, and its chat visitors with `userId`
 * (`models.ts`); an operator's read places and followings stay with it, as
 * their entries say.
 *
 * `authorUserId` names both a requester and an operator, so a message cannot
 * move by its column. What the absorbed account wrote as the REQUESTER moves
 * with its conversations; what it wrote as an operator stays: that reply is the
 * act of the operator who wrote it, in an organisation that gave them the seat,
 * and a merge of two customer accounts must not make the survivor its author.
 */
const requesterMessages = defineAccountMergeStep({
  key: "helpdesk.requester_messages",
  order: 900,
  async run(tx, { fromUserId, intoUserId }) {
    return { requesterMessagesMoved: await moveRequesterMessages(tx, fromUserId, intoUserId) };
  },
});

export const HELPDESK_MERGE_STEPS = [requesterMessages];
