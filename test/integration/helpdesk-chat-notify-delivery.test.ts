import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

/**
 * A chat notice through the REAL `notify()` (#183 D8): what reaches the
 * delivery queue, rendered, for a push. The recorder in
 * `helpdesk-chat-notify.test.ts` proves who is asked; only the real send can
 * prove that an operator's preference, the `helpdesk_chat` switch and the
 * rendered words are honoured. Nothing is delivered: the delivery queue is a
 * recorder, so no push vendor is ever called.
 */
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { setFeature } = await import("../helpers/features.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");
const { syncReference } = await import("../helpers/reference.js");
const { notificationTranslations } =
  await import("../../src/services/notifications/reference-data.js");
const { syncNotificationEvents } = await import("../../src/services/notifications/events/sync.js");
const { appendMessage } = await import("../../src/services/helpdesk/core/message.service.js");
const { noticeChatAssigned, runChatNotice } =
  await import("../../src/services/helpdesk/notify/chat.js");
const { findNoticeConversation } =
  await import("../../src/repositories/helpdesk/notify.repository.js");
const { PUSH_PREVIEW_CHARS } = await import("../../src/services/helpdesk/notify/chat-events.js");
const { DESK_MODULES, clientId, conversation, liveChat, operator, organization, team } =
  await import("../helpers/helpdesk-desk.js");

let app: FastifyInstance;
const delivery = queues.notificationDeliveryQueue as { add: ReturnType<typeof vi.fn> };

beforeAll(async () => {
  app = await buildApp({ modules: [...DESK_MODULES] });
  await app.ready();
});
afterAll(async () => app?.close());
beforeEach(async () => {
  await resetDatabase();
  await syncNotificationEvents(prisma);
  // A push goes out only while web push is on (M72 T72.9), and a chat's only
  // while live chat is.
  await setFeature("web_push_notifications", true);
  await setFeature("helpdesk_chat", true);
  await prisma.notificationChannel.create({
    data: {
      name: "Web push · default",
      type: "WEB_PUSH",
      isDefault: true,
      isActive: true,
      config: {
        subject: "mailto:ops@example.test",
        publicKey: "BJ_test_public_key",
        privateKey: encryptSecret("test-private-key"),
      },
    },
  });
  delivery.add.mockClear();
});

interface DeliveryJob {
  channelKind: string;
  to: string;
  rendered: Record<string, { title?: string; subject?: string; body?: string; text?: string }>;
}
const jobsOfKind = (kind: string): DeliveryJob[] =>
  delivery.add.mock.calls
    .map((call) => call[1] as DeliveryJob)
    .filter((job) => job.channelKind === kind);
const pushes = () => jobsOfKind("push");

const SECRET_TAIL = "and my card number is in this sentence too";
const LONG = `${"Hello there, I need help with my order. ".repeat(4)}${SECRET_TAIL}`;

/** A chat its agent serves, and one message from the signed-in visitor. */
async function chatWithMessage(body = LONG) {
  const org = await organization();
  const t = await team(org.id);
  const agent = await operator(app, org, ["helpdesk:work"], [t]);
  const user = await prisma.user.create({ data: { email: `req-${clientId()}@x.test` } });
  const c = await conversation(org.id, {
    departmentId: t.id,
    assigneeId: agent.id,
    channel: "widget",
    requesterUserId: user.id,
    requesterName: "Sara Visitorname",
  });
  await liveChat(c, agent.id);
  await appendMessage({
    conversationId: c.id,
    kind: "TEXT",
    visibility: "PUBLIC",
    author: { type: "REQUESTER", userId: user.id },
    body,
    channel: "widget",
  });
  return { org, agent, c };
}

async function previewOn(organizationId: string) {
  await prisma.setting.upsert({
    where: { key: "helpdesk_push_preview" },
    create: {
      key: "helpdesk_push_preview",
      group: "helpdesk",
      label: "p",
      type: "BOOLEAN",
      value: true,
    },
    update: { value: true },
  });
  await prisma.organizationSetting.create({
    data: { organizationId, key: "helpdesk_push_preview", value: true },
  });
}

describe("a chat notice's push, as sent (#183 D8)", () => {
  it("carries the unread count and none of the visitor's words with the preview off", async () => {
    const { agent, c } = await chatWithMessage();
    await runChatNotice({ conversationId: c.id, side: "agent" });
    const [push] = pushes();
    expect(push, "no push reached the delivery queue").toBeDefined();
    expect(push!.to).toBe(agent.id);
    const words = JSON.stringify(push!.rendered);
    expect(words).toContain("Unread chat messages: 1");
    expect(words, "a visitor's words in a push with the preview off").not.toContain("Hello");
    expect(words, "the visitor's name in a push").not.toContain("Visitorname");
  });

  it("carries at most the bounded preview with it on, and never the rest of the message", async () => {
    const { org, c } = await chatWithMessage();
    await previewOn(org.id);
    await runChatNotice({ conversationId: c.id, side: "agent" });
    const [push] = pushes();
    const words = JSON.stringify(push!.rendered);
    expect(words).toContain("Hello there, I need help");
    expect(words, "the push carried the message past its bound").not.toContain(SECRET_TAIL);
    const bodies = Object.values(push!.rendered).map((m) => m.body ?? m.text ?? "");
    for (const body of bodies) {
      expect([...body].length, "the preview is longer than its bound").toBeLessThanOrEqual(
        PUSH_PREVIEW_CHARS,
      );
    }
    expect(words, "the visitor's name in a push").not.toContain("Visitorname");
  });

  it("is rendered in the operator's own language, Persian included, with the same bound", async () => {
    const { org, agent, c } = await chatWithMessage(`${"سلام، سفارش من کجاست؟ ".repeat(8)}پایان`);
    await prisma.user.update({ where: { id: agent.id }, data: { locale: "fa" } });
    // The Persian rows, as an install writes them.
    await syncReference(notificationTranslations);
    await previewOn(org.id);
    await runChatNotice({ conversationId: c.id, side: "agent" });
    const [push] = pushes();
    const words = JSON.stringify(push!.rendered);
    expect(words, "the Persian copy was not used").toContain("پیام‌های خوانده‌نشدهٔ گفتگو: 1");
    expect(words, "the Persian push carried the message past its bound").not.toContain("پایان");
    for (const m of Object.values(push!.rendered)) {
      expect([...(m.body ?? m.text ?? "")].length).toBeLessThanOrEqual(PUSH_PREVIEW_CHARS);
    }
  });

  it("quotes markup and placeholders as text, inside the bound", async () => {
    const typed = `<b>bold</b> & "quoted" {{count}} ${"x".repeat(120)}`;
    const { org, c } = await chatWithMessage(typed);
    await previewOn(org.id);
    await runChatNotice({ conversationId: c.id, side: "agent" });
    const [push] = pushes();
    const bodies = Object.values(push!.rendered).map((m) => m.body ?? m.text ?? "");
    for (const body of bodies) {
      expect(body, "a visitor's placeholder was filled in").toContain("{{count}}");
      expect([...body].length, "escaping took the preview past its bound").toBeLessThanOrEqual(
        PUSH_PREVIEW_CHARS,
      );
    }
  });

  it("names the visitor in an assignment's inbox row, and nowhere in its push", async () => {
    const { agent, c } = await chatWithMessage();
    const conversation = (await findNoticeConversation(c.id))!;
    await prisma.notificationChannel.create({
      data: { name: "Inbox", type: "INBOX", isDefault: true, isActive: true, config: {} },
    });
    for (const locale of ["en", "fa"]) {
      delivery.add.mockClear();
      await prisma.user.update({ where: { id: agent.id }, data: { locale } });
      if (locale === "fa") await syncReference(notificationTranslations);
      await noticeChatAssigned(conversation, {
        assigneeId: agent.id,
        departmentId: c.departmentId,
        actorId: null,
        eventId: `move-${locale}`,
      });
      const [push] = pushes();
      expect(push, `no ${locale} push for an assignment`).toBeDefined();
      expect(JSON.stringify(push), `the visitor's name in the ${locale} push`).not.toContain(
        "Visitorname",
      );
      const [inbox] = jobsOfKind("inbox");
      expect(JSON.stringify(inbox?.rendered), `the ${locale} inbox row names nobody`).toContain(
        "Visitorname",
      );
    }
  });

  it("is not sent to an operator who switched the support desk's pushes off", async () => {
    const { agent, c } = await chatWithMessage();
    await prisma.notificationPreference.create({
      data: { userId: agent.id, groupKey: "support_desk", channelKind: "push", enabled: false },
    });
    await runChatNotice({ conversationId: c.id, side: "agent" });
    expect(pushes(), "a push to an operator who switched them off").toEqual([]);
  });

  it("is not sent with live chat switched off", async () => {
    const { c } = await chatWithMessage();
    await setFeature("helpdesk_chat", false);
    await runChatNotice({ conversationId: c.id, side: "agent" });
    expect(pushes(), "a chat push with helpdesk_chat off").toEqual([]);
  });
});
