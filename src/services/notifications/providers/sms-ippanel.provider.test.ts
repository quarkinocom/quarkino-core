import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptSecret } from "../../../lib/crypto/secret-box.js";
import {
  classifyIppanelFailure,
  IPPANEL_API_BASE,
  partsFor,
  placeholdersIn,
  receiptStateOf,
  smsIppanelProvider,
} from "./sms-ippanel.provider.js";
import { ChannelSendError, classifyFailure, type ChannelMessage } from "./types.js";

/**
 * The IPPanel Edge provider (M80 T80.10), over the answers its documentation
 * records. No test here reaches the network: `fetch` is a double, and what is
 * asserted is the request that would have been sent and what each answer means.
 */

const PLAINTEXT_KEY = "ippanel-api-key-do-not-log";

const makeConfig = (over: Record<string, unknown> = {}) => ({
  apiKey: encryptSecret(PLAINTEXT_KEY),
  fromNumber: "+983000505",
  pricePerMessageMinor: 2500,
  currencyCode: "IRR",
  ...over,
});

const text = (body: string, to = "+989121234567"): ChannelMessage => ({
  shape: "text",
  to,
  text: body,
  truncated: false,
});

const pattern = (to = "+989121234567"): ChannelMessage => ({
  shape: "pattern",
  to,
  patternRef: "apv2ulg289",
  args: ["Sara", "48213"],
  values: { name: "Sara", "verification-code": "48213" },
});

// The gateway's own answers, as its documentation gives them.
const ACCEPTED = {
  data: { message_outbox_ids: [1123544244] },
  meta: { status: true, message: "انجام شد", message_parameters: [], message_code: "200-1" },
};
const BAD_KEY = {
  data: null,
  meta: { status: false, message: "اطلاعات وارد شده صحیح نمی باشد", message_code: "400-1" },
};
const BAD_REQUEST = {
  data: null,
  meta: {
    status: false,
    message: "تکمیل گزینه پیام الزامی است",
    message_code: "400-2",
    errors: { message: ["تکمیل گزینه پیام الزامی است"] },
  },
};

let fetchMock: ReturnType<typeof vi.fn>;

function respond(status: number, payload: unknown = {}) {
  fetchMock.mockResolvedValueOnce({
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  });
}

const sent = () => {
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  return { url, init, body: JSON.parse(String(init.body ?? "null")) as Record<string, unknown> };
};

const failureOf = async (run: () => Promise<unknown>) => {
  try {
    await run();
  } catch (err) {
    return { err, failureClass: classifyFailure(smsIppanelProvider, err) };
  }
  throw new Error("the send did not fail");
};

describe("the IPPanel SMS provider (M80 T80.10)", () => {
  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  describe("what it declares", () => {
    it("renders text, also sends patterns by name, and reports delivery when asked", () => {
      expect(smsIppanelProvider).toMatchObject({
        type: "SMS_IPPANEL",
        kind: "sms",
        renderContract: "text",
        patterns: { params: "named" },
        receipts: "poll",
        receiptPoll: { messagesPerRun: 20 },
      });
      expect(smsIppanelProvider.fetchReceipts).toBeTypeOf("function");
    });

    it("keeps the key secret-boxed and its egress host out of the config", () => {
      const fields = smsIppanelProvider.configFields;
      expect(fields.find((field) => field.name === "apiKey")).toMatchObject({ secret: true });
      // A host an operator could edit is a host a stored key could be sent to.
      expect(fields.map((field) => field.name)).toEqual([
        "apiKey",
        "fromNumber",
        "pricePerMessageMinor",
        "currencyCode",
      ]);
      expect(IPPANEL_API_BASE).toBe("https://edge.ippanel.com/v1");
    });
  });

  describe("an ordinary send", () => {
    it("posts a webservice send to one recipient, with the bare key", async () => {
      respond(200, ACCEPTED);
      await smsIppanelProvider.send(makeConfig(), text("سلام"));

      const { url, init, body } = sent();
      expect(url).toBe("https://edge.ippanel.com/v1/api/send");
      expect(init.method).toBe("POST");
      // No `Bearer`: this gateway takes the key as the whole value.
      expect((init.headers as Record<string, string>).Authorization).toBe(PLAINTEXT_KEY);
      expect(body).toEqual({
        sending_type: "webservice",
        from_number: "+983000505",
        message: "سلام",
        params: { recipients: ["+989121234567"] },
      });
    });

    it("meters one unit per part, and counts Persian at seventy to a part", async () => {
      respond(200, ACCEPTED);
      const cost = await smsIppanelProvider.send(makeConfig(), text("س".repeat(71)));
      expect(cost).toEqual({
        units: 2,
        unitKind: "segments",
        costMinor: 5000,
        currencyCode: "IRR",
        providerMessageId: "1123544244",
      });
      expect(partsFor("a".repeat(160))).toBe(1);
      expect(partsFor("a".repeat(161))).toBe(2);
      expect(partsFor("س".repeat(70))).toBe(1);
      expect(partsFor("س".repeat(135))).toBe(3);
    });
  });

  describe("a pattern send", () => {
    it("carries the code and the values by name, and no text at all", async () => {
      respond(200, ACCEPTED);
      const cost = await smsIppanelProvider.send(makeConfig(), pattern());

      const { body } = sent();
      expect(body).toEqual({
        sending_type: "pattern",
        from_number: "+983000505",
        code: "apv2ulg289",
        recipients: ["+989121234567"],
        params: { name: "Sara", "verification-code": "48213" },
      });
      expect(body).not.toHaveProperty("message");
      expect(cost).toMatchObject({ units: 1, unitKind: "messages", costMinor: 2500 });
    });
  });

  describe("what each answer means", () => {
    it("a refused key is this account's problem: the next gateway is tried", async () => {
      respond(401, BAD_KEY);
      const { failureClass } = await failureOf(() =>
        smsIppanelProvider.send(makeConfig(), text("x")),
      );
      expect(failureClass).toBe("retry_elsewhere");
    });

    it("reads a failure stated only in the body, whatever the status says", async () => {
      respond(200, BAD_KEY);
      const { failureClass } = await failureOf(() =>
        smsIppanelProvider.send(makeConfig(), text("x")),
      );
      expect(failureClass).toBe("retry_elsewhere");
    });

    it("a refused request is about the message: nothing will fix it", async () => {
      respond(422, BAD_REQUEST);
      const { failureClass } = await failureOf(() =>
        smsIppanelProvider.send(makeConfig(), pattern()),
      );
      expect(failureClass).toBe("terminal");
    });

    it("a 404 is final although it carries the refused-key code (the live answer)", async () => {
      // Recorded 2026-10-11. Read from the code alone this would be sent to
      // every other gateway in turn; it is a pattern code that is not there.
      respond(404, {
        data: null,
        meta: { status: false, message: "اطلاعات درخواستی یافت نشد", message_code: "400-1" },
      });
      const { failureClass } = await failureOf(() =>
        smsIppanelProvider.send(makeConfig(), pattern()),
      );
      expect(failureClass).toBe("terminal");
    });

    it("accepts the sender lines an account really has, and not a bare word", () => {
      const field = smsIppanelProvider.configFields.find((f) => f.name === "fromNumber")!;
      for (const line of ["+983000505", "+9850002040000000", "+98PRO", "+98clubs"]) {
        expect(field.pattern!.test(line), line).toBe(true);
      }
      for (const line of ["3000505", "+98", "PRO", "+98 PRO"]) {
        expect(field.pattern!.test(line), line).toBe(false);
      }
    });

    it("throttled, out of credit or down: the next gateway is tried", async () => {
      for (const status of [429, 402, 500, 503]) {
        respond(status, {});
        const { failureClass } = await failureOf(() =>
          smsIppanelProvider.send(makeConfig(), text("x")),
        );
        expect(failureClass, String(status)).toBe("retry_elsewhere");
      }
    });

    it("a timeout is this attempt, not this gateway", async () => {
      fetchMock.mockRejectedValueOnce(new Error("The operation was aborted due to timeout"));
      const { failureClass } = await failureOf(() =>
        smsIppanelProvider.send(makeConfig(), text("x")),
      );
      expect(failureClass).toBe("retry_here");
      expect(classifyIppanelFailure(new Error("socket hang up"))).toBe("retry_here");
    });

    it("refuses a number that is not E.164 before any request, terminally", async () => {
      const { err, failureClass } = await failureOf(() =>
        smsIppanelProvider.send(makeConfig(), text("x", "0912 123 4567")),
      );
      expect(err).toBeInstanceOf(ChannelSendError);
      expect(failureClass).toBe("terminal");
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("never carries the key or the gateway's words in an error", async () => {
      respond(401, BAD_KEY);
      const { err } = await failureOf(() => smsIppanelProvider.send(makeConfig(), pattern()));
      const said = `${String(err)} ${JSON.stringify(err)}`;
      expect(said).not.toContain(PLAINTEXT_KEY);
      expect(said).not.toContain("اطلاعات");
      expect(said).not.toContain("48213");
    });
  });

  describe("verify", () => {
    it("asks for the account's credit, which costs nothing", async () => {
      respond(200, {
        data: { credit: 6084722932.7 },
        meta: { status: true, message_code: "200-1" },
      });
      await expect(smsIppanelProvider.verify(makeConfig())).resolves.toBeUndefined();
      const { url, init } = sent();
      expect(url).toBe("https://edge.ippanel.com/v1/api/payment/credit/mine");
      expect(init.method).toBe("GET");
    });

    it("fails for a key the gateway refuses", async () => {
      respond(401, BAD_KEY);
      await expect(smsIppanelProvider.verify(makeConfig())).rejects.toThrow();
    });
  });

  describe("asking about a pattern", () => {
    const APPROVED = {
      data: {
        pattern_code: "apv2ulg289",
        pattern_message: "خوش امدید : %name% کد تایید شما %verification-code%",
        pattern_status: "active",
        variable: [
          { name: "name", type: "string", len: 40 },
          { name: "verification-code", type: "string", len: 40 },
        ],
        delimiter: "%",
      },
      meta: { status: true, message_code: "200-1" },
    };

    it("says an approved pattern is usable, and names its placeholders", async () => {
      respond(200, APPROVED);
      const described = await smsIppanelProvider.describePattern!(makeConfig(), "apv2ulg289");
      expect(described).toEqual({
        usable: true,
        status: "active",
        params: ["name", "verification-code"],
      });
      expect(sent().url).toBe("https://edge.ippanel.com/v1/api/patterns/apv2ulg289");
    });

    it("says a pending one is not usable yet", async () => {
      respond(200, { ...APPROVED, data: { ...APPROVED.data, pattern_status: "pending" } });
      expect(await smsIppanelProvider.describePattern!(makeConfig(), "apv2ulg289")).toMatchObject({
        usable: false,
        status: "pending",
      });
    });

    it("reads the placeholders from the text where the gateway lists none (the live answer)", async () => {
      // Recorded 2026-10-11: an active pattern whose `variable` is null.
      respond(200, { ...APPROVED, data: { ...APPROVED.data, variable: null } });
      expect(await smsIppanelProvider.describePattern!(makeConfig(), "apv2ulg289")).toEqual({
        usable: true,
        status: "active",
        params: ["name", "verification-code"],
      });
      expect(placeholdersIn("a %x% b %y-z% c %x%", "%")).toEqual(["x", "y-z"]);
      expect(placeholdersIn("no placeholders, 50% off", "%")).toEqual([]);
      expect(placeholdersIn("hello {name}", "%")).toEqual([]);
    });

    it("answers null for a code the gateway does not know, and throws when it cannot be asked", async () => {
      // Recorded 2026-10-11: a 404 carrying the code documented for a refused key.
      respond(404, {
        data: null,
        meta: { status: false, message: "اطلاعات درخواستی یافت نشد", message_code: "400-1" },
      });
      expect(await smsIppanelProvider.describePattern!(makeConfig(), "nope")).toBeNull();
      respond(404, {});
      expect(await smsIppanelProvider.describePattern!(makeConfig(), "nope")).toBeNull();
      respond(503, {});
      await expect(
        smsIppanelProvider.describePattern!(makeConfig(), "apv2ulg289"),
      ).rejects.toThrow();
    });
  });

  describe("asking what became of a message (M80 T80.17)", () => {
    // Recorded from the live gateway on 2026-10-11, with the number and the
    // text replaced: a pattern send twenty seconds after it was accepted, and
    // an ordinary text at the same moment.
    const recipients = (messageStatus: string | null) => ({
      data: [
        {
          recipient: "+989121234567",
          message: "…",
          is_readable: true,
          msg_parts: "1",
          message_status: messageStatus,
        },
      ],
      meta: { status: true, message: "انجام شد", message_code: "200-1" },
    });
    const FINISHED = {
      data: { state: "finish", type: "pattern_otp", part: "1", cost: 1888, rcpts_count: "1" },
      meta: { status: true, message: "انجام شد", message_code: "200-1" },
    };
    const target = (n: number) => ({
      attemptId: `attempt-${n}`,
      providerMessageId: `15112407${n}`,
    });

    it("a send answers with the id the gateway gave the message", async () => {
      respond(200, ACCEPTED);
      const cost = await smsIppanelProvider.send(makeConfig(), pattern());
      expect(cost).toMatchObject({ providerMessageId: "1123544244" });
      // Nothing to ask about is said as nothing, not as an empty id.
      respond(200, { data: { message_outbox_ids: [] }, meta: { status: true } });
      const none = await smsIppanelProvider.send(makeConfig(), text("hello"));
      expect((none as { providerMessageId?: string }).providerMessageId).toBeUndefined();
    });

    it("reads the five documented states as two final words and three not-yets", () => {
      expect(["0", "1", "2", "3", "4", null, undefined, 2, "9"].map(receiptStateOf)).toEqual([
        null,
        null,
        "delivered",
        "undelivered",
        "undelivered",
        null,
        null,
        "delivered",
        null,
      ]);
    });

    it("delivered: one receipt, with the cost and parts the gateway reports", async () => {
      respond(200, recipients("2"));
      respond(200, FINISHED);
      const receipts = await smsIppanelProvider.fetchReceipts!(makeConfig(), [target(95)]);
      expect(receipts).toEqual([
        {
          eventId: "1511240795:delivered",
          attemptId: "attempt-95",
          state: "delivered",
          actual: { units: 1, unitKind: "segments", costMinor: 1888 },
        },
      ]);
      const urls = fetchMock.mock.calls.map(([url]) => String(url));
      expect(urls).toEqual([
        `${IPPANEL_API_BASE}/api/report/recipients?page=1&per_page=1&bulk_id=1511240795`,
        `${IPPANEL_API_BASE}/api/report/by_bulk?messages_outbox_id=1511240795`,
      ]);
      // The bare key on a read too, and never in the address.
      const init = fetchMock.mock.calls[0]![1] as RequestInit;
      expect((init.headers as Record<string, string>).Authorization).toBe(PLAINTEXT_KEY);
      expect(urls.join(" ")).not.toContain(PLAINTEXT_KEY);
    });

    it("not delivered and blacklisted are final, and carry the gateway's code", async () => {
      respond(200, recipients("3"));
      respond(200, FINISHED);
      respond(200, recipients("4"));
      respond(200, FINISHED);
      const receipts = await smsIppanelProvider.fetchReceipts!(makeConfig(), [
        target(1),
        target(2),
      ]);
      expect(receipts.map(({ state, code }) => ({ state, code }))).toEqual([
        { state: "undelivered", code: "3" },
        { state: "undelivered", code: "4" },
      ]);
    });

    it("a message the gateway has not finished with is left out, and its cost is not asked for", async () => {
      // The live answer for an ordinary text twenty seconds after the send.
      respond(200, recipients(null));
      respond(200, recipients("1"));
      expect(await smsIppanelProvider.fetchReceipts!(makeConfig(), [target(1), target(2)])).toEqual(
        [],
      );
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("keeps the receipt when the cost cannot be read", async () => {
      respond(200, recipients("2"));
      respond(503, {});
      const receipts = await smsIppanelProvider.fetchReceipts!(makeConfig(), [target(1)]);
      expect(receipts).toEqual([
        { eventId: "151124071:delivered", attemptId: "attempt-1", state: "delivered" },
      ]);
    });

    it("an id the gateway does not know holds up nobody; a gateway that cannot be asked throws", async () => {
      respond(404, { data: null, meta: { status: false, message_code: "400-1" } });
      respond(200, recipients("2"));
      respond(200, FINISHED);
      const receipts = await smsIppanelProvider.fetchReceipts!(makeConfig(), [
        target(1),
        target(2),
      ]);
      expect(receipts.map((receipt) => receipt.attemptId)).toEqual(["attempt-2"]);

      respond(503, {});
      await expect(smsIppanelProvider.fetchReceipts!(makeConfig(), [target(1)])).rejects.toThrow();
      respond(401, BAD_KEY);
      await expect(smsIppanelProvider.fetchReceipts!(makeConfig(), [target(1)])).rejects.toThrow();
    });
  });
});
