import * as webpush from "web-push";
import { decryptSecret } from "../../../lib/crypto/secret-box.js";
import { BadRequestError } from "../../../utils/app-error.js";
import {
  hasPushSubscription,
  listPushSubscriptions,
  deletePushSubscriptionByEndpoint,
  markPushSubscriptionUsed,
} from "../../../repositories/notifications/notification.repository.js";
import {
  ChannelSendError,
  type ChannelConfigField,
  type ChannelFailureClass,
  type ChannelMessage,
  type NotificationChannelProvider,
} from "./types.js";

/**
 * Web push over VAPID (M41 T41.1f) — the second non-email plugin, and the one
 * that addresses a DEVICE rather than a person.
 *
 * The precedent has a `BrowserDriver` beside its SMTP and SMS ones, which is
 * the argument that this belongs in the same abstraction rather than in a
 * feature of its own. What makes it different from every other plugin is the
 * fan-out: `to` is a user id, and one notification reaches every browser that
 * person registered.
 *
 * ## One delivery, several attempts
 *
 * Fan-out across devices and fallback across providers are two multiplications
 * over the same delivery row, and the record shape was decided once in T41.2b:
 * the delivery is the LOGICAL notification and attempts sit beneath it. So a
 * person with four browsers gets one delivery and four attempts, distinguished
 * by `deviceRef` — not four deliveries, which would break dedupe and make
 * "how many notifications did we send" count browsers.
 *
 * ## A rejected subscription is removed, not retried
 *
 * The push service answers 404 or 410 when a subscription is gone — the browser
 * was uninstalled, the person cleared their site data, the service retired it.
 * That is permanent and the row is deleted. Retrying it forever is how a table
 * of dead endpoints becomes most of the sending budget.
 */

/** The transport of the rows this provider sends to. */
export const WEBPUSH_TRANSPORT = "webpush";

const CONFIG_FIELDS: readonly ChannelConfigField[] = [
  {
    name: "subject",
    labelKey: "notification.config.vapid_subject",
    type: "string",
    required: true,
    // The push service requires a contact it can reach if the instance
    // misbehaves. A URL or a mailto:, per RFC 8292.
    pattern: /^(mailto:|https?:\/\/)/,
    patternMessageKey: "notification.config.pattern.vapid_subject",
  },
  {
    name: "publicKey",
    labelKey: "notification.config.vapid_public_key",
    type: "string",
    required: true,
  },
  {
    name: "privateKey",
    labelKey: "notification.config.vapid_private_key",
    type: "string",
    required: true,
    secret: true,
  },
];

interface PushConfig {
  subject: string;
  publicKey: string;
  privateKey: string;
}

function parseConfig(config: unknown): PushConfig {
  if (typeof config !== "object" || config === null) {
    throw new BadRequestError({ messageKey: "notification.push_config_incomplete" });
  }
  const c = config as Record<string, unknown>;
  const subject = typeof c.subject === "string" ? c.subject.trim() : "";
  const publicKey = typeof c.publicKey === "string" ? c.publicKey.trim() : "";
  const privateKey = typeof c.privateKey === "string" ? c.privateKey : "";
  if (!subject || !publicKey || !privateKey) {
    // Echoes no value — the private key must not reach an error message.
    throw new BadRequestError({ messageKey: "notification.push_config_incomplete" });
  }
  return { subject, publicKey, privateKey };
}

/**
 * The push service's answer, classified.
 *
 * 404 and 410 are handled before this — the subscription is deleted rather than
 * classified, because there is nothing to retry and nothing to fall back to.
 */
export function classifyPushFailure(err: unknown): ChannelFailureClass {
  if (err instanceof ChannelSendError) return err.failureClass;
  const status = (err as { statusCode?: unknown } | null)?.statusCode;
  if (typeof status === "number") {
    if (status === 429 || status >= 500) return "retry_elsewhere";
    // 401/403 is the instance's VAPID keypair being wrong for this service,
    // which a second push channel with its own keypair might not share.
    if (status === 401 || status === 403) return "retry_elsewhere";
    if (status === 413) return "terminal"; // payload too large — resending will not shrink it
    if (status >= 400) return "terminal";
  }
  return "retry_here";
}

/** A subscription the push service says is gone. Permanent, so the row goes. */
function isGone(err: unknown): boolean {
  const status = (err as { statusCode?: unknown } | null)?.statusCode;
  return status === 404 || status === 410;
}

export const pushProvider: NotificationChannelProvider = {
  type: "WEB_PUSH",
  labelKey: "notification.provider.web_push",
  kind: "push",
  renderContract: "push",
  configFields: CONFIG_FIELDS,
  limits: { maxAttempts: 2, ratePerWindow: 300, windowSeconds: 60 },
  // Web push has no delivery receipt in the protocol. The push service's 201
  // means it accepted the message for a subscription; whether the browser ever
  // ran the service worker is not reported back, by design. What IS reported —
  // 404/410 for a dead subscription — is handled at send time by deleting the
  // row, which is a different fact from "this notification did not arrive".
  receipts: "none",

  // Browsers only. A person whose only device is a phone's app is another
  // channel's to reach (M80, #1372).
  reaches: (to: string) => hasPushSubscription(to, WEBPUSH_TRANSPORT),

  async send(config: unknown, message: ChannelMessage): Promise<void> {
    if (message.shape !== "push") {
      throw new ChannelSendError(
        "terminal",
        `WEB_PUSH was handed a "${message.shape}" message; it renders the push contract`,
      );
    }
    const cfg = parseConfig(config);
    const devices = await listPushSubscriptions(message.to, WEBPUSH_TRANSPORT);
    if (devices.length === 0) {
      // Not an error: somebody with no registered browser has nowhere to be
      // pushed. The delivery records the reason rather than failing (AC5).
      throw new ChannelSendError("terminal", "recipient has no registered push devices");
    }

    const options = {
      vapidDetails: {
        subject: cfg.subject,
        publicKey: cfg.publicKey,
        privateKey: decryptSecret(cfg.privateKey),
      },
      TTL: 60 * 60 * 24,
    };
    const payload = JSON.stringify({
      title: message.title,
      body: message.body,
      ...(message.data ? { data: message.data } : {}),
      // The page's service worker passes it to `showNotification` as `tag`:
      // a newer notification with the same tag replaces the one shown.
      ...(message.collapseKey !== undefined ? { tag: message.collapseKey } : {}),
    });

    const outcomes = await Promise.allSettled(
      devices.map(async (device) => {
        try {
          // A browser's row always has both; the columns are nullable for
          // the transports that have none.
          const { p256dh, auth } = device;
          if (!p256dh || !auth) {
            throw new ChannelSendError("terminal", "a browser's subscription has no keys");
          }
          await webpush.sendNotification(
            {
              endpoint: device.endpoint,
              keys: { p256dh: decryptSecret(p256dh), auth: decryptSecret(auth) },
            },
            payload,
            options,
          );
          await markPushSubscriptionUsed(device.id, true);
          return "received" as const;
        } catch (err) {
          if (isGone(err)) {
            // Pruned silently — a retired subscription is routine, and an ops
            // notice per dead browser would be noise rather than signal.
            await deletePushSubscriptionByEndpoint(device.endpoint);
            return "gone" as const;
          }
          await markPushSubscriptionUsed(device.id, false);
          throw err;
        }
      }),
    );

    // One device answering is a delivered notification: the person has been
    // told. Failing the whole delivery because their old laptop's browser is
    // unreachable would be wrong, and would retry the ones that worked.
    //
    // A device the service says is gone received nothing, though (F-242): it
    // is pruned, and it is not a delivery. When no device received it, the
    // push did not arrive and is not recorded as sent.
    const received = outcomes.filter(
      (outcome) => outcome.status === "fulfilled" && outcome.value === "received",
    ).length;
    if (received === 0) {
      const failures = outcomes.filter(
        (outcome): outcome is PromiseRejectedResult => outcome.status === "rejected",
      );
      const first: unknown = failures[0]?.reason;
      if (failures.length === 0) {
        throw new ChannelSendError("terminal", `every push device was gone (${devices.length})`);
      }
      throw new ChannelSendError(
        classifyPushFailure(first),
        `every push device failed or was gone (${devices.length})`,
        first,
      );
    }
  },

  /**
   * Prove the keypair without sending anything.
   *
   * `generateVAPIDKeys` is not the check — that would prove nothing about the
   * stored pair. Building the auth header is: it fails exactly when the private
   * key is malformed or does not match the public one, and it reaches no
   * external service, so an operator can press "test" as often as they like.
   */
  verify(config: unknown): Promise<void> {
    const cfg = parseConfig(config);
    webpush.getVapidHeaders(
      "https://push.example.com",
      cfg.subject,
      cfg.publicKey,
      decryptSecret(cfg.privateKey),
      "aes128gcm",
    );
    // Synchronous: nothing here reaches the network, which is the point.
    return Promise.resolve();
  },

  classify: classifyPushFailure,
};
