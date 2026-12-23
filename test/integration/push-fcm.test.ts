import { generateKeyPairSync, createVerify } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Job } from "bullmq";

/**
 * Push to a phone's app through FCM (M80, #1372), over the answers Firebase's
 * documentation records. `fetch` is a double: nothing here reaches the
 * network. The devices are real rows, so what is asserted of them (which are
 * sent to, which are removed) is what the database holds afterwards.
 */
vi.mock("../../src/lib/queue/queues.js", () => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { setFeature } = await import("../helpers/features.js");
const { inFirstParty } = await import("../helpers/composition.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");
const { pushFcmProvider, classifyFcmFailure, forgetFcmAccessTokens, FCM_API_BASE, FCM_TOKEN_URL } =
  await import("../../src/services/notifications/providers/push-fcm.provider.js");
const { classifyFailure } = await import("../../src/services/notifications/providers/types.js");
const { processNotificationDelivery } =
  await import("../../src/lib/queue/workers/notification-delivery.worker.js");
import type { NotificationDeliveryJobData } from "../../src/services/notifications/notify.js";
import type { PushChannelMessage } from "../../src/services/notifications/render/contracts.js";

// A key made for this run: the assertion is verified against its public half.
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PEM = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const CLIENT_EMAIL = "push@example-app-1234.iam.gserviceaccount.com";
const PROJECT = "example-app-1234";
const SEND_URL = `${FCM_API_BASE}/projects/${PROJECT}/messages:send`;

const config = (over: Record<string, unknown> = {}) => ({
  projectId: PROJECT,
  clientEmail: CLIENT_EMAIL,
  // As an operator pastes it from the JSON key file: with the file's `\n`.
  privateKey: encryptSecret(PEM.replace(/\n/g, "\\n")),
  ...over,
});

// Firebase's documented answers.
const SENT = { name: `projects/${PROJECT}/messages/0:1500415314455276%31bd1c9631bd1c96` };
const fcmError = (code: number, status: string, errorCode?: string) => ({
  error: {
    code,
    message: "Requested entity was not found.",
    status,
    ...(errorCode
      ? {
          details: [{ "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError", errorCode }],
        }
      : {}),
  },
});

let fetchMock: ReturnType<typeof vi.fn>;
/** What the send endpoint answers, by registration token. Default: accepted. */
let byToken: Record<string, { status: number; body?: unknown }[]>;
let tokenAnswers: { status: number; body?: unknown }[];

const calls = (url: string) =>
  (fetchMock.mock.calls as [string, RequestInit][]).filter(([called]) => called === url);
const sentTokens = () =>
  calls(SEND_URL).map(
    ([, init]) => (JSON.parse(String(init.body)) as { message: { token: string } }).message.token,
  );

beforeEach(async () => {
  await resetDatabase();
  await setFeature("web_push_notifications", true);
  forgetFcmAccessTokens();
  byToken = {};
  tokenAnswers = [];
  fetchMock = vi.fn(async (url: string, init: RequestInit) => {
    let answer: { status: number; body?: unknown };
    if (url === FCM_TOKEN_URL) {
      answer = tokenAnswers.shift() ?? {
        status: 200,
        body: { access_token: `ya29.token-${calls(FCM_TOKEN_URL).length}`, expires_in: 3599 },
      };
    } else {
      const token = (JSON.parse(String(init.body)) as { message: { token: string } }).message.token;
      answer = byToken[token]?.shift() ?? { status: 200, body: SENT };
    }
    return {
      ok: answer.status >= 200 && answer.status < 300,
      status: answer.status,
      json: async () => answer.body ?? {},
    };
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

let n = 0;
const person = () => prisma.user.create({ data: { email: `p${++n}@example.com` } });
const phone = (userId: string, token: string) =>
  prisma.pushSubscription.create({
    data: { userId, transport: "fcm", endpoint: token, p256dh: null, auth: null },
  });
const browser = (userId: string) =>
  prisma.pushSubscription.create({
    data: {
      userId,
      endpoint: `https://push.example.test/${++n}`,
      p256dh: encryptSecret("p"),
      auth: encryptSecret("a"),
    },
  });
const message = (to: string, data?: Record<string, unknown>) => ({
  shape: "push" as const,
  to,
  title: "Your order shipped",
  body: "Track it in the app.",
  ...(data ? { data } : {}),
});

describe("what it declares", () => {
  it("is a push provider for phones, with its credential secret and both hosts constant", () => {
    expect(pushFcmProvider).toMatchObject({
      type: "PUSH_FCM",
      kind: "push",
      renderContract: "push",
      receipts: "none",
    });
    const fields = pushFcmProvider.configFields;
    expect(fields.map((field) => field.name)).toEqual(["projectId", "clientEmail", "privateKey"]);
    expect(fields.find((field) => field.name === "privateKey")).toMatchObject({ secret: true });
    const project = fields.find((field) => field.name === "projectId")!.pattern!;
    // A path segment, and never something that could turn the address elsewhere.
    for (const bad of ["a/b", "x.evil.test", "UPPER-case", "..", "a b-c-d-e"]) {
      expect(project.test(bad), bad).toBe(false);
    }
    expect(project.test(PROJECT)).toBe(true);
  });
});

describe("sending to a person's phones", () => {
  it("signs an assertion the service account's public key verifies, and sends one message a phone", async () => {
    const user = await person();
    await phone(user.id, "token-phone-one-0001");
    await phone(user.id, "token-phone-two-0002");
    await browser(user.id);

    await pushFcmProvider.send(config(), message(user.id, { orderId: "o-1", count: 2 }));

    const [, tokenInit] = calls(FCM_TOKEN_URL)[0]!;
    const form = new URLSearchParams(String(tokenInit.body));
    expect(form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
    const [header, claims, signature] = form.get("assertion")!.split(".");
    expect(JSON.parse(Buffer.from(header!, "base64url").toString())).toEqual({
      alg: "RS256",
      typ: "JWT",
    });
    const read = JSON.parse(Buffer.from(claims!, "base64url").toString()) as Record<
      string,
      unknown
    >;
    expect(read).toMatchObject({
      iss: CLIENT_EMAIL,
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      aud: FCM_TOKEN_URL,
    });
    expect(Number(read.exp) - Number(read.iat)).toBe(3600);
    expect(
      createVerify("RSA-SHA256")
        .update(`${header}.${claims}`)
        .verify(publicKey, Buffer.from(signature!, "base64url")),
    ).toBe(true);

    // The phones, and not the browser: that one is another provider's.
    expect(sentTokens().sort()).toEqual(["token-phone-one-0001", "token-phone-two-0002"]);
    const [, sendInit] = calls(SEND_URL)[0]!;
    expect((sendInit.headers as Record<string, string>).Authorization).toBe("Bearer ya29.token-1");
    const sent = JSON.parse(String(sendInit.body)) as { message: Record<string, unknown> };
    expect(sent.message.notification).toEqual({
      title: "Your order shipped",
      body: "Track it in the app.",
    });
    // The service takes a map of strings and nothing else.
    expect(sent.message.data).toEqual({ orderId: "o-1", count: "2" });
    // One token for the whole fan-out.
    expect(calls(FCM_TOKEN_URL)).toHaveLength(1);
    expect(await prisma.pushSubscription.count({ where: { lastSuccessAt: { not: null } } })).toBe(
      2,
    );
  });

  it("a collapse key is said to Android and to APNs, each in its own words (K6)", async () => {
    const user = await person();
    await phone(user.id, "token-phone-fold-0003");

    await pushFcmProvider.send(config(), { ...message(user.id), collapseKey: "hd:cm1abc" });

    const sent = JSON.parse(String(calls(SEND_URL)[0]![1].body)) as {
      message: Record<string, unknown>;
    };
    expect(sent.message.android).toEqual({ collapse_key: "hd:cm1abc" });
    expect(sent.message.apns).toEqual({ headers: { "apns-collapse-id": "hd:cm1abc" } });
  });

  it("without a collapse key the message names no platform block", async () => {
    const user = await person();
    await phone(user.id, "token-phone-plain-0004");

    await pushFcmProvider.send(config(), message(user.id));

    const sent = JSON.parse(String(calls(SEND_URL)[0]![1].body)) as {
      message: Record<string, unknown>;
    };
    expect(sent.message).not.toHaveProperty("android");
    expect(sent.message).not.toHaveProperty("apns");
  });

  it("keeps an access token until it is about to lapse, and no longer", async () => {
    const user = await person();
    await phone(user.id, "token-phone-one-0001");
    await pushFcmProvider.send(config(), message(user.id));
    await pushFcmProvider.send(config(), message(user.id));
    expect(calls(FCM_TOKEN_URL)).toHaveLength(1);

    vi.useFakeTimers({ now: Date.now() + 3599_000 - 30_000, toFake: ["Date"] });
    try {
      await pushFcmProvider.send(config(), message(user.id));
    } finally {
      vi.useRealTimers();
    }
    expect(calls(FCM_TOKEN_URL)).toHaveLength(2);
  });

  it("🔴 removes a token the service says is gone, and only that one", async () => {
    const user = await person();
    await phone(user.id, "token-uninstalled-0001");
    await phone(user.id, "token-detail-less-0002");
    await phone(user.id, "token-still-there-0003");
    byToken["token-uninstalled-0001"] = [
      { status: 404, body: fcmError(404, "NOT_FOUND", "UNREGISTERED") },
    ];
    byToken["token-detail-less-0002"] = [{ status: 404, body: fcmError(404, "NOT_FOUND") }];

    await pushFcmProvider.send(config(), message(user.id));
    expect(
      (await prisma.pushSubscription.findMany({ select: { endpoint: true } })).map(
        (r) => r.endpoint,
      ),
    ).toEqual(["token-still-there-0003"]);
  });

  it("🔴 a refused credential or a wrong project deletes nobody's phone", async () => {
    const user = await person();
    await phone(user.id, "token-phone-one-0001");
    await phone(user.id, "token-phone-two-0002");
    for (const token of ["token-phone-one-0001", "token-phone-two-0002"]) {
      byToken[token] = [
        { status: 403, body: fcmError(403, "PERMISSION_DENIED", "SENDER_ID_MISMATCH") },
      ];
    }
    const failure = await pushFcmProvider.send(config(), message(user.id)).catch((err) => err);
    expect(classifyFailure(pushFcmProvider, failure)).toBe("retry_elsewhere");
    expect(await prisma.pushSubscription.count()).toBe(2);
    expect(await prisma.pushSubscription.count({ where: { lastFailureAt: { not: null } } })).toBe(
      2,
    );
  });

  it("one phone answering is a delivered notification", async () => {
    const user = await person();
    await phone(user.id, "token-phone-one-0001");
    await phone(user.id, "token-phone-two-0002");
    byToken["token-phone-two-0002"] = [
      { status: 503, body: fcmError(503, "UNAVAILABLE", "UNAVAILABLE") },
    ];
    await expect(pushFcmProvider.send(config(), message(user.id))).resolves.toBeUndefined();
  });

  it("an access token revoked early is asked for again, once", async () => {
    const user = await person();
    await phone(user.id, "token-phone-one-0001");
    byToken["token-phone-one-0001"] = [{ status: 401, body: fcmError(401, "UNAUTHENTICATED") }];
    await pushFcmProvider.send(config(), message(user.id));
    expect(calls(FCM_TOKEN_URL)).toHaveLength(2);
    expect(calls(SEND_URL)).toHaveLength(2);

    // And a second refusal is the answer.
    forgetFcmAccessTokens();
    byToken["token-phone-one-0001"] = [
      { status: 401, body: fcmError(401, "UNAUTHENTICATED") },
      { status: 401, body: fcmError(401, "UNAUTHENTICATED") },
    ];
    const failure = await pushFcmProvider.send(config(), message(user.id)).catch((err) => err);
    expect(classifyFailure(pushFcmProvider, failure)).toBe("retry_elsewhere");
  });

  it("reads each failure as what it means for the route", () => {
    const at = (httpStatus: number | null) => classifyFcmFailure({ httpStatus });
    expect([401, 403, 429, 500, 503].map(at)).toEqual(Array(5).fill("retry_elsewhere"));
    expect([400, 404, 413].map(at)).toEqual(Array(3).fill("terminal"));
    expect(at(null)).toBe("retry_here");
  });

  it("🔒 a failure carries the status and a documented code, and nothing the service echoed", async () => {
    const user = await person();
    await phone(user.id, "token-phone-secret-0001");
    byToken["token-phone-secret-0001"] = [
      {
        status: 400,
        body: {
          error: {
            status: "INVALID_ARGUMENT",
            message: `bad token token-phone-secret-0001 ${PEM}`,
            details: [{ errorCode: `token-phone-secret-0001` }, { errorCode: "INVALID_ARGUMENT" }],
          },
        },
      },
    ];
    const failure = (await pushFcmProvider
      .send(config(), message(user.id))
      .catch((err) => err)) as Error & { cause?: Error };
    const text = `${failure.message} ${failure.cause?.message} ${JSON.stringify(failure.cause)}`;
    expect(text).toContain("INVALID_ARGUMENT");
    expect(text).not.toContain("token-phone-secret-0001");
    expect(text).not.toContain("PRIVATE KEY");
    expect(classifyFailure(pushFcmProvider, failure)).toBe("terminal");
  });
});

describe("proving the credentials", () => {
  it("asks for an access token and sends nothing", async () => {
    await expect(pushFcmProvider.verify(config())).resolves.toBeUndefined();
    expect(calls(FCM_TOKEN_URL)).toHaveLength(1);
    expect(calls(SEND_URL)).toHaveLength(0);
  });

  it("fails on a key the project refuses, and on one that is not a key, without echoing it", async () => {
    tokenAnswers = [{ status: 400, body: { error: "invalid_grant" } }];
    const refused = await pushFcmProvider.verify(config()).catch((err) => err);
    expect(classifyFailure(pushFcmProvider, refused)).toBe("retry_elsewhere");

    const notAKey = (await pushFcmProvider
      .verify(config({ privateKey: encryptSecret("not a pem at all") }))
      .catch((err) => err)) as Error;
    expect(notAKey).toBeInstanceOf(Error);
    expect(`${notAKey.message} ${String(notAKey.cause)}`).not.toContain("not a pem");
    await expect(pushFcmProvider.verify({ projectId: PROJECT })).rejects.toThrow();
  });
});

describe("a route with a browser channel and a phone channel", () => {
  async function route(userId: string, push: PushChannelMessage = message(userId)) {
    const web = await prisma.notificationChannel.create({
      data: { name: "web", type: "WEB_PUSH", isActive: true, config: {} },
    });
    const fcm = await prisma.notificationChannel.create({
      data: { name: "fcm", type: "PUSH_FCM", isActive: true, config: config() },
    });
    const delivery = await prisma.notificationDelivery.create({
      data: {
        eventKey: "order.confirmation",
        channelType: "WEB_PUSH",
        channelKind: "push",
        audience: "USER",
        recipient: userId,
        status: "QUEUED",
      },
    });
    const data: NotificationDeliveryJobData = {
      deliveryId: delivery.id,
      channelKind: "push",
      route: [
        { channelId: web.id, channelType: "WEB_PUSH" },
        { channelId: fcm.id, channelType: "PUSH_FCM" },
      ],
      locale: "en",
      to: userId,
      rendered: { push },
    };
    const job = {
      data,
      attemptsMade: 0,
      opts: { attempts: 3 },
    } as unknown as Job<NotificationDeliveryJobData>;
    return { web, fcm, delivery, job };
  }
  const attempts = (deliveryId: string) =>
    prisma.notificationAttempt.findMany({
      where: { deliveryId },
      orderBy: { routePosition: "asc" },
      select: { channelType: true, outcome: true, failureClass: true, error: true },
    });

  it("🔴 a person with a phone and no browser is still told: the browser channel is passed over", async () => {
    const user = await person();
    await phone(user.id, "token-phone-one-0001");
    const { web, delivery, job } = await route(user.id);

    await inFirstParty(() => processNotificationDelivery(job));

    expect(await attempts(delivery.id)).toEqual([
      {
        channelType: "WEB_PUSH",
        outcome: "REFUSED",
        failureClass: "terminal",
        error: "recipient has no registered device on this channel",
      },
      { channelType: "PUSH_FCM", outcome: "OK", failureClass: null, error: null },
    ]);
    expect(
      (await prisma.notificationDelivery.findUniqueOrThrow({ where: { id: delivery.id } })).status,
    ).toBe("SENT");
    expect(sentTokens()).toEqual(["token-phone-one-0001"]);
    // Passed over is not failed: nothing is counted against the browser channel.
    expect(await prisma.notificationChannelHealth.count({ where: { channelId: web.id } })).toBe(0);
  });

  it("the collapse key the job carries reaches the phone through the worker (K6)", async () => {
    const user = await person();
    await phone(user.id, "token-phone-fold-0005");
    const { job } = await route(user.id, { ...message(user.id), collapseKey: "hd:cm1abc" });

    await inFirstParty(() => processNotificationDelivery(job));

    const sent = JSON.parse(String(calls(SEND_URL)[0]![1].body)) as {
      message: Record<string, unknown>;
    };
    expect(sent.message.android).toEqual({ collapse_key: "hd:cm1abc" });
    expect(sent.message.apns).toEqual({ headers: { "apns-collapse-id": "hd:cm1abc" } });
  });

  it("a person with no device anywhere ends as before: failed, terminal, and nothing sent", async () => {
    const user = await person();
    const { delivery, job } = await route(user.id);

    await inFirstParty(() => processNotificationDelivery(job));

    expect((await attempts(delivery.id)).map((a) => [a.channelType, a.outcome])).toEqual([
      ["WEB_PUSH", "REFUSED"],
      ["PUSH_FCM", "REFUSED"],
    ]);
    expect(
      await prisma.notificationDelivery.findUniqueOrThrow({ where: { id: delivery.id } }),
    ).toMatchObject({ status: "FAILED", failureClass: "terminal" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
