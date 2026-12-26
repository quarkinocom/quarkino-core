import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import type { Job } from "bullmq";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type * as StateEvents from "../../src/services/helpdesk/realtime/state-events.js";

/**
 * The helpdesk's data lifecycle (#182 C12, D-011 §4.8, §4.9): a person's
 * erasure, their copy, a merge of two accounts, an organisation's delete, and
 * retention: the closed purge and the guest backstop. A message's files are in
 * a store, so every path that ends a conversation is held to the OBJECT being
 * gone from the store, not only its row.
 */

// An in-memory store, reached through both accessors (#158), so a test can see
// which stored objects a purge or an erasure removed.
const storedFiles = vi.hoisted(() => new Set<string>());
vi.mock("../../src/lib/storage/s3-storage.js", async (importOriginal) => {
  const store = {
    put: async ({ key }: { key?: string }) => {
      storedFiles.add(key ?? "unused");
      return key ?? "unused";
    },
    putStream: async () => "unused",
    getObject: async () => {
      throw new Error("unused");
    },
    delete: async (key: string) => {
      storedFiles.delete(key);
    },
    createUploadGrant: () => Promise.reject(new Error("unused")),
    headObject: async (key: string) => (storedFiles.has(key) ? { contentLength: 2 } : null),
    publicUrl: (key: string) => key,
  };
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    getMediaStorage: () => store,
    storageForTarget: () => store,
  };
});
const mail = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => ({
  notify: (...args: unknown[]) => {
    mail.notify(...args);
    return Promise.resolve(undefined);
  },
}));
// What the screens are told after an erasure's commit (C9's publisher).
// Each call records what another connection reads of the ticket at that
// moment: CLOSED only if the erasure has already committed.
const told = vi.hoisted(() => ({ tickets: [] as unknown[][], seen: [] as (string | null)[] }));
vi.mock("../../src/services/helpdesk/realtime/state-events.js", async (importOriginal) => {
  const actual = await importOriginal<typeof StateEvents>();
  const { prisma: outside } = await import("../../src/database/prisma.js");
  return {
    ...actual,
    publishTicketChanged: async (...args: Parameters<typeof actual.publishTicketChanged>) => {
      told.tickets.push(args);
      const ticket = await outside.helpdeskTicket.findUnique({
        where: { conversationId: args[0] },
        select: { status: true },
      });
      told.seen.push(ticket?.status ?? null);
      return actual.publishTicketChanged(...args);
    },
  };
});

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { expectUnnamedMediaDeletion } = await import("../helpers/assets.js");
const { setFeature } = await import("../helpers/features.js");
const { expectError } = await import("../helpers/contract.js");
const { asUser } = await import("../helpers/actors.js");
const { softDeleteUserIfAllowed } = await import("../../src/repositories/user/user.repository.js");
const { buildExportBundle } = await import("../../src/services/privacy/export-bundle.js");
const { accountApi } = await import("../../src/modules/kernel/public/accounts.js");
const { deleteOrganization } =
  await import("../../src/services/organization/organization-admin.service.js");
const { purgeJobs, runAllPurgeJobs } = await import("../../src/services/retention/registry.js");
const { runGuestBackstop } = await import("../../src/services/helpdesk/lifecycle/retention.js");
const { processHelpdeskJob } = await import("../../src/lib/queue/workers/helpdesk.worker.js");
const { HELPDESK_RETENTION_JOB } = await import("../../src/lib/queue/queues.js");
const { appendMessage } = await import("../../src/modules/helpdesk/public/index.js");
const { generateOpaqueToken, hashOpaqueToken } = await import("../../src/utils/crypto.js");
const { createSubmission } =
  await import("../../src/repositories/form/form-submission.repository.js");
const { INTAKE_FORMS_SETTING, ticketFromFormSubmission } =
  await import("../../src/services/helpdesk/ticket/intake.service.js");
const { HELPDESK_FILES_GROUP, HELPDESK_MESSAGE_OWNER_TYPE } =
  await import("../../src/services/media/attachments/groups.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { syncReferenceData } = await import("../../src/data/reference/sync.js");
const { orphanAssetReport, orphanGraceDays } = await import("../../src/services/media/orphans.js");
const { HELPDESK_ATTACHMENT_POLICY } =
  await import("../../src/services/helpdesk/requester/attachments.service.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp({ modules: "all" });
  await app.ready();
});
afterAll(async () => app?.close());
beforeEach(async () => {
  await resetDatabase();
  storedFiles.clear();
  mail.notify.mockClear();
  told.tickets.length = 0;
  told.seen.length = 0;
});

const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number, from = Date.now()) => new Date(from - days * DAY);

let n = 0;
const unique = () => `${Date.now().toString(36)}${(n += 1)}`;

const organization = () =>
  prisma.organization.create({ data: { key: `desk-${unique()}`, name: "Desk" } });

const person = (email = `sara.${unique()}@example.test`, verified = true) =>
  prisma.user.create({ data: { email, ...(verified ? { emailVerifiedAt: new Date() } : {}) } });

/** A conversation with a ticket. */
async function ticketed(
  organizationId: string,
  data: Record<string, unknown>,
  subject = "My parcel never arrived",
) {
  const conversation = await prisma.helpdeskConversation.create({
    data: { organizationId, channel: "portal", ...data },
  });
  const number = (await prisma.helpdeskTicket.count({ where: { organizationId } })) + 1;
  await prisma.helpdeskTicket.create({
    data: { conversationId: conversation.id, organizationId, number, subject },
  });
  return conversation;
}

/**
 * A message, written in place (the append is C3's and has its own tests), with
 * the conversation's counters moved as the append moves them, so a later
 * append in the same test takes the next number.
 */
async function message(
  conversationId: string,
  data: {
    body: string;
    authorType: "REQUESTER" | "AGENT";
    authorUserId?: string | null;
    visibility?: "PUBLIC" | "INTERNAL";
  },
) {
  const visibility = data.visibility ?? "PUBLIC";
  const counters = await prisma.helpdeskConversation.update({
    where: { id: conversationId },
    data: {
      lastSeq: { increment: 1 },
      ...(visibility === "PUBLIC" ? { lastPublicSeq: { increment: 1 } } : {}),
    },
    select: { lastSeq: true, lastPublicSeq: true },
  });
  return prisma.helpdeskMessage.create({
    data: {
      conversationId,
      seq: counters.lastSeq,
      publicSeq: visibility === "PUBLIC" ? counters.lastPublicSeq : null,
      visibility,
      authorType: data.authorType,
      authorUserId: data.authorUserId ?? null,
      body: data.body,
      channel: "portal",
    },
  });
}

/** A file stored for the conversation and, unless `unsent`, filed under the message. */
async function file(
  organizationId: string,
  conversationId: string,
  messageId: string | null,
  name = `receipt-${unique()}.pdf`,
) {
  const storageKey = `media/${name}`;
  storedFiles.add(storageKey);
  const asset = await prisma.asset.create({
    data: {
      organizationId,
      kind: "RAW",
      storageKey,
      mimeType: "application/pdf",
      sizeBytes: 4,
      originalName: name,
      checksum: `sum-${name}`,
      uploadIntent: `${HELPDESK_MESSAGE_OWNER_TYPE}:${conversationId}`,
    },
  });
  if (messageId) {
    await prisma.attachment.create({
      data: {
        assetId: asset.id,
        ownerType: HELPDESK_MESSAGE_OWNER_TYPE,
        ownerId: messageId,
        group: HELPDESK_FILES_GROUP,
        sortOrder: 0,
      },
    });
  }
  return asset;
}

/** Whether the asset, its rows and its stored object are all gone. */
async function goneFromTheStore(asset: { id: string; storageKey: string }) {
  return {
    row: await prisma.asset.count({ where: { id: asset.id } }),
    attachments: await prisma.attachment.count({ where: { assetId: asset.id } }),
    object: storedFiles.has(asset.storageKey),
  };
}
const GONE = { row: 0, attachments: 0, object: false };

/** A guest link with a token the test holds. */
async function guestLink(organizationId: string, conversationId: string, email: string) {
  const token = generateOpaqueToken();
  await prisma.helpdeskGuestLink.create({
    data: {
      organizationId,
      conversationId,
      tokenHash: hashOpaqueToken(token),
      email,
      expiresAt: new Date(Date.now() + 30 * DAY),
    },
  });
  return token;
}

// ---------------------------------------------------------------------------
// 1. An erasure
// ---------------------------------------------------------------------------

describe("an erasure of a requester", () => {
  it("closes their open ticket and chat, blanks what they wrote, takes their files and revokes their visitor", async () => {
    const org = await organization();
    const sara = await person();
    const agent = await person();
    const visitor = await prisma.helpdeskVisitor.create({
      data: {
        organizationId: org.id,
        tokenHash: hashOpaqueToken("visitor-token"),
        userId: sara.id,
      },
    });
    const thread = await ticketed(org.id, {
      requesterUserId: sara.id,
      requesterName: "Sara Ahmadi",
      lastPreview: "My parcel never arrived.",
    });
    const asked = await message(thread.id, {
      body: "My parcel never arrived.",
      authorType: "REQUESTER",
      authorUserId: sara.id,
    });
    await message(thread.id, {
      body: "Courier says delivered.",
      authorType: "AGENT",
      authorUserId: agent.id,
      visibility: "INTERNAL",
    });
    await message(thread.id, {
      body: "We have sent a replacement.",
      authorType: "AGENT",
      authorUserId: agent.id,
    });
    const receipt = await file(org.id, thread.id, asked.id);
    await prisma.helpdeskChatSession.create({
      data: {
        organizationId: org.id,
        conversationId: thread.id,
        state: "ACTIVE",
        agentId: agent.id,
        firstSeq: 1,
      },
    });
    await prisma.helpdeskReadState.createMany({
      data: [
        { conversationId: thread.id, readerKey: "requester", readSeq: 3 },
        { conversationId: thread.id, readerKey: `user:${agent.id}`, userId: agent.id, readSeq: 3 },
      ],
    });
    // Already closed: its clock is not restarted.
    const longAgo = daysAgo(10);
    const closed = await ticketed(org.id, {
      requesterUserId: sara.id,
      isOpen: false,
      closedAt: longAgo,
    });

    expect(await softDeleteUserIfAllowed(sara.id)).toBe("ok");

    const after = await prisma.helpdeskConversation.findUniqueOrThrow({
      where: { id: thread.id },
      include: { ticket: true, chatSessions: true, readStates: true },
    });
    expect(after).toMatchObject({
      requesterUserId: null,
      requesterName: null,
      lastPreview: null,
      isOpen: false,
    });
    expect(after.closedAt).not.toBeNull();
    expect(after.ticket).toMatchObject({ status: "CLOSED", subject: "" });
    expect(after.chatSessions).toEqual([
      expect.objectContaining({ state: "ENDED", endedBy: "system", agentId: agent.id }),
    ]);
    // The operator's place goes with nothing of hers; the requester's place is hers.
    expect(after.readStates.map((row) => row.readerKey)).toEqual([`user:${agent.id}`]);

    const bodies = await prisma.helpdeskMessage.findMany({
      where: { conversationId: thread.id },
      orderBy: { seq: "asc" },
      select: { body: true },
    });
    expect(bodies.map((row) => row.body)).toEqual([
      null,
      "Courier says delivered.",
      "We have sent a replacement.",
    ]);
    expect(await goneFromTheStore(receipt)).toEqual(GONE);
    // The media layer's entry for her file says it was an erasure, and what
    // kind of file it was; it does not keep its name.
    await expectUnnamedMediaDeletion(receipt.id, "erasure", {
      mimeType: "application/pdf",
      sizeBytes: 4,
    });

    const revoked = await prisma.helpdeskVisitor.findUniqueOrThrow({ where: { id: visitor.id } });
    expect(revoked.userId).toBeNull();
    expect(revoked.revokedAt).not.toBeNull();
    expect(revoked.tokenHash).not.toBe(hashOpaqueToken("visitor-token"));
    expect(
      await prisma.helpdeskVisitor.count({
        where: { tokenHash: hashOpaqueToken("visitor-token") },
      }),
    ).toBe(0);

    expect(
      (await prisma.helpdeskConversation.findUniqueOrThrow({ where: { id: closed.id } })).closedAt,
    ).toEqual(longAgo);
    // The screens are told, after the commit, of the ticket that moved; not of the closed one.
    expect(told.tickets).toEqual([[thread.id, { moved: { from: "NEW", to: "CLOSED" } }]]);
    // Told after the commit: another connection already reads it closed.
    expect(told.seen).toEqual(["CLOSED"]);
  });

  it("of an agent keeps their replies and their files", async () => {
    const org = await organization();
    const sara = await person();
    const agent = await person();
    const thread = await ticketed(org.id, { requesterUserId: sara.id });
    const reply = await message(thread.id, {
      body: "Here is the label.",
      authorType: "AGENT",
      authorUserId: agent.id,
    });
    const label = await file(org.id, thread.id, reply.id);

    expect(await softDeleteUserIfAllowed(agent.id)).toBe("ok");

    expect(
      await prisma.helpdeskMessage.findUniqueOrThrow({ where: { id: reply.id } }),
    ).toMatchObject({ body: "Here is the label.", authorUserId: null });
    expect(await goneFromTheStore(label)).toEqual({ row: 1, attachments: 1, object: true });
    // Somebody else's erasure closes nothing of the requester's.
    expect(
      await prisma.helpdeskTicket.findUniqueOrThrow({ where: { conversationId: thread.id } }),
    ).toMatchObject({ status: "NEW" });
  });
});

describe("a guest's conversation, through the account's proved address (6a)", () => {
  it("is reached by the erasure, whatever the case the guest typed", async () => {
    const org = await organization();
    const email = `sara.${unique()}@example.test`;
    const sara = await person(email);
    const guest = await ticketed(org.id, {
      requesterEmail: email.toUpperCase(),
      requesterName: "Sara",
      requesterPhone: "+989121234567",
    });
    const asked = await message(guest.id, { body: "Where is it?", authorType: "REQUESTER" });
    const photo = await file(org.id, guest.id, asked.id);
    const unsent = await file(org.id, guest.id, null);

    expect(await softDeleteUserIfAllowed(sara.id)).toBe("ok");

    const after = await prisma.helpdeskConversation.findUniqueOrThrow({
      where: { id: guest.id },
      include: { ticket: true, messages: true },
    });
    expect(after).toMatchObject({
      requesterUserId: null,
      requesterName: null,
      requesterPhone: null,
      isOpen: false,
    });
    expect(after.requesterEmail).not.toBe(email.toUpperCase());
    expect(after.ticket).toMatchObject({ status: "CLOSED", subject: "" });
    expect(after.messages.map((row) => [row.body, row.authorUserId])).toEqual([[null, null]]);
    expect(await goneFromTheStore(photo)).toEqual(GONE);
    // A file uploaded and never sent is not what the person wrote: it stays
    // for the conversation's own purge, and the orphan report.
    expect((await goneFromTheStore(unsent)).row).toBe(1);
  });

  it("is not reached by an address the account never proved (F-089)", async () => {
    const org = await organization();
    const email = `sara.${unique()}@example.test`;
    const claimant = await person(email, false);
    const guest = await ticketed(org.id, { requesterEmail: email, requesterName: "Sara" });
    await message(guest.id, { body: "Where is it?", authorType: "REQUESTER" });

    expect(await softDeleteUserIfAllowed(claimant.id)).toBe("ok");
    const bundleless = await prisma.helpdeskConversation.findUniqueOrThrow({
      where: { id: guest.id },
      include: { ticket: true, messages: true },
    });
    expect(bundleless).toMatchObject({
      requesterEmail: email,
      requesterName: "Sara",
      isOpen: true,
    });
    expect(bundleless.ticket?.subject).toBe("My parcel never arrived");
    expect(bundleless.messages[0]?.body).toBe("Where is it?");
  });

  it("is in the account's copy, and only by a proved address", async () => {
    const org = await organization();
    const email = `sara.${unique()}@example.test`;
    const proved = await person(email);
    await ticketed(org.id, { requesterEmail: email, requesterName: "Sara" });
    const theirs = (await buildExportBundle(proved.id)).sections.support as unknown[];
    expect(theirs).toEqual([expect.objectContaining({ requesterName: "Sara" })]);

    await prisma.user.update({ where: { id: proved.id }, data: { emailVerifiedAt: null } });
    expect((await buildExportBundle(proved.id)).sections.support).toEqual([]);
  });
});

describe("a form-born guest conversation (6b)", () => {
  async function formTicket(email: string) {
    const org = await organization();
    const form = await prisma.form.create({
      data: {
        organizationId: org.id,
        slug: `contact-${unique()}`,
        title: "Contact",
        status: "PUBLISHED",
      },
    });
    await prisma.setting.upsert({
      where: { key: INTAKE_FORMS_SETTING },
      create: {
        key: INTAKE_FORMS_SETTING,
        group: "helpdesk",
        label: "Intake",
        type: "TEXTAREA",
        value: "",
      },
      update: {},
    });
    await prisma.organizationSetting.create({
      data: { organizationId: org.id, key: INTAKE_FORMS_SETTING, value: form.id },
    });
    const submission = await createSubmission({
      formId: form.id,
      organizationId: org.id,
      userId: null,
      contactName: "Sam Guest",
      contactEmail: email,
      contactPhone: "+989120000000",
      ipAddress: null,
      userAgent: null,
      valuesJson: [{ key: "topic", label: "Topic", type: "TEXT", value: "Broken lid, call me" }],
    });
    const opened = await ticketFromFormSubmission({
      submissionId: submission.id,
      formId: form.id,
      organizationId: org.id,
    });
    if (opened.kind === "skipped") throw new Error(`the form opened nothing: ${opened.reason}`);
    return opened.conversationId;
  }

  it("is in the proved address's copy, its answers with it, and blanked by its erasure", async () => {
    const email = `sam.${unique()}@example.test`;
    const conversationId = await formTicket(email);
    const sam = await person(email);

    const support = (await buildExportBundle(sam.id)).sections.support as {
      requesterPhone: string;
      ticket: { subject: string };
      messages: { body: string }[];
    }[];
    expect(support).toHaveLength(1);
    expect(support[0]).toMatchObject({
      requesterPhone: "+989120000000",
      ticket: { subject: "Contact" },
    });
    expect(support[0]!.messages[0]!.body).toContain("Broken lid, call me");

    expect(await softDeleteUserIfAllowed(sam.id)).toBe("ok");
    const after = await prisma.helpdeskConversation.findUniqueOrThrow({
      where: { id: conversationId },
      include: { ticket: true, messages: true },
    });
    expect(after).toMatchObject({ requesterName: null, requesterPhone: null, isOpen: false });
    expect(after.ticket?.subject).toBe("");
    expect(after.messages.map((row) => row.body)).toEqual([null]);
  });
});

describe("a guest's links (6e)", () => {
  it("a link issued before the erasure is refused afterwards, with the one 401 body", async () => {
    await setFeature("helpdesk_tickets", true);
    const email = `sara.${unique()}@example.test`;
    const sara = await person(email);
    const guest = await ticketed(ROOT_ORGANIZATION_ID, { requesterEmail: email });
    // The same mailbox, written another way: the map's delete by the account's
    // address misses it, and only the erasure's revocation reaches it.
    const token = await guestLink(ROOT_ORGANIZATION_ID, guest.id, email.toUpperCase());
    const read = (with_: string) =>
      app.inject({
        method: "GET",
        url: "/helpdesk/guest/tickets/current",
        headers: { "x-helpdesk-guest": with_ },
      });
    expect((await read(token)).statusCode).toBe(200);

    expect(await softDeleteUserIfAllowed(sara.id)).toBe("ok");

    const link = await prisma.helpdeskGuestLink.findFirstOrThrow({
      where: { conversationId: guest.id },
    });
    expect(link.revokedAt).not.toBeNull();
    const refused = await read(token);
    expectError(refused, 401);
    expect(refused.json().error.key).toBe("helpdesk.guest_link_invalid");
    // The one body: a revoked link reads as one that never was.
    const unknown = await read(generateOpaqueToken());
    expect(refused.body).toBe(unknown.body);
  });
});

// ---------------------------------------------------------------------------
// 2. A person's copy
// ---------------------------------------------------------------------------

describe("a person's copy (item 2)", () => {
  it("holds their ticket, their public thread with its files by reference, and their chats; never a note", async () => {
    await setFeature("helpdesk_tickets", true);
    const org = { id: ROOT_ORGANIZATION_ID };
    const actor = await asUser(app);
    const sara = actor.user;
    const agent = await person();
    const thread = await ticketed(org.id, { requesterUserId: sara.id }, "Lost parcel");
    const asked = await message(thread.id, {
      body: "My parcel never arrived.",
      authorType: "REQUESTER",
      authorUserId: sara.id,
    });
    const note = await message(thread.id, {
      body: "NOTE-ONLY: she has called twice.",
      authorType: "AGENT",
      authorUserId: agent.id,
      visibility: "INTERNAL",
    });
    await message(thread.id, {
      body: "We have sent a replacement.",
      authorType: "AGENT",
      authorUserId: agent.id,
    });
    const receipt = await file(org.id, thread.id, asked.id, "receipt.pdf");
    await file(org.id, thread.id, note.id, "note-only-courier-scan.pdf");
    await prisma.helpdeskChatSession.create({
      data: {
        organizationId: org.id,
        conversationId: thread.id,
        state: "ENDED",
        endedAt: new Date(),
        endedBy: "requester",
        firstSeq: 1,
      },
    });

    const bundle = await buildExportBundle(sara.id);
    const text = JSON.stringify(bundle);
    expect(text, "a note's body is never in the copy").not.toContain("NOTE-ONLY");
    expect(text, "nor a note's file").not.toContain("note-only-courier-scan");
    const [support] = bundle.sections.support as Record<string, unknown>[];
    expect(support).toMatchObject({
      ticket: { number: 1, subject: "Lost parcel", status: "NEW" },
      chats: [expect.objectContaining({ state: "ENDED" })],
      messages: [
        {
          from: "you",
          body: "My parcel never arrived.",
          files: [
            {
              name: "receipt.pdf",
              mimeType: "application/pdf",
              sizeBytes: 4,
              link: `/me/helpdesk/attachments/${receipt.id}/link`,
            },
          ],
        },
        { from: "support", body: "We have sent a replacement.", files: [] },
      ],
    });

    // The link in the copy is the requester's own door to that file: a private
    // file of the helpdesk's policy, as an upload through the requester's route is.
    await syncReferenceData(prisma, { modules: "all", only: ["media.upload-policies"] });
    const policy = await prisma.uploadPolicy.findUniqueOrThrow({
      where: { key: HELPDESK_ATTACHMENT_POLICY },
    });
    await prisma.asset.update({
      where: { id: receipt.id },
      data: { scanStatus: "CLEAN", isPrivate: true, uploadPolicyId: policy.id },
    });
    const opened = await app.inject({
      method: "GET",
      url: `/me/helpdesk/attachments/${receipt.id}/link`,
      headers: { cookie: actor.cookie },
    });
    expect(opened.statusCode, opened.body).toBe(200);
  });
});

// ---------------------------------------------------------------------------
// 3. A merge
// ---------------------------------------------------------------------------

describe("a merge of two accounts (item 3)", () => {
  const absorb = (fromUserId: string, intoUserId: string) =>
    accountApi.absorb({
      fromUserId,
      intoUserId,
      actor: { kind: "admin", userId: "operator-1" },
      reason: "the person asked",
    });

  it("moves what the absorbed account wrote as the requester, and leaves what it wrote as an agent, and its operator places", async () => {
    const org = await organization();
    const absorbed = await person();
    const survivor = await person();
    const theirs = await ticketed(org.id, { requesterUserId: absorbed.id });
    const asked = await message(theirs.id, {
      body: "Help",
      authorType: "REQUESTER",
      authorUserId: absorbed.id,
    });
    const elsewhere = await ticketed(org.id, { requesterEmail: "other@example.test" });
    const answered = await message(elsewhere.id, {
      body: "Answered as an operator",
      authorType: "AGENT",
      authorUserId: absorbed.id,
    });
    // An operator's place and following stay with the absorbed account, as declared.
    await prisma.helpdeskReadState.create({
      data: {
        conversationId: elsewhere.id,
        readerKey: `user:${absorbed.id}`,
        userId: absorbed.id,
        readSeq: 1,
      },
    });
    await prisma.helpdeskParticipant.create({
      data: { conversationId: elsewhere.id, userId: absorbed.id, role: "follower" },
    });

    await absorb(absorbed.id, survivor.id);

    expect(
      (await prisma.helpdeskConversation.findUniqueOrThrow({ where: { id: theirs.id } }))
        .requesterUserId,
    ).toBe(survivor.id);
    expect(
      (await prisma.helpdeskMessage.findUniqueOrThrow({ where: { id: asked.id } })).authorUserId,
    ).toBe(survivor.id);
    expect(
      (await prisma.helpdeskMessage.findUniqueOrThrow({ where: { id: answered.id } })).authorUserId,
    ).toBe(absorbed.id);

    expect(
      await prisma.helpdeskReadState.findMany({ select: { userId: true, readerKey: true } }),
    ).toEqual([{ userId: absorbed.id, readerKey: `user:${absorbed.id}` }]);
    expect(await prisma.helpdeskParticipant.findMany({ select: { userId: true } })).toEqual([
      { userId: absorbed.id },
    ]);
  });
});

/** What the log says of one file's deletion, or null when it says nothing. */
async function deletionEntry(assetId: string) {
  const row = await prisma.auditLog.findFirst({
    where: { action: "media.deleted", targetType: "asset", targetId: assetId },
  });
  return row?.metadata ?? null;
}

// ---------------------------------------------------------------------------
// 4. An organisation's delete
// ---------------------------------------------------------------------------

describe("an organisation's delete (item 4)", () => {
  it("takes its conversations, tickets, sessions, visitors, profiles and settings, and its files from the store", async () => {
    const org = await organization();
    const other = await organization();
    const agent = await person();
    const widget = await prisma.helpdeskWidget.create({
      data: { organizationId: org.id, key: `w-${unique()}`, name: "Chat" },
    });
    const visitor = await prisma.helpdeskVisitor.create({
      data: { organizationId: org.id, widgetId: widget.id, tokenHash: hashOpaqueToken(unique()) },
    });
    const thread = await ticketed(org.id, { requesterVisitorId: visitor.id });
    const asked = await message(thread.id, { body: "Hi", authorType: "REQUESTER" });
    await prisma.helpdeskChatSession.create({
      data: { organizationId: org.id, conversationId: thread.id, firstSeq: 1 },
    });
    await prisma.helpdeskAgentProfile.create({
      data: { organizationId: org.id, userId: agent.id },
    });
    await prisma.helpdeskCounter.create({ data: { organizationId: org.id, nextNumber: 2 } });
    await prisma.organizationSetting.create({
      data: { organizationId: org.id, key: "helpdesk_unrouted_visible_to", value: "leads" },
    });
    const sent = await file(org.id, thread.id, asked.id, "shared-bytes.pdf");
    const unsent = await file(org.id, thread.id, null);
    // Another organisation's asset of the same bytes keeps its object.
    const twin = await prisma.asset.create({
      data: {
        organizationId: other.id,
        kind: "RAW",
        storageKey: "media/twin.pdf",
        mimeType: "application/pdf",
        sizeBytes: 4,
        originalName: "twin.pdf",
        checksum: sent.checksum,
      },
    });
    storedFiles.add(twin.storageKey);
    await prisma.organization.update({ where: { id: org.id }, data: { status: "SUSPENDED" } });

    await deleteOrganization(org.id);

    const left = await Promise.all([
      prisma.helpdeskConversation.count({ where: { organizationId: org.id } }),
      prisma.helpdeskTicket.count({ where: { organizationId: org.id } }),
      prisma.helpdeskMessage.count({ where: { conversationId: thread.id } }),
      prisma.helpdeskChatSession.count({ where: { organizationId: org.id } }),
      prisma.helpdeskVisitor.count({ where: { organizationId: org.id } }),
      prisma.helpdeskWidget.count({ where: { organizationId: org.id } }),
      prisma.helpdeskAgentProfile.count({ where: { organizationId: org.id } }),
      prisma.helpdeskCounter.count({ where: { organizationId: org.id } }),
      prisma.organizationSetting.count({ where: { organizationId: org.id } }),
    ]);
    expect(left).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0]);
    // The sent file's bytes are the twin's too: its row goes, its object stays.
    expect(await goneFromTheStore(sent)).toEqual({ row: 0, attachments: 0, object: true });
    expect(await goneFromTheStore(unsent)).toEqual(GONE);
    expect(await prisma.asset.count({ where: { id: twin.id } })).toBe(1);
    // #331: each file's deletion is recorded, and none is named.
    for (const gone of [sent, unsent]) {
      expect(await deletionEntry(gone.id)).toEqual({
        cause: "erasure",
        reason: "helpdesk: the organisation was deleted",
        mimeType: gone.mimeType,
        sizeBytes: gone.sizeBytes,
      });
    }
    expect(await deletionEntry(twin.id)).toBeNull();
  });

  it("takes the stored object when no other asset holds its bytes", async () => {
    const org = await organization();
    const thread = await ticketed(org.id, { requesterEmail: "g@example.test" });
    const asked = await message(thread.id, { body: "Hi", authorType: "REQUESTER" });
    const sent = await file(org.id, thread.id, asked.id);
    await prisma.organization.update({ where: { id: org.id }, data: { status: "SUSPENDED" } });

    await deleteOrganization(org.id);
    expect(await goneFromTheStore(sent)).toEqual(GONE);
  });
});

// ---------------------------------------------------------------------------
// 5 and 6f. Retention: closed conversations
// ---------------------------------------------------------------------------

describe("retention of a closed conversation (item 5, 6f)", () => {
  async function closedLongAgo() {
    const org = await organization();
    const old = await ticketed(org.id, {
      requesterEmail: "g@example.test",
      isOpen: false,
      closedAt: daysAgo(800),
    });
    const asked = await message(old.id, { body: "old", authorType: "REQUESTER" });
    const sent = await file(org.id, old.id, asked.id);
    const unsent = await file(org.id, old.id, null);
    const open = await ticketed(org.id, {
      requesterUserId: (await person()).id,
      createdAt: daysAgo(800),
    });
    const recent = await ticketed(org.id, {
      requesterEmail: "g@example.test",
      isOpen: false,
      closedAt: daysAgo(10),
    });
    return { old, sent, unsent, open, recent };
  }

  it("is purged by the retention sweep with its files, objects included, and nothing open or recent", async () => {
    const { old, sent, unsent, open, recent } = await closedLongAgo();

    const results = await runAllPurgeJobs();
    expect(results.find((result) => result.key === "helpdesk_conversations")).toMatchObject({
      windowDays: 730,
      deleted: 1,
    });

    expect(await prisma.helpdeskConversation.count({ where: { id: old.id } })).toBe(0);
    expect(await goneFromTheStore(sent)).toEqual(GONE);
    expect(await goneFromTheStore(unsent)).toEqual(GONE);
    for (const purged of [sent, unsent]) {
      await expectUnnamedMediaDeletion(purged.id, "purge", {
        mimeType: "application/pdf",
        sizeBytes: 4,
      });
    }
    expect(
      (await prisma.helpdeskConversation.findMany({ select: { id: true } }))
        .map((row) => row.id)
        .sort(),
    ).toEqual([open.id, recent.id].sort());
  });

  it("leaves the orphan report nothing of the purged files to count", async () => {
    const { sent, unsent } = await closedLongAgo();
    // A stray upload nobody filed: what the report is for, so it is seen.
    const stray = await prisma.asset.create({
      data: {
        organizationId: ROOT_ORGANIZATION_ID,
        kind: "RAW",
        storageKey: "media/stray.pdf",
        mimeType: "application/pdf",
        sizeBytes: 4,
        originalName: "stray.pdf",
        checksum: "sum-stray",
      },
    });
    const pastGrace = new Date(Date.now() + ((await orphanGraceDays()) + 1) * DAY);
    const orphans = async () =>
      (
        await orphanAssetReport(
          { orgScope: "all_orgs", organizationId: ROOT_ORGANIZATION_ID, pageSize: 100 },
          pastGrace,
        )
      ).rows
        .map((row) => row.id)
        .sort();

    // Before: the sent file is referenced by its message; the unsent one and the stray are not.
    expect(await orphans()).toEqual([stray.id, unsent.id].sort());

    await runAllPurgeJobs();

    // After: the purge took the sent and the unsent file with their rows, so
    // neither is left unreferenced for the report to name; the stray still is.
    expect(await orphans(), "a purged conversation's files leave no orphan behind").toEqual([
      stray.id,
    ]);
    expect(sent.id).not.toBe(stray.id);
  });

  it("is purged by the helpdesk's nightly job, audited with its count", async () => {
    const { old, sent } = await closedLongAgo();
    await processHelpdeskJob({ name: HELPDESK_RETENTION_JOB } as Job);

    expect(await prisma.helpdeskConversation.count({ where: { id: old.id } })).toBe(0);
    expect(await goneFromTheStore(sent)).toEqual(GONE);
    const audit = await prisma.auditLog.findFirst({
      where: { action: "retention.purge", targetId: "helpdesk_conversations" },
    });
    expect(audit?.metadata).toMatchObject({
      model: "HelpdeskConversation",
      deleted: 1,
      windowDays: 730,
    });
  });

  it("names the helpdesk's executor on the registry's job, so every runner takes the files", () => {
    const job = purgeJobs().find((entry) => entry.key === "helpdesk_conversations");
    expect(job).toMatchObject({ model: "HelpdeskConversation", column: "closedAt" });
    expect(typeof job?.execute).toBe("function");
  });
});

// ---------------------------------------------------------------------------
// 6d. The guest backstop
// ---------------------------------------------------------------------------

describe("files an earlier redaction left (20270208090300_helpdesk__redact_files)", () => {
  /** The migration's statement, run as `migrate deploy` runs it. */
  const runMigration = () =>
    prisma.$executeRawUnsafe(
      readFileSync(
        join("prisma/migrations/20270208090300_helpdesk__redact_files/migration.sql"),
        "utf8",
      ).replace(/^--.*$/gm, ""),
    );

  it("unlinks a redacted message's files and no other; the asset then goes with its conversation's purge", async () => {
    const org = await organization();
    const c = await ticketed(org.id, { requesterEmail: "g@example.test" });
    const redacted = await message(c.id, { body: "my card", authorType: "REQUESTER" });
    await prisma.helpdeskMessage.update({
      where: { id: redacted.id },
      data: { body: null, redactedAt: new Date() },
    });
    const kept = await message(c.id, { body: "the receipt", authorType: "REQUESTER" });
    const card = await file(org.id, c.id, redacted.id);
    const receipt = await file(org.id, c.id, kept.id);

    expect(await runMigration()).toBe(1);
    expect(
      await prisma.attachment.count({ where: { assetId: card.id } }),
      "the redacted message still holds its file after the migration",
    ).toBe(0);
    expect(await prisma.attachment.count({ where: { assetId: receipt.id } })).toBe(1);
    // A second run finds nothing: `migrate deploy` never runs it twice, but a half-applied one is retried.
    expect(await runMigration()).toBe(0);

    await prisma.helpdeskConversation.update({
      where: { id: c.id },
      data: { isOpen: false, closedAt: daysAgo(800) },
    });
    await runAllPurgeJobs();
    expect(await goneFromTheStore(card), "the unlinked file outlived its conversation").toEqual(
      GONE,
    );
  });
});

describe("the backstop for open guest conversations (6d)", () => {
  /** An open guest conversation whose last message is this many days old. */
  async function guestOpen(
    organizationId: string,
    days: number,
    data: Record<string, unknown> = {},
  ) {
    const at = daysAgo(days);
    const conversation = await ticketed(organizationId, {
      requesterEmail: `g-${unique()}@example.test`,
      lastMessageAt: at,
      lastRequesterMessageAt: at,
      createdAt: at,
      ...data,
    });
    const asked = await message(conversation.id, { body: "anyone?", authorType: "REQUESTER" });
    return { conversation, asset: await file(organizationId, conversation.id, asked.id) };
  }

  const exists = async (id: string) =>
    (await prisma.helpdeskConversation.count({ where: { id } })) === 1;

  it("notices the operators 30 days before the purge, then purges with an audited count", async () => {
    const org = await organization();
    const { conversation, asset } = await guestOpen(org.id, 720);
    const now = Date.now();

    const first = await runGuestBackstop(new Date(now));
    expect(first.noticed).toEqual({ [org.id]: 1 });
    expect(first.purged).toEqual({});
    expect(await exists(conversation.id)).toBe(true);
    const call = mail.notify.mock.calls.find(([key]) => key === "helpdesk.guest_purge_notice");
    expect(call, "the organisation's ops inbox is told before anything is purged").toBeDefined();
    const [, vars, options] = call!;
    expect(vars).toMatchObject({
      count: "1",
      purgeOn: new Date(now + 30 * DAY).toISOString().slice(0, 10),
    });
    expect(options).toMatchObject({ organization: { id: org.id, isRoot: false } });

    // Within the notice period: nothing goes, and nobody is told twice.
    mail.notify.mockClear();
    const early = await runGuestBackstop(new Date(now + 29 * DAY));
    expect(early).toMatchObject({ purged: {}, noticed: {} });
    expect(await exists(conversation.id)).toBe(true);
    expect(mail.notify).not.toHaveBeenCalled();

    const late = await runGuestBackstop(new Date(now + 31 * DAY));
    expect(late.purged).toEqual({ [org.id]: 1 });
    expect(await exists(conversation.id)).toBe(false);
    expect(await goneFromTheStore(asset)).toEqual(GONE);
    // #331: the file's own entry says it was a purge, and does not name it.
    expect(await deletionEntry(asset.id)).toMatchObject({
      cause: "purge",
      reason: "helpdesk: an open guest conversation's retention window ended",
      mimeType: asset.mimeType,
      sizeBytes: asset.sizeBytes,
    });
    expect(JSON.stringify(await deletionEntry(asset.id))).not.toContain(asset.originalName);
    const audit = await prisma.auditLog.findFirst({
      where: { action: "helpdesk.conversations.backstop_purged", targetId: org.id },
    });
    expect(audit?.metadata).toMatchObject({ deleted: 1, windowDays: 730 });
  });

  it("stamps nothing when the notice could not be sent, and notices at the next run", async () => {
    const org = await organization();
    const { conversation } = await guestOpen(org.id, 720);
    mail.notify.mockImplementationOnce(() => {
      throw new Error("the mail queue is down");
    });
    await expect(runGuestBackstop()).rejects.toThrow(/the mail queue is down/);
    const unstamped = await prisma.helpdeskConversation.findUniqueOrThrow({
      where: { id: conversation.id },
    });
    expect(unstamped.backstopNoticedAt, "no notice was sent, so none is recorded").toBeNull();

    expect(await runGuestBackstop()).toMatchObject({ noticed: { [org.id]: 1 } });
  });

  it("never purges without a notice: a run that finds one already due only notices it", async () => {
    const org = await organization();
    const { conversation } = await guestOpen(org.id, 900);
    const result = await runGuestBackstop();
    expect(result).toMatchObject({ purged: {}, noticed: { [org.id]: 1 } });
    expect(await exists(conversation.id)).toBe(true);
  });

  it("a requester's message after the notice cancels the purge and restarts the clock", async () => {
    const org = await organization();
    const { conversation } = await guestOpen(org.id, 720);
    const now = Date.now();
    await runGuestBackstop(new Date(now));

    await appendMessage({
      conversationId: conversation.id,
      kind: "TEXT",
      visibility: "PUBLIC",
      author: { type: "REQUESTER" },
      body: "still waiting",
      channel: "portal",
    });

    const result = await runGuestBackstop(new Date(now + 31 * DAY));
    expect(result).toMatchObject({ purged: {}, noticed: {} });
    expect(await exists(conversation.id)).toBe(true);

    // Once the new clock runs out, the old notice does not count: it is owed a new one.
    const later = await runGuestBackstop(new Date(now + 735 * DAY));
    expect(later).toMatchObject({ purged: {}, noticed: { [org.id]: 1 } });
    expect(await exists(conversation.id)).toBe(true);
  });

  it("an answer in the window restarts the clock; a close moves it to the closed clock", async () => {
    const org = await organization();
    const agent = await person();
    const answered = (await guestOpen(org.id, 720)).conversation;
    const closed = (await guestOpen(org.id, 720)).conversation;
    const now = Date.now();
    await runGuestBackstop(new Date(now));

    await appendMessage({
      conversationId: answered.id,
      kind: "TEXT",
      visibility: "PUBLIC",
      author: { type: "AGENT", userId: agent.id },
      body: "We are on it.",
      channel: "panel",
    });
    await prisma.helpdeskConversation.update({
      where: { id: closed.id },
      data: { isOpen: false, closedAt: new Date(now) },
    });

    const result = await runGuestBackstop(new Date(now + 31 * DAY));
    expect(result.purged).toEqual({});
    expect(await exists(answered.id)).toBe(true);
    expect(await exists(closed.id)).toBe(true);

    // The answer restarted the clock, it did not end the backstop: once the
    // answered conversation has been silent for the window it is noticed
    // again. The closed one is the closed purge's, not the backstop's.
    const later = await runGuestBackstop(new Date(now + 735 * DAY));
    expect(later).toMatchObject({ purged: {}, noticed: { [org.id]: 1 } });
    const noticed = await prisma.helpdeskConversation.findMany({
      where: { backstopNoticedAt: new Date(now + 735 * DAY) },
      select: { id: true },
    });
    expect(noticed).toEqual([{ id: answered.id }]);
  });

  it("takes an answered guest conversation nobody closed, once it is silent past the window", async () => {
    const org = await organization();
    const { conversation, asset } = await guestOpen(org.id, 720, {
      lastAgentMessageAt: daysAgo(720),
    });
    const now = Date.now();
    expect(await runGuestBackstop(new Date(now))).toMatchObject({
      purged: {},
      noticed: { [org.id]: 1 },
    });
    expect(await runGuestBackstop(new Date(now + 31 * DAY))).toMatchObject({
      purged: { [org.id]: 1 },
    });
    expect(await exists(conversation.id)).toBe(false);
    expect(await goneFromTheStore(asset)).toEqual(GONE);
  });

  it("leaves an account's open conversation alone, however old", async () => {
    const org = await organization();
    const sara = await person();
    const { conversation } = await guestOpen(org.id, 1000, {
      requesterUserId: sara.id,
      requesterEmail: null,
    });
    const now = Date.now();
    expect(await runGuestBackstop(new Date(now))).toMatchObject({ purged: {}, noticed: {} });
    expect(await runGuestBackstop(new Date(now + 31 * DAY))).toMatchObject({
      purged: {},
      noticed: {},
    });
    expect(await exists(conversation.id)).toBe(true);
    expect(mail.notify).not.toHaveBeenCalled();
  });
});
