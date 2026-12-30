import { resolveMessage } from "../../../i18n/message-catalog.js";
import type { ReportCalendar } from "../../../utils/calendars.js";
import { getInstanceCalendar, getReportTimeZone } from "../../settings/report-settings.js";
import type { OrganizationContext } from "../../settings/setting-resolution.js";
import { Money, type MoneyCurrency } from "../../../lib/money/money.js";
import { listActiveCurrencies } from "../../currency/currency.service.js";
import type { RenderContext } from "./interpolate.js";

/**
 * A message's variables, as the person reading it reads them (#214).
 *
 * A producer passes facts: an instant as an ISO timestamp, a day as
 * `YYYY-MM-DD`, an amount as `formatAmountForMessage` states it, a first name or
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
/** A day of the calendar, with no clock and so no time zone to move it. */
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** What `formatAmountForMessage` states: `EUR 12.50`. Money only where the code is a listed currency. */
const AMOUNT = /^([A-Z]{3}) (-?\d+(?:\.\d+)?)$/;

/**
 * What a variable says in words, where a producer states a fact it has no words
 * for: the value given, and the message said for it. The copy's language is
 * known here only. A blank would leave a hole in a sentence, and an approved
 * SMS pattern takes none.
 */
const WORDS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  firstName: { "": "notification.greeting.someone" },
  courier: { "": "notification.value.courier" },
  trackingCode: { "": "notification.value.not_given" },
  estimatedDelivery: { "": "notification.value.not_given" },
  refundNote: { refunded: "notification.value.refunded_in_full" },
  payer: { "": "notification.value.guest" },
  // What a payment was for: the labels of the core's own payable kinds.
  description: {
    Order: "notification.value.your_order",
    "Wallet top-up": "notification.value.your_top_up",
    "a payment": "notification.value.a_payment",
  },
  instrument: {
    discount: "notification.value.discount",
    "price override": "notification.value.price_override",
  },
};

export interface ReaderFormat {
  timeZone: string;
  calendar: ReportCalendar;
  /** The currencies the shop lists, whose symbol and place an amount is written with. */
  currencies?: readonly MoneyCurrency[];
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
  const [timeZone, calendar, currencies] = await Promise.all([
    getReportTimeZone(organization),
    getInstanceCalendar(organization),
    listActiveCurrencies(),
  ]);
  return { timeZone, calendar, currencies };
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

/** The day as it is, whatever the time zone. */
function dayWritten(day: string, locale: string, format: ReaderFormat): string {
  const at = new Date(`${day}T00:00:00.000Z`);
  if (Number.isNaN(at.getTime())) return day;
  return new Intl.DateTimeFormat(`${locale}-u-ca-${format.calendar}`, {
    dateStyle: "long",
    timeZone: "UTC",
  }).format(at);
}

/**
 * The amount with its currency's symbol, on its side, in the language's digits.
 * Ordinary spaces: a narrow one some languages group by turns a whole text
 * message into the costlier alphabet.
 */
function amountWritten(stated: string, locale: string, format: ReaderFormat): string {
  const [, code, figure] = AMOUNT.exec(stated) ?? [];
  const currency = format.currencies?.find((one) => one.code === code);
  if (!currency || figure === undefined) return stated;
  const minor = Number(figure.replace(".", ""));
  const decimals = figure.split(".")[1]?.length ?? 0;
  if (decimals !== currency.minorUnit || !Number.isSafeInteger(minor)) return stated;
  return Money.of(minor, currency)
    .format(locale)
    .replace(/[\u00a0\u202f]/g, " ");
}

function asRead(name: string, value: string, locale: string, format: ReaderFormat): string {
  const word = Object.hasOwn(WORDS, name) ? WORDS[name]![value.trim()] : undefined;
  if (word) return resolveMessage(word, locale);
  if (INSTANT.test(value)) return writtenOut(value, locale, format);
  if (DAY.test(value)) return dayWritten(value, locale, format);
  return amountWritten(value, locale, format);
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
    out[name] = typeof value === "string" ? asRead(name, value, locale, format) : value;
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
