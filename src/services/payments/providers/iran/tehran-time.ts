/**
 * The bank's wall clock (#157). Mellat and Sadad want the local date and time
 * of the request, and both mean Tehran's, whatever zone the server runs in.
 * Iran has kept UTC+03:30 all year since 2022; the zone database knows that,
 * so it is asked rather than an offset being written here.
 */

export interface TehranTime {
  year: string;
  month: string;
  day: string;
  /** 00–23. */
  hour: string;
  minute: string;
  second: string;
}

const FORMAT = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Tehran",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

export function tehranTime(now: Date = new Date()): TehranTime {
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    FORMAT.formatToParts(now).find((p) => p.type === type)?.value ?? "00";
  return {
    year: part("year"),
    month: part("month"),
    day: part("day"),
    hour: part("hour"),
    minute: part("minute"),
    second: part("second"),
  };
}
