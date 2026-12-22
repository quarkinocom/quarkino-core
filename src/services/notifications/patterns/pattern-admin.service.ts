/**
 * An operator binds a gateway's approved pattern to an event (M80 T80.10).
 *
 * A pattern is written and approved in the gateway's own panel; what is kept
 * here is its code and which event variable feeds which of its parameters, per
 * channel, per event, per locale. Where the gateway can be asked about one of
 * its patterns, it is asked at save: a code it does not know, or whose
 * placeholders are not the ones bound, is refused here and not discovered from
 * a delivery log on the day somebody needs a sign-in code.
 */

import { prisma } from "../../../database/prisma.js";
import type { NotificationAudience } from "../../../generated/prisma/enums.js";
import { ConflictError, NotFoundError, ValidationError } from "../../../utils/app-error.js";
import { findChannelById } from "../../../repositories/notifications/notification.repository.js";
import { getEventDefinition } from "../events/registry.js";
import { findProvider } from "../providers/registry.js";
import type { PatternSupport } from "../providers/types.js";
import { isEnabledLocale } from "../../i18n/locale-settings.js";
import { readPatternParams, type PatternParam } from "./resolve.js";

/** What the gateway said about the pattern when it was bound. Null: it could not be asked. */
export interface PatternCheck {
  usable: boolean;
  status: string;
}

export interface ChannelPatternDTO {
  id: string;
  channelId: string;
  eventKey: string;
  audience: NotificationAudience;
  locale: string;
  patternRef: string;
  params: PatternParam[];
  updatedAt: string;
}

export interface ChannelPatternListDTO {
  /** How this channel's gateway takes a pattern's values, so a form knows whether names matter. */
  params: PatternSupport["params"];
  patterns: ChannelPatternDTO[];
}

export interface BindPatternInput {
  eventKey: string;
  audience: NotificationAudience;
  locale: string;
  patternRef: string;
  params?: PatternParam[];
}

type Row = Awaited<ReturnType<typeof prisma.notificationChannelPattern.findFirstOrThrow>>;

const toDTO = (row: Row): ChannelPatternDTO => ({
  id: row.id,
  channelId: row.channelId,
  eventKey: row.eventKey,
  audience: row.audience,
  locale: row.locale,
  patternRef: row.patternRef,
  params: readPatternParams(row.params),
  updatedAt: row.updatedAt.toISOString(),
});

/** The channel, and proof that its gateway sends patterns at all. */
async function patternChannelOr4xx(channelId: string) {
  const channel = await findChannelById(channelId);
  if (!channel) {
    throw new NotFoundError({ messageKey: "notification.notification_channel_not_found" });
  }
  const provider = findProvider(channel.type);
  if (!provider?.patterns) {
    // The channel exists and the request is well-formed; it is this gateway
    // that has no such thing as a pattern.
    throw new ConflictError({ messageKey: "notification.channel_sends_no_patterns" });
  }
  return { channel, provider, support: provider.patterns };
}

export async function listChannelPatterns(channelId: string): Promise<ChannelPatternListDTO> {
  const { support } = await patternChannelOr4xx(channelId);
  const rows = await prisma.notificationChannelPattern.findMany({
    where: { channelId },
    orderBy: [{ eventKey: "asc" }, { audience: "asc" }, { locale: "asc" }],
  });
  return { params: support.params, patterns: rows.map(toDTO) };
}

export async function bindChannelPattern(
  channelId: string,
  input: BindPatternInput,
): Promise<{ pattern: ChannelPatternDTO; check: PatternCheck | null }> {
  const { channel, provider, support } = await patternChannelOr4xx(channelId);

  const definition = getEventDefinition(input.eventKey);
  if (!definition) {
    throw new NotFoundError({ messageKey: "notification.notification_event_not_found" });
  }
  if (!definition.channels.includes("sms")) {
    throw new ValidationError(
      { eventKey: "notification.pattern_event_has_no_sms" },
      { messageKey: "notification.pattern_event_has_no_sms" },
    );
  }
  const reaches = input.audience === "USER" ? definition.audience.user : definition.audience.admin;
  if (input.audience === "BOTH" || !reaches) {
    throw new ValidationError(
      { audience: "notification.pattern_audience_not_of_event" },
      { messageKey: "notification.pattern_audience_not_of_event" },
    );
  }
  if (!(await isEnabledLocale(input.locale))) {
    throw new ValidationError(
      { locale: "notification.pattern_locale_not_enabled" },
      { messageKey: "notification.pattern_locale_not_enabled" },
    );
  }

  const patternRef = input.patternRef.trim();
  const params = (input.params ?? []).map((entry) => ({
    param: entry.param.trim(),
    variable: entry.variable.trim(),
  }));
  // A value the event does not have would be sent as an empty string on every
  // message, which is a wrong text and not an error anybody sees.
  const undeclared = params.filter(({ variable }) => !definition.variables.includes(variable));
  if (undeclared.length > 0) {
    throw new ValidationError(
      { params: "notification.pattern_args_undeclared" },
      {
        messageKey: "notification.pattern_args_undeclared",
        params: {
          undeclared: undeclared.map(({ variable }) => variable).join(", "),
          allowed: definition.variables.join(", "),
        },
      },
    );
  }
  const names = params.map(({ param }) => param);
  if (new Set(names).size !== names.length) {
    throw new ValidationError(
      { params: "notification.pattern_params_repeated" },
      { messageKey: "notification.pattern_params_repeated" },
    );
  }

  // Ask the gateway, where it can be asked. Unreachable is not a refusal: the
  // binding is saved and the answer says it went unchecked.
  let check: PatternCheck | null = null;
  if (provider.describePattern) {
    let described: Awaited<ReturnType<NonNullable<typeof provider.describePattern>>> | undefined;
    try {
      described = await provider.describePattern(channel.config, patternRef);
    } catch {
      described = undefined;
    }
    if (described === null) {
      throw new ValidationError(
        { patternRef: "notification.pattern_unknown_at_gateway" },
        { messageKey: "notification.pattern_unknown_at_gateway" },
      );
    }
    if (described) {
      check = { usable: described.usable, status: described.status };
      const expected = [...described.params].sort();
      const bound = [...names].sort();
      const same =
        support.params === "named"
          ? expected.length === bound.length && expected.every((name, i) => name === bound[i])
          : expected.length === bound.length;
      // Only where the gateway told us its placeholders: an empty list is
      // "it did not say", not "it has none".
      if (described.params.length > 0 && !same) {
        throw new ValidationError(
          { params: "notification.pattern_params_mismatch" },
          {
            messageKey: "notification.pattern_params_mismatch",
            params: { expected: described.params.join(", ") },
          },
        );
      }
    }
  }

  const row = await prisma.notificationChannelPattern.upsert({
    where: {
      channelId_eventKey_audience_locale: {
        channelId,
        eventKey: input.eventKey,
        audience: input.audience,
        locale: input.locale,
      },
    },
    create: {
      channelId,
      eventKey: input.eventKey,
      audience: input.audience,
      locale: input.locale,
      patternRef,
      params,
    },
    update: { patternRef, params },
  });
  return { pattern: toDTO(row), check };
}

export async function unbindChannelPattern(channelId: string, patternId: string): Promise<void> {
  // Scoped to the channel in the path: an id from another channel is not found.
  const target = await prisma.notificationChannelPattern.findFirst({
    where: { id: patternId, channelId },
  });
  if (target) {
    // F-537: an event sent as a pattern has nothing else to send. The last
    // binding of it, on any channel, is not removed from under it: the first
    // sign would be a failed sign-in.
    const event = await prisma.notificationEvent.findUnique({
      where: { key: target.eventKey },
      select: { smsForm: true },
    });
    if (event?.smsForm === "pattern") {
      const others = await prisma.notificationChannelPattern.count({
        where: { eventKey: target.eventKey, audience: target.audience, id: { not: target.id } },
      });
      if (others === 0) {
        throw new ConflictError({
          messageKey: "notification.pattern_last_of_pattern_event",
          params: { event: target.eventKey },
        });
      }
    }
  }
  const removed = await prisma.notificationChannelPattern.deleteMany({
    where: { id: patternId, channelId },
  });
  if (removed.count === 0) {
    throw new NotFoundError({ messageKey: "notification.channel_pattern_not_found" });
  }
}
