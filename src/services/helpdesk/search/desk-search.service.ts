import { resolveMessage } from "../../../i18n/message-catalog.js";
import { requesterNameForAll } from "../core/requester-identity.js";
import {
  searchVisibleConversations,
  type DeskSearchRow,
} from "../../../repositories/helpdesk/search.repository.js";
import type { AdminSearchHit } from "../../admin-search/types.js";
import { countConversations } from "../core/conversation.service.js";
import { auditWideRead } from "../core/cross-org-audit.js";
import { phoneSearchDigits } from "../../../utils/phone.js";
import { otpPolicy } from "../../settings/auth-settings.js";
import { operatorScopeIn, speaksForInstance } from "../core/operator-scope.js";

/**
 * The helpdesk in the back office's search box and on its dashboard (#182 C13).
 *
 * Both are reached from the kernel's routes (`GET /admin/search`, the
 * dashboard), not the helpdesk's, so each builds the operator's scope itself,
 * from the account and the acting organisation, exactly as a request of theirs
 * to `/admin/helpdesk` would be scoped (`operatorScopeIn`). Every read goes
 * through that scope's predicate: there is no other door.
 */

/** The panel's screen for one conversation, under the desk's nav path. */
export const conversationAdminPath = (id: string) => `/engagement/helpdesk/${id}`;

/** The hit type the panel reads a helpdesk hit by. */
export const DESK_HIT_TYPE = "helpdesk_conversation";

const TICKET_NUMBER = /^#?(\d{1,9})$/;

/** A ticket's status, as the hit's subtitle says it. Named literally, so the catalogue's keys are reached. */
const STATUS_KEY: Readonly<Record<string, string>> = {
  NEW: "helpdesk.search.status.new",
  OPEN: "helpdesk.search.status.open",
  PENDING: "helpdesk.search.status.pending",
  ON_HOLD: "helpdesk.search.status.on_hold",
  SOLVED: "helpdesk.search.status.solved",
  CLOSED: "helpdesk.search.status.closed",
};

function hitOf(row: DeskSearchRow, locale: string): AdminSearchHit {
  const name =
    requesterNameForAll(row)?.trim() || resolveMessage("helpdesk.search.no_name", locale);
  if (row.ticket) {
    const status = STATUS_KEY[row.ticket.status];
    return {
      id: row.id,
      title: resolveMessage("helpdesk.search.ticket_title", locale, {
        params: { number: row.ticket.number, subject: row.ticket.subject },
      }),
      subtitle: status ? `${name} · ${resolveMessage(status, locale)}` : name,
      type: DESK_HIT_TYPE,
      adminPath: conversationAdminPath(row.id),
    };
  }
  return {
    id: row.id,
    title: resolveMessage("helpdesk.search.conversation_title", locale, { params: { name } }),
    subtitle: resolveMessage(
      row.isOpen ? "helpdesk.search.conversation_open" : "helpdesk.search.conversation_closed",
      locale,
    ),
    type: DESK_HIT_TYPE,
    adminPath: conversationAdminPath(row.id),
  };
}

/**
 * The conversations an operator may open that match `query`: by ticket number,
 * subject, the requester's name, and the email or phone the conversation
 * itself holds. The requester's account is matched only for an operator who
 * speaks for the instance (#182 T1): to an organisation's operator, an address
 * known only to another organisation answers exactly as an address nobody
 * holds.
 */
export async function searchDeskConversations(input: {
  userId: string;
  organizationId: string;
  query: string;
  limit: number;
  locale: string;
}): Promise<AdminSearchHit[]> {
  const scope = await operatorScopeIn(input.userId, input.organizationId);
  if (!scope) return [];
  const text = input.query.trim();
  if (!text) return [];
  const numbered = TICKET_NUMBER.exec(text);
  const rows = await searchVisibleConversations(
    scope,
    {
      text,
      phoneDigits: phoneSearchDigits(text, (await otpPolicy()).defaultCallingCode),
      number: numbered ? Number(numbered[1]) : null,
      accountFields: speaksForInstance(scope),
    },
    input.limit,
  );
  // A search over every organisation is a list over every organisation: one entry, as the desk's list.
  await auditWideRead(scope, "search");
  return rows.map((row) => hitOf(row, input.locale));
}

/** The desk's three dashboard tiles. */
export type DeskTile = "open" | "unassigned" | "mine";

/**
 * One tile's figure: the desk's own badge (`GET /admin/helpdesk/conversations/counts`,
 * `countConversations`), read for this operator in this organisation, so a
 * tile and the queue it stands for cannot disagree. `open` is the `all` view's
 * open total. Over every organisation it is audited as the counts are, once
 * per tile read (`countConversations`).
 */
export async function deskTileCount(
  tile: DeskTile,
  userId: string,
  organizationId: string,
): Promise<number> {
  const scope = await operatorScopeIn(userId, organizationId);
  if (!scope) return 0;
  const counts = await countConversations(scope);
  switch (tile) {
    case "open":
      return counts.all;
    case "unassigned":
      return counts.unassigned;
    case "mine":
      return counts.mine;
  }
}
