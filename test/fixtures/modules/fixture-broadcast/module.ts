import { defineModule } from "../../../../src/modules/define.js";
import {
  ChannelSendError,
  defineChannelProvider,
  type ChannelMessage,
} from "../../../../src/modules/kernel/public/notification-channels.js";
import {
  BroadcastAudienceParamsError,
  defineBroadcastAudience,
} from "../../../../src/modules/kernel/public/broadcasts.js";

/**
 * What a broadcast needs from a module, without a vendor (M81 T81.17): a
 * channel provider whose sends are kept in memory, a second one that is held
 * to twenty a second, a third held to five, and an audience a test fills by
 * hand.
 *
 * Nothing of the kernel names the fixture: both providers and the audience
 * reach it through their slots, as a project's own would.
 */

/** Every message a fixture provider was asked to send, in the order it was asked. */
export const FIXTURE_BLAST_SENT: { type: string; message: ChannelMessage; at: number }[] = [];
/** Addresses the provider refuses for good, as a gateway refuses a mailbox that is gone. */
export const FIXTURE_BLAST_REFUSED = new Set<string>();

/**
 * Run while a message is in the provider's hands, before it is accepted: what
 * a test does there (a cancel) happens across a send (review Q8).
 */
export const FIXTURE_BLAST_DURING_SEND: { run: ((to: string) => Promise<void>) | null } = {
  run: null,
};

const send = (type: string) => async (_config: unknown, message: ChannelMessage) => {
  if (FIXTURE_BLAST_REFUSED.has(message.to)) {
    throw new ChannelSendError("terminal", "the mailbox does not exist");
  }
  await FIXTURE_BLAST_DURING_SEND.run?.(message.to);
  FIXTURE_BLAST_SENT.push({ type, message, at: Date.now() });
};

/** An email provider with room to spare: what paces a test is not this. */
export const FIXTURE_BLAST_TYPE = "FIXTURE_BLAST";
export const FIXTURE_BLAST = defineChannelProvider({
  type: FIXTURE_BLAST_TYPE,
  kind: "email",
  renderContract: "email",
  configFields: [],
  limits: { maxAttempts: 2, ratePerWindow: 100_000, windowSeconds: 1 },
  receipts: "none",
  send: send(FIXTURE_BLAST_TYPE),
  verify: () => Promise.resolve(),
});

/** The same, limited to twenty a second: the channel AC6 measures. */
export const FIXTURE_BLAST_SLOW_TYPE = "FIXTURE_BLAST_SLOW";
export const FIXTURE_BLAST_SLOW_RATE = 20;
export const FIXTURE_BLAST_SLOW = defineChannelProvider({
  type: FIXTURE_BLAST_SLOW_TYPE,
  kind: "email",
  renderContract: "email",
  configFields: [],
  limits: { maxAttempts: 2, ratePerWindow: FIXTURE_BLAST_SLOW_RATE, windowSeconds: 1 },
  receipts: "none",
  send: send(FIXTURE_BLAST_SLOW_TYPE),
  verify: () => Promise.resolve(),
});

/**
 * The same, limited to five a second: fewer than the delivery worker runs at
 * once, so ten jobs released together are more than one window may carry
 * (#1451).
 */
export const FIXTURE_BLAST_TIGHT_TYPE = "FIXTURE_BLAST_TIGHT";
export const FIXTURE_BLAST_TIGHT_RATE = 5;
export const FIXTURE_BLAST_TIGHT = defineChannelProvider({
  type: FIXTURE_BLAST_TIGHT_TYPE,
  kind: "email",
  renderContract: "email",
  configFields: [],
  limits: { maxAttempts: 2, ratePerWindow: FIXTURE_BLAST_TIGHT_RATE, windowSeconds: 1 },
  receipts: "none",
  send: send(FIXTURE_BLAST_TIGHT_TYPE),
  verify: () => Promise.resolve(),
});

/** The accounts of the fixture's audience, per list name: a test writes them. */
export const FIXTURE_LISTS = new Map<string, string[]>();
/** Every `page` call the audience answered: the cursor it was asked from. */
export const FIXTURE_PAGES_READ: (string | null)[] = [];

/**
 * A rendezvous on the audience's `count`, which a send asks after it has read
 * the draft and before it takes it: a test sets `until`, starts two sends,
 * waits for both to have arrived, and lets them go together. Unset, nothing
 * is held.
 */
export const FIXTURE_COUNT_HOLD: {
  until: Promise<void> | null;
  arrived: number;
  onArrive: (() => void) | null;
} = { until: null, arrived: 0, onArrive: null };

/**
 * An audience that is a list a test filled. Its cursor is the id of the last
 * account answered, and its order is the ids' own, so it is stable between
 * calls whatever was read before.
 */
export const FIXTURE_AUDIENCE_KEY = "fixture_broadcast.listed";
export const FIXTURE_AUDIENCE = defineBroadcastAudience<{ list: string }>({
  key: FIXTURE_AUDIENCE_KEY,
  label: "A fixture list",
  description: "The accounts a test put on the named list.",
  params: (given) => {
    const list = (given as { list?: unknown } | null)?.list;
    if (typeof list !== "string" || list === "") {
      throw new BroadcastAudienceParamsError("list", "names the list");
    }
    return { list };
  },
  count: async ({ list }) => {
    FIXTURE_COUNT_HOLD.arrived += 1;
    FIXTURE_COUNT_HOLD.onArrive?.();
    if (FIXTURE_COUNT_HOLD.until) await FIXTURE_COUNT_HOLD.until;
    return (FIXTURE_LISTS.get(list) ?? []).length;
  },
  page: ({ list }, cursor, limit) => {
    FIXTURE_PAGES_READ.push(cursor);
    const ids = [...(FIXTURE_LISTS.get(list) ?? [])].sort();
    const rest = cursor === null ? ids : ids.filter((id) => id > cursor);
    const userIds = rest.slice(0, limit);
    return Promise.resolve({
      userIds,
      cursor: rest.length > limit ? userIds.at(-1)! : null,
    });
  },
});

export const fixtureBroadcastModule = defineModule({
  id: "fixture_broadcast",
  label: "Fixture broadcast",
  description:
    "Contributes three channel providers that keep what they are asked to send, and an audience a test fills.",
  dependsOn: [],
  contributes: {
    notificationChannelProviders: [FIXTURE_BLAST, FIXTURE_BLAST_SLOW, FIXTURE_BLAST_TIGHT],
    broadcastAudiences: [FIXTURE_AUDIENCE],
  },
});
