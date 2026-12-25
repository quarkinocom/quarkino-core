import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { accountApi } from "../../src/modules/kernel/public/accounts.js";
import {
  linkVisitorOnSignIn,
  resolveVisitor,
  startVisitor,
  VISITOR_STARTS_PER_MINUTE,
  visitorStillStands,
  widgetForPage,
} from "../../src/services/helpdesk/chat/visitor-identity.service.js";
import { buildExportBundle } from "../../src/services/privacy/export-bundle.js";
import { eraseUserData } from "../../src/services/privacy/erasure.service.js";
import { composeFirstParty } from "../helpers/composition.js";
import { prisma, resetDatabase } from "../helpers/db.js";

await composeFirstParty();

/**
 * A widget's visitor (#183 D2): the token it is minted, what that token opens
 * and where, the page's origin, linking it to an account on sign-in with its
 * conversations, and what an erasure and a merge then do.
 *
 * Proved at the seams the widget's routes (D3) stand on: a route that calls
 * them cannot answer otherwise.
 */

let n = 0;
const unique = () => `${Date.now().toString(36)}${(n += 1)}`;
/** A fresh address for each start, so one test's count is not another's. */
const address = () => `198.51.${(n += 1) % 250}.${Math.floor(Math.random() * 250) + 1}`;
const SITE = "https://shop.example";
/** The address a direct call to `resolveVisitor` arrives from: it is required, so a ban cannot be skipped. */
const TEST_IP = "192.0.2.10";

async function organization(status: "ACTIVE" | "SUSPENDED" = "ACTIVE") {
  return prisma.organization.create({
    data: { key: `seller-${unique()}`, name: "Seller", status },
  });
}

async function widget(
  organizationId: string,
  over: { identityMode?: string; isActive?: boolean; revokedAt?: Date } = {},
) {
  return prisma.helpdeskWidget.create({
    data: {
      organizationId,
      key: `hw_${unique()}`,
      name: "Shop chat",
      allowedOrigins: [SITE],
      ...over,
    },
  });
}

const page = (w: { key: string }) => widgetForPage(w.key, SITE);

async function person() {
  return prisma.user.create({
    data: { email: `sara.${unique()}@example.com`, emailVerifiedAt: new Date() },
  });
}

/** A conversation the visitor opened, with one message they wrote. */
async function visitorThread(organizationId: string, visitorId: string, requesterUserId?: string) {
  const conversation = await prisma.helpdeskConversation.create({
    data: {
      organizationId,
      channel: "widget",
      requesterVisitorId: visitorId,
      ...(requesterUserId ? { requesterUserId } : {}),
      lastSeq: 1,
      lastPublicSeq: 1,
    },
  });
  const message = await prisma.helpdeskMessage.create({
    data: {
      conversationId: conversation.id,
      seq: 1,
      publicSeq: 1,
      authorType: "REQUESTER",
      authorVisitorId: visitorId,
      body: "Where is my order?",
      channel: "widget",
    },
  });
  return { conversation, message };
}

/** The refusal a call ended in, as its status and key. */
async function refusal(work: Promise<unknown>) {
  try {
    await work;
  } catch (error) {
    const e = error as { statusCode?: number; messageKey?: string; message?: string };
    return { status: e.statusCode, key: e.messageKey, message: e.message };
  }
  return "accepted";
}

beforeEach(async () => {
  await resetDatabase();
});

describe("the visitor token", () => {
  it("is 256 random bits, answered once; only its SHA-256 is kept, and the address only as a keyed digest", async () => {
    const w = await widget((await organization()).id);
    const ip = address();
    const started = await startVisitor(await page(w), {
      ip,
      userAgent: `Mozilla/5.0 ${"x".repeat(400)}`,
      locale: "fa",
    });
    expect(started.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(started.token, "base64url")).toHaveLength(32);

    const row = await prisma.helpdeskVisitor.findUniqueOrThrow({
      where: { id: started.visitorId },
    });
    expect(row.tokenHash).toBe(createHash("sha256").update(started.token).digest("hex"));
    expect(JSON.stringify(row)).not.toContain(started.token);
    expect(row.ipHash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.ipHash).not.toBe(createHash("sha256").update(ip).digest("hex"));
    expect(JSON.stringify(row)).not.toContain(ip);
    expect(row).toMatchObject({ widgetId: w.id, organizationId: w.organizationId, locale: "fa" });
    expect(row.userAgent!.length).toBe(256);

    const resolved = await resolveVisitor(await page(w), started.token, TEST_IP);
    expect(resolved).toEqual({
      id: started.visitorId,
      organizationId: w.organizationId,
      widgetId: w.id,
      userId: null,
    });
  });

  it("🔒 opens its own visitor and never another's", async () => {
    const pw = await page(await widget((await organization()).id));
    const a = await startVisitor(pw, { ip: address() });
    const b = await startVisitor(pw, { ip: address() });
    expect((await resolveVisitor(pw, a.token, TEST_IP)).id).toBe(a.visitorId);
    expect((await resolveVisitor(pw, b.token, TEST_IP)).id).toBe(b.visitorId);
    expect(a.visitorId).not.toBe(b.visitorId);
  });

  it("🔒 opens nothing at another widget: of its own organisation, or of another one", async () => {
    const org = await organization();
    const x = await widget(org.id);
    const sibling = await page(await widget(org.id));
    const elsewhere = await page(await widget((await organization()).id));
    const { token } = await startVisitor(await page(x), { ip: address() });

    const here = await refusal(resolveVisitor(sibling, token, TEST_IP));
    const there = await refusal(resolveVisitor(elsewhere, token, TEST_IP));
    expect(here).toEqual({
      status: 401,
      key: "helpdesk.visitor_token_invalid",
      message: expect.any(String),
    });
    expect(there).toEqual(here);
  });

  it("🔒 a missing, malformed, unknown, revoked and another widget's token are one 401", async () => {
    const org = await organization();
    const pw = await page(await widget(org.id));
    const other = await startVisitor(await page(await widget(org.id)), { ip: address() });
    const revoked = await startVisitor(pw, { ip: address() });
    await prisma.helpdeskVisitor.update({
      where: { id: revoked.visitorId },
      data: { revokedAt: new Date() },
    });
    const answers = [];
    for (const token of [
      undefined,
      "",
      "short",
      `${"A".repeat(43)}!`,
      "A".repeat(4096),
      ["an", "array"],
      "A".repeat(43),
      revoked.token,
      other.token,
    ]) {
      answers.push(await refusal(resolveVisitor(pw, token, TEST_IP)));
    }
    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
    expect(answers[0]).toMatchObject({ status: 401, key: "helpdesk.visitor_token_invalid" });
  });

  it("notes a returning visitor at most once a minute", async () => {
    const pw = await page(await widget((await organization()).id));
    const { token, visitorId } = await startVisitor(pw, { ip: address() });
    const seen = async () =>
      (await prisma.helpdeskVisitor.findUniqueOrThrow({ where: { id: visitorId } })).lastSeenAt;
    const first = await seen();
    await resolveVisitor(pw, token, TEST_IP, new Date(first.getTime() + 30_000));
    expect(await seen()).toEqual(first);
    const later = new Date(first.getTime() + 90_000);
    await resolveVisitor(pw, token, TEST_IP, later);
    expect(await seen()).toEqual(later);
  });

  it(`🔒 at most ${VISITOR_STARTS_PER_MINUTE} new visitors a minute from one address; another address is counted apart`, async () => {
    const pw = await page(await widget((await organization()).id));
    const ip = address();
    for (let i = 0; i < VISITOR_STARTS_PER_MINUTE; i += 1) await startVisitor(pw, { ip });
    expect(await refusal(startVisitor(pw, { ip }))).toMatchObject({
      status: 429,
      key: "helpdesk.visitor_start_limited",
    });
    expect(await prisma.helpdeskVisitor.count()).toBe(VISITOR_STARTS_PER_MINUTE);
    await expect(startVisitor(pw, { ip: address() })).resolves.toMatchObject({
      token: expect.any(String),
    });
  });

  it("🔒 counts an IPv6 /64 as one address: a new address in the same prefix is no new budget", async () => {
    const pw = await page(await widget((await organization()).id));
    // A prefix of its own each run, so a count a previous run left in Redis is not this one's.
    const hex = () => Math.floor(Math.random() * 0xffff).toString(16);
    const prefix = `2001:db8:${hex()}:${hex()}`;
    for (let i = 1; i <= VISITOR_STARTS_PER_MINUTE; i += 1) {
      await startVisitor(pw, { ip: `${prefix}::${i.toString(16)}` });
    }
    expect(
      await refusal(
        startVisitor(pw, { ip: `${prefix}:dead:beef:0:${VISITOR_STARTS_PER_MINUTE + 1}` }),
      ),
      "an 11th address of one /64 started a visitor: the limit counts the whole address, not the /64",
    ).toMatchObject({ status: 429, key: "helpdesk.visitor_start_limited" });
    await expect(startVisitor(pw, { ip: `2001:db8:${hex()}:${hex()}::1` })).resolves.toMatchObject({
      token: expect.any(String),
    });
    // Each visitor still keeps its own address's digest, for a ban.
    const hashes = await prisma.helpdeskVisitor.findMany({ select: { ipHash: true } });
    expect(new Set(hashes.map((h) => h.ipHash)).size).toBe(VISITOR_STARTS_PER_MINUTE + 1);
  });
});

describe("the page a widget is used from", () => {
  it("🔒 an unknown key, a revoked or switched-off widget and a suspended seller are one 404", async () => {
    const org = await organization();
    const revoked = await widget(org.id, { revokedAt: new Date(), isActive: false });
    const off = await widget(org.id, { isActive: false });
    const suspended = await widget((await organization("SUSPENDED")).id);
    const answers = [];
    for (const key of ["hw_unknown", revoked.key, off.key, suspended.key, 42, "x".repeat(65)]) {
      answers.push(await refusal(widgetForPage(key, SITE)));
    }
    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
    expect(answers[0]).toMatchObject({ status: 404, key: "helpdesk.widget_not_found" });
  });

  it("🔒 its Origin must be one of the widget's sites exactly: a lookalike, another scheme or port is 403", async () => {
    const w = await widget((await organization()).id);
    await expect(widgetForPage(w.key, SITE)).resolves.toMatchObject({ id: w.id });
    for (const origin of [
      "https://shop.example.evil.test",
      "https://evil.shop.example",
      "http://shop.example",
      "https://shop.example:8443",
      "null",
      "",
    ]) {
      expect(await refusal(widgetForPage(w.key, origin)), origin).toMatchObject({
        status: 403,
        key: "helpdesk.origin_not_allowed",
      });
    }
    // No Origin at all: no browser's page, which the check protects.
    await expect(widgetForPage(w.key, undefined)).resolves.toMatchObject({ id: w.id });
  });

  it("🔒 a widget with no site yet admits no page", async () => {
    const org = await organization();
    const bare = await prisma.helpdeskWidget.create({
      data: { organizationId: org.id, key: `hw_${unique()}`, name: "New" },
    });
    expect(await refusal(widgetForPage(bare.key, SITE))).toMatchObject({ status: 403 });
  });
});

describe("linking a visitor on sign-in", () => {
  async function linkable() {
    const org = await organization();
    const w = await widget(org.id, { identityMode: "instance_session" });
    const pw = await page(w);
    const started = await startVisitor(pw, { ip: address() });
    return { org, w, pw, ...started };
  }

  it("🔒 links the visitor, names the account on its unclaimed conversations and what it wrote there, in one go; audited", async () => {
    const { org, pw, token, visitorId } = await linkable();
    const sara = await person();
    const someoneElse = await person();
    const open = await visitorThread(org.id, visitorId);
    const claimed = await visitorThread(org.id, visitorId, someoneElse.id);

    expect(await linkVisitorOnSignIn(pw, token, sara.id)).toEqual({
      linked: true,
      conversations: 1,
    });
    expect(
      (await prisma.helpdeskVisitor.findUniqueOrThrow({ where: { id: visitorId } })).userId,
    ).toBe(sara.id);
    const stamped = await prisma.helpdeskConversation.findUniqueOrThrow({
      where: { id: open.conversation.id },
    });
    expect(stamped).toMatchObject({ requesterUserId: sara.id, requesterVisitorId: visitorId });
    expect(
      (await prisma.helpdeskMessage.findUniqueOrThrow({ where: { id: open.message.id } }))
        .authorUserId,
    ).toBe(sara.id);
    // A conversation already naming an account keeps it, and so does its message.
    const kept = await prisma.helpdeskConversation.findUniqueOrThrow({
      where: { id: claimed.conversation.id },
    });
    expect(kept.requesterUserId).toBe(someoneElse.id);
    expect(
      (await prisma.helpdeskMessage.findUniqueOrThrow({ where: { id: claimed.message.id } }))
        .authorUserId,
    ).toBeNull();

    const audit = await prisma.auditLog.findMany({ where: { action: "helpdesk.visitor.linked" } });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      actorId: sara.id,
      targetId: visitorId,
      organizationId: org.id,
      metadata: { conversations: 1, messages: 1 },
    });
    expect(JSON.stringify(audit)).not.toContain(token);

    // The guest gap is closed: the person's copy now carries the visitor's thread.
    const support = (await buildExportBundle(sara.id)).sections.support as {
      channel: string;
      messages: { from: string; body: string }[];
    }[];
    expect(support).toHaveLength(1);
    expect(support[0]).toMatchObject({
      channel: "widget",
      messages: [{ from: "you", body: "Where is my order?" }],
    });
  });

  it("linked again, stamps a conversation opened since, and audits only when something moved", async () => {
    const { org, pw, token, visitorId } = await linkable();
    const sara = await person();
    await linkVisitorOnSignIn(pw, token, sara.id);
    expect(await linkVisitorOnSignIn(pw, token, sara.id)).toEqual({
      linked: true,
      conversations: 0,
    });
    await visitorThread(org.id, visitorId);
    expect(await linkVisitorOnSignIn(pw, token, sara.id)).toEqual({
      linked: true,
      conversations: 1,
    });
    expect(await prisma.auditLog.count({ where: { action: "helpdesk.visitor.linked" } })).toBe(2);
  });

  it("🔒 refuses a visitor already linked to another account, and writes nothing", async () => {
    const { org, pw, token, visitorId } = await linkable();
    const sara = await person();
    const reza = await person();
    await linkVisitorOnSignIn(pw, token, sara.id);
    const later = await visitorThread(org.id, visitorId);
    expect(await refusal(linkVisitorOnSignIn(pw, token, reza.id))).toMatchObject({
      status: 409,
      key: "helpdesk.visitor_linked_elsewhere",
    });
    expect(
      (await prisma.helpdeskVisitor.findUniqueOrThrow({ where: { id: visitorId } })).userId,
    ).toBe(sara.id);
    expect(
      (
        await prisma.helpdeskConversation.findUniqueOrThrow({
          where: { id: later.conversation.id },
        })
      ).requesterUserId,
    ).toBeNull();
  });

  it("links nothing where it is not offered: an anonymous widget, or the organisation's switch off", async () => {
    const org = await organization();
    const anonymous = await page(await widget(org.id));
    const a = await startVisitor(anonymous, { ip: address() });
    const sara = await person();
    expect(await linkVisitorOnSignIn(anonymous, a.token, sara.id)).toEqual({
      linked: false,
      reason: "not_offered",
    });

    const { pw, token, visitorId } = await linkable();
    await prisma.setting.upsert({
      where: { key: "helpdesk_link_visitor_on_sign_in" },
      update: { value: false },
      create: {
        key: "helpdesk_link_visitor_on_sign_in",
        group: "helpdesk",
        label: "link",
        type: "BOOLEAN",
        value: false,
      },
    });
    expect(await linkVisitorOnSignIn(pw, token, sara.id)).toEqual({
      linked: false,
      reason: "not_offered",
    });
    expect(await prisma.helpdeskVisitor.count({ where: { userId: { not: null } } })).toBe(0);
    expect(visitorId).toEqual(expect.any(String));
  });

  it("is switched per organisation: one seller's switch off leaves another's linking", async () => {
    await prisma.setting.upsert({
      where: { key: "helpdesk_link_visitor_on_sign_in" },
      update: { value: true },
      create: {
        key: "helpdesk_link_visitor_on_sign_in",
        group: "helpdesk",
        label: "link",
        type: "BOOLEAN",
        value: true,
      },
    });
    const off = await linkable();
    const on = await linkable();
    await prisma.organizationSetting.create({
      data: { organizationId: off.org.id, key: "helpdesk_link_visitor_on_sign_in", value: false },
    });
    const sara = await person();
    expect(await linkVisitorOnSignIn(off.pw, off.token, sara.id)).toEqual({
      linked: false,
      reason: "not_offered",
    });
    expect(await linkVisitorOnSignIn(on.pw, on.token, sara.id)).toEqual({
      linked: true,
      conversations: 0,
    });
  });

  it("🔒 a token that opens nothing here links nothing: another widget's, a revoked one", async () => {
    const { org, token, visitorId } = await linkable();
    const sibling = await page(await widget(org.id, { identityMode: "instance_session" }));
    const sara = await person();
    expect(await refusal(linkVisitorOnSignIn(sibling, token, sara.id))).toMatchObject({
      status: 401,
      key: "helpdesk.visitor_token_invalid",
    });
    expect(
      (await prisma.helpdeskVisitor.findUniqueOrThrow({ where: { id: visitorId } })).userId,
    ).toBeNull();
  });

  it("🔒 cannot bring an erased visitor back: its old token opens nothing, and the visitor stays nobody's", async () => {
    const { org, pw, token, visitorId } = await linkable();
    const sara = await person();
    const { conversation } = await visitorThread(org.id, visitorId);
    await linkVisitorOnSignIn(pw, token, sara.id);

    await prisma.$transaction((tx) =>
      eraseUserData(tx, { id: sara.id, email: sara.email, verifiedEmail: null }),
    );
    const erased = await prisma.helpdeskVisitor.findUniqueOrThrow({ where: { id: visitorId } });
    expect(erased.userId).toBeNull();
    expect(erased.revokedAt).not.toBeNull();
    // The linked conversation was the person's, so the erasure reached it.
    expect(
      (await prisma.helpdeskConversation.findUniqueOrThrow({ where: { id: conversation.id } }))
        .requesterUserId,
    ).toBeNull();

    const back = await person();
    expect(await refusal(linkVisitorOnSignIn(pw, token, back.id))).toMatchObject({
      status: 401,
      key: "helpdesk.visitor_token_invalid",
    });
    expect(await refusal(resolveVisitor(pw, token, TEST_IP))).toMatchObject({ status: 401 });
    expect(
      (await prisma.helpdeskVisitor.findUniqueOrThrow({ where: { id: visitorId } })).userId,
    ).toBeNull();
  });

  it("🔒 a revoked visitor is never linked, even when its digest is still the token's", async () => {
    const { pw, token, visitorId } = await linkable();
    await prisma.helpdeskVisitor.update({
      where: { id: visitorId },
      data: { revokedAt: new Date() },
    });
    expect(await refusal(linkVisitorOnSignIn(pw, token, (await person()).id))).toMatchObject({
      status: 401,
    });
    expect(
      (await prisma.helpdeskVisitor.findUniqueOrThrow({ where: { id: visitorId } })).userId,
    ).toBeNull();
  });

  it("moves with the account in a merge: the visitor and its stamped conversations", async () => {
    const { org, pw, token, visitorId } = await linkable();
    const sara = await person();
    const into = await person();
    const { conversation } = await visitorThread(org.id, visitorId);
    await linkVisitorOnSignIn(pw, token, sara.id);
    await accountApi.absorb({
      fromUserId: sara.id,
      intoUserId: into.id,
      actor: { kind: "admin", userId: "operator-1" },
      reason: "the person asked",
    });
    expect(
      (await prisma.helpdeskVisitor.findUniqueOrThrow({ where: { id: visitorId } })).userId,
    ).toBe(into.id);
    expect(
      (await prisma.helpdeskConversation.findUniqueOrThrow({ where: { id: conversation.id } }))
        .requesterUserId,
    ).toBe(into.id);
  });
});

describe("whether a visitor still stands (the realtime principal's question)", () => {
  async function standing() {
    const org = await organization();
    const w = await widget(org.id);
    const { visitorId } = await startVisitor(await page(w), { ip: address() });
    return { org, w, visitorId };
  }

  it("stands while the visitor, its widget and its organisation do", async () => {
    const { visitorId } = await standing();
    expect(await visitorStillStands(visitorId)).toBe(true);
  });

  it("🔒 does not for a revoked visitor, a switched-off or revoked widget, a suspended seller, or an unknown id", async () => {
    const one = await standing();
    await prisma.helpdeskVisitor.update({
      where: { id: one.visitorId },
      data: { revokedAt: new Date() },
    });
    expect(await visitorStillStands(one.visitorId)).toBe(false);

    const two = await standing();
    await prisma.helpdeskWidget.update({ where: { id: two.w.id }, data: { isActive: false } });
    expect(await visitorStillStands(two.visitorId)).toBe(false);

    const three = await standing();
    await prisma.helpdeskWidget.update({
      where: { id: three.w.id },
      data: { revokedAt: new Date() },
    });
    expect(await visitorStillStands(three.visitorId)).toBe(false);

    const four = await standing();
    await prisma.organization.update({ where: { id: four.org.id }, data: { status: "SUSPENDED" } });
    expect(await visitorStillStands(four.visitorId)).toBe(false);

    expect(await visitorStillStands("cm_nobody")).toBe(false);
  });
});
