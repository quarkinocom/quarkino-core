import { decryptSecret } from "../../../lib/crypto/secret-box.js";
import { normalisePhoneNumber } from "../../../utils/phone.js";
import { BadRequestError } from "../../../utils/app-error.js";
import { smsPartsFor } from "../sms-parts.js";
import {
  ChannelSendError,
  statedUnitPrice,
  type ChannelConfigField,
  type ChannelFailureClass,
  type ChannelMessage,
  type ChannelSendCost,
  type NotificationChannelProvider,
  type ProviderReceipt,
} from "./types.js";

/**
 * SMS over Twilio's Messages API (M41 T41.1e) — the reference gateway.
 *
 * The first plugin that is not email, which is what proves the abstraction. It
 * is the reference deliberately: its documentation is the most complete and it
 * exercises every part of the contract — a config schema with a secret, a
 * failure classifier built from the vendor's own error codes, a `verify` that
 * costs nothing, recipient normalisation, and a per-message cost.
 *
 * D41.2 says exactly one provider is implemented here. A second gateway is one
 * new file like this one and one entry in the registry; nothing in the engine,
 * the worker, the templates or the consent rules knows this file exists.
 *
 * The credentials are secret-box blobs inside `NotificationChannel.config`,
 * like SMTP's already are — never an environment variable, so a white-label
 * instance provisions its own without a deployment change.
 */

export const TWILIO_API_BASE = "https://api.twilio.com/2010-04-01";

// A gateway that has not answered in fifteen seconds is not going to. Bounded
// so a hanging vendor fails the job rather than holding a worker slot.
const REQUEST_TIMEOUT_MS = 15_000;

/** What a price is read in when the channel names no currency. */
const DEFAULT_CURRENCY = "EUR";

const CONFIG_FIELDS: readonly ChannelConfigField[] = [
  {
    name: "accountSid",
    labelKey: "notification.config.twilio_account_sid",
    type: "string",
    required: true,
    // `AC` + 32 hex. Checked here so a mistyped SID is a save-time error rather
    // than a 401 on the first message somebody actually needed.
    pattern: /^AC[0-9a-fA-F]{32}$/,
    patternMessageKey: "notification.config.pattern.twilio_account_sid",
    // 🔒 #918. The auth token is the token FOR this account, so changing the
    // account re-points the credential. Twilio's base URL is a constant, so
    // there is no operator-chosen destination here and this is not the
    // reachable case SMTP was — it is declared because the property is true,
    // and because the census that finds the next one has to be able to tell
    // "not scoped" from "nobody looked".
    scopesSecret: true,
  },
  {
    name: "authToken",
    labelKey: "notification.config.twilio_auth_token",
    type: "string",
    required: true,
    secret: true,
  },
  {
    name: "fromNumber",
    labelKey: "notification.config.twilio_from_number",
    type: "string",
    required: true,
    pattern: /^\+[1-9]\d{6,14}$/,
    patternMessageKey: "notification.config.pattern.e164_number",
    // Part of the sender identity (M51 T51.6a, #350), and the base value stays
    // an E.164 number the account owns. A PER-LOCALE override may also be an
    // alphanumeric sender id, which is a different shape with rules of its own:
    // at most 11 characters, letters digits and spaces, and at least one letter
    // — a purely numeric "sender id" is read as a number by the carriers and
    // rejected. Validated when it is SAVED (#350 AC3), because a sender id that
    // is one character too long fails every send it is ever used for, and
    // discovering that at send time means discovering it from a delivery log.
    identity: true,
    identityPattern: /^(\+[1-9]\d{6,14}|(?=.{1,11}$)[A-Za-z0-9 ]*[A-Za-z][A-Za-z0-9 ]*)$/,
  },
  {
    name: "pricePerMessageMinor",
    labelKey: "notification.config.sms_price_per_message_minor",
    type: "number",
    required: false,
    // Minor units of the stated currency: a price is not negative.
    min: 0,
    default: 0,
    currencyKey: "currencyCode",
  },
  {
    name: "currencyCode",
    labelKey: "notification.config.sms_currency",
    type: "string",
    required: false,
    pattern: /^[A-Z]{3}$/,
    patternMessageKey: "notification.config.pattern.currency_code",
    default: DEFAULT_CURRENCY,
  },
  {
    // M51 T51.4b — the shared secret the status callback is signed with.
    //
    // On the CHANNEL rather than in an env var, deliberately: the secret
    // belongs to one gateway account, an instance may configure two, and a
    // white-label instance must be able to generate its own without a deploy.
    // Secret-boxed at rest by the declaration, like `authToken` above.
    name: "webhookSecret",
    labelKey: "notification.config.twilio_webhook_secret",
    type: "string",
    required: false,
    secret: true,
  },
];

interface TwilioConfig {
  accountSid: string;
  authToken: string;
  fromNumber: string;
  pricePerMessageMinor: number;
  currencyCode: string;
}

function parseConfig(config: unknown): TwilioConfig {
  if (typeof config !== "object" || config === null) {
    throw new BadRequestError({ messageKey: "notification.sms_config_incomplete" });
  }
  const c = config as Record<string, unknown>;
  const accountSid = typeof c.accountSid === "string" ? c.accountSid.trim() : "";
  const authToken = typeof c.authToken === "string" ? c.authToken : "";
  const fromNumber = typeof c.fromNumber === "string" ? c.fromNumber.trim() : "";
  if (!accountSid || !authToken || !fromNumber) {
    // Deliberately echoes NO value — no credential leaks into the message.
    throw new BadRequestError({ messageKey: "notification.sms_config_incomplete" });
  }
  const price = Number(c.pricePerMessageMinor);
  return {
    accountSid,
    authToken,
    fromNumber,
    pricePerMessageMinor: Number.isFinite(price) && price > 0 ? Math.floor(price) : 0,
    currencyCode:
      typeof c.currencyCode === "string" ? c.currencyCode.toUpperCase() : DEFAULT_CURRENCY,
  };
}

/**
 * The canonical destination form: E.164, `+` and digits.
 *
 * Moved to `utils/phone.ts` in M54 T54.1, when a person's stored contact
 * numbers became a second caller. Re-exported here so this provider's callers
 * and tests keep the name they already use, and so there is one implementation
 * rather than two that agree until one of them is edited.
 */
export { normalisePhoneNumber } from "../../../utils/phone.js";

/**
 * How many segments a body bills as.
 *
 * The vendor charges per SEGMENT and not per message, so a 200-character body
 * is two of them. Counting here rather than assuming one is the difference
 * between a usage ledger that adds up and one that quietly under-reports by
 * whatever share of messages run long. The count is the one every SMS gateway
 * shares, and a broadcast's estimate reads (#1385): GSM-7 or UCS-2, as the text
 * needs.
 */
export function segmentsFor(text: string): number {
  return smsPartsFor(text);
}

/**
 * Twilio's error codes, mapped to what the traversal should do.
 *
 * The mapping is the commercially load-bearing part: 21211 is "that is not a
 * phone number", and retrying it across three gateways is three charges for a
 * message that was never going to arrive. Anything unrecognised falls to
 * `retry_here`, which cannot multiply a cost we do not understand.
 */
const TERMINAL_CODES = new Set([
  21211, // invalid 'To' number
  21214, // 'To' number is not a valid mobile number
  21217, // phone number does not appear to be valid
  21408, // permission to send to this region is not enabled
  21606, // the 'From' number is not a valid, SMS-capable number
  21610, // the recipient has unsubscribed
  21612, // this route is not reachable
  21614, // 'To' number is not a valid mobile number
  30003, // unreachable destination handset
  30005, // unknown destination handset
  30006, // landline or unreachable carrier
]);

const OUTAGE_CODES = new Set([
  20429, // too many requests
  30001, // queue overflow
  30002, // account suspended
]);

export function classifyTwilioFailure(err: unknown): ChannelFailureClass {
  if (err instanceof ChannelSendError) return err.failureClass;
  const code = (err as { twilioCode?: unknown } | null)?.twilioCode;
  if (typeof code === "number") {
    if (TERMINAL_CODES.has(code)) return "terminal";
    if (OUTAGE_CODES.has(code)) return "retry_elsewhere";
  }
  const status = (err as { httpStatus?: unknown } | null)?.httpStatus;
  if (typeof status === "number") {
    // 401/403 is this account's credentials, which another gateway does not
    // share — worth trying elsewhere rather than retrying a rejected key.
    if (status === 401 || status === 403) return "retry_elsewhere";
    if (status === 429) return "retry_elsewhere";
    if (status >= 500) return "retry_elsewhere";
    if (status >= 400) return "terminal";
  }
  return "retry_here";
}

class TwilioError extends Error {
  constructor(
    readonly httpStatus: number,
    readonly twilioCode?: number,
  ) {
    // The vendor's own message never reaches here. An error string can carry a
    // key back, and "authenticate failed for AC…" is a credential in a log.
    super(`twilio request failed (HTTP ${httpStatus}${twilioCode ? `, code ${twilioCode}` : ""})`);
    this.name = "TwilioError";
  }
}

function authHeader(cfg: TwilioConfig): string {
  const token = decryptSecret(cfg.authToken);
  return `Basic ${Buffer.from(`${cfg.accountSid}:${token}`).toString("base64")}`;
}

async function twilioRequest(
  cfg: TwilioConfig,
  path: string,
  body?: URLSearchParams,
): Promise<unknown> {
  const response = await fetch(`${TWILIO_API_BASE}/Accounts/${cfg.accountSid}${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: authHeader(cfg),
      ...(body ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
    },
    ...(body ? { body: body.toString() } : {}),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    let code: number | undefined;
    try {
      const payload = (await response.json()) as { code?: unknown };
      if (typeof payload.code === "number") code = payload.code;
    } catch {
      // A non-JSON error body is the gateway having a bad day; the status is
      // enough to classify it.
    }
    throw new TwilioError(response.status, code);
  }
  return response.json();
}

export const smsTwilioProvider: NotificationChannelProvider = {
  type: "SMS_TWILIO",
  labelKey: "notification.provider.sms_twilio",
  kind: "sms",
  renderContract: "text",
  configFields: CONFIG_FIELDS,
  // Tighter than email on both counts, because both cost money here: three
  // attempts at one gateway before moving on, and a rate that fits a
  // trial-tier account rather than one that discovers the ceiling by hitting it.
  limits: { maxAttempts: 2, ratePerWindow: 60, windowSeconds: 60 },
  // What a broadcast's estimate is multiplied from (M81 T81.17): one segment
  // at the price the channel states. A long text is more than one.
  pricePerUnit: (config) => statedUnitPrice(config, "segments", "EUR"),
  // Twilio posts a status callback for every message: `delivered`, `undelivered`
  // or `failed`, minutes later, with its own error code. This is the transport
  // #342 exists for — accepting an SMS says nothing about a number that was
  // disconnected six months ago.
  receipts: "webhook",

  /**
   * Twilio's status callback, in the engine's vocabulary (#342 AC1).
   *
   * Twilio POSTs `MessageStatus`, `MessageSid` and — on a failure — `ErrorCode`.
   * `MessageSid` is the idempotency key because it is THEIRS: a retried
   * callback carries the same one, and deduplicating on anything we generate
   * would count both (#342 AC4).
   *
   * `attemptId` comes from the callback URL we registered when we sent, which
   * is the only way a vendor can echo an id it never learns. Absent it, there
   * is nothing to apply the receipt to and null is the honest answer.
   *
   * Only the four terminal statuses are read. `queued`, `sending` and `sent`
   * are progress, and treating `sent` as delivered would put this transport
   * back exactly where #342 found it.
   */
  parseReceipt(payload: unknown): ProviderReceipt | null {
    if (typeof payload !== "object" || payload === null) return null;
    const body = payload as Record<string, unknown>;
    const eventId = typeof body.MessageSid === "string" ? body.MessageSid : "";
    const attemptId = typeof body.attemptId === "string" ? body.attemptId : "";
    const status = typeof body.MessageStatus === "string" ? body.MessageStatus : "";
    if (!eventId || !attemptId) return null;

    if (status === "delivered") return { eventId, attemptId, state: "delivered" };
    if (status === "undelivered" || status === "failed") {
      const code = typeof body.ErrorCode === "string" ? body.ErrorCode : undefined;
      return { eventId, attemptId, state: "undelivered", ...(code ? { code } : {}) };
    }
    return null;
  },

  async send(config: unknown, message: ChannelMessage): Promise<ChannelSendCost> {
    if (message.shape !== "text") {
      throw new ChannelSendError(
        "terminal",
        `SMS_TWILIO was handed a "${message.shape}" message; it renders the text contract`,
      );
    }
    const cfg = parseConfig(config);
    const to = normalisePhoneNumber(message.to);
    if (!to) {
      // TERMINAL, and this is the commercially important line: a malformed
      // number offered to every configured gateway in turn is billed by every
      // configured gateway in turn.
      throw new ChannelSendError("terminal", "recipient is not a valid E.164 phone number");
    }

    await twilioRequest(
      cfg,
      "/Messages.json",
      new URLSearchParams({ To: to, From: cfg.fromNumber, Body: message.text }),
    );

    const units = segmentsFor(message.text);
    return {
      units,
      unitKind: "segments",
      costMinor: units * cfg.pricePerMessageMinor,
      currencyCode: cfg.currencyCode,
    };
  },

  /**
   * Prove the credentials without sending anything chargeable.
   *
   * Fetching the account resource is an authenticated read: it costs nothing,
   * and it fails exactly when the SID or the token is wrong — which is what the
   * operator pressing "test connection" is asking.
   */
  async verify(config: unknown): Promise<void> {
    await twilioRequest(parseConfig(config), ".json");
  },

  classify: classifyTwilioFailure,
};
