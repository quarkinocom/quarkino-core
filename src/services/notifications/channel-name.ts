import { resolveMessage } from "../../i18n/message-catalog.js";
import { INBOX_CHANNEL } from "./reference-data.js";

/** Whether this is the inbox channel the system made, under the name it gave it. */
const isUnnamedInbox = (channel: { type: string; name: string }) =>
  channel.type === "INBOX" && channel.name === INBOX_CHANNEL;

/**
 * The channel as an operator reads it. The system's own name for the inbox is a
 * phrase and not a name somebody chose, so it is said in the reader's language;
 * the stored one stays, which is how the reference data knows its row.
 */
export function namedFor<T extends { type: string; name: string }>(channel: T, locale: string): T {
  return isUnnamedInbox(channel)
    ? { ...channel, name: resolveMessage("notification.provider.inbox", locale) }
    : channel;
}

/**
 * The name a save asks for. A form that sends back the phrase it was shown
 * renames nothing: taken as a name, it would fix one reader's language for all.
 */
export function nameAsked(
  channel: { type: string; name: string },
  asked: string,
  locale: string,
): string {
  return isUnnamedInbox(channel) && asked === namedFor(channel, locale).name ? channel.name : asked;
}
