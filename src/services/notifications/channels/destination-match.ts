/**
 * Which channel of a kind carries THIS destination (M41 T41.1e AC8-AC10, D41.2).
 *
 * Routing an event picks the KIND. It cannot pick the gateway, because the
 * gateway depends on the number: an Iranian mobile goes to the domestic
 * provider and everything else to the international one, and that is a property
 * of the destination rather than of the event. So a channel declares an ordered
 * list of dialing-code prefixes, `*` is the explicit catch-all, and the first
 * channel whose list accepts the destination wins.
 *
 * The refusal is the important half. A destination that matches nothing and has
 * no catch-all is REFUSED, naming the prefix — never sent through whichever
 * channel happens to be default. Sending a domestic OTP through an
 * international gateway is a delivery failure and a per-message cost, not a
 * fallback, and a system that "helpfully" tries it bills for the discovery.
 */

/** The explicit catch-all. A channel that accepts anything says so. */
export const CATCH_ALL = "*";

/**
 * Does this channel's declared match accept the destination?
 *
 * An EMPTY list means the channel has no opinion — every channel that existed
 * before M41, and every channel of a kind whose destination has no prefix
 * (email, inbox). No opinion accepts everything, so nothing that worked stops.
 */
export function channelAccepts(destinationMatch: readonly string[], destination: string): boolean {
  if (destinationMatch.length === 0) return true;
  for (const rule of destinationMatch) {
    if (rule === CATCH_ALL) return true;
    if (destination.startsWith(rule)) return true;
  }
  return false;
}

/**
 * The channels of one kind that accept this destination, in the order given.
 *
 * Order decides, and it is explicit: the first match wins, so two channels
 * whose prefixes overlap resolve by their position in the list rather than by
 * which one the planner returned first.
 */
export function channelsAccepting<T extends { destinationMatch: string[] }>(
  channels: readonly T[],
  destination: string,
): T[] {
  return channels.filter((channel) => channelAccepts(channel.destinationMatch, destination));
}

/**
 * The prefix a refusal names — the longest dialing code shape worth reporting.
 *
 * Not the whole destination: a refused send's reason goes in a delivery row and
 * a log line, and a full phone number in either is personal data nobody asked
 * to store twice.
 */
export function destinationPrefix(destination: string): string {
  const match = /^\+?(\d{1,4})/.exec(destination.trim());
  return match ? `+${match[1]}` : "(unrecognised)";
}
