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
  type PatternDescription,
  type PolledReceipt,
  type ReceiptPollTarget,
} from "./types.js";

/**
 * SMS over IPPanel Edge, v1 (M80 T80.10).
 *
 * The second SMS gateway, and the first that sends **approved patterns** beside
 * ordinary text: a pattern's words are written and approved in the gateway's
 * own panel, and a send names the pattern's code and supplies its values. In
 * this market a sign-in code goes by pattern, which is why the events that
 * carry one declare `smsForm: "pattern"`.
 *
 * ## What is used of the API
 *
 * Read from the gateway's documentation (`github.com/ippanelcom/Edge-Document`,
 * 2026-10-11). Six operations, out of about a hundred:
 *
 * - `POST /api/send` with `sending_type: "webservice"`: an ordinary text.
 * - `POST /api/send` with `sending_type: "pattern"`: one recipient, the
 *   pattern's `code`, and `params` BY NAME, the names being the pattern's own
 *   placeholders.
 * - `GET /api/payment/credit/mine`: free, and proves the key. It is `verify`.
 * - `GET /api/patterns/{code}`: a pattern's state and placeholders, asked when
 *   an operator binds one.
 * - `GET /api/report/recipients?bulk_id={id}`: what became of a message, per
 *   recipient. The gateway has no callback, so delivery is asked for
 *   (`receipts: "poll"`, M80 T80.17).
 * - `GET /api/report/by_bulk?messages_outbox_id={id}`: what the message really
 *   cost and how many parts it was, read once it has a final state.
 *
 * Not used: the scheduled send (the queue schedules, and a message the gateway
 * holds cannot be reconsidered), the bulk kinds, the phonebook, and pattern
 * authoring.
 *
 * ## 🔒 The egress host is a constant
 *
 * Not a config field. A channel whose destination an operator may edit is one
 * whose stored key can be sent to a server of their choosing (#918); a constant
 * has no such edit.
 */
export const IPPANEL_API_BASE = "https://edge.ippanel.com/v1";

// A gateway that has not answered in fifteen seconds is not going to. Bounded
// so a hanging vendor fails the job rather than holding a worker slot.
const REQUEST_TIMEOUT_MS = 15_000;

/** What a price is read in when the channel names no currency. */
const DEFAULT_CURRENCY = "IRR";

const CONFIG_FIELDS: readonly ChannelConfigField[] = [
  {
    // From the gateway's panel: Developers > Access Keys. It does not expire,
    // and it is sent as the bare `Authorization` value, with no scheme.
    name: "apiKey",
    labelKey: "notification.config.ippanel_api_key",
    type: "string",
    required: true,
    secret: true,
  },
  {
    name: "fromNumber",
    labelKey: "notification.config.ippanel_from_number",
    type: "string",
    required: true,
    // A sender line the account holds, with its country code. Not a
    // subscriber's number and not always digits: the gateway's own list of an
    // account's lines holds `+983000505`, `+9850002040000000` and `+98PRO`.
    pattern: /^\+[1-9][A-Za-z0-9]{3,20}$/,
    patternMessageKey: "notification.config.pattern.ippanel_from_number",
    identity: true,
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
];

interface IppanelConfig {
  apiKey: string;
  fromNumber: string;
  pricePerMessageMinor: number;
  currencyCode: string;
}

function parseConfig(config: unknown): IppanelConfig {
  if (typeof config !== "object" || config === null) {
    throw new BadRequestError({ messageKey: "notification.sms_config_incomplete" });
  }
  const c = config as Record<string, unknown>;
  const apiKey = typeof c.apiKey === "string" ? c.apiKey : "";
  const fromNumber = typeof c.fromNumber === "string" ? c.fromNumber.trim() : "";
  if (!apiKey || !fromNumber) {
    // Deliberately echoes NO value — no credential leaks into the message.
    throw new BadRequestError({ messageKey: "notification.sms_config_incomplete" });
  }
  const price = Number(c.pricePerMessageMinor);
  return {
    apiKey,
    fromNumber,
    pricePerMessageMinor: Number.isFinite(price) && price > 0 ? Math.floor(price) : 0,
    currencyCode:
      typeof c.currencyCode === "string" ? c.currencyCode.toUpperCase() : DEFAULT_CURRENCY,
  };
}

/**
 * How many parts a text is billed as.
 *
 * The count every SMS gateway shares, and a broadcast's estimate reads
 * (#1385): GSM-7 at 160 and 153, UCS-2 (Persian included) at 70 and 67. The
 * gateway reports the real count afterwards (`GET /api/report/by_bulk`), and
 * the ledger takes it when the delivery report is read; until then this is the
 * estimate.
 */
export function partsFor(text: string): number {
  return smsPartsFor(text);
}

/**
 * A failed request, carrying the two things a class is read from and never the
 * gateway's own words: an error string can carry a key back, and the gateway
 * answers in the account's language with whatever it likes.
 */
class IppanelError extends Error {
  constructor(
    readonly httpStatus: number,
    /**
     * `meta.message_code`. `400-2` is a refused request. `400-1` is documented
     * as a refused key and is ALSO what a 404 carries, so it is read only where
     * the status says nothing.
     */
    readonly messageCode?: string,
  ) {
    super(
      `ippanel request failed (HTTP ${httpStatus}${messageCode ? `, code ${messageCode}` : ""})`,
    );
    this.name = "IppanelError";
  }
}

/**
 * What a failure means for the traversal.
 *
 * The key being refused is this ACCOUNT's problem, which another gateway does
 * not share, so the next channel is tried. A refused request is about the
 * message — the number, the values — and nothing will fix it. The gateway
 * documents no code for an account out of credit; it arrives as some other
 * 4xx and is sent on to the next gateway, because dropping a sign-in code is
 * the worse mistake. With no other gateway the delivery is a failure, recorded.
 */
export function classifyIppanelFailure(err: unknown): ChannelFailureClass {
  if (err instanceof ChannelSendError) return err.failureClass;
  const code = (err as { messageCode?: unknown } | null)?.messageCode;
  const status = (err as { httpStatus?: unknown } | null)?.httpStatus;
  // The status first. The live gateway answers a 404 with the code its
  // documentation gives for a refused key, so the code alone cannot be trusted
  // to say which of the two happened.
  if (status === 401 || status === 403) return "retry_elsewhere";
  // Something the request names is not there (a pattern code), or the request
  // is refused: the same message sent again is refused again.
  if (status === 404 || status === 422) return "terminal";
  if (typeof status === "number" && status >= 400) return "retry_elsewhere";
  // A failure stated only in the body, under a status that says success.
  if (code === "400-2") return "terminal";
  if (code === "400-1") return "retry_elsewhere";
  // A timeout, a reset connection: this attempt, not this gateway.
  return "retry_here";
}

async function ippanelRequest(
  cfg: IppanelConfig,
  path: string,
  body?: Record<string, unknown>,
): Promise<unknown> {
  const response = await fetch(`${IPPANEL_API_BASE}${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      // The bare key: this gateway takes no `Bearer`.
      Authorization: decryptSecret(cfg.apiKey),
      "Content-Type": "application/json",
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    // A body that is not JSON says nothing more than the status does.
  }
  const meta = (payload as { meta?: { status?: unknown; message_code?: unknown } } | null)?.meta;
  const messageCode = typeof meta?.message_code === "string" ? meta.message_code : undefined;
  // The gateway states failure in the body as well as in the status, and the
  // two are not documented to agree; either one is a failure.
  if (!response.ok || meta?.status === false) {
    throw new IppanelError(response.status, messageCode);
  }
  return payload;
}

/** The placeholders of an approved text, in its order and once each: `%name%` between delimiters. */
export function placeholdersIn(text: string, delimiter: string): string[] {
  const d = delimiter.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const found = [...text.matchAll(new RegExp(`${d}([A-Za-z0-9_-]+)${d}`, "g"))].map(
    (match) => match[1]!,
  );
  return [...new Set(found)];
}

/** The id the gateway gave the message it accepted: the first of `message_outbox_ids`. */
function outboxIdOf(payload: unknown): string | undefined {
  const ids = (payload as { data?: { message_outbox_ids?: unknown } } | null)?.data
    ?.message_outbox_ids;
  const first: unknown = Array.isArray(ids) ? ids[0] : undefined;
  return typeof first === "number" || (typeof first === "string" && first)
    ? String(first)
    : undefined;
}

/**
 * A recipient's `message_status`, in the engine's two final words.
 *
 * `2` reached the handset. `3` did not, and `4` is a number that has blocked
 * such messages: both are final, and the code says which. `0` (handed to the
 * operator), `1` (the operator has it) and an absent status are not answers
 * yet, and the message is asked about again.
 */
export function receiptStateOf(messageStatus: unknown): "delivered" | "undelivered" | null {
  const status = typeof messageStatus === "number" ? String(messageStatus) : messageStatus;
  if (status === "2") return "delivered";
  if (status === "3" || status === "4") return "undelivered";
  return null;
}

/** What the gateway says a finished message cost. Absent where it does not say. */
async function actualCostOf(
  cfg: IppanelConfig,
  outboxId: string,
): Promise<PolledReceipt["actual"] | undefined> {
  let payload: unknown;
  try {
    payload = await ippanelRequest(
      cfg,
      `/api/report/by_bulk?messages_outbox_id=${encodeURIComponent(outboxId)}`,
    );
  } catch {
    // The delivery is known and the price is not: the receipt is kept and the
    // estimate stays on the ledger.
    return undefined;
  }
  const data = (payload as { data?: { cost?: unknown; part?: unknown } } | null)?.data;
  const cost = Number(data?.cost);
  const parts = Number(data?.part);
  if (!Number.isFinite(cost) || cost <= 0) return undefined;
  return {
    units: Number.isInteger(parts) && parts > 0 ? parts : 1,
    unitKind: "segments",
    // In the account's own currency, which is what the channel's
    // `currencyCode` and its price per message are stated in.
    costMinor: Math.round(cost),
  };
}

export const smsIppanelProvider: NotificationChannelProvider = {
  type: "SMS_IPPANEL",
  labelKey: "notification.provider.sms_ippanel",
  kind: "sms",
  renderContract: "text",
  // And approved patterns, whose values it takes by the pattern's own names.
  patterns: { params: "named" },
  configFields: CONFIG_FIELDS,
  // The same shape as the other SMS gateway, for the same reason: both cost money.
  limits: { maxAttempts: 2, ratePerWindow: 60, windowSeconds: 60 },
  // What a broadcast's estimate is multiplied from (M81 T81.17): one segment
  // at the price the channel states. A long text is more than one.
  pricePerUnit: (config) => statedUnitPrice(config, "segments", "IRR"),
  // Delivery is reported to a question and to no callback.
  receipts: "poll",
  // Two requests a message at most, so forty a run: well inside what the
  // gateway allows a key, beside the sends that share it.
  receiptPoll: { messagesPerRun: 20 },

  async send(config: unknown, message: ChannelMessage): Promise<ChannelSendCost> {
    if (message.shape !== "text" && message.shape !== "pattern") {
      throw new ChannelSendError(
        "terminal",
        `SMS_IPPANEL was handed a "${message.shape}" message; it sends text and patterns`,
      );
    }
    const cfg = parseConfig(config);
    const to = normalisePhoneNumber(message.to);
    if (!to) {
      // TERMINAL: a malformed number offered to every configured gateway in
      // turn is billed by every configured gateway in turn.
      throw new ChannelSendError("terminal", "recipient is not a valid E.164 phone number");
    }

    if (message.shape === "pattern") {
      const accepted = await ippanelRequest(cfg, "/api/send", {
        sending_type: "pattern",
        from_number: cfg.fromNumber,
        code: message.patternRef,
        // Exactly one: the gateway refuses more on a pattern.
        recipients: [to],
        params: message.values ?? {},
      });
      // The approved text is the gateway's, so its length is not known here.
      return {
        units: 1,
        unitKind: "messages",
        costMinor: cfg.pricePerMessageMinor,
        currencyCode: cfg.currencyCode,
        providerMessageId: outboxIdOf(accepted),
      };
    }

    const accepted = await ippanelRequest(cfg, "/api/send", {
      sending_type: "webservice",
      from_number: cfg.fromNumber,
      message: message.text,
      params: { recipients: [to] },
    });
    const units = partsFor(message.text);
    return {
      units,
      unitKind: "segments",
      costMinor: units * cfg.pricePerMessageMinor,
      currencyCode: cfg.currencyCode,
      providerMessageId: outboxIdOf(accepted),
    };
  },

  async fetchReceipts(
    config: unknown,
    targets: readonly ReceiptPollTarget[],
  ): Promise<PolledReceipt[]> {
    const cfg = parseConfig(config);
    const receipts: PolledReceipt[] = [];
    for (const target of targets) {
      let payload: unknown;
      try {
        payload = await ippanelRequest(
          cfg,
          `/api/report/recipients?page=1&per_page=1&bulk_id=${encodeURIComponent(target.providerMessageId)}`,
        );
      } catch (err) {
        // An id the gateway does not know is no answer for that message, and
        // not a reason to stop asking about the others.
        const status = (err as { httpStatus?: unknown } | null)?.httpStatus;
        if (status === 404 || status === 422) continue;
        throw err;
      }
      // One recipient a message: this plugin never sends to more.
      const rows = (payload as { data?: unknown } | null)?.data;
      const row = Array.isArray(rows)
        ? (rows[0] as { message_status?: unknown } | undefined)
        : undefined;
      const state = receiptStateOf(row?.message_status);
      if (!state) continue;
      const actual = await actualCostOf(cfg, target.providerMessageId);
      receipts.push({
        eventId: `${target.providerMessageId}:${state}`,
        attemptId: target.attemptId,
        state,
        ...(state === "undelivered" ? { code: String(row?.message_status) } : {}),
        ...(actual ? { actual } : {}),
      });
    }
    return receipts;
  },

  /** The account's credit: free to ask, and answered only to a key the gateway accepts. */
  async verify(config: unknown): Promise<void> {
    await ippanelRequest(parseConfig(config), "/api/payment/credit/mine");
  },

  async describePattern(config: unknown, patternRef: string): Promise<PatternDescription | null> {
    let payload: unknown;
    try {
      payload = await ippanelRequest(
        parseConfig(config),
        `/api/patterns/${encodeURIComponent(patternRef)}`,
      );
    } catch (err) {
      // A code the gateway does not know is an answer, not an outage.
      const status = (err as { httpStatus?: unknown } | null)?.httpStatus;
      if (status === 404 || status === 422) return null;
      throw err;
    }
    const data = (payload as { data?: Record<string, unknown> } | null)?.data;
    if (!data) return null;
    const status = typeof data.pattern_status === "string" ? data.pattern_status : "unknown";
    const declared = (Array.isArray(data.variable) ? data.variable : []).flatMap((entry) => {
      const name = (entry as { name?: unknown } | null)?.name;
      return typeof name === "string" ? [name] : [];
    });
    return {
      usable: status === "active",
      status,
      // The live gateway answers `variable: null` for a pattern whose text has
      // placeholders, so where the list is absent they are read from the text.
      params:
        declared.length > 0
          ? declared
          : placeholdersIn(
              typeof data.pattern_message === "string" ? data.pattern_message : "",
              typeof data.delimiter === "string" && data.delimiter ? data.delimiter : "%",
            ),
    };
  },

  classify: classifyIppanelFailure,
};
