import { generateKeyPairSync } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";
import type { GatewayReply, StartedDeposit } from "../../../helpers/iran-gateways.js";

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
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const gw = await import("../../../helpers/iran-gateways.js");

/**
 * What each gateway's answer to verify does to an attempt, code by code.
 *
 * 🔴 Only an answer that says the payment was not made, or was given back, may
 * end an attempt. A rate limit, a fault of the gateway's, a code nobody
 * documents and a refusal of the shop's own setup say nothing of the money,
 * and the payer may have paid: the attempt stays open and they are told it is
 * being checked.
 */
type Ends = "failed" | "cancelled" | "pending";
interface Gateway {
  credentials: Record<string, string>;
  start: GatewayReply[];
  /** The payer back with a return that says "paid". */
  back(app: FastifyInstance, deposit: StartedDeposit): ReturnType<typeof gw.returnByGet>;
  answers: [string, GatewayReply[], Ends][];
}

const json = (body: unknown, status = 200): GatewayReply => ({ status, body });
const soap = (operation: string, value: string) =>
  json(
    `<Envelope><Body><${operation}Response><return>${value}</return></${operation}Response></Body></Envelope>`,
  );
const parsian = (operation: string, status: number, token = "0") =>
  json(
    `<Envelope><Body><${operation}Result><Status>${status}</Status><Token>${token}</Token>` +
      `</${operation}Result></Body></Envelope>`,
  );
const each = (codes: [string, unknown][], reply: (code: never) => GatewayReply[], ends: Ends) =>
  codes.map(([why, code]): [string, GatewayReply[], Ends] => [
    `${why} (${String(code)})`,
    reply(code as never),
    ends,
  ]);
const orderOf = (deposit: StartedDeposit) => deposit.providerRef.split(":")[0]!;
const dorsa = json({ resultCode: 0, token: "jwt" });
const inquiry = json({ resultCode: 0, data: { status: 0, amount: 250_000, url: "u1" } });
const apFound = json({ refID: "A1B2", amount: "250000", payGateTranID: "77" });

const GATEWAYS: Record<string, Gateway> = {
  aqayepardakht: {
    credentials: { pin: "p" },
    start: [json({ status: "success", transid: "T1" })],
    back: (app) => gw.returnByGet(app, "aqayepardakht", { transid: "T1", status: "1" }),
    answers: [
      ["not paid (0)", [json({ status: "error", code: "0" })], "cancelled"],
      ...each(
        [
          ["wrong PIN", "-6"],
          ["gateway inactive", "-11"],
          ["another site", "-14"],
          ["undocumented", "-99"],
        ],
        (code) => [json({ status: "error", code })],
        "pending",
      ),
      ["no code at all", [json({ message: "Too Many Requests" }, 429)], "pending"],
    ],
  },
  asanpardakht: {
    credentials: { username: "u", password: "p", merchant_configuration_id: "5432" },
    start: [json("A1B2")],
    back: (app, deposit) =>
      gw.returnByPost(app, "asanpardakht", { x: "1" }, { attempt: deposit.transactionId }),
    answers: [
      ["not found, or not paid (472)", [json("", 472)], "cancelled"],
      ...each(
        [
          ["credentials", 473],
          ["address", 474],
          ["rate limit", 429],
          ["undocumented", 499],
        ],
        (code) => [json("", code)],
        "pending",
      ),
      ["found paid, verify refused (471)", [apFound, json("", 471)], "pending"],
      [
        "a result for another RefId",
        [json({ refID: "Z", amount: "250000", payGateTranID: "7" })],
        "pending",
      ],
    ],
  },
  bitpay_ir: {
    credentials: { api_key: "k" },
    start: [json("778899")],
    back: (app) => gw.returnByGet(app, "bitpay_ir", { id_get: "778899", trans_id: "55" }),
    answers: [
      ["no such payment, or not successful (-4)", [json({ status: -4 })], "failed"],
      ...each(
        [
          ["key", -1],
          ["trans_id malformed", -2],
          ["id_get malformed", -3],
          ["undocumented", -99],
        ],
        (status) => [json({ status })],
        "pending",
      ),
      ["no status", [json({ error: "busy" }, 429)], "pending"],
    ],
  },
  irankish: {
    credentials: {
      terminal_id: "12345678",
      password: "0123456789ABCDEF",
      acceptor_id: "992180001234567",
      rsa_public_key: generateKeyPairSync("rsa", { modulusLength: 2048 })
        .publicKey.export({ type: "spki", format: "pem" })
        .toString(),
    },
    start: [json({ responseCode: "00", status: true, result: { token: "IKC1" } })],
    back: (app) =>
      gw.returnByPost(app, "irankish", {
        token: "IKC1",
        responseCode: "00",
        retrievalReferenceNumber: "7351",
        systemTraceAuditNumber: "12",
      }),
    answers: [
      ...each(
        [["reversed", "2"]],
        (responseCode) => [json({ responseCode, status: false, result: null })],
        "failed",
      ),
      ["cancelled (17)", [json({ responseCode: "17", status: false })], "cancelled"],
      ...each(
        [
          ["merchant", "3"],
          ["address", "914"],
          ["internal error", "96"],
          ["token expired", "921"],
          ["not found", "25"],
          ["undocumented", "777"],
        ],
        (responseCode) => [json({ responseCode, status: false, result: null })],
        "pending",
      ),
    ],
  },
  mellat: {
    credentials: { terminal_id: "1", username: "u", password: "p" },
    start: [soap("bpPayRequest", "0,REF1")],
    back: (app, deposit) =>
      gw.returnByPost(app, "mellat", {
        RefId: "REF1",
        ResCode: "0",
        SaleOrderId: orderOf(deposit),
        SaleReferenceId: "5140",
      }),
    answers: [
      ["reversed (48)", [soap("bpVerifyRequest", "48")], "failed"],
      ["cancelled (17)", [soap("bpVerifyRequest", "17")], "cancelled"],
      ...each(
        [
          ["merchant", "21"],
          ["address", "421"],
          ["system error", "34"],
          ["session over", "415"],
          ["undocumented", "999"],
        ],
        (code) => [soap("bpVerifyRequest", code)],
        "pending",
      ),
      [
        "settle refused, and given back",
        [
          soap("bpVerifyRequest", "0"),
          soap("bpSettleRequest", "34"),
          soap("bpReversalRequest", "0"),
        ],
        "failed",
      ],
      [
        "🔴 settle refused, and NOT given back (34)",
        [
          soap("bpVerifyRequest", "0"),
          soap("bpSettleRequest", "34"),
          soap("bpReversalRequest", "34"),
        ],
        "pending",
      ],
    ],
  },
  nextpay: {
    credentials: { api_key: "k" },
    start: [json({ code: -1, trans_id: "N1" })],
    back: (app) => gw.returnByGet(app, "nextpay", { trans_id: "N1" }),
    answers: [
      ...each(
        [
          ["rejected", -2],
          ["cancelled", -4],
        ],
        (code) => [json({ code })],
        "cancelled",
      ),
      ...each(
        [
          ["key", -33],
          ["key blocked", -40],
          ["the system has a problem", -42],
          ["the system is off", -45],
          ["undocumented", -999],
        ],
        (code) => [json({ code })],
        "pending",
      ),
    ],
  },
  parsian: {
    credentials: { pin: "p" },
    start: [parsian("SalePaymentRequest", 0, "9001")],
    back: (app) => gw.returnByPost(app, "parsian", { Token: "9001", status: "0" }),
    answers: [
      ["reversed (-1551)", [parsian("ConfirmPayment", -1551)], "failed"],
      ["cancelled (-138)", [parsian("ConfirmPayment", -138)], "cancelled"],
      ...each(
        [
          ["credentials", -101],
          ["address", -128],
          ["server error", -1],
          ["token expired", -130],
          ["undocumented", -32000],
        ],
        (code) => [parsian("ConfirmPayment", code)],
        "pending",
      ),
    ],
  },
  pasargad: {
    credentials: { username: "u", password: "p", terminal_number: "1" },
    start: [
      dorsa,
      json({ resultCode: 0, data: { urlId: "u1", url: "https://pep.shaparak.ir/x" } }),
    ],
    back: (app, deposit) =>
      gw.returnByGet(app, "pasargad", { invoiceId: deposit.providerRef, status: "success" }),
    answers: [
      ...each(
        [
          ["failed", 13025],
          ["reversed", 13033],
        ],
        (status) => [dorsa, json({ resultCode: 0, data: { status, amount: 250_000, url: "u1" } })],
        "failed",
      ),
      ["reversed, by verify (13033)", [dorsa, inquiry, json({ resultCode: 13033 })], "failed"],
      ["sign-in refused (13303)", [json({ resultCode: 13303 }, 401)], "pending"],
      ...each(
        [
          ["address", 13422],
          ["undocumented", 13999],
        ],
        (resultCode) => [dorsa, json({ resultCode })],
        "pending",
      ),
      ...each(
        [
          ["found paid, address refused", 13422],
          ["found paid, undocumented", 13999],
        ],
        (resultCode) => [dorsa, inquiry, json({ resultCode })],
        "pending",
      ),
    ],
  },
  payping: {
    credentials: { token: "t" },
    start: [json({ paymentCode: "PC1" })],
    back: (app) =>
      gw.returnByPost(app, "payping", {
        status: "1",
        data: JSON.stringify({ PaymentCode: "PC1", PaymentRefId: 555 }),
      }),
    answers: [
      ...each(
        [
          ["not paid", 121],
          ["cancelled or expired", 127],
        ],
        (code) => [json({ metaData: { code } }, 400)],
        "cancelled",
      ),
      ...each(
        [
          ["token", 103],
          ["address", 166],
          ["undocumented", 199],
        ],
        (code) => [json({ metaData: { code } }, 400)],
        "pending",
      ),
      ["token refused (401)", [json({}, 401)], "pending"],
      ["rate limit (429)", [json({}, 429)], "pending"],
      ["their fault (500)", [json({}, 500)], "pending"],
    ],
  },
  sadad: {
    credentials: {
      merchant_id: "1",
      terminal_id: "2",
      terminal_key: Buffer.from("0123456789abcdefABCDEF!!").toString("base64"),
    },
    start: [json({ ResCode: "0", Token: "S1" })],
    back: (app, deposit) =>
      gw.returnByPost(app, "sadad", { token: "S1", OrderId: orderOf(deposit), ResCode: "0" }),
    answers: [
      ["reversed (1105)", [json({ ResCode: 1105 })], "failed"],
      ...each(
        [
          ["signature", 1025],
          ["address", 1003],
          ["general failure", -1],
          ["undocumented", 9999],
        ],
        (ResCode) => [json({ ResCode })],
        "pending",
      ),
    ],
  },
  saman: {
    credentials: { terminal_id: "13000123" },
    start: [json({ status: 1, token: "SEP1" })],
    back: (app) =>
      gw.returnByPost(app, "saman", { Token: "SEP1", Status: "2", State: "OK", RefNum: "RN-1" }),
    answers: [
      ["over 30 minutes, so given back (-6)", [json({ ResultCode: -6 })], "failed"],
      ...each(
        [
          ["terminal", -105],
          ["address", -106],
          ["undocumented", -999],
        ],
        (ResultCode) => [json({ ResultCode })],
        "pending",
      ),
      ["verified, with no detail (0)", [json({ ResultCode: 0 })], "pending"],
      [
        "🔴 verified, naming no amount: not given back either",
        [json({ ResultCode: 0, TransactionDetail: { RefNum: "RN-1", TerminalNumber: 13000123 } })],
        "pending",
      ],
    ],
  },
  vandar: {
    credentials: { api_key: "k" },
    start: [json({ status: 1, token: "V1" })],
    back: (app) => gw.returnByGet(app, "vandar", { token: "V1", payment_status: "OK" }),
    answers: [
      ...each(
        [
          ["expired", 3],
          ["failed", 4],
        ],
        (code) => [json({ status: 0 }, 422), json({ code })],
        "failed",
      ),
      ["undocumented (9)", [json({ status: 0 }, 422), json({ code: 9 })], "pending"],
      ["rate limit (429)", [json({}, 429), json({}, 429)], "pending"],
      ["key refused (401)", [json({}, 401), json({}, 401)], "pending"],
    ],
  },
  zibal: {
    credentials: { merchant: "m" },
    start: [json({ result: 100, trackId: 371 })],
    back: (app) => gw.returnByGet(app, "zibal", { trackId: "371", success: "1", status: "2" }),
    answers: [
      ...each(
        [
          ["no balance", 5],
          ["refunded", 15],
          ["reversed", 18],
        ],
        (status) => [json({ result: 202, status })],
        "failed",
      ),
      ["cancelled (3)", [json({ result: 202, status: 3 })], "cancelled"],
      ...each(
        [
          ["internal error", -2],
          ["paid", 1],
          ["paid, unverified", 2],
        ],
        (status) => [json({ result: 202, status })],
        "pending",
      ),
      ...each(
        [
          ["merchant", 102],
          ["address", 115],
          ["undocumented", 999],
        ],
        (result) => [json({ result })],
        "pending",
      ),
      [
        "🔴 verified before, and the inquiry refused: no amount is not another amount",
        [json({ result: 201 }), json({ message: "busy" }, 429)],
        "pending",
      ],
    ],
  },
};

describe("POST /payments/return/{providerKey} — by GET as well: an attempt ends only by a word on the money", () => {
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
  });

  describe.each(Object.entries(GATEWAYS))("%s", (key, gateway) => {
    it.each(gateway.answers)("%s", async (_, replies, ends) => {
      await gw.configureGateway(key, gateway.credentials);
      gw.gatewaySays(...gateway.start);
      const deposit = await gw.startDeposit(app, key, 250_000);
      gw.gatewaySays(...replies);

      expect(gw.resultOf(await gateway.back(app, deposit))).toBe(ends);
      const attempt = await prisma.paymentTransaction.findUniqueOrThrow({
        where: { id: deposit.transactionId },
      });
      expect(attempt.status).toBe(ends.toUpperCase());
      expect(await gw.balanceOf(deposit.walletId)).toBe(0);
    });
  });
});
