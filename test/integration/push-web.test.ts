import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A browser push, over the answers a push service gives (F-242). `web-push`
 * is a double at the module boundary: nothing here reaches the network. The
 * devices are real rows, so what is asserted of them is what the database
 * holds afterwards.
 */
const webpush = vi.hoisted(() => ({ sendNotification: vi.fn(), getVapidHeaders: vi.fn() }));
vi.mock("web-push", () => ({ default: webpush, ...webpush }));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");
const { pushProvider } =
  await import("../../src/services/notifications/providers/push.provider.js");

const config = {
  subject: "mailto:ops@example.test",
  publicKey: "BJ_public",
  privateKey: encryptSecret("private"),
};

async function user() {
  return prisma.user.create({ data: { email: `p-${Math.random()}@example.test` } });
}
async function browser(userId: string, endpoint: string) {
  await prisma.pushSubscription.create({
    data: { userId, endpoint, p256dh: encryptSecret("p"), auth: encryptSecret("a") },
  });
}
const message = (to: string) => ({ shape: "push" as const, to, title: "Hi", body: "There" });
const gone = (status = 410) => Object.assign(new Error("gone"), { statusCode: status });
const endpoints = async () =>
  (await prisma.pushSubscription.findMany({ select: { endpoint: true } })).map((r) => r.endpoint);

beforeEach(async () => {
  await resetDatabase();
  webpush.sendNotification.mockReset();
});

describe("a browser push", () => {
  it("🔴 F-242: is not a delivery when every device is gone, and the dead ones are still removed", async () => {
    const u = await user();
    await browser(u.id, "https://push.test/a");
    await browser(u.id, "https://push.test/b");
    webpush.sendNotification.mockRejectedValue(gone());

    await expect(pushProvider.send(config, message(u.id))).rejects.toMatchObject({
      failureClass: "terminal",
    });
    expect(await endpoints()).toEqual([]);
  });

  it("a collapse key is the payload's `tag`, and absent there is none (K6)", async () => {
    const u = await user();
    await browser(u.id, "https://push.test/tagged");
    webpush.sendNotification.mockResolvedValue({ statusCode: 201 });

    await pushProvider.send(config, { ...message(u.id), collapseKey: "hd:cm1abc" });
    await pushProvider.send(config, message(u.id));

    const payloads = webpush.sendNotification.mock.calls.map(
      (call) => JSON.parse(String(call[1])) as Record<string, unknown>,
    );
    expect(payloads[0]).toEqual({ title: "Hi", body: "There", tag: "hd:cm1abc" });
    expect(payloads[1]).toEqual({ title: "Hi", body: "There" });
  });

  it("is delivered when one device received it, and the gone one is removed", async () => {
    const u = await user();
    await browser(u.id, "https://push.test/alive");
    await browser(u.id, "https://push.test/dead");
    webpush.sendNotification.mockImplementation(async (sub: { endpoint: string }) => {
      if (sub.endpoint.endsWith("dead")) throw gone(404);
    });

    await expect(pushProvider.send(config, message(u.id))).resolves.toBeUndefined();
    expect(await endpoints()).toEqual(["https://push.test/alive"]);
  });

  it("🔴 F-242: is classified by the failure when the rest failed and the others were gone", async () => {
    const u = await user();
    await browser(u.id, "https://push.test/down");
    await browser(u.id, "https://push.test/dead");
    webpush.sendNotification.mockImplementation(async (sub: { endpoint: string }) => {
      throw sub.endpoint.endsWith("dead")
        ? gone()
        : Object.assign(new Error("x"), { statusCode: 503 });
    });

    await expect(pushProvider.send(config, message(u.id))).rejects.toMatchObject({
      failureClass: "retry_elsewhere",
    });
    expect(await endpoints()).toEqual(["https://push.test/down"]);
  });
});
