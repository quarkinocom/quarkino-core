import type { SmsForm } from "../../services/notifications/render/contracts.js";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { NotificationAudience } from "../../generated/prisma/enums.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { localisedTestResult } from "./test-result-edge.js";
import {
  addRouteStepForAdmin,
  getEventForAdmin,
  listEventsForAdmin,
  removeRouteStepForAdmin,
  reorderRouteForAdmin,
  setEventChannelForAdmin,
  updateEventForAdmin,
  testEventForAdmin,
  type EventTestTarget,
  type EventDTO,
  type SetEventChannelInput,
} from "../../services/notifications/event-admin.service.js";
import {
  AuditAction,
  AuditTargetType,
  recordAudit,
  type AuditActionValue,
} from "../../services/audit/audit.service.js";
import type { PageRequest } from "../../utils/pagination.js";
import { translatorFor } from "../../i18n/request-translator.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { localizeEvent } from "../../services/notifications/event-labels.js";

/** An event, named in the language of the request (#20 D14). The audit keeps the row's own word. */
async function sendEvent(request: FastifyRequest, reply: FastifyReply, event: EventDTO) {
  return reply.send(localizeEvent(event, await resolveRequestLocale(request)));
}

function audit(
  request: FastifyRequest,
  key: string,
  action: AuditActionValue,
  metadata?: Prisma.InputJsonObject,
) {
  return recordAudit(
    {
      actorId: request.user.userId,
      action,
      targetType: AuditTargetType.NotificationEvent,
      targetId: key,
      ...(metadata === undefined ? {} : { metadata }),
    },
    request.log,
  );
}

/**
 * What the route became, for the audit row (#765).
 *
 * 🔴 SORTED HERE RATHER THAN TRUSTED FROM THE READ. `findEventWithRoutes`
 * already returns the steps in this order, and that is precisely why the audit
 * must not depend on it: this metadata's whole content is an ORDER, so a clause
 * in a repository somebody is free to change would be an unstated premise of an
 * auditor's record. The one thing the row asserts is the one thing it computes.
 *
 * The WHOLE event's routes, not just the mutated one. Two reasons: a removal
 * knows only a step id, so there is no route to scope it to without reading the
 * event back a second time; and the question an auditor actually has is "where
 * does this event's message go now", which the whole set answers and a fragment
 * does not.
 */
function routeSnapshot(event: EventDTO): Prisma.InputJsonObject {
  const routes = [...event.channels]
    .sort(
      (a, b) =>
        a.channelKind.localeCompare(b.channelKind) ||
        a.audience.localeCompare(b.audience) ||
        a.position - b.position,
    )
    .map((step) => ({
      stepId: step.id,
      channelKind: step.channelKind,
      audience: step.audience,
      channelId: step.channelId,
      position: step.position,
      isEnabled: step.isEnabled,
    }));
  return { routes };
}

export async function getEvents(
  request: FastifyRequest<{ Querystring: PageRequest }>,
  reply: FastifyReply,
) {
  // Group labels are resolved at the edge, in the locale THIS request
  // negotiated, so the service below deals only in message keys.
  const page = await listEventsForAdmin(request.query, await translatorFor(request));
  const locale = await resolveRequestLocale(request);
  return reply.send({
    ...page,
    groups: page.groups.map((group) => ({
      ...group,
      events: group.events.map((event) => localizeEvent(event, locale)),
    })),
  });
}

export async function getEvent(
  request: FastifyRequest<{ Params: { key: string } }>,
  reply: FastifyReply,
) {
  return sendEvent(request, reply, await getEventForAdmin(request.params.key));
}

export async function patchEvent(
  request: FastifyRequest<{
    Params: { key: string };
    Body: { isEnabled?: boolean; smsForm?: SmsForm };
  }>,
  reply: FastifyReply,
) {
  const before = await getEventForAdmin(request.params.key);
  const event = await updateEventForAdmin(request.params.key, request.body);
  // F-649: the old and the new value of what the request changed, so the row
  // answers "who switched it off, and from what".
  const changed = (["isEnabled", "smsForm"] as const).filter(
    (field) => request.body[field] !== undefined && before[field] !== event[field],
  );
  await audit(
    request,
    request.params.key,
    AuditAction.NotificationEventUpdate,
    Object.fromEntries(
      changed.map((field) => [field, { before: before[field], after: event[field] }]),
    ),
  );
  return sendEvent(request, reply, event);
}

export async function patchEventChannel(
  request: FastifyRequest<{
    Params: { key: string; channelKind: string };
    Body: SetEventChannelInput;
  }>,
  reply: FastifyReply,
) {
  const event = await setEventChannelForAdmin(
    request.params.key,
    request.params.channelKind,
    request.body,
  );
  await audit(request, request.params.key, AuditAction.NotificationEventUpdate);
  return sendEvent(request, reply, event);
}

/**
 * Append a fallback to a route, remove one, or reorder the whole list
 * (M41 T41.2a).
 *
 * All three are audited, because a routing change decides which gateway a
 * customer's message goes through and what it costs — and the next message uses
 * the new order without a restart, so there is no deploy record to read instead.
 */
export async function postRouteStep(
  request: FastifyRequest<{
    Params: { key: string; channelKind: string };
    Body: { audience: NotificationAudience; channelId: string };
  }>,
  reply: FastifyReply,
) {
  const event = await addRouteStepForAdmin(
    request.params.key,
    request.params.channelKind,
    request.body.audience,
    request.body.channelId,
  );
  await audit(
    request,
    request.params.key,
    AuditAction.NotificationEventRouteAppend,
    routeSnapshot(event),
  );
  return sendEvent(request, reply, event);
}

export async function deleteRouteStep(
  request: FastifyRequest<{ Params: { key: string; stepId: string } }>,
  reply: FastifyReply,
) {
  const event = await removeRouteStepForAdmin(request.params.key, request.params.stepId);
  await audit(
    request,
    request.params.key,
    AuditAction.NotificationEventRouteRemove,
    routeSnapshot(event),
  );
  return sendEvent(request, reply, event);
}

export async function putRouteOrder(
  request: FastifyRequest<{
    Params: { key: string; channelKind: string };
    Body: { audience: NotificationAudience; stepIds: string[] };
  }>,
  reply: FastifyReply,
) {
  const event = await reorderRouteForAdmin(
    request.params.key,
    request.params.channelKind,
    request.body.audience,
    request.body.stepIds,
  );
  await audit(
    request,
    request.params.key,
    AuditAction.NotificationEventRouteReorder,
    routeSnapshot(event),
  );
  return sendEvent(request, reply, event);
}

export async function testEvent(
  request: FastifyRequest<{ Params: { key: string }; Body: EventTestTarget | null }>,
  reply: FastifyReply,
) {
  const { id, email } = request.adminUser!;
  const result = await testEventForAdmin(request.params.key, { id, email }, request.body ?? {});
  await audit(request, request.params.key, AuditAction.NotificationEventTest);
  return reply.send(await localisedTestResult(request, result));
}
