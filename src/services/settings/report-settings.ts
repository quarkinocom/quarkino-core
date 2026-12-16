import { resolveSettingValue, type OrganizationContext } from "./setting-resolution.js";
import type { ListDateContext } from "../../utils/list-query.js";
import {
  DEFAULT_REPORT_CALENDAR,
  DEFAULT_REPORT_TIME_ZONE,
  isReportCalendar,
  isSupportedTimeZone,
  toGregorianCivil,
  zonedTimeToUtc,
  type PeriodOptions,
  type ReportCalendar,
} from "../reports/period.js";

/**
 * The zone and calendar the instance's periods are grouped in (#534, #405).
 *
 * The timezone is deliberately named `reports_*` rather than `site_*`. A
 * setting called "site timezone" would promise that everything in the instance
 * honours it, and today only the reports do — the same declared-but-unenforced
 * shape that produced several of the defects this repository has already fixed.
 * When another surface needs a zone (reminders, the order desk), it can be
 * promoted then, with its enforcement.
 *
 * The CALENDAR took exactly that promotion in T62.2 (#405): schedules, the
 * dashboard's monthly grouping, the civil-date input contract and the invoice
 * all need the answer now, so `reports_calendar` was SUPERSEDED — renamed to
 * `instance_calendar` by migration `20260905100000`, an operator's chosen
 * value carried across. Renamed rather than layered, because a seeded
 * `reports_calendar` row holds the valid Gregorian value, and any fallback
 * chain through it would stop there — an instance-wide setting behind it would
 * be dead on arrival while looking perfectly configured. A single report run
 * that wants a different calendar still says so per call (the `calendar` query
 * parameter, a schedule's own stored `calendar`); what no longer exists is a
 * standing reports-vs-instance divergence nobody decided.
 *
 * 🔴 **Language is not calendar** (M62a exit criterion 4). Nothing here — and
 * nothing anywhere — may derive a calendar from a UI locale or a default
 * language. An instance whose admins read Persian is not an instance whose
 * figures are cut in Persian months: conflating the two would change an
 * Italian shop's reported numbers because somebody switched their own
 * interface language. The calendar is chosen by this setting alone, and
 * `test/integration/instance-calendar.test.ts` holds this sentence to its
 * word.
 *
 * Neither read ever throws. A report that fails because an operator typed a
 * zone name wrong is worse than one that falls back to the documented default,
 * so an unusable value is treated as unset.
 */

export const REPORT_TIMEZONE_KEY = "reports_timezone";
export const INSTANCE_CALENDAR_KEY = "instance_calendar";

/** An IANA zone name, or `UTC` when unset or unrecognised by ICU. */
export async function getReportTimeZone(
  organization?: OrganizationContext | null,
): Promise<string> {
  const raw = await resolveSettingValue(REPORT_TIMEZONE_KEY, organization);
  const value = typeof raw === "string" ? raw.trim() : "";
  return value && isSupportedTimeZone(value) ? value : DEFAULT_REPORT_TIME_ZONE;
}

/**
 * The calendar the INSTANCE runs on — what reports group by, what schedules
 * fire by, what the input contract accepts, what the invoice prints.
 * Gregorian unless the instance has chosen otherwise, exactly as
 * `DEFAULT_REPORT_TIME_ZONE` reasons about the zone: an unconfigured instance
 * behaves precisely as it did before this setting existed.
 */
export async function getInstanceCalendar(
  organization?: OrganizationContext | null,
): Promise<ReportCalendar> {
  const raw = await resolveSettingValue(INSTANCE_CALENDAR_KEY, organization);
  const value = typeof raw === "string" ? raw.trim() : "";
  return isReportCalendar(value) ? value : DEFAULT_REPORT_CALENDAR;
}

/**
 * The calendar one report-shaped surface should use: the explicit per-call
 * override where the caller has one, else the instance calendar.
 *
 * The override parameter is here rather than at the call sites so the chain
 * has one spelling — `prepareRun` passes the request's calendar, a schedule
 * passes its own stored one, and both fall through identically. It is typed as
 * a bare string because a schedule's stored column is one; an unusable value
 * falls through exactly as an unusable setting does.
 */
export async function resolveReportCalendar(
  override?: string | null,
  organization?: OrganizationContext | null,
): Promise<ReportCalendar> {
  if (override && isReportCalendar(override)) return override;
  return getInstanceCalendar(organization);
}

/**
 * The fully-resolved `PeriodOptions` a report-shaped surface should group in.
 * One function, because the dashboard's monthly widget and the report API
 * asserting they agree is worth nothing — sharing the resolution is what makes
 * them UNABLE to disagree.
 */
export async function resolvedReportPeriodOptions(
  override?: string | null,
  organization?: OrganizationContext | null,
): Promise<PeriodOptions> {
  return {
    timeZone: await getReportTimeZone(organization),
    calendar: await resolveReportCalendar(override, organization),
  };
}

/**
 * The `ListDateContext` a calendar-aware list contract resolves with (T62.3):
 * a civil day in the request's declared calendar becomes the instant it begins
 * in the instance's reporting timezone. Built here — not in `list-query.ts` —
 * because utils cannot import services; a service passes this to
 * `contract.resolve(query, context)` and the contract does the rest.
 *
 * The zone is read once per request, not per boundary, so `createdFrom` and
 * `createdTo` cannot straddle a setting change mid-resolve.
 */
export async function listDateContext(
  organization?: OrganizationContext | null,
): Promise<ListDateContext> {
  const timeZone = await getReportTimeZone(organization);
  return {
    civilDayStart(day, calendar) {
      if (!isReportCalendar(calendar)) return null;
      const gregorian = toGregorianCivil(day, { timeZone, calendar });
      if (!gregorian) return null;
      return zonedTimeToUtc(gregorian, { hour: 0, minute: 0, second: 0, ms: 0 }, timeZone);
    },
  };
}
