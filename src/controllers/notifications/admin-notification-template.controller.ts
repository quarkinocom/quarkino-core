import type { FastifyReply, FastifyRequest } from "fastify";
import type { NotificationAudience } from "../../generated/prisma/enums.js";
import type { ChannelKind } from "../../services/notifications/channels/kinds.js";
import {
  getTemplateForAdmin,
  previewTemplateForAdmin,
  resetTemplateForAdmin,
  saveTemplateForAdmin,
} from "../../services/notifications/template-admin.service.js";
import { testSendTemplateForAdmin } from "../../services/notifications/test-send.service.js";
import { getDefaultLocale } from "../../services/i18n/locale-settings.js";
import {
  AuditAction,
  AuditTargetType,
  recordAudit,
  type AuditActionValue,
} from "../../services/audit/audit.service.js";

function audit(request: FastifyRequest, key: string, action: AuditActionValue, metadata: object) {
  return recordAudit(
    {
      actorId: request.user.userId,
      action,
      targetType: AuditTargetType.NotificationEvent,
      targetId: key,
      metadata,
    },
    request.log,
  );
}

/** The locale an admin is managing — explicit `?locale`/body.locale, else the instance default. */
async function resolveManageLocale(locale: string | undefined): Promise<string> {
  return locale ?? (await getDefaultLocale());
}

type Params = { key: string; channelKind: ChannelKind };

export async function getTemplate(
  request: FastifyRequest<{
    Params: Params;
    Querystring: { audience: NotificationAudience; locale?: string };
  }>,
  reply: FastifyReply,
) {
  const { key, channelKind } = request.params;
  const locale = await resolveManageLocale(request.query.locale);
  return reply.send(await getTemplateForAdmin(key, channelKind, request.query.audience, locale));
}

export async function putTemplate(
  request: FastifyRequest<{
    Params: Params;
    Body: {
      audience: NotificationAudience;
      locale?: string;
      subject: string;
      body: string;
      patternRef?: string | null;
      patternArgs?: string[];
      buttons?: { text: string; url?: string; data?: string }[];
    };
  }>,
  reply: FastifyReply,
) {
  const { key, channelKind } = request.params;
  const { audience, subject, body } = request.body;
  const locale = await resolveManageLocale(request.body.locale);
  // 🔴 The pattern fields were destructured away here (#934). The schema
  // declares them under `additionalProperties: false`, so a caller sending them
  // got a 200 and nothing stored — a request accepted and discarded, which is
  // the one answer that teaches an operator the wrong thing.
  //
  // Forwarded as-is, `undefined` included: the distinction between "not
  // mentioned" and "explicitly null" is made at the service, and flattening it
  // here would be the same defect one layer up.
  const template = await saveTemplateForAdmin(key, channelKind, audience, locale, {
    subject,
    body,
    ...(request.body.patternRef !== undefined ? { patternRef: request.body.patternRef } : {}),
    ...(request.body.patternArgs !== undefined ? { patternArgs: request.body.patternArgs } : {}),
    ...(request.body.buttons !== undefined ? { buttons: request.body.buttons } : {}),
  });
  await audit(request, key, AuditAction.NotificationTemplateUpdate, {
    channelKind,
    audience,
    locale,
  });
  return reply.send(template);
}

export async function resetTemplate(
  request: FastifyRequest<{
    Params: Params;
    Body: { audience: NotificationAudience; locale?: string };
  }>,
  reply: FastifyReply,
) {
  const { key, channelKind } = request.params;
  const locale = await resolveManageLocale(request.body.locale);
  const template = await resetTemplateForAdmin(key, channelKind, request.body.audience, locale);
  await audit(request, key, AuditAction.NotificationTemplateReset, {
    channelKind,
    audience: request.body.audience,
    locale,
  });
  return reply.send(template);
}

export async function previewTemplate(
  request: FastifyRequest<{
    Params: Params;
    Body: { audience: NotificationAudience; locale?: string; subject?: string; body?: string };
  }>,
  reply: FastifyReply,
) {
  const { key, channelKind } = request.params;
  const { audience, subject, body } = request.body;
  const locale = await resolveManageLocale(request.body.locale);
  return reply.send(
    await previewTemplateForAdmin(key, channelKind, audience, locale, { subject, body }),
  );
}

/**
 * One real message to the acting operator (M51 T51.3b, #343).
 *
 * Note what is NOT read from the request: there is no destination in the body,
 * in the params or in the query. The address comes from `request.user.userId`
 * and from nowhere else.
 */
export async function testSendTemplate(
  request: FastifyRequest<{
    Params: Params;
    Body: { audience: NotificationAudience; locale?: string };
  }>,
  reply: FastifyReply,
) {
  const { key, channelKind } = request.params;
  const locale = await resolveManageLocale(request.body.locale);
  const result = await testSendTemplateForAdmin(
    key,
    channelKind,
    request.body.audience,
    locale,
    request.user.userId,
  );
  await audit(request, key, AuditAction.NotificationTemplateTestSend, {
    channelKind,
    audience: request.body.audience,
    locale,
    status: result.status,
  });
  return reply.send(result);
}
