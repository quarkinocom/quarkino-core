import type { FastifyReply, FastifyRequest } from "fastify";
import {
  exportSubscribersCsv,
  getSubscriberForAdmin,
  listSubscribersForAdmin,
  unsubscribeOnRequest,
  type ListSubscribersQuery,
} from "../services/newsletter-admin.service.js";
import {
  AuditAction,
  AuditTargetType,
  recordAudit,
} from "../../../../services/audit/audit.service.js";
import { recordBulkExport } from "../../../../services/audit/bulk-export-audit.js";

export async function getSubscribers(
  request: FastifyRequest<{ Querystring: ListSubscribersQuery }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await listSubscribersForAdmin(request.query));
}

export async function getSubscriberById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await getSubscriberForAdmin(request.params.id));
}

/** POST /admin/newsletter/subscribers/{id}/unsubscribe — somebody asked an operator to be taken off. */
export async function postSubscriberUnsubscribe(
  request: FastifyRequest<{ Params: { id: string }; Body: { reason: string } }>,
  reply: FastifyReply,
) {
  const { subscriber, changed } = await unsubscribeOnRequest(request.params.id);
  if (changed) {
    await recordAudit(
      {
        actorId: request.user.userId,
        action: AuditAction.NewsletterSubscriberUnsubscribe,
        targetType: AuditTargetType.NewsletterSubscriber,
        targetId: subscriber.id,
        metadata: { reason: request.body.reason.trim() },
      },
      request.log,
    );
  }
  return reply.code(200).send(subscriber);
}

export async function getSubscribersExport(
  request: FastifyRequest<{ Querystring: ListSubscribersQuery }>,
  reply: FastifyReply,
) {
  const { csv, rowCount } = await exportSubscribersCsv(request.query);
  // The second synchronous export with no record (#814). A subscriber list is
  // a file of email addresses and the consent decision attached to each — the
  // one document in this system whose whole content is personal data. The
  // filter recorded is every one the file was taken under (#1127): "every
  // address" and "the two I ticked" are different acts.
  await recordBulkExport(
    request,
    "newsletter_subscribers",
    rowCount,
    Object.fromEntries(
      Object.entries(request.query).map(([key, value]) => [
        key,
        typeof value === "string" || typeof value === "number" ? String(value) : null,
      ]),
    ),
  );
  return reply
    .header("content-type", "text/csv; charset=utf-8")
    .header("content-disposition", 'attachment; filename="newsletter-subscribers.csv"')
    .code(200)
    .send(csv);
}
