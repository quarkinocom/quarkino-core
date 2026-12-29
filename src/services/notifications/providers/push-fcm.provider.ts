import { createSign } from "node:crypto";
import { decryptSecret } from "../../../lib/crypto/secret-box.js";
import {
  deletePushSubscriptionByEndpoint,
  hasPushSubscription,
  listPushSubscriptions,
  markPushSubscriptionUsed,
} from "../../../repositories/notifications/notification.repository.js";
import { BadRequestError } from "../../../utils/app-error.js";
import {
  ChannelSendError,
  type ChannelConfigField,
  type ChannelFailureClass,
  type ChannelMessage,
  type NotificationChannelProvider,
} from "./types.js";

/**
 * Push to a phone's app, through Firebase Cloud Messaging (M80, #1372).
 *
 * The push kind reached browsers only. A project whose client is a mobile app
 * has no browser to push to, so its people could be told nothing while the app
 * was closed. This is the second provider of the kind, and like the first it
 * addresses a person's DEVICES: `to` is a user id, and one notification goes
 * to every phone that person registered (`transport: "fcm"`).
 *
 * ## What is used of the API
 *
 * The HTTP v1 API, read from Firebase's documentation
 * (`firebase.google.com/docs/cloud-messaging/send/v1-api` and
 * `.../reference/fcm/rest/v1/ErrorCode`). The legacy API, with its static
 * server key, was shut down in 2024.
 *
 * - `POST oauth2.googleapis.com/token`: the service account signs a short
 *   assertion with its private key and is given an access token good for an
 *   hour. Kept in memory until a minute before it lapses; never stored.
 * - `POST fcm.googleapis.com/v1/projects/{project}/messages:send`: one message
 *   to one registration token.
 *
 * ## A token the service says is gone is removed
 *
 * `UNREGISTERED` means the app was uninstalled or the token retired. It does
 * not come back, and the row is deleted, as a browser's retired subscription
 * is. Only that code deletes: a refused credential or a wrong project answers
 * for every token at once, and deleting on those would empty the table on one
 * misconfiguration.
 *
 * ## 🔒 The egress hosts are constants
 *
 * Both of them. The project id is a path segment, held to the form Firebase
 * gives one, and never a host.
 */
export const FCM_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const FCM_API_BASE = "https://fcm.googleapis.com/v1";
export const FCM_TRANSPORT = "fcm";

const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const REQUEST_TIMEOUT_MS = 15_000;
/** An access token is asked for again this long before it would lapse. */
const TOKEN_MARGIN_MS = 60_000;

const CONFIG_FIELDS: readonly ChannelConfigField[] = [
  {
    // `project_id` of the service account's JSON key file.
    name: "projectId",
    labelKey: "notification.config.fcm_project_id",
    type: "string",
    required: true,
    pattern: /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/,
    patternMessageKey: "notification.config.pattern.fcm_project_id",
  },
  {
    // `client_email` of the same file.
    name: "clientEmail",
    labelKey: "notification.config.fcm_client_email",
    type: "string",
    required: true,
    pattern: /^[^@\s]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/,
    patternMessageKey: "notification.config.pattern.fcm_client_email",
  },
  {
    // `private_key` of the same file: the PEM, as it is there.
    name: "privateKey",
    labelKey: "notification.config.fcm_private_key",
    multiline: true,
    type: "string",
    required: true,
    secret: true,
  },
];

interface FcmConfig {
  projectId: string;
  clientEmail: string;
  privateKey: string;
}

function parseConfig(config: unknown): FcmConfig {
  if (typeof config !== "object" || config === null) {
    throw new BadRequestError({ messageKey: "notification.push_config_incomplete" });
  }
  const c = config as Record<string, unknown>;
  const projectId = typeof c.projectId === "string" ? c.projectId.trim() : "";
  const clientEmail = typeof c.clientEmail === "string" ? c.clientEmail.trim() : "";
  const privateKey = typeof c.privateKey === "string" ? c.privateKey : "";
  if (!projectId || !clientEmail || !privateKey) {
    // Echoes no value: the private key must not reach an error message.
    throw new BadRequestError({ messageKey: "notification.push_config_incomplete" });
  }
  return { projectId, clientEmail, privateKey };
}

/**
 * A failed request: the HTTP status and FCM's own error CODE, and never its
 * words, which can quote the token or the project back.
 */
export class FcmError extends Error {
  constructor(
    readonly httpStatus: number | null,
    readonly code?: string,
  ) {
    super(
      httpStatus === null
        ? "the push service could not be reached"
        : `the push service answered HTTP ${httpStatus}${code ? ` (${code})` : ""}`,
    );
    this.name = "FcmError";
  }
}

/** FCM's documented error codes. Only these travel: a body can echo anything back. */
const FCM_ERROR_CODES: ReadonlySet<string> = new Set([
  "UNSPECIFIED_ERROR",
  "INVALID_ARGUMENT",
  "UNREGISTERED",
  "SENDER_ID_MISMATCH",
  "QUOTA_EXCEEDED",
  "UNAVAILABLE",
  "INTERNAL",
  "THIRD_PARTY_AUTH_ERROR",
]);

/** The FCM code of an error body: its own detail where there is one, else the status word. */
function fcmCodeOf(payload: unknown): string | undefined {
  const error = (payload as { error?: { status?: unknown; details?: unknown } } | null)?.error;
  const details: unknown[] = Array.isArray(error?.details) ? error.details : [];
  for (const detail of details) {
    const code = (detail as { errorCode?: unknown } | null)?.errorCode;
    if (typeof code === "string" && FCM_ERROR_CODES.has(code)) return code;
  }
  // A 404 with no detail is the same answer in the status's own word.
  if (error?.status === "NOT_FOUND") return "UNREGISTERED";
  return undefined;
}

/**
 * What a failure means for the traversal.
 *
 * A refused credential or a wrong project is this CHANNEL's fault, which
 * another push channel does not share. A message the service will not take is
 * about the message. Throttled or down: the next channel.
 */
export function classifyFcmFailure(err: unknown): ChannelFailureClass {
  if (err instanceof ChannelSendError) return err.failureClass;
  const status = (err as { httpStatus?: unknown } | null)?.httpStatus;
  if (status === 401 || status === 403) return "retry_elsewhere";
  if (status === 429 || (typeof status === "number" && status >= 500)) return "retry_elsewhere";
  if (typeof status === "number" && status >= 400) return "terminal";
  // A timeout, a reset connection: this attempt, not this channel.
  return "retry_here";
}

const base64url = (value: string | Buffer): string => Buffer.from(value).toString("base64url");

/** The private key as a PEM, whether it was pasted with real line breaks or the file's `\n`. */
function pemOf(sealed: string): string {
  return decryptSecret(sealed).replace(/\\n/g, "\n").trim();
}

/** The signed assertion a service account exchanges for an access token (RFC 7523). */
function assertionFor(cfg: FcmConfig, now: number): string {
  const issuedAt = Math.floor(now / 1000);
  const unsigned = [
    base64url(JSON.stringify({ alg: "RS256", typ: "JWT" })),
    base64url(
      JSON.stringify({
        iss: cfg.clientEmail,
        scope: FCM_SCOPE,
        aud: FCM_TOKEN_URL,
        iat: issuedAt,
        exp: issuedAt + 3600,
      }),
    ),
  ].join(".");
  let signature: Buffer;
  try {
    signature = createSign("RSA-SHA256").update(unsigned).sign(pemOf(cfg.privateKey));
  } catch {
    // The cause is dropped: it can carry the key's own text.
    throw new BadRequestError({ messageKey: "notification.push_config_incomplete" });
  }
  return `${unsigned}.${base64url(signature)}`;
}

async function request(
  url: string,
  init: RequestInit,
): Promise<{ status: number; payload: unknown }> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch {
    throw new FcmError(null);
  }
  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    // A body that is not JSON says nothing more than the status does.
  }
  return { status: response.status, payload };
}

/** Access tokens in hand, by service account. Process memory only. */
const accessTokens = new Map<string, { token: string; expiresAt: number }>();

/** For a test, and for nothing else: forget every access token in hand. */
export function forgetFcmAccessTokens(): void {
  accessTokens.clear();
}

async function accessTokenFor(cfg: FcmConfig, now = Date.now()): Promise<string> {
  const held = accessTokens.get(cfg.clientEmail);
  if (held && held.expiresAt - TOKEN_MARGIN_MS > now) return held.token;

  const { status, payload } = await request(FCM_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: assertionFor(cfg, now),
    }).toString(),
  });
  const body = payload as { access_token?: unknown; expires_in?: unknown } | null;
  if (status !== 200 || typeof body?.access_token !== "string" || !body.access_token) {
    // A refused assertion is a 400 here; it is the credential, so it reads as one.
    throw new FcmError(status === 400 ? 401 : status);
  }
  const lifetime = Number(body.expires_in);
  accessTokens.set(cfg.clientEmail, {
    token: body.access_token,
    expiresAt: now + (Number.isFinite(lifetime) && lifetime > 0 ? lifetime : 3600) * 1000,
  });
  return body.access_token;
}

/** FCM's `data` is a map of strings; anything else is sent as its JSON. */
function stringMap(data: Record<string, unknown> | undefined): Record<string, string> | undefined {
  if (!data) return undefined;
  const entries = Object.entries(data).filter(([, value]) => value !== undefined && value !== null);
  if (entries.length === 0) return undefined;
  return Object.fromEntries(
    entries.map(([key, value]) => [key, typeof value === "string" ? value : JSON.stringify(value)]),
  );
}

async function sendToToken(
  cfg: FcmConfig,
  token: string,
  message: { title: string; body: string; data?: Record<string, unknown>; collapseKey?: string },
): Promise<void> {
  const { collapseKey } = message;
  const body = JSON.stringify({
    message: {
      token,
      notification: { title: message.title, body: message.body },
      ...(stringMap(message.data) ? { data: stringMap(message.data) } : {}),
      // One key, said to both platforms in their own words: Android folds by
      // `collapse_key`, and APNs by the `apns-collapse-id` header FCM passes on.
      ...(collapseKey !== undefined
        ? {
            android: { collapse_key: collapseKey },
            apns: { headers: { "apns-collapse-id": collapseKey } },
          }
        : {}),
    },
  });
  const url = `${FCM_API_BASE}/projects/${encodeURIComponent(cfg.projectId)}/messages:send`;
  const post = async () =>
    request(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${await accessTokenFor(cfg)}`,
        "Content-Type": "application/json",
      },
      body,
    });

  let answer = await post();
  if (answer.status === 401) {
    // The token in hand was revoked before its hour was up. Once, with a new one.
    accessTokens.delete(cfg.clientEmail);
    answer = await post();
  }
  if (answer.status === 200) return;
  throw new FcmError(answer.status, fcmCodeOf(answer.payload));
}

export const pushFcmProvider: NotificationChannelProvider = {
  type: "PUSH_FCM",
  labelKey: "notification.provider.push_fcm",
  kind: "push",
  renderContract: "push",
  configFields: CONFIG_FIELDS,
  limits: { maxAttempts: 2, ratePerWindow: 300, windowSeconds: 60 },
  // The send API reports acceptance and nothing after it. Whether the phone
  // showed the notification is known to the app, not to this server.
  receipts: "none",

  // Phones only. A person whose only device is a browser is another channel's.
  reaches: (to: string) => hasPushSubscription(to, FCM_TRANSPORT),

  async send(config: unknown, message: ChannelMessage): Promise<void> {
    if (message.shape !== "push") {
      throw new ChannelSendError(
        "terminal",
        `PUSH_FCM was handed a "${message.shape}" message; it renders the push contract`,
      );
    }
    const cfg = parseConfig(config);
    const devices = await listPushSubscriptions(message.to, FCM_TRANSPORT);
    if (devices.length === 0) {
      throw new ChannelSendError("terminal", "recipient has no registered push devices");
    }
    // Before the fan-out, so a refused credential is one failure and not one a phone.
    await accessTokenFor(cfg);

    const outcomes = await Promise.allSettled(
      devices.map(async (device) => {
        try {
          await sendToToken(cfg, device.endpoint, message);
          await markPushSubscriptionUsed(device.id, true);
        } catch (err) {
          if (err instanceof FcmError && err.code === "UNREGISTERED") {
            // The app is gone from that phone. Routine, and permanent.
            await deletePushSubscriptionByEndpoint(device.endpoint);
            return;
          }
          await markPushSubscriptionUsed(device.id, false);
          throw err;
        }
      }),
    );

    // One phone answering is a delivered notification: the person has been told.
    const failures = outcomes.filter(
      (outcome): outcome is PromiseRejectedResult => outcome.status === "rejected",
    );
    if (failures.length === devices.length) {
      const first: unknown = failures[0]?.reason;
      throw new ChannelSendError(
        classifyFcmFailure(first),
        `every push device failed (${devices.length})`,
        first,
      );
    }
  },

  /** An access token: free, sends nothing, and given only to a key the project accepts. */
  async verify(config: unknown): Promise<void> {
    const cfg = parseConfig(config);
    accessTokens.delete(cfg.clientEmail);
    await accessTokenFor(cfg);
  },

  classify: classifyFcmFailure,
};
