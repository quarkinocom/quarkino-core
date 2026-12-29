import { logger } from "../../../lib/logger.js";
import { organizationById, resolveSettingValue } from "../../settings/setting-resolution.js";
import { presenceStore } from "../routing/presence.service.js";
import { PUSH_PREVIEW_CHARS } from "./chat-events.js";

/**
 * Who is looking, and who was told a moment ago (#183 D8, D-011 §7.1 rules 3,
 * 5 and 6): the three readings a chat notice makes when it is SENT.
 *
 * ## Attention
 *
 * - **An operator** is looking at a conversation while their `hd:attending`
 *   field for it is younger than 30 s (`attendingOf`, C5a and D7's viewer
 *   snapshot, read by `reach.ts`). That is the one test, at send time: a
 *   notice that waited and finds the operator now viewing is dropped.
 * - **A requester** is looking while `hd:req-online:<conversationId>` is alive
 *   (D-011 §5.5): each receipt of theirs writes it for 75 s
 *   ({@link requesterSeen}, #340), and a page left open sends its last receipt
 *   again every 30 s. What they have already received is left out by the
 *   receipt itself, whether or not they still look.
 *
 * ## One notice per person per conversation per window
 *
 * {@link claimWindow} is `SET key <until> PX <window> NX`: the first notice in
 * a window claims it, and every other one in that window is refused and told
 * when it ends, exactly (`until` is in the key, never measured twice). This is
 * a real "at most one in any 30 s", which `limitsApi.hit` is not: its count
 * is a fixed window and lets two through across its edge (`docs/limits.md`).
 *
 * Abuse and noise throttling, not a spend cap (AGENTS.md rule 8): nothing here
 * counts what a push costs or stops one for its price.
 *
 * Best-effort like every cache here: with Redis away, nobody reads as looking,
 * every window is free, and the notice goes. BullMQ, which carries the notice
 * to here, lives on the same Redis, so that is a moment, not a flood.
 */

/** The window one person is told of one conversation in at most once (D-011 §7.3). */
export const CHAT_NOTICE_WINDOW_MS = 30_000;

/** The key of a person's window on a conversation. `who` is an account id. */
const windowKey = (conversationId: string, who: string) => `hd:notice:${conversationId}:${who}`;

/** The requester's "thread open" key (D-011 §5.5). */
export const requesterOnlineKey = (conversationId: string) => `hd:req-online:${conversationId}`;

/** How long one receipt says the thread is open: two missed 30 s pings and a margin (D-011 §5.5). */
export const REQUESTER_ONLINE_SECONDS = 75;

/**
 * The requester has the thread open: called by every receipt of theirs (the
 * widget's, an account's, a guest's). Best-effort: with Redis away nobody reads
 * as looking, and the receipt itself stands.
 */
export async function requesterSeen(conversationId: string): Promise<void> {
  const redis = presenceStore();
  if (!redis) return;
  try {
    await redis.set(requesterOnlineKey(conversationId), "1", "EX", REQUESTER_ONLINE_SECONDS);
  } catch (error) {
    logger.warn({ err: error, conversationId }, "helpdesk requester presence not written");
  }
}

/** Whether the requester has the conversation open now. */
export async function requesterLooking(conversationId: string): Promise<boolean> {
  const redis = presenceStore();
  if (!redis) return false;
  try {
    return (await redis.exists(requesterOnlineKey(conversationId))) === 1;
  } catch {
    return false;
  }
}

export type WindowClaim = { claimed: true } | { claimed: false; until: number };

/**
 * Claim `who`'s window on a conversation at `now`: claimed, or refused with
 * the time the window ends.
 */
export async function claimWindow(
  conversationId: string,
  who: string,
  now: number,
): Promise<WindowClaim> {
  const redis = presenceStore();
  if (!redis) return { claimed: true };
  const key = windowKey(conversationId, who);
  const until = now + CHAT_NOTICE_WINDOW_MS;
  try {
    const set = await redis.set(key, String(until), "PX", CHAT_NOTICE_WINDOW_MS, "NX");
    if (set === "OK") return { claimed: true };
    const held = Number(await redis.get(key));
    if (Number.isFinite(held) && held > now) return { claimed: false, until: held };
    // Ended by `now` (the key outlived it by a moment, or was gone by the GET),
    // or no time at all: the window is free, and this notice opens the next.
    await redis.set(key, String(until), "PX", CHAT_NOTICE_WINDOW_MS);
    return { claimed: true };
  } catch (error) {
    logger.warn({ err: error, conversationId }, "helpdesk notice window not read");
    return { claimed: true };
  }
}

/** The setting holding whether an operator's push may quote a visitor's message. */
export const PUSH_PREVIEW_SETTING = "helpdesk_push_preview";

/**
 * Whether an operator's push may carry a visitor's first words in this
 * organisation: the instance's answer AND the organisation's, so an
 * organisation can only turn on what the instance allows
 * (`livechat-product.md` §7.1).
 */
export async function previewAllowedIn(organizationId: string): Promise<boolean> {
  const instance = await resolveSettingValue(PUSH_PREVIEW_SETTING);
  if (instance !== true) return false;
  return (
    (await resolveSettingValue(PUSH_PREVIEW_SETTING, organizationById(organizationId))) === true
  );
}

/**
 * A visitor's message as a push may quote it: whitespace folded, at most
 * {@link PUSH_PREVIEW_CHARS} characters (code points, so a Persian letter or an
 * emoji is never cut in half), an ellipsis where it was cut.
 */
export function boundedPreview(text: string): string {
  const folded = text.replace(/\s+/gu, " ").trim();
  const points = [...folded];
  if (points.length <= PUSH_PREVIEW_CHARS) return folded;
  return `${points
    .slice(0, PUSH_PREVIEW_CHARS - 1)
    .join("")
    .trimEnd()}…`;
}
