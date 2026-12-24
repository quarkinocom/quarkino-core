import { resolveMessage } from "../../../i18n/message-catalog.js";
import type { ReportCalendar } from "../../../utils/calendars.js";
import { getInstanceCalendar, getReportTimeZone } from "../../settings/report-settings.js";
import type { OrganizationContext } from "../../settings/setting-resolution.js";
import type { RenderContext } from "./interpolate.js";

/**
 * A message's variables, as the person reading it reads them (#214).
 *
 * A producer passes facts: an instant as an ISO timestamp, a first name or
 * nothing. It cannot write them out, because it does not know which language
 * each recipient's copy is in. That is known only where the template is, so
 * the facts are written out here, for the language of the COPY: a Persian date
 * inside the English copy a missing translation fell back to would be neither.
 *
 * Every path that renders a template for a person goes through this: the send,
 * the digest, the previews and the tests an operator runs. What travels beside
 * the message and is read by a program (an inbox row's `data`) keeps the facts
 * as the producer stated them.
 */

/** Exactly what `Date.prototype.toISOString` writes, and nothing a person types. */
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export interface ReaderFormat {
  timeZone: string;
  calendar: ReportCalendar;
}

/**
 * The time zone and the calendar dates are written in: the organisation's, or
 * the instance's. An account records neither, so the zone is named beside the
 * time. The calendar is the setting's and never the language's
 * (`report-settings.ts`).
 */
export async function readerFormat(
  organization?: OrganizationContext | null,
): Promise<ReaderFormat> {
  const [timeZone, calendar] = await Promise.all([
    getReportTimeZone(organization),
    getInstanceCalendar(organization),
  ]);
  return { timeZone, calendar };
}

function writtenOut(instant: string, locale: string, format: ReaderFormat): string {
  const at = new Date(instant);
  if (Number.isNaN(at.getTime())) return instant;
  return new Intl.DateTimeFormat(`${locale}-u-ca-${format.calendar}`, {
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZoneName: "short",
    timeZone: format.timeZone,
  }).format(at);
}

/**
 * The context a template is rendered with. `greeting` is the whole opening
 * line, because "Dear {{firstName}}," has no form for an account with no name.
 * A template an operator wrote with `{{firstName}}` still gets a word there.
 */
export function contextForReader(
  context: Readonly<Record<string, unknown>>,
  locale: string,
  format: ReaderFormat,
): RenderContext {
  const out: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(context)) {
    out[name] =
      typeof value === "string" && INSTANT.test(value) ? writtenOut(value, locale, format) : value;
  }
  const name = typeof context.firstName === "string" ? context.firstName.trim() : "";
  if (name === "" && "firstName" in context) {
    out.firstName = resolveMessage("notification.greeting.someone", locale);
  }
  out.greeting = name
    ? resolveMessage("notification.greeting.named", locale, { params: { name } })
    : resolveMessage("notification.greeting.unnamed", locale);
  return out as RenderContext;
}
