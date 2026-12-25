import { prisma } from "./db.js";

/**
 * Canned replies for the helpdesk's tests (#182 C11), written straight to the
 * table: a personal one when an owner is given, else a shared one (of a team
 * when one is given).
 */
export const CANNED = "/admin/helpdesk/canned-replies";

let n = 0;
export function cannedReply(
  organizationId: string,
  over: {
    ownerUserId?: string;
    departmentId?: string;
    shortcut?: string;
    title?: string;
    body?: Record<string, string>;
  } = {},
) {
  n += 1;
  return prisma.helpdeskCannedReply.create({
    data: {
      organizationId,
      ownerUserId: over.ownerUserId ?? null,
      departmentId: over.departmentId ?? null,
      shortcut: over.shortcut ?? `r${n}-${Math.random().toString(36).slice(2, 8)}`,
      title: over.title ?? `Reply ${n}`,
      body: over.body ?? { en: "Hello {{requester.name}}" },
    },
  });
}
