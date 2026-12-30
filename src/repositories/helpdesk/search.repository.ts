import { prisma } from "../../database/prisma.js";
import { SITE_NAME } from "../../services/helpdesk/core/requester-identity.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type { OperatorScope } from "../../services/helpdesk/core/operator-scope.js";
import { conversationWhere } from "../../services/helpdesk/core/visibility.js";

/**
 * The back office's search over the helpdesk (#182 C13, shared-foundations §14).
 *
 * A list, so it ANDs the operator's visibility predicate into its own `where`
 * (`conversationWhere`): a conversation the operator may not open is never a
 * hit, and never a hit's count. `helpdesk-visible-loads.test.ts` holds it.
 */

/** What one query matches. */
export interface DeskSearchMatch {
  /** The digits to look for in a phone (`phoneSearchDigits`); none where the text is no number. */
  phoneDigits: readonly string[];
  /** The query, trimmed: matched anywhere in the text fields, any case. */
  text: string;
  /** The query read as a ticket number (`12`, `#12`), or null. Matched exactly. */
  number: number | null;
  /**
   * Whether the requester's ACCOUNT is matched too: its name, email and phone.
   * Only for an operator who speaks for the instance (#182 T1): an
   * organisation's operator matches what the organisation's own conversation
   * holds, or a search by address would confirm an account the organisation
   * has never been written to by.
   */
  accountFields: boolean;
}

export interface DeskSearchRow {
  id: string;
  requesterName: string | null;
  requesterVisitor: { externalId: string | null; name: string | null } | null;
  isOpen: boolean;
  ticket: { number: number; subject: string; status: string } | null;
}

export function searchVisibleConversations(
  scope: OperatorScope,
  match: DeskSearchMatch,
  take: number,
): Promise<DeskSearchRow[]> {
  const contains = { contains: match.text, mode: "insensitive" } as const;
  const any: Prisma.HelpdeskConversationWhereInput[] = [
    { requesterName: contains },
    { requesterEmail: contains },
    { requesterPhone: contains },
    ...match.phoneDigits.map((digits) => ({ requesterPhone: { contains: digits } })),
    { ticket: { is: { subject: contains } } },
  ];
  if (match.number !== null) any.push({ ticket: { is: { number: match.number } } });
  if (match.accountFields) {
    any.push({
      requesterUser: {
        is: {
          OR: [
            { firstName: contains },
            { lastName: contains },
            { email: contains },
            { phone: contains },
            ...match.phoneDigits.map((digits) => ({ phone: { contains: digits } })),
          ],
        },
      },
    });
  }
  return prisma.helpdeskConversation.findMany({
    where: { AND: [conversationWhere(scope), { OR: any }] },
    orderBy: [
      { lastMessageAt: { sort: "desc", nulls: "last" } },
      { createdAt: "desc" },
      { id: "asc" },
    ],
    take,
    select: {
      id: true,
      requesterName: true,
      requesterVisitor: SITE_NAME,
      isOpen: true,
      ticket: { select: { number: true, subject: true, status: true } },
    },
  });
}
