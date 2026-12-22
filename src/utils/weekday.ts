/**
 * The ISO 8601 weekday of an ISO calendar date: 1 = Monday ... 7 = Sunday.
 *
 * A property of the date alone, so it needs no timezone: the dates a window
 * offers are already the courier's local ones. The numbering is the slot's
 * `weekdays` (#145), and is not the window's `closedWeekdays`, which counts
 * 0 = Sunday.
 */
export function isoWeekdayOf(isoDate: string): number {
  const [y, m, d] = isoDate.split("-").map(Number) as [number, number, number];
  const day = new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay();
  return day === 0 ? 7 : day;
}

/** Whether a slot is offered on this date: no weekdays means every day (#145). */
export function slotRunsOn(
  slot: { weekdays?: readonly number[] | null },
  isoDate: string,
): boolean {
  const days = slot.weekdays ?? [];
  return days.length === 0 || days.includes(isoWeekdayOf(isoDate));
}
