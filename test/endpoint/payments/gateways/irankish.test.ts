import {
  constants,
  createDecipheriv,
  createHash,
  generateKeyPairSync,
  privateDecrypt,
} from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());
const fakeRedis = await vi.hoisted(async () =>
  (await import("../../../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../../../src/app.js");
const { resetDatabase } = await import("../../../helpers/db.js");
const gw = await import("../../../helpers/iran-gateways.js");

/**
 * Iran Kish (IKC), through the real routes (#157): the RSA-sealed envelope
 * opened with the test's own key, the payer sent through the instance's form
 * page, the bank posting them back, and the confirmation.
 */
const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PUBLIC_PEM = keys.publicKey.export({ type: "spki", format: "pem" }).toString();
const TERMINAL = "08001234";
const PASSWORD = "2c7d1ac8a5b2f3e4";
const TOKEN = "Y8xN2kL0aQ";
const RRN = "735112345678";
const STAN = "123456";

const tokenIssued = {
  body: { responseCode: "00", description: "ok", status: true, result: { token: TOKEN } },
};
const confirmed = (amount: number | string, extra: Record<string, unknown> = {}) => ({
  body: {
    responseCode: "00",
    status: true,
    result: { responseCode: "00", amount: String(amount), retrievalReferenceNumber: RRN, ...extra },
  },
});

describe("POST /payments/return/{providerKey} — Iran Kish (IKC), start to return", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp({ modules: ["wallet", "payments"] });
    await app.ready();
  }, 60_000);
  afterAll(async () => app.close());
  afterEach(() => vi.unstubAllGlobals());

  beforeEach(async () => {
    await resetDatabase();
    fakeRedis.store.clear();
    await gw.iranianInstance("IRR");
    await gw.configureGateway("irankish", {
      terminal_id: TERMINAL,
      password: PASSWORD,
      acceptor_id: "992180001234",
      rsa_public_key: PUBLIC_PEM,
    });
  });

  async function started(amount = 250_000) {
    const calls = gw.gatewaySays(tokenIssued);
    const deposit = await gw.startDeposit(app, "irankish", amount);
    return { deposit, calls };
  }

  const back = (extra: Record<string, string> = {}) =>
    gw.returnByPost(app, "irankish", {
      token: TOKEN,
      responseCode: "00",
      retrievalReferenceNumber: RRN,
      systemTraceAuditNumber: STAN,
      amount: "250000",
      ...extra,
    });

  it("seals the terminal, password and amount for IKC's key, and the request beside it", async () => {
    const { deposit, calls } = await started(250_000);
    const sent = calls[0]!.json as {
      request: Record<string, unknown>;
      authenticationEnvelope: { data: string; iv: string };
    };
    expect(calls[0]!.url).toBe("https://ikc.shaparak.ir/api/v3/tokenization/make");
    expect(sent.request).toMatchObject({
      acceptorId: "992180001234",
      amount: 250_000,
      terminalId: TERMINAL,
      transactionType: "Purchase",
      paymentId: null,
    });
    expect(sent.request.revertUri).toMatch(/\/payments\/return\/irankish$/);

    // Open the envelope as IKC would: the AES key and the SHA-256 of the
    // ciphertext, under RSA; then the ciphertext must decrypt to the hex.
    const opened = privateDecrypt(
      { key: keys.privateKey, padding: constants.RSA_PKCS1_PADDING },
      Buffer.from(sent.authenticationEnvelope.data, "hex"),
    );
    expect(opened).toHaveLength(48);
    const aesKey = opened.subarray(0, 16);
    const digest = opened.subarray(16);
    const plain = Buffer.from(`${TERMINAL}${PASSWORD}00000025000000`, "hex");
    const iv = Buffer.from(sent.authenticationEnvelope.iv, "hex");
    const { createCipheriv } = await import("node:crypto");
    const cipher = createCipheriv("aes-128-cbc", aesKey, iv);
    const expected = Buffer.concat([cipher.update(plain), cipher.final()]);
    expect(createHash("sha256").update(expected).digest().equals(digest)).toBe(true);
    const decipher = createDecipheriv("aes-128-cbc", aesKey, iv);
    expect(Buffer.concat([decipher.update(expected), decipher.final()]).equals(plain)).toBe(true);

    expect(deposit.providerRef).toBe(TOKEN);
    expect(deposit.redirectUrl).toMatch(/\/payments\/redirect\/irankish\?ref=/);
  });

  it("the redirect page posts the token to IKC's payment page", async () => {
    const { deposit } = await started();
    const target = new URL(deposit.redirectUrl);
    const page = await app.inject({ method: "GET", url: target.pathname + target.search });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('action="https://ikc.shaparak.ir/iuiv3/IPG/Index/"');
    expect(page.body).toContain(`name="tokenIdentity" value="${TOKEN}"`);
  });

  it("a password that is not hex is the instance's to fix, and nothing is sent", async () => {
    const { prisma } = await import("../../../helpers/db.js");
    const { encryptSecret } = await import("../../../../src/lib/crypto/secret-box.js");
    const method = await prisma.paymentMethod.findUniqueOrThrow({ where: { key: "irankish" } });
    await prisma.paymentMethod.update({
      where: { key: "irankish" },
      data: {
        credentials: {
          ...(method.credentials as Record<string, string>),
          password: encryptSecret("not-hex!"),
        },
      },
    });
    const calls = gw.gatewaySays(tokenIssued);
    const res = await gw.tryDeposit(app, "irankish", 250_000);
    await gw.expectNotSetUp(res);
    expect(calls).toEqual([]);
  });

  it("a paid return is confirmed with the bank's receipt, and credits the wallet", async () => {
    const { deposit } = await started();
    const calls = gw.gatewaySays(confirmed(250_000));

    expect(gw.resultOf(await back())).toBe("paid");
    expect(calls[0]!.url).toBe("https://ikc.shaparak.ir/api/v3/confirmation/purchase");
    expect(calls[0]!.json).toEqual({
      terminalId: TERMINAL,
      retrievalReferenceNumber: RRN,
      systemTraceAuditNumber: STAN,
      tokenIdentity: TOKEN,
    });
    const { prisma } = await import("../../../helpers/db.js");
    const row = await prisma.paymentTransaction.findUniqueOrThrow({
      where: { id: deposit.transactionId },
    });
    expect(row).toMatchObject({ status: "CONFIRMED", bankRef: RRN, providerChargeId: TOKEN });
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("🔴 #338: a return that says 'not paid' is told so, asks nobody and leaves the attempt open", async () => {
    const { deposit } = await started();
    const calls = gw.gatewaySays(confirmed(250_000));

    expect(gw.resultOf(await back({ responseCode: "17" }))).toBe("cancelled");
    expect(calls).toEqual([]);
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");
  });

  it("🔴 a confirmation refused with no word on the money leaves the attempt pending", async () => {
    const { deposit } = await started();
    gw.gatewaySays({ body: { responseCode: "25", status: false, result: null } });

    expect(gw.resultOf(await back())).toBe("pending");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");
  });

  it("🔴 a confirmation that times out leaves the attempt pending", async () => {
    const { deposit } = await started();
    gw.gatewaySays({ timeout: true });

    expect(gw.resultOf(await back())).toBe("pending");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");
  });

  it("🔴 'confirmed before' (duplicateVerify) after a timeout is success", async () => {
    const { deposit } = await started();
    gw.gatewaySays({ timeout: true });
    expect(gw.resultOf(await back())).toBe("pending");
    gw.gatewaySays(confirmed(250_000, { duplicateVerify: true }));

    expect(gw.resultOf(await back())).toBe("paid");
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("🔴 a return replayed twice credits once", async () => {
    const { deposit } = await started();
    gw.gatewaySays(confirmed(250_000));
    expect(gw.resultOf(await back())).toBe("paid");
    const calls = gw.gatewaySays(confirmed(250_000, { duplicateVerify: true }));
    expect(gw.resultOf(await back())).toBe("paid");
    expect(calls).toEqual([]);
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("🔒 a confirmed amount that is not the attempt's is reversed and never credited", async () => {
    const { deposit } = await started(250_000);
    const calls = gw.gatewaySays(confirmed(2_500), { body: { responseCode: "00", status: true } });

    expect(gw.resultOf(await back())).toBe("failed");
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual([
      "/api/v3/confirmation/purchase",
      "/api/v3/confirmation/reversePurchase",
    ]);
    expect(await gw.balanceOf(deposit.walletId)).toBe(0);
  });
});
