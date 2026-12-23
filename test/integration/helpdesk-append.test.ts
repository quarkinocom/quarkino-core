import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HelpdeskMessageRow } from "../../src/repositories/helpdesk/message.repository.js";
import { composeFirstParty } from "../helpers/composition.js";
import { prisma, resetDatabase } from "../helpers/db.js";

/**
 * Appending a message (#182 C3, D-011 §4.5 and §5.6): the order two counters
 * give, a retry that stores one row, the refusals, the conversation's `last*`
 * columns, and the publish that is retried by the sweep when it fails.
 *
 * The publisher is replaced at its export binding, so a test decides what the
 * realtime layer answers; by default it answers as the seam does, `skipped`.
 */
const publisher = vi.hoisted(() => ({
  publish: vi.fn<(m: { id: string }) => Promise<"published" | "skipped" | "failed">>(),
}));
vi.mock("../../src/services/helpdesk/realtime/publisher.js", () => ({
  publishMessage: (message: { id: string }) => publisher.publish(message),
}));

const { appendMessage } = await import("../../src/modules/helpdesk/public/index.js");
const { runHelpdeskRepublish } = await import("../../src/services/helpdesk/realtime/republish.js");
const { processHelpdeskJob } = await import("../../src/lib/queue/workers/helpdesk.worker.js");

await composeFirstParty();

type AppendInput = Parameters<typeof appendMessage>[0];

let n = 0;
const unique = () => `${Date.now().toString(36)}${(n += 1)}`;

async function world() {
  const organization = await prisma.organization.create({
    data: { key: `seller-${unique()}`, name: "Seller" },
  });
  const requester = await prisma.user.create({ data: { email: `sara.${unique()}@example.com` } });
  const agent = await prisma.user.create({ data: { email: `amir.${unique()}@example.com` } });
  const otherAgent = await prisma.user.create({ data: { email: `nima.${unique()}@example.com` } });
  const conversation = await prisma.helpdeskConversation.create({
    data: { organizationId: organization.id, channel: "portal", requesterUserId: requester.id },
  });
  const fromRequester = (body: string, extra: Partial<AppendInput> = {}): AppendInput => ({
    conversationId: conversation.id,
    kind: "TEXT",
    visibility: "PUBLIC",
    author: { type: "REQUESTER", userId: requester.id },
    body,
    channel: "portal",
    ...extra,
  });
  const fromAgent = (
    body: string,
    extra: Partial<AppendInput> = {},
    userId = agent.id,
  ): AppendInput => ({
    conversationId: conversation.id,
    kind: "TEXT",
    visibility: "PUBLIC",
    author: { type: "AGENT", userId },
    body,
    channel: "panel",
    ...extra,
  });
  return { organization, requester, agent, otherAgent, conversation, fromRequester, fromAgent };
}

/** The error a promise was refused with, as the handler would read it. */
async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    const e = error as {
      statusCode?: number;
      messageKey?: string;
      details?: Record<string, unknown>;
    };
    return { status: e.statusCode, key: e.messageKey, details: e.details };
  }
  return "accepted";
}

const messagesOf = (conversationId: string) =>
  prisma.helpdeskMessage.findMany({ where: { conversationId }, orderBy: { seq: "asc" } });

beforeEach(async () => {
  await resetDatabase();
  publisher.publish.mockReset();
  publisher.publish.mockResolvedValue("skipped");
});

describe("ordering under the conversation's row lock", () => {
  it("20 parallel sends get seq 1..20, with no gap and no repeat", async () => {
    const w = await world();
    // A rendezvous: all twenty are issued before any is awaited, so they meet
    // at the conversation's row together rather than one after another.
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) => appendMessage(w.fromRequester(`message ${i}`))),
    );
    expect(results.every((r) => r.created)).toBe(true);
    const seqs = results.map((r) => r.message.seq).sort((a, b) => a - b);
    expect(seqs).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    const stored = await messagesOf(w.conversation.id);
    expect(stored.map((m) => m.publicSeq)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    const conversation = await prisma.helpdeskConversation.findUniqueOrThrow({
      where: { id: w.conversation.id },
    });
    expect(conversation.lastSeq).toBe(20);
    expect(conversation.lastPublicSeq).toBe(20);
  });

  it("public and internal mixed: seq gapless over all, publicSeq gapless over the public ones", async () => {
    const w = await world();
    const inputs = Array.from({ length: 20 }, (_, i) =>
      i % 3 === 0
        ? w.fromAgent(`note ${i}`, { visibility: "INTERNAL" })
        : w.fromRequester(`message ${i}`),
    );
    await Promise.all(inputs.map((input) => appendMessage(input)));
    const stored = await messagesOf(w.conversation.id);
    expect(stored.map((m) => m.seq)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    const publicOnes = stored.filter((m) => m.visibility === "PUBLIC");
    expect(publicOnes).toHaveLength(13);
    expect(publicOnes.map((m) => m.publicSeq)).toEqual(Array.from({ length: 13 }, (_, i) => i + 1));
    expect(stored.filter((m) => m.visibility === "INTERNAL").map((m) => m.publicSeq)).toEqual(
      Array(7).fill(null),
    );
    const conversation = await prisma.helpdeskConversation.findUniqueOrThrow({
      where: { id: w.conversation.id },
    });
    expect([conversation.lastSeq, conversation.lastPublicSeq]).toEqual([20, 13]);
  });

  it("a conversation that does not exist is 404 helpdesk.conversation_not_found", async () => {
    const w = await world();
    expect(
      await refusal(appendMessage({ ...w.fromRequester("hi"), conversationId: "nope" })),
    ).toMatchObject({ status: 404, key: "helpdesk.conversation_not_found" });
  });
});

describe("idempotency: a retry stores one row", () => {
  it("the same clientMessageId twice in parallel: one row, one created: false", async () => {
    const w = await world();
    const input = w.fromRequester("once", { clientMessageId: randomUUID() });
    const results = await Promise.all([appendMessage(input), appendMessage(input)]);
    expect(results.map((r) => r.created).sort()).toEqual([false, true]);
    expect(results[0]!.message.id).toBe(results[1]!.message.id);
    expect(await messagesOf(w.conversation.id)).toHaveLength(1);
    // The rolled-back attempt took no number: the next message is seq 2.
    const next = await appendMessage(w.fromRequester("next"));
    expect([next.message.seq, next.message.publicSeq]).toEqual([2, 2]);
  });

  it("the same externalId twice in parallel: one row, one created: false", async () => {
    const w = await world();
    const input = {
      ...w.fromRequester("by email"),
      channel: "email",
      externalId: `<${unique()}@mx>`,
    };
    const results = await Promise.all([appendMessage(input), appendMessage(input)]);
    expect(results.map((r) => r.created).sort()).toEqual([false, true]);
    expect(results[0]!.message.id).toBe(results[1]!.message.id);
    expect(await messagesOf(w.conversation.id)).toHaveLength(1);
  });

  it("the same clientMessageId in two conversations is two messages", async () => {
    const w = await world();
    const other = await prisma.helpdeskConversation.create({
      data: {
        organizationId: w.organization.id,
        channel: "portal",
        requesterUserId: w.requester.id,
      },
    });
    const id = randomUUID();
    const a = await appendMessage(w.fromRequester("a", { clientMessageId: id }));
    const b = await appendMessage({
      ...w.fromRequester("b", { clientMessageId: id }),
      conversationId: other.id,
    });
    expect([a.created, b.created]).toEqual([true, true]);
  });

  it("another author's key is refused, and their message is not handed back", async () => {
    const w = await world();
    const id = randomUUID();
    await appendMessage(w.fromAgent("internal", { visibility: "INTERNAL", clientMessageId: id }));
    expect(await refusal(appendMessage(w.fromRequester("mine", { clientMessageId: id })))).toEqual({
      status: 409,
      key: "helpdesk.message_id_taken",
      details: undefined,
    });
  });
});

describe("refusals", () => {
  it("a closed conversation is 409 helpdesk.closed_read_only; a retry of what it holds is not", async () => {
    const w = await world();
    const id = randomUUID();
    const first = await appendMessage(w.fromRequester("before", { clientMessageId: id }));
    await prisma.helpdeskConversation.update({
      where: { id: w.conversation.id },
      data: { isOpen: false, closedAt: new Date() },
    });
    expect(await refusal(appendMessage(w.fromRequester("after")))).toMatchObject({
      status: 409,
      key: "helpdesk.closed_read_only",
    });
    const retry = await appendMessage(w.fromRequester("before", { clientMessageId: id }));
    expect(retry).toMatchObject({ created: false, message: { id: first.message.id } });
    expect(await messagesOf(w.conversation.id)).toHaveLength(1);
  });

  it("an agent's PUBLIC reply behind the requester's newer message is 409 helpdesk.stale_reply; force sends it", async () => {
    const w = await world();
    await appendMessage(w.fromRequester("first"));
    await appendMessage(w.fromRequester("second"));
    expect(await refusal(appendMessage(w.fromAgent("reply", { basedOnSeq: 1 })))).toEqual({
      status: 409,
      key: "helpdesk.stale_reply",
      details: { latestSeq: 2 },
    });
    expect(await messagesOf(w.conversation.id)).toHaveLength(2);
    const forced = await appendMessage(w.fromAgent("reply", { basedOnSeq: 1, force: true }));
    expect(forced).toMatchObject({ created: true, message: { seq: 3 } });
    // Up to date, it passes without force.
    expect((await appendMessage(w.fromAgent("again", { basedOnSeq: 3 }))).created).toBe(true);
  });

  it("another agent's public reply is stale too; their note, my own reply and no basedOnSeq are not", async () => {
    const w = await world();
    await appendMessage(w.fromAgent("theirs", {}, w.otherAgent.id)); // seq 1
    expect(await refusal(appendMessage(w.fromAgent("mine", { basedOnSeq: 0 })))).toMatchObject({
      status: 409,
      key: "helpdesk.stale_reply",
      details: { latestSeq: 1 },
    });
    await appendMessage(w.fromAgent("their note", { visibility: "INTERNAL" }, w.otherAgent.id)); // 2
    await appendMessage(w.fromAgent("mine", { basedOnSeq: 1 })); // 3: a note is not a reply
    await appendMessage(w.fromAgent("mine again", { basedOnSeq: 1 })); // 4: my own is not
    await appendMessage(w.fromAgent("no guard")); // 5: no basedOnSeq, no guard
    // A note of mine behind a newer reply is not a reply either.
    await appendMessage(w.fromRequester("new")); // 6
    await appendMessage(w.fromAgent("note", { visibility: "INTERNAL", basedOnSeq: 1 })); // 7
    expect((await messagesOf(w.conversation.id)).map((m) => m.seq)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("a retry of an accepted reply is answered with it, even once the thread has moved on", async () => {
    const w = await world();
    const id = randomUUID();
    const first = await appendMessage(w.fromAgent("reply", { basedOnSeq: 0, clientMessageId: id }));
    await appendMessage(w.fromRequester("thanks"));
    const retry = await appendMessage(w.fromAgent("reply", { basedOnSeq: 0, clientMessageId: id }));
    expect(retry).toMatchObject({ created: false, message: { id: first.message.id } });
  });
});

describe("the conversation's last* columns", () => {
  it("follow each author type over PUBLIC messages only, and the preview only a PUBLIC TEXT", async () => {
    const w = await world();
    const read = () =>
      prisma.helpdeskConversation.findUniqueOrThrow({ where: { id: w.conversation.id } });

    const long = "س".repeat(150);
    const r = await appendMessage(w.fromRequester(long));
    let c = await read();
    expect(c.lastRequesterMessageAt).toEqual(r.message.createdAt);
    expect(c.lastMessageAt).toEqual(r.message.createdAt);
    expect(c.lastAgentMessageAt).toBeNull();
    expect(c.lastPreview).toBe("س".repeat(140));

    // A note moves nothing the requester's list shows, nor the last public reply.
    await appendMessage(w.fromAgent("a note", { visibility: "INTERNAL" }));
    c = await read();
    expect(c.lastAgentMessageAt).toBeNull();
    expect(c.lastMessageAt).toEqual(r.message.createdAt);
    expect(c.lastRequesterMessageAt).toEqual(r.message.createdAt);
    expect(c.lastPreview).toBe("س".repeat(140));

    const event = await appendMessage({
      conversationId: w.conversation.id,
      kind: "EVENT",
      visibility: "PUBLIC",
      author: { type: "SYSTEM" },
      event: { type: "assigned" },
      channel: "panel",
    });
    c = await read();
    expect(event.message).toMatchObject({ body: null, event: { type: "assigned" }, publicSeq: 2 });
    expect(c.lastMessageAt).toEqual(event.message.createdAt);
    expect(c.lastAgentMessageAt).toBeNull();
    expect(c.lastRequesterMessageAt).toEqual(r.message.createdAt);
    expect(c.lastPreview).toBe("س".repeat(140));

    const reply = await appendMessage(w.fromAgent("We are on it."));
    c = await read();
    expect(c.lastAgentMessageAt).toEqual(reply.message.createdAt);
    expect(c.lastMessageAt).toEqual(reply.message.createdAt);
    expect(c.lastPreview).toBe("We are on it.");
    expect([c.lastSeq, c.lastPublicSeq]).toEqual([4, 3]);
    expect(reply.message).toMatchObject({ authorType: "AGENT", authorUserId: w.agent.id });
  });
});

describe("publishing, and the republish sweep", () => {
  const ago = (from: Date, ms: number) => new Date(from.getTime() + ms);

  it("a publish that answers skipped or published stamps publishedAt", async () => {
    const w = await world();
    const skipped = await appendMessage(w.fromRequester("one"));
    publisher.publish.mockResolvedValue("published");
    const published = await appendMessage(w.fromRequester("two"));
    for (const { message } of [skipped, published]) {
      expect(message.publishedAt).not.toBeNull();
      const stored = await prisma.helpdeskMessage.findUniqueOrThrow({ where: { id: message.id } });
      expect(stored.publishedAt).toEqual(message.publishedAt);
    }
  });

  it("a failed publish leaves publishedAt null, and the sweep then sets it", async () => {
    const w = await world();
    publisher.publish.mockResolvedValue("failed");
    const failed = await appendMessage(w.fromRequester("lost"));
    publisher.publish.mockRejectedValueOnce(new Error("redis down"));
    const thrown = await appendMessage(w.fromRequester("thrown"));
    expect(failed.created && thrown.created).toBe(true);
    expect(failed.message.publishedAt).toBeNull();
    expect(thrown.message.publishedAt).toBeNull();

    // Inside the 5 s grace the append is still the one to publish it.
    publisher.publish.mockReset();
    publisher.publish.mockResolvedValue("published");
    const early = await runHelpdeskRepublish(ago(thrown.message.createdAt, 1_000));
    expect(early.seen).toBe(0);
    expect(publisher.publish).not.toHaveBeenCalled();

    // A sweep whose publish fails again leaves the rows for the next one.
    publisher.publish.mockResolvedValue("failed");
    const later = ago(thrown.message.createdAt, 6_000);
    expect(await runHelpdeskRepublish(later)).toMatchObject({ seen: 2, failed: 2, marked: 0 });

    publisher.publish.mockResolvedValue("published");
    expect(await runHelpdeskRepublish(later)).toMatchObject({ seen: 2, marked: 2, abandoned: 0 });
    expect(
      publisher.publish.mock.calls
        .map(([m]) => m.id)
        .slice(-2)
        .sort(),
    ).toEqual([failed.message.id, thrown.message.id].sort());
    const stored = await messagesOf(w.conversation.id);
    expect(stored.every((m) => m.publishedAt?.getTime() === later.getTime())).toBe(true);
    expect((await runHelpdeskRepublish(later)).seen).toBe(0);
  });

  it("a row older than 24 h is stamped without a publish", async () => {
    const w = await world();
    publisher.publish.mockResolvedValue("failed");
    const old = await appendMessage(w.fromRequester("old"));
    const fresh = await appendMessage(w.fromRequester("fresh"));
    const now = new Date(fresh.message.createdAt.getTime() + 10_000);
    await prisma.helpdeskMessage.update({
      where: { id: old.message.id },
      data: { createdAt: new Date(now.getTime() - 25 * 60 * 60 * 1000) },
    });
    publisher.publish.mockReset();
    publisher.publish.mockResolvedValue("published");
    expect(await runHelpdeskRepublish(now)).toMatchObject({ seen: 2, abandoned: 1, marked: 1 });
    expect(publisher.publish.mock.calls.map(([m]) => (m as HelpdeskMessageRow).id)).toEqual([
      fresh.message.id,
    ]);
    const stored = await prisma.helpdeskMessage.findUniqueOrThrow({
      where: { id: old.message.id },
    });
    expect(stored.publishedAt).toEqual(now);
  });

  it("the worker runs helpdesk.republish by name, and refuses a job it does not know", async () => {
    const w = await world();
    publisher.publish.mockResolvedValue("failed");
    const m = await appendMessage(w.fromRequester("x"));
    await prisma.helpdeskMessage.update({
      where: { id: m.message.id },
      data: { createdAt: new Date(Date.now() - 60_000) },
    });
    publisher.publish.mockResolvedValue("published");
    await processHelpdeskJob({ name: "helpdesk.republish" } as never);
    const stored = await prisma.helpdeskMessage.findUniqueOrThrow({ where: { id: m.message.id } });
    expect(stored.publishedAt).not.toBeNull();
    await expect(processHelpdeskJob({ name: "helpdesk.nothing" } as never)).rejects.toThrow(
      /no handler for job "helpdesk.nothing"/,
    );
  });
});
