/**
 * Which approved pattern each channel of a route would send (M80 T80.10).
 *
 * A pattern's text lives at the gateway, under the account a channel holds. So
 * the code is the channel's, per event and per locale, and the message is built
 * per CHANNEL: `rendered` in the delivery job is keyed by contract and cannot
 * hold two channels' codes for one notification.
 *
 * Read at `notify()` time, like the render, so the worker sends what was decided
 * when the event happened and makes no query of its own.
 */

import { prisma } from "../../../database/prisma.js";
import type { NotificationAudience } from "../../../generated/prisma/enums.js";
import { findProvider } from "../providers/registry.js";
import type { RenderContext } from "../render/interpolate.js";
import {
  DEFAULT_SMS_FORM,
  isSmsForm,
  type PatternChannelMessage,
  type SmsForm,
} from "../render/contracts.js";

/** One gateway parameter and the event variable that feeds it. */
export interface PatternParam {
  param: string;
  variable: string;
}

/** What the delivery job carries about patterns. Absent when no channel on the route sends them. */
export interface RoutePatterns {
  form: SmsForm;
  /** By channel id. A channel with no entry has no pattern bound for this event and locale. */
  byChannel: Record<string, PatternChannelMessage>;
}

/** The stored list, read defensively: it is JSON an older version or a hand may have written. */
export function readPatternParams(raw: unknown): PatternParam[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    if (typeof entry !== "object" || entry === null) return [];
    const { param, variable } = entry as Record<string, unknown>;
    return typeof param === "string" && typeof variable === "string" ? [{ param, variable }] : [];
  });
}

/** What a parameter with no value says. */
const NO_VALUE = "-";

/** The message a binding makes of one event's variables. No text is produced at all. */
export function patternMessage(
  to: string,
  patternRef: string,
  params: readonly PatternParam[],
  context: RenderContext,
): PatternChannelMessage {
  // The gateway is told every parameter it expects, and none of them empty: a
  // refused request is final here (`classifyIppanelFailure`), so one blank value
  // could cost the customer the whole text.
  const valueOf = (variable: string) => context[variable]?.trim() || NO_VALUE;
  return {
    shape: "pattern",
    to,
    patternRef,
    args: params.map(({ variable }) => valueOf(variable)),
    values: Object.fromEntries(params.map(({ param, variable }) => [param, valueOf(variable)])),
  };
}

export interface RoutePatternsInput {
  eventKey: string;
  audience: NotificationAudience;
  /** The recipient's locale, then the instance's default: a pattern is registered per language. */
  locales: readonly string[];
  channels: readonly { id: string; type: string }[];
  to: string;
  /**
   * The event's variables as they are read in a language. A pattern's is the one it
   * is bound for: the instance may hold no text of its own in it, and then the
   * text's language is another.
   */
  contextIn: (locale: string) => RenderContext;
  /** The template's own reference: the fallback for an instance with one gateway. */
  template: { locale: string; patternRef?: string | null; patternArgs?: string[] | null };
}

export async function patternsForRoute(input: RoutePatternsInput): Promise<RoutePatterns | null> {
  const capable = input.channels.filter((channel) => findProvider(channel.type)?.patterns);
  if (capable.length === 0) return null;

  const [event, bindings] = await Promise.all([
    prisma.notificationEvent.findUnique({
      where: { key: input.eventKey },
      select: { smsForm: true },
    }),
    prisma.notificationChannelPattern.findMany({
      where: {
        eventKey: input.eventKey,
        audience: input.audience,
        channelId: { in: capable.map((channel) => channel.id) },
        locale: { in: [...input.locales] },
      },
    }),
  ]);

  const fallbackRef = input.template.patternRef?.trim();
  const byChannel: Record<string, PatternChannelMessage> = {};
  for (const channel of capable) {
    const own = input.locales
      .map((locale) =>
        bindings.find((row) => row.channelId === channel.id && row.locale === locale),
      )
      .find((row) => row !== undefined);
    if (own) {
      byChannel[channel.id] = patternMessage(
        input.to,
        own.patternRef,
        readPatternParams(own.params),
        input.contextIn(own.locale),
      );
    } else if (fallbackRef) {
      byChannel[channel.id] = patternMessage(
        input.to,
        fallbackRef,
        (input.template.patternArgs ?? []).map((variable) => ({ param: variable, variable })),
        input.contextIn(input.template.locale),
      );
    }
  }

  return {
    form: isSmsForm(event?.smsForm) ? event.smsForm : DEFAULT_SMS_FORM,
    byChannel,
  };
}

/**
 * What one channel sends, given what was rendered and what was bound.
 *
 * The one place the three forms are read, so the worker and a test agree by
 * construction. `refused` is a reason for the attempt log; the traversal then
 * tries the next channel.
 */
export function messageForChannel<M>(
  provider: { renderContract: string; patterns?: unknown },
  channelId: string,
  rendered: Partial<Record<string, M>>,
  patterns: RoutePatterns | null | undefined,
): { message: M | PatternChannelMessage } | { refused: string } {
  const own = rendered[provider.renderContract];
  // A gateway with no notion of a pattern beside its contract: what it renders.
  if (!provider.patterns || !patterns) {
    return own
      ? { message: own }
      : { refused: `nothing rendered for the ${provider.renderContract} contract` };
  }
  const bound = patterns.byChannel[channelId];
  if (patterns.form === "text") {
    return own ? { message: own } : { refused: "nothing rendered for the text form" };
  }
  if (bound) return { message: bound };
  if (patterns.form === "pattern") {
    return { refused: "this event is sent as a pattern and none is bound on this channel" };
  }
  return own ? { message: own } : { refused: "no pattern is bound and nothing was rendered" };
}
