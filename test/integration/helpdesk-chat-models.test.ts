import { beforeEach, describe, expect, it } from "vitest";
import type { Prisma } from "../../src/generated/prisma/client.js";
import { decryptSecret, isSecretEnvelope } from "../../src/lib/crypto/secret-box.js";
import { accountApi } from "../../src/modules/kernel/public/accounts.js";
import { rotateWidgetJwtSecret } from "../../src/services/helpdesk/chat/widget-secret.js";
import { buildExportBundle } from "../../src/services/privacy/export-bundle.js";
import { eraseUserData } from "../../src/services/privacy/erasure.service.js";
import { purgeJobs, runPurgeJob } from "../../src/services/retention/registry.js";
import { composeFirstParty } from "../helpers/composition.js";
import { prisma, resetDatabase } from "../helpers/db.js";

await composeFirstParty();

/**
 * The helpdesk's live chat models (#183 D1): what the database refuses of a
 * session, that a widget's secret is never on its row, an organisation's
 * delete, and what an export, an erasure, a merge and retention do to a visitor
 * and to an agent profile, as their registries say.
 */

let n = 0;
const unique = () => `${Date.now().toString(36)}${(n += 1)}`;
const DAY = 24 * 60 * 60 * 1000;

async function organization() {
  return prisma.organization.create({ data: { key: `seller-${unique()}`, name: "Seller" } });
}

async function person() {
  return prisma.user.create({ data: { email: `sara.${unique()}@example.com` } });
}

async function conversation(
  organizationId: string,
  data: Partial<Prisma.HelpdeskConversationUncheckedCreateInput> = {},
) {
  return prisma.helpdeskConversation.create({
    data: {
      organizationId,
      channel: "widget",
      requesterEmail: `g-${unique()}@example.com`,
      ...data,
    },
  });
}

async function visitor(
  organizationId: string,
  data: Partial<Prisma.HelpdeskVisitorUncheckedCreateInput> = {},
) {
  return prisma.helpdeskVisitor.create({
    data: { organizationId, tokenHash: `hash-${unique()}`, ...data },
  });
}

async function session(
  organizationId: string,
  conversationId: string,
  data: Partial<Prisma.HelpdeskChatSessionUncheckedCreateInput> = {},
) {
  return prisma.helpdeskChatSession.create({
    data: { organizationId, conversationId, firstSeq: 1, ...data },
  });
}

/** What Postgres said, whatever Prisma wrapped it in. */
async function refusal(write: Promise<unknown>): Promise<string> {
  try {
    await write;
  } catch (error) {
    return String((error as Error).message);
  }
  return "accepted";
}

beforeEach(async () => {
  await resetDatabase();
});

describe("a conversation's chat sessions", () => {
  it("has at most one that has not ended: a second is refused by the database", async () => {
    const org = await organization();
    const thread = await conversation(org.id);
    await session(org.id, thread.id, { state: "ACTIVE" });
    for (const state of ["QUEUED", "OFFERED", "ACTIVE"] as const) {
      expect(await refusal(session(org.id, thread.id, { state }))).toMatch(
        /Unique constraint|helpdesk_chat_sessions_one_live_idx/,
      );
    }
    expect(await prisma.helpdeskChatSession.count({ where: { conversationId: thread.id } })).toBe(
      1,
    );
  });

  it("opens a new one once the last has ended, and keeps the ended ones", async () => {
    const org = await organization();
    const thread = await conversation(org.id);
    const first = await session(org.id, thread.id);
    await prisma.helpdeskChatSession.update({
      where: { id: first.id },
      data: { state: "ENDED", endedAt: new Date(), endedBy: "requester", lastSeq: 4 },
    });
    await session(org.id, thread.id, { firstSeq: 5 });
    // More ended ones beside the live one are fine: the rule is about the live one.
    await session(org.id, thread.id, {
      firstSeq: 2,
      state: "ENDED",
      endedAt: new Date(),
      endedBy: "converted",
    });
    const states = await prisma.helpdeskChatSession.findMany({
      where: { conversationId: thread.id },
      orderBy: { firstSeq: "asc" },
      select: { state: true },
    });
    expect(states.map((row) => row.state)).toEqual(["ENDED", "ENDED", "QUEUED"]);
  });

  it("is refused in another organisation than its conversation's, and with an unknown end", async () => {
    const mine = await organization();
    const theirs = await organization();
    const thread = await conversation(theirs.id);
    expect(await refusal(session(mine.id, thread.id))).toMatch(/foreign key|Foreign key/);
    expect(
      await refusal(
        session(theirs.id, thread.id, { state: "ENDED", endedAt: new Date(), endedBy: "bored" }),
      ),
    ).toMatch(/helpdesk_chat_sessions_ended_by_known/);
    expect(await refusal(session(theirs.id, thread.id, { state: "ENDED" }))).toMatch(
      /helpdesk_chat_sessions_ended_iff_stamped/,
    );
  });
});

describe("a widget's signing secret", () => {
  it("is sealed on the row: the row never holds it, and only the secret box opens it", async () => {
    const org = await organization();
    const widget = await prisma.helpdeskWidget.create({
      data: { organizationId: org.id, key: `hw_${unique()}`, name: "Shop" },
    });

    const secret = await rotateWidgetJwtSecret(org.id, widget.id);
    expect(secret).toEqual(expect.any(String));
    expect(secret!.length).toBeGreaterThanOrEqual(43);

    const [row] = await prisma.$queryRaw<Record<string, unknown>[]>`
      SELECT * FROM helpdesk_widgets WHERE id = ${widget.id}`;
    expect(JSON.stringify(row)).not.toContain(secret!);
    expect(isSecretEnvelope(String(row!.jwt_secret))).toBe(true);
    expect(decryptSecret(String(row!.jwt_secret))).toBe(secret);
    expect(row!.jwt_secret_rotated_at).not.toBeNull();
  });

  it("is not given to another organisation's widget", async () => {
    const mine = await organization();
    const theirs = await organization();
    const widget = await prisma.helpdeskWidget.create({
      data: { organizationId: theirs.id, key: `hw_${unique()}`, name: "Theirs" },
    });
    expect(await rotateWidgetJwtSecret(mine.id, widget.id)).toBeNull();
    const after = await prisma.helpdeskWidget.findUniqueOrThrow({ where: { id: widget.id } });
    expect(after.jwtSecret).toBeNull();
  });
});

describe("an organisation's delete", () => {
  it("takes its widgets, visitors, chat sessions and agent profiles with its conversations", async () => {
    const org = await organization();
    const other = await organization();
    const agent = await person();
    const widget = await prisma.helpdeskWidget.create({
      data: { organizationId: org.id, key: `hw_${unique()}`, name: "Shop" },
    });
    const guest = await visitor(org.id, { widgetId: widget.id });
    const thread = await conversation(org.id, { requesterVisitorId: guest.id });
    await session(org.id, thread.id, { agentId: agent.id, state: "ACTIVE" });
    await prisma.helpdeskAgentProfile.create({
      data: { organizationId: org.id, userId: agent.id },
    });
    await prisma.helpdeskAgentProfile.create({
      data: { organizationId: other.id, userId: agent.id },
    });

    await prisma.organization.delete({ where: { id: org.id } });

    const where = { organizationId: org.id };
    expect(await prisma.helpdeskWidget.count({ where })).toBe(0);
    expect(await prisma.helpdeskVisitor.count({ where })).toBe(0);
    expect(await prisma.helpdeskChatSession.count({ where })).toBe(0);
    expect(await prisma.helpdeskAgentProfile.count({ where })).toBe(0);
    expect(await prisma.helpdeskConversation.count({ where })).toBe(0);
    // Another organisation's profile of the same operator is its own.
    expect(await prisma.helpdeskAgentProfile.count({ where: { organizationId: other.id } })).toBe(
      1,
    );
  });

  it("is the only way a visitor a conversation names goes: a direct delete is refused", async () => {
    const org = await organization();
    const guest = await visitor(org.id);
    await conversation(org.id, { requesterVisitorId: guest.id, requesterEmail: null });
    expect(await refusal(prisma.helpdeskVisitor.delete({ where: { id: guest.id } }))).toMatch(
      /foreign key|Foreign key/,
    );
  });
});

describe("a conversation never names another organisation's visitor", () => {
  it("is refused by the two-column key", async () => {
    const mine = await organization();
    const theirs = await organization();
    const guest = await visitor(theirs.id);
    expect(await refusal(conversation(mine.id, { requesterVisitorId: guest.id }))).toMatch(
      /foreign key|Foreign key/,
    );
    await conversation(theirs.id, { requesterVisitorId: guest.id });
  });
});

describe("a visitor's retention", () => {
  const job = () => purgeJobs().find((entry) => entry.key === "helpdesk_visitors")!;
  const since = async (id: string) =>
    (await prisma.helpdeskVisitor.findUniqueOrThrow({ where: { id } })).noConversationSince;

  it("ages from when no conversation names it, and never while one does", async () => {
    const org = await organization();
    const guest = await visitor(org.id);
    expect(await since(guest.id)).not.toBeNull();

    const first = await conversation(org.id, { requesterVisitorId: guest.id });
    const second = await conversation(org.id, { requesterVisitorId: guest.id });
    expect(await since(guest.id)).toBeNull();

    // One of two goes: the other still names it.
    await prisma.helpdeskConversation.delete({ where: { id: first.id } });
    expect(await since(guest.id)).toBeNull();

    // The last goes, as retention takes it: the clock starts.
    await prisma.helpdeskConversation.deleteMany({ where: { id: second.id } });
    expect(await since(guest.id)).not.toBeNull();

    // Re-pointed away, and back.
    const third = await conversation(org.id, { requesterVisitorId: guest.id });
    expect(await since(guest.id)).toBeNull();
    await prisma.helpdeskConversation.update({
      where: { id: third.id },
      data: { requesterVisitorId: null },
    });
    expect(await since(guest.id)).not.toBeNull();
  });

  /**
   * Hold `first` open after its write, start `second`, and let `first` commit
   * only once `second` waits on a lock or has finished: a rendezvous, not a
   * delay. Without the trigger's lock, `second` never waits, reads past the
   * uncommitted write, and the clock comes out wrong.
   */
  async function interleave(
    first: (tx: Prisma.TransactionClient) => Promise<unknown>,
    second: (tx: Prisma.TransactionClient) => Promise<unknown>,
  ) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let wrote!: () => void;
    const written = new Promise<void>((resolve) => (wrote = resolve));
    const one = prisma.$transaction(
      async (tx) => {
        await first(tx);
        wrote();
        await gate;
      },
      { timeout: 20_000 },
    );
    await written;
    let finished = false;
    const two = prisma
      .$transaction((tx) => second(tx), { timeout: 20_000 })
      .finally(() => {
        finished = true;
      });
    for (let i = 0; i < 500 && !finished; i += 1) {
      const [waiting] = await prisma.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS n FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      if (Number(waiting!.n) > 0) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    release();
    await Promise.all([one, two]);
  }

  it("is not left running on a named visitor when its last conversation goes as a new one comes", async () => {
    const org = await organization();
    const guest = await visitor(org.id);
    const old = await conversation(org.id, { requesterVisitorId: guest.id });
    await interleave(
      (tx) =>
        tx.helpdeskConversation.create({
          data: { organizationId: org.id, channel: "widget", requesterVisitorId: guest.id },
        }),
      (tx) => tx.helpdeskConversation.delete({ where: { id: old.id } }),
    );
    expect(
      await prisma.helpdeskConversation.count({ where: { requesterVisitorId: guest.id } }),
    ).toBe(1);
    expect(await since(guest.id)).toBeNull();
  });

  it("starts when its last two conversations go at once", async () => {
    const org = await organization();
    const guest = await visitor(org.id);
    const a = await conversation(org.id, { requesterVisitorId: guest.id });
    const b = await conversation(org.id, { requesterVisitorId: guest.id });
    await interleave(
      (tx) => tx.helpdeskConversation.delete({ where: { id: a.id } }),
      (tx) => tx.helpdeskConversation.delete({ where: { id: b.id } }),
    );
    expect(await since(guest.id)).not.toBeNull();
  });

  it("takes a visitor nothing has named for 30 days, never one a conversation names", async () => {
    const org = await organization();
    const longAgo = new Date(Date.now() - 400 * DAY);
    // Unnamed for long, then named: the conversation stops its clock.
    const named = await visitor(org.id, {
      lastSeenAt: longAgo,
      firstSeenAt: longAgo,
      noConversationSince: longAgo,
    });
    await conversation(org.id, { requesterVisitorId: named.id, requesterEmail: null });
    const stale = await visitor(org.id, { noConversationSince: new Date(Date.now() - 31 * DAY) });
    const recent = await visitor(org.id, { noConversationSince: new Date(Date.now() - 2 * DAY) });

    expect(job()).toMatchObject({ model: "HelpdeskVisitor", column: "noConversationSince" });
    const result = await runPurgeJob(job());
    expect(result.windowDays).toBe(30);
    expect(result.deleted).toBe(1);

    const left = await prisma.helpdeskVisitor.findMany({ select: { id: true } });
    expect(left.map((row) => row.id).sort()).toEqual([named.id, recent.id].sort());
    expect(left.map((row) => row.id)).not.toContain(stale.id);
  });
});

describe("a visitor linked to an account", () => {
  async function linked() {
    const org = await organization();
    const sara = await person();
    const guest = await visitor(org.id, {
      userId: sara.id,
      externalId: `host-${unique()}`,
      name: "Sara Ahmadi",
      email: "sara@example.com",
      phone: "+989121234567",
      locale: "fa",
      ipHash: "digest-of-an-address",
      userAgent: "Mozilla/5.0",
    });
    return { org, sara, guest };
  }

  it("is in the person's copy, without its token hash or its address digest", async () => {
    const { org, sara, guest } = await linked();
    const bundle = await buildExportBundle(sara.id);
    expect(bundle.sections.supportVisitors).toEqual([
      expect.objectContaining({
        organization: { id: org.id },
        externalId: guest.externalId,
        name: "Sara Ahmadi",
        email: "sara@example.com",
        phone: "+989121234567",
        userAgent: "Mozilla/5.0",
      }),
    ]);
    const text = JSON.stringify(bundle);
    expect(text).not.toContain(guest.tokenHash);
    expect(text).not.toContain("digest-of-an-address");
  });

  it("is detached and blanked by an erasure, and the conversation that names only it survives", async () => {
    const { org, sara, guest } = await linked();
    // Held through the visitor alone: no account, no address.
    const thread = await conversation(org.id, {
      requesterVisitorId: guest.id,
      requesterEmail: null,
    });

    await prisma.$transaction((tx) =>
      eraseUserData(tx, { id: sara.id, email: sara.email, verifiedEmail: sara.email }),
    );

    const after = await prisma.helpdeskVisitor.findUniqueOrThrow({ where: { id: guest.id } });
    expect(after).toMatchObject({
      userId: null,
      externalId: null,
      name: null,
      email: null,
      phone: null,
      locale: null,
      ipHash: null,
      userAgent: null,
    });
    // The guest gap (#182 C12): a conversation held only through the visitor is
    // the organisation's, and names no account the erasure could follow.
    const kept = await prisma.helpdeskConversation.findUniqueOrThrow({ where: { id: thread.id } });
    expect(kept.requesterVisitorId).toBe(guest.id);
    expect(await prisma.helpdeskVisitor.count({ where: { userId: sara.id } })).toBe(0);
  });

  it("moves to the surviving account in a merge", async () => {
    const { sara, guest } = await linked();
    const into = await person();
    await accountApi.absorb({
      fromUserId: sara.id,
      intoUserId: into.id,
      actor: { kind: "admin", userId: "operator-1" },
      reason: "the person asked",
    });
    const after = await prisma.helpdeskVisitor.findUniqueOrThrow({ where: { id: guest.id } });
    expect(after.userId).toBe(into.id);
  });
});

describe("an operator's agent profile", () => {
  async function profiled() {
    const org = await organization();
    const agent = await person();
    await prisma.helpdeskAgentProfile.create({
      data: { organizationId: org.id, userId: agent.id, displayName: "Reza", status: "ONLINE" },
    });
    const thread = await conversation(org.id);
    const served = await session(org.id, thread.id, {
      agentId: agent.id,
      state: "ENDED",
      endedAt: new Date(),
      endedBy: "agent",
    });
    return { org, agent, served };
  }

  it("is in the operator's copy, as a summary", async () => {
    const { org, agent } = await profiled();
    const bundle = await buildExportBundle(agent.id);
    expect(bundle.sections.supportAgentProfiles).toEqual([
      {
        organization: { id: org.id },
        displayName: "Reza",
        status: "ONLINE",
        statusChangedAt: expect.any(String),
        maxConcurrentChats: null,
      },
    ]);
  });

  it("is deleted by their erasure, and the chats they served keep who served them", async () => {
    const { agent, served } = await profiled();
    await prisma.$transaction((tx) =>
      eraseUserData(tx, { id: agent.id, email: agent.email, verifiedEmail: agent.email }),
    );
    expect(await prisma.helpdeskAgentProfile.count({ where: { userId: agent.id } })).toBe(0);
    const after = await prisma.helpdeskChatSession.findUniqueOrThrow({ where: { id: served.id } });
    expect(after.agentId).toBe(agent.id);
  });

  it("stays with the absorbed account in a merge", async () => {
    const { org, agent } = await profiled();
    const into = await person();
    await prisma.helpdeskAgentProfile.create({ data: { organizationId: org.id, userId: into.id } });
    await accountApi.absorb({
      fromUserId: agent.id,
      intoUserId: into.id,
      actor: { kind: "admin", userId: "operator-1" },
      reason: "the person asked",
    });
    const rows = await prisma.helpdeskAgentProfile.findMany({
      where: { organizationId: org.id },
      orderBy: { userId: "asc" },
      select: { userId: true, displayName: true },
    });
    expect(rows).toEqual(
      expect.arrayContaining([
        { userId: agent.id, displayName: "Reza" },
        { userId: into.id, displayName: null },
      ]),
    );
    expect(rows).toHaveLength(2);
  });
});

describe("a requester's chat sessions", () => {
  it("are summarised in their copy, and lose the page they started on to an erasure", async () => {
    const org = await organization();
    const sara = await person();
    const thread = await conversation(org.id, { requesterUserId: sara.id });
    const live = await session(org.id, thread.id, { pageUrl: "https://shop.example/basket" });

    const bundle = await buildExportBundle(sara.id);
    const support = bundle.sections.support as { chats: Record<string, unknown>[] }[];
    expect(support[0]!.chats).toEqual([
      expect.objectContaining({ state: "QUEUED", pageUrl: "https://shop.example/basket" }),
    ]);

    await prisma.$transaction((tx) =>
      eraseUserData(tx, { id: sara.id, email: sara.email, verifiedEmail: sara.email }),
    );
    const after = await prisma.helpdeskChatSession.findUniqueOrThrow({ where: { id: live.id } });
    expect(after.pageUrl).toBeNull();
    // Nobody is left to serve: the chat ends with the erasure (#182 C12).
    expect(after).toMatchObject({ state: "ENDED", endedBy: "system" });
  });
});
