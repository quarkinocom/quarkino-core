import { beforeEach, describe, expect, it } from "vitest";
import type { Prisma } from "../../src/generated/prisma/client.js";
import { buildExportBundle } from "../../src/services/privacy/export-bundle.js";
import { eraseUserData } from "../../src/services/privacy/erasure.service.js";
import { purgeJobs, runPurgeJob } from "../../src/services/retention/registry.js";
import { deleteDepartment } from "../../src/services/department/department.service.js";
import { MODULES } from "../../src/modules/index.js";
import { resolveModuleSelection } from "../../src/modules/selection.js";
import { composeFirstParty } from "../helpers/composition.js";
import { prisma, resetDatabase } from "../helpers/db.js";

await composeFirstParty();

/**
 * The helpdesk's conversation core (#182 C1): what the database itself refuses,
 * and what the data lifecycle does to a conversation — export, erasure,
 * retention, and a department that is still routed to.
 */

let n = 0;
const unique = () => `${Date.now().toString(36)}${(n += 1)}`;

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
    data: { organizationId, channel: "form", requesterEmail: `g-${unique()}@example.com`, ...data },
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

describe("the module is opt-in", () => {
  it("the core knows it, and an instance that does not name it does not run it", () => {
    expect(MODULES.modules.map((module) => module.id)).toContain("helpdesk");
    const unset = resolveModuleSelection(undefined);
    expect(unset.ids).not.toContain("helpdesk");
    expect(resolveModuleSelection("helpdesk").ids).toEqual(["helpdesk"]);
  });
});

describe("what the database refuses", () => {
  it("a conversation with nobody: no account, no visitor, no address", async () => {
    const org = await organization();
    const message = await refusal(
      prisma.helpdeskConversation.create({
        data: { organizationId: org.id, channel: "form" },
      }),
    );
    expect(message).toMatch(/helpdesk_conversations_requester_present/);
  });

  it("a public message without its public place, and a note with one", async () => {
    const org = await organization();
    const thread = await conversation(org.id);
    const base = { conversationId: thread.id, authorType: "REQUESTER" as const, channel: "form" };
    expect(
      await refusal(
        prisma.helpdeskMessage.create({ data: { ...base, seq: 1, visibility: "PUBLIC" } }),
      ),
    ).toMatch(/helpdesk_messages_public_seq_iff_public/);
    expect(
      await refusal(
        prisma.helpdeskMessage.create({
          data: { ...base, seq: 2, publicSeq: 1, visibility: "INTERNAL", authorType: "AGENT" },
        }),
      ),
    ).toMatch(/helpdesk_messages_public_seq_iff_public/);
    // Both well formed: accepted.
    await prisma.helpdeskMessage.create({
      data: { ...base, seq: 3, publicSeq: 1, visibility: "PUBLIC" },
    });
    await prisma.helpdeskMessage.create({
      data: { ...base, seq: 4, visibility: "INTERNAL", authorType: "AGENT" },
    });
  });

  it("a conversation routed to another organisation's department (D-004 rule 7)", async () => {
    const mine = await organization();
    const theirs = await organization();
    const team = await prisma.department.create({
      data: { organizationId: theirs.id, key: "billing", name: { en: "Billing" } },
    });
    expect(await refusal(conversation(mine.id, { departmentId: team.id }))).toMatch(
      /foreign key|Foreign key/,
    );
    // In its own organisation the same department is fine.
    await conversation(theirs.id, { departmentId: team.id });
  });
});

describe("a department that is still routed to", () => {
  it("is not deleted: 409 department.in_use, counting the helpdesk's two-column key", async () => {
    const org = await organization();
    const team = await prisma.department.create({
      data: { organizationId: org.id, key: "billing", name: { en: "Billing" } },
    });
    await conversation(org.id, { departmentId: team.id });
    await expect(deleteDepartment(org.id, team.id)).rejects.toMatchObject({
      statusCode: 409,
      messageKey: "department.in_use",
    });
    expect(await prisma.department.count({ where: { id: team.id } })).toBe(1);
  });

  it("an organisation's delete takes its conversations and its departments together", async () => {
    const org = await organization();
    const team = await prisma.department.create({
      data: { organizationId: org.id, key: "billing", name: { en: "Billing" } },
    });
    await conversation(org.id, { departmentId: team.id });
    await prisma.organization.delete({ where: { id: org.id } });
    expect(await prisma.helpdeskConversation.count({ where: { organizationId: org.id } })).toBe(0);
  });
});

/** A requester's conversation with a reply, a note, and their own message. */
async function threadOf(organizationId: string, userId: string, agentId: string) {
  const thread = await conversation(organizationId, {
    requesterUserId: userId,
    requesterName: "Sara Ahmadi",
    requesterPhone: "+989121234567",
  });
  await prisma.helpdeskMessage.createMany({
    data: [
      {
        conversationId: thread.id,
        seq: 1,
        publicSeq: 1,
        visibility: "PUBLIC",
        authorType: "REQUESTER",
        authorUserId: userId,
        body: "My parcel never arrived.",
        channel: "form",
      },
      {
        conversationId: thread.id,
        seq: 2,
        visibility: "INTERNAL",
        authorType: "AGENT",
        authorUserId: agentId,
        body: "Courier says delivered; she has called twice.",
        channel: "form",
      },
      {
        conversationId: thread.id,
        seq: 3,
        publicSeq: 2,
        visibility: "PUBLIC",
        authorType: "AGENT",
        authorUserId: agentId,
        body: "We have sent a replacement.",
        channel: "form",
      },
    ],
  });
  return thread;
}

describe("a person's copy of their data", () => {
  it("has their conversations and the public thread, and no internal note", async () => {
    const org = await organization();
    const sara = await person();
    const agent = await person();
    await threadOf(org.id, sara.id, agent.id);

    const bundle = await buildExportBundle(sara.id);
    const support = bundle.sections.support as {
      requesterName: string;
      messages: { from: string; body: string }[];
    }[];
    expect(support).toHaveLength(1);
    expect(support[0]!.requesterName).toBe("Sara Ahmadi");
    expect(support[0]!.messages).toEqual([
      expect.objectContaining({ from: "you", body: "My parcel never arrived." }),
      expect.objectContaining({ from: "support", body: "We have sent a replacement." }),
    ]);
    const text = JSON.stringify(bundle);
    expect(text).not.toContain("Courier says delivered");
    // Who answered is an operator's identity, not theirs.
    expect(text).not.toContain(agent.id);
  });
});

describe("an erasure", () => {
  it("🔒 an operator's canned replies: a personal one goes with them; a shared one keeps its words and forgets who wrote it (#182 C11)", async () => {
    const org = await organization();
    const sara = await person();
    const colleague = await person();
    const reply = (data: { ownerUserId: string | null; createdById: string; shortcut: string }) =>
      prisma.helpdeskCannedReply.create({
        data: {
          organizationId: org.id,
          title: "Hello",
          body: { en: "Hi {{requester.name}}" },
          ...data,
        },
      });
    const mine = await reply({ ownerUserId: sara.id, createdById: sara.id, shortcut: "mine" });
    const shared = await reply({ ownerUserId: null, createdById: sara.id, shortcut: "shared" });
    const theirs = await reply({
      ownerUserId: colleague.id,
      createdById: colleague.id,
      shortcut: "theirs",
    });

    await prisma.$transaction((tx) =>
      eraseUserData(tx, { id: sara.id, email: sara.email, verifiedEmail: sara.email }),
    );

    expect(
      await prisma.helpdeskCannedReply.findUnique({ where: { id: mine.id } }),
      "an erased operator's personal reply outlived them",
    ).toBeNull();
    const kept = await prisma.helpdeskCannedReply.findUniqueOrThrow({ where: { id: shared.id } });
    expect(kept.body).toEqual({ en: "Hi {{requester.name}}" });
    expect(
      kept.createdById,
      "a shared reply still names the erased operator who wrote it",
    ).toBeNull();
    expect(
      await prisma.helpdeskCannedReply.findUniqueOrThrow({ where: { id: theirs.id } }),
    ).toMatchObject({ ownerUserId: colleague.id, createdById: colleague.id });
  });

  it("blanks what the requester wrote, keeps the organisation's replies, and detaches the conversation", async () => {
    const org = await organization();
    const sara = await person();
    const agent = await person();
    const thread = await threadOf(org.id, sara.id, agent.id);

    await prisma.$transaction((tx) =>
      eraseUserData(tx, { id: sara.id, email: sara.email, verifiedEmail: sara.email }),
    );

    const after = await prisma.helpdeskConversation.findUniqueOrThrow({ where: { id: thread.id } });
    expect(after.requesterUserId).toBeNull();
    expect(after.requesterName).toBeNull();
    expect(after.requesterPhone).toBeNull();
    expect(after.requesterEmail).not.toBe(thread.requesterEmail);
    expect(after.requesterEmail).not.toBeNull();

    const messages = await prisma.helpdeskMessage.findMany({
      where: { conversationId: thread.id },
      orderBy: { seq: "asc" },
    });
    expect(messages.map((message) => [message.seq, message.body])).toEqual([
      [1, null],
      [2, "Courier says delivered; she has called twice."],
      [3, "We have sent a replacement."],
    ]);
    expect(messages[0]!.authorUserId).toBeNull();

    // The kept replies may name her in their words, which are the organisation's
    // record; no column of them, or of their conversation, still reaches her.
    const reaching = await prisma.$queryRaw<{ table: string; column: string; n: bigint }[]>`
      SELECT 'helpdesk_conversations' AS "table", 'requester_user_id' AS "column", count(*) AS n
        FROM helpdesk_conversations WHERE requester_user_id = ${sara.id}
      UNION ALL SELECT 'helpdesk_conversations', 'requester_email', count(*)
        FROM helpdesk_conversations WHERE requester_email = ${sara.email}
      UNION ALL SELECT 'helpdesk_messages', 'author_user_id', count(*)
        FROM helpdesk_messages WHERE author_user_id = ${sara.id}
      UNION ALL SELECT 'helpdesk_messages', 'redacted_by_id', count(*)
        FROM helpdesk_messages WHERE redacted_by_id = ${sara.id}
      UNION ALL SELECT 'helpdesk_read_states', 'user_id', count(*)
        FROM helpdesk_read_states WHERE user_id = ${sara.id}
      UNION ALL SELECT 'helpdesk_participants', 'user_id', count(*)
        FROM helpdesk_participants WHERE user_id = ${sara.id}`;
    expect(reaching.filter((row) => Number(row.n) > 0)).toEqual([]);
    // Every column of these tables that can hold an account id: each is in the
    // query above, or names an operator who acted (assignee, creator), kept on purpose.
    const userColumns = await prisma.$queryRaw<{ column: string }[]>`
      SELECT c.conrelid::regclass::text || '.' || a.attname AS "column"
        FROM pg_constraint c
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
       WHERE c.contype = 'f' AND c.confrelid = 'users'::regclass
         AND c.conrelid::regclass::text LIKE 'helpdesk_%'
       ORDER BY 1`;
    // The chat's (#183) are in `helpdesk-chat-models.test.ts`: the agent who
    // served a session acted, and a visitor and an agent profile are reached there.
    expect(userColumns.map((row) => row.column)).toEqual([
      "helpdesk_agent_profiles.user_id",
      "helpdesk_canned_replies.created_by_id",
      "helpdesk_canned_replies.owner_user_id",
      "helpdesk_chat_sessions.agent_id",
      "helpdesk_conversations.assignee_id",
      "helpdesk_conversations.created_by_id",
      "helpdesk_conversations.requester_user_id",
      "helpdesk_messages.author_user_id",
      "helpdesk_messages.redacted_by_id",
      "helpdesk_participants.user_id",
      "helpdesk_read_states.user_id",
      "helpdesk_visitors.user_id",
    ]);
  });

  it("of an agent keeps the words of their replies and stops naming them", async () => {
    const org = await organization();
    const sara = await person();
    const agent = await person();
    const thread = await threadOf(org.id, sara.id, agent.id);

    await prisma.$transaction((tx) =>
      eraseUserData(tx, { id: agent.id, email: agent.email, verifiedEmail: agent.email }),
    );

    const replies = await prisma.helpdeskMessage.findMany({
      where: { conversationId: thread.id, authorType: "AGENT" },
      orderBy: { seq: "asc" },
    });
    expect(replies.map((message) => message.body)).toEqual([
      "Courier says delivered; she has called twice.",
      "We have sent a replacement.",
    ]);
    expect(replies.every((message) => message.authorUserId === null)).toBe(true);
    // The requester's own message is untouched by somebody else's erasure.
    const own = await prisma.helpdeskMessage.findFirstOrThrow({
      where: { conversationId: thread.id, seq: 1 },
    });
    expect(own.body).toBe("My parcel never arrived.");
    expect(own.authorUserId).toBe(sara.id);
  });
});

describe("retention", () => {
  const job = () => purgeJobs().find((entry) => entry.key === "helpdesk_conversations")!;

  it("takes a conversation closed longer ago than the window, with its messages, and never an open one", async () => {
    const org = await organization();
    const longAgo = new Date(Date.now() - 800 * 24 * 60 * 60 * 1000);
    const closed = await conversation(org.id, { isOpen: false, closedAt: longAgo });
    await prisma.helpdeskMessage.create({
      data: {
        conversationId: closed.id,
        seq: 1,
        publicSeq: 1,
        visibility: "PUBLIC",
        authorType: "REQUESTER",
        body: "old",
        channel: "form",
      },
    });
    // Opened as long ago, and still open: `closedAt` is null.
    const open = await conversation(org.id, { createdAt: longAgo });
    const recent = await conversation(org.id, { isOpen: false, closedAt: new Date() });

    expect(job()).toMatchObject({ model: "HelpdeskConversation", column: "closedAt" });
    const result = await runPurgeJob(job());
    expect(result.windowDays).toBe(730);
    expect(result.deleted).toBe(1);

    const left = await prisma.helpdeskConversation.findMany({ select: { id: true } });
    expect(left.map((row) => row.id).sort()).toEqual([open.id, recent.id].sort());
    expect(await prisma.helpdeskMessage.count({ where: { conversationId: closed.id } })).toBe(0);
  });
});
