import { logger } from "../../../lib/logger.js";
import { limitsApi } from "../../../modules/kernel/public/limits.js";
import { realtimeApi, type AnyStreamKind } from "../../../modules/kernel/public/realtime.js";
import { agentNamesIn } from "../../../repositories/helpdesk/requester.repository.js";
import { LimitReachedError } from "../../../utils/app-error.js";
import {
  HELPDESK_DESK_LIVE_STREAM,
  HELPDESK_THREAD_LIVE_STREAM,
  VIEWERS_MAX,
} from "./live-kinds.js";

/**
 * What the helpdesk says on its live topics (#183 D7, D-011 K4): typing and
 * viewers, from the request handler, best effort.
 *
 * **Published without `strict`** (the agreement with helpdesk-realtime): with
 * the realtime layer or the kind's feature off, each publish is the kernel's
 * counted no-op (`realtimeLosses().featureOff`); with the store away it is
 * counted too (`storeUnreachable`). An event the layer refuses as invalid is a
 * bug: logged, and the request still succeeds. Nothing here throws but the
 * typing limit, which is a refusal of the request and not a publish failure.
 *
 * The caller hands in a conversation it has ALREADY resolved through its own
 * door (`findVisibleConversation` for the desk, the widget's visitor check for
 * D3): this module reads no conversation row, so it opens no door of its own.
 */

/** A conversation as its caller resolved it. */
export interface LiveConversation {
  readonly id: string;
  readonly organizationId: string;
}

/**
 * Who is typing. An operator is told to the desk by id; a requester (an
 * account or a widget's visitor) by no id at all: `senderId` keys the limit
 * and is never published.
 */
export type Typer =
  | { readonly side: "agent"; readonly userId: string }
  | { readonly side: "requester"; readonly senderId: string };

export type TypingTarget = "reply" | "note";

/** One `active: true` per sender and conversation in this window (architecture §5.6). */
export const TYPING_LIMIT = { limit: 1, windowSeconds: 2 } as const;

/** One operator's attention, as the presence store holds it now. */
export interface Viewer {
  readonly userId: string;
  readonly state: "viewing" | "typing";
}

const deskLiveTopic = (conversationId: string) =>
  realtimeApi.topic(HELPDESK_DESK_LIVE_STREAM, conversationId);
const threadLiveTopic = (conversationId: string) =>
  realtimeApi.topic(HELPDESK_THREAD_LIVE_STREAM, conversationId);

/** One live publish, without strict: never throws. */
async function say(kind: AnyStreamKind, topic: string, name: string, data: unknown) {
  try {
    await realtimeApi.publish(topic, { name, data });
  } catch (error) {
    logger.error(
      { kind: kind.key, topic, event: name, err: error },
      "helpdesk live: an event was refused; it is a bug, and the request still succeeds",
    );
  }
}

/** The display names the requester is shown for these operators, as their thread names them. */
async function namesOf(organizationId: string, userIds: readonly string[]) {
  try {
    const names = await agentNamesIn(organizationId, userIds);
    return userIds.map((id) => ({ name: names.get(id) ?? null }));
  } catch (error) {
    logger.warn({ err: error }, "helpdesk live: agent names not read");
    return null;
  }
}

/**
 * Say that someone is typing in a conversation, or has stopped.
 *
 * - An operator: `deskLive.typing { side: "agent", userId, active, target }`;
 *   and, for the reply only, `threadLive.typing { side: "agent", active, name }`.
 *   🔒 A note's typing is said to the desk and to nobody else.
 * - A requester: `deskLive.typing { side: "requester", userId: null, active,
 *   target: "reply" }`, and never back to the thread.
 *
 * `active: true` is limited to {@link TYPING_LIMIT} per sender and
 * conversation (429 `helpdesk.typing_too_frequent`, with `Retry-After`);
 * `active: false` is never counted nor refused, since a refused stop would
 * leave the other side shown a typist.
 */
export async function publishTyping(
  conversation: LiveConversation,
  typer: Typer,
  typing: { active: boolean; target?: TypingTarget },
): Promise<void> {
  const sender = typer.side === "agent" ? `agent:${typer.userId}` : `requester:${typer.senderId}`;
  if (typing.active) {
    const verdict = await limitsApi.hit(
      `helpdesk:typing:${conversation.id}:${sender}`,
      TYPING_LIMIT,
    );
    if (!verdict.allowed) {
      throw new LimitReachedError(verdict.retryAfterSeconds, {
        messageKey: "helpdesk.typing_too_frequent",
      });
    }
  }

  if (typer.side === "requester") {
    await say(HELPDESK_DESK_LIVE_STREAM, deskLiveTopic(conversation.id), "typing", {
      side: "requester",
      userId: null,
      active: typing.active,
      target: "reply",
    });
    return;
  }

  const target = typing.target ?? "reply";
  await say(HELPDESK_DESK_LIVE_STREAM, deskLiveTopic(conversation.id), "typing", {
    side: "agent",
    userId: typer.userId,
    active: typing.active,
    target,
  });
  if (target !== "reply") return;
  const names = await namesOf(conversation.organizationId, [typer.userId]);
  await say(HELPDESK_THREAD_LIVE_STREAM, threadLiveTopic(conversation.id), "typing", {
    side: "agent",
    active: typing.active,
    name: names?.[0]?.name ?? null,
  });
}

/**
 * Say who has a conversation open now, after one operator's presence moved
 * (`POST …/presence`): the whole set each time, so a client that missed one
 * is put right by the next.
 *
 * - `deskLive.viewers { viewing: [userId], typing: [userId] }`, for the
 *   collision warning;
 * - `threadLive.viewers { agents: [{ name }] }`: display names only. 🔒 No
 *   id and no state: the presence store's `typing` does not say reply or
 *   note, so the requester is told only that an agent is looking.
 */
export async function publishViewers(
  conversation: LiveConversation,
  all: readonly Viewer[],
): Promise<void> {
  const viewers = all.slice(0, VIEWERS_MAX);
  const viewing = viewers.filter((v) => v.state === "viewing").map((v) => v.userId);
  const typing = viewers.filter((v) => v.state === "typing").map((v) => v.userId);
  await say(HELPDESK_DESK_LIVE_STREAM, deskLiveTopic(conversation.id), "viewers", {
    viewing,
    typing,
  });
  const agents = await namesOf(
    conversation.organizationId,
    viewers.map((v) => v.userId),
  );
  if (agents === null) return;
  await say(HELPDESK_THREAD_LIVE_STREAM, threadLiveTopic(conversation.id), "viewers", { agents });
}
