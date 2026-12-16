import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptSecret } from "../../../lib/crypto/secret-box.js";
import {
  classifyTwilioFailure,
  normalisePhoneNumber,
  segmentsFor,
  smsTwilioProvider,
} from "./sms-twilio.provider.js";
import { ChannelSendError, type ChannelMessage } from "./types.js";

/**
 * The gateway is faked at the HTTP boundary rather than mocked as a module, so
 * the classifier is exercised against the response SHAPES Twilio really sends.
 * Nothing here reaches the network.
 */

const PLAINTEXT_TOKEN = "tw1l10-auth-token-do-not-log";

const makeConfig = (over: Record<string, unknown> = {}) => ({
  accountSid: "AC00000000000000000000000000000001",
  authToken: encryptSecret(PLAINTEXT_TOKEN),
  fromNumber: "+15005550006",
  pricePerMessageMinor: 7,
  currencyCode: "EUR",
  ...over,
});

const text = (body: string, to = "+447700900123"): ChannelMessage => ({
  shape: "text",
  to,
  text: body,
  truncated: false,
});

let fetchMock: ReturnType<typeof vi.fn>;

function respond(status: number, payload: unknown = {}) {
  fetchMock.mockResolvedValueOnce({
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  });
}

describe("the Twilio SMS provider (M41 T41.1e)", () => {
  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  describe("recipient normalisation", () => {
    it("accepts E.164 and the ways people actually type it", () => {
      expect(normalisePhoneNumber("+44 7700 900123")).toBe("+447700900123");
      expect(normalisePhoneNumber("+1 (415) 555-0132")).toBe("+14155550132");
      // `00` is the same number written the other way round.
      expect(normalisePhoneNumber("00447700900123")).toBe("+447700900123");
    });

    it("REFUSES anything it would have to guess at", () => {
      // A normaliser that invents a country code sends a stranger's OTP to
      // somebody else's phone.
      expect(normalisePhoneNumber("07700900123")).toBeNull();
      expect(normalisePhoneNumber("hello")).toBeNull();
      expect(normalisePhoneNumber("+0123456789")).toBeNull();
    });

    it("fails a malformed number TERMINALLY, never retryably (AC5)", async () => {
      // The commercially important one: a malformed number offered to every
      // configured gateway in turn is billed by every one of them.
      await expect(smsTwilioProvider.send(makeConfig(), text("hi", "07700900123"))).rejects.toThrow(
        ChannelSendError,
      );
      await smsTwilioProvider
        .send(makeConfig(), text("hi", "nope"))
        .catch((err: ChannelSendError) => expect(err.failureClass).toBe("terminal"));
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it("sends through the vendor with the DECRYPTED token and reports the cost", async () => {
    respond(201, { sid: "SM1" });
    const cost = await smsTwilioProvider.send(makeConfig(), text("Your order has shipped."));

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/Accounts/AC00000000000000000000000000000001/Messages.json");
    const auth = (init.headers as Record<string, string>).Authorization!;
    expect(Buffer.from(auth.replace("Basic ", ""), "base64").toString()).toContain(PLAINTEXT_TOKEN);
    expect(String(init.body)).toContain("To=%2B447700900123");

    // Billed per SEGMENT, not per message.
    expect(cost).toEqual({ units: 1, unitKind: "segments", costMinor: 7, currencyCode: "EUR" });
  });

  it("bills a long body as the several segments the vendor charges for", async () => {
    expect(segmentsFor("x".repeat(160))).toBe(1);
    expect(segmentsFor("x".repeat(161))).toBe(2);
    expect(segmentsFor("x".repeat(400))).toBe(3);

    respond(201, { sid: "SM2" });
    const cost = await smsTwilioProvider.send(makeConfig(), text("y".repeat(400)));
    // A ledger that assumed one segment per message would under-report by
    // whatever share of messages run long, which is not a rounding error.
    expect(cost).toMatchObject({ units: 3, costMinor: 21 });
  });

  describe("failure classification (AC3)", () => {
    it("maps a rejected recipient to terminal", () => {
      expect(classifyTwilioFailure({ twilioCode: 21211, httpStatus: 400 })).toBe("terminal");
      expect(classifyTwilioFailure({ twilioCode: 21610, httpStatus: 400 })).toBe("terminal");
    });

    it("maps a throttle or an outage to retry-elsewhere", () => {
      expect(classifyTwilioFailure({ twilioCode: 20429, httpStatus: 429 })).toBe("retry_elsewhere");
      expect(classifyTwilioFailure({ httpStatus: 503 })).toBe("retry_elsewhere");
      // Rejected credentials belong to THIS account, and another gateway has
      // its own — worth trying elsewhere rather than retrying a refused key.
      expect(classifyTwilioFailure({ httpStatus: 401 })).toBe("retry_elsewhere");
    });

    it("defaults an unknown code to the SAFEST class, not the cheapest", () => {
      // retry_here and not retry_elsewhere: an unrecognised error offered to
      // every configured gateway is an unrecognised error billed by each.
      expect(classifyTwilioFailure({ twilioCode: 99999 })).toBe("retry_here");
      expect(classifyTwilioFailure(new Error("socket hang up"))).toBe("retry_here");
    });

    it("classifies a real 400 response body end to end", async () => {
      respond(400, { code: 21211, message: "The 'To' number is not a valid phone number" });
      const err = await smsTwilioProvider.send(makeConfig(), text("hi")).catch((e: unknown) => e);
      expect(smsTwilioProvider.classify!(err)).toBe("terminal");
    });
  });

  it("verify() proves the credentials without sending anything chargeable (AC4)", async () => {
    respond(200, { sid: "AC0", status: "active" });
    await expect(smsTwilioProvider.verify(makeConfig())).resolves.toBeUndefined();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    // An authenticated READ of the account resource: it costs nothing and it
    // fails exactly when the SID or the token is wrong.
    expect(url).toMatch(/\/Accounts\/AC0{31}1\.json$/);
    expect(init.method).toBe("GET");
  });

  it("never puts a credential in a thrown error or its message", async () => {
    respond(401, { code: 20003, message: `authenticate failed for ${PLAINTEXT_TOKEN}` });
    const err = await smsTwilioProvider.send(makeConfig(), text("hi")).catch((e: unknown) => e);
    // The vendor's own words never travel: an error string can carry a key back.
    const serialised = `${String((err as Error).message)} ${JSON.stringify(err)}`;
    expect(serialised).not.toContain(PLAINTEXT_TOKEN);
  });

  it("refuses a message shaped for another contract", async () => {
    await expect(
      smsTwilioProvider.send(makeConfig(), {
        shape: "email",
        to: "+447700900123",
        subject: "s",
        html: "<p>h</p>",
        text: "h",
      }),
    ).rejects.toThrow(/renders the text contract/);
  });

  it("refuses an incomplete config WITHOUT echoing any value", async () => {
    const err = await smsTwilioProvider
      .send(makeConfig({ fromNumber: "" }), text("hi"))
      .catch((e: unknown) => e);
    expect(JSON.stringify(err)).not.toContain(PLAINTEXT_TOKEN);
  });
});
