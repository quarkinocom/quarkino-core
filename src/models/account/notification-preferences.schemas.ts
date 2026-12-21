import { CHANNEL_KINDS } from "../../services/notifications/channels/kinds.js";
import { CADENCES } from "../../services/account/notification-preferences.service.js";
import { NOTIFICATION_GROUP_KEYS } from "../../services/notifications/events/groups.js";

/**
 * The per-group, per-channel preference surface (M51 T51.2b, #341).
 *
 * The group keys and channel kinds are enumerated from their registries rather
 * than restated, so a group added in a later milestone appears in the schema
 * without anybody remembering to widen it — and one that is retired stops being
 * accepted on the same day it stops existing.
 */

const channelPreferenceSchema = {
  type: "object",
  required: ["channelKind", "enabled", "cadence", "windowMinutes", "isDefault"],
  properties: {
    channelKind: { type: "string", enum: CHANNEL_KINDS },
    enabled: { type: "boolean" },
    /// Null when this person has chosen nothing, in which case the instance's
    /// own batching applies and `windowMinutes` says what it is (M51 D51.10).
    cadence: { type: ["string", "null"], enum: [...CADENCES, null] },
    /// How long a message waits on this channel. Null is "sent immediately".
    windowMinutes: { type: ["integer", "null"], minimum: 1 },
    /// True when nothing is stored and this is the declared default — so a
    /// client can show "not set" rather than implying a decision nobody made.
    isDefault: { type: "boolean" },
  },
  additionalProperties: false,
} as const;

const groupPreferenceSchema = {
  type: "object",
  required: ["key", "label", "description", "mandatory", "marketing", "channels"],
  properties: {
    key: { type: "string", enum: NOTIFICATION_GROUP_KEYS },
    label: { type: "string" },
    description: { type: "string" },
    mandatory: { type: "boolean" },
    mandatoryReason: { type: ["string", "null"] },
    marketing: { type: "boolean" },
    consent: {
      type: ["string", "null"],
      enum: ["granted", "pending", "none", null],
      description:
        "A marketing group only: whether the person's consent is recorded, asked for and " +
        "awaiting their confirmation, or absent. The switch is their decision; this is what the " +
        "send path honours.",
    },
    digestWindowMinutes: { type: ["integer", "null"] },
    channels: { type: "array", items: channelPreferenceSchema },
  },
  additionalProperties: false,
} as const;

/**
 * Open and click tracking, as the person sees it (M51 T51.4c, D51.3.3).
 *
 * A separate object rather than a nineteenth group: it is not a category of
 * message, it is whether we watch what somebody does with the messages they
 * already agreed to receive — a different question, and one that would be lost
 * among eighteen switches about content.
 */
const trackingPreferenceSchema = {
  type: "object",
  required: ["enabled"],
  properties: { enabled: { type: "boolean" } },
  additionalProperties: false,
} as const;

export const notificationPreferencesResponseSchema = {
  type: "object",
  required: ["groups", "tracking"],
  properties: {
    groups: { type: "array", items: groupPreferenceSchema },
    tracking: trackingPreferenceSchema,
  },
} as const;

/**
 * The write.
 *
 * A LIST of decisions rather than a nested object keyed by group, because the
 * client sends what changed and a nested shape invites sending the whole tree
 * back — which is how a screen that never rendered a group ends up writing its
 * default over somebody's answer.
 */
export const updateNotificationPreferencesBodySchema = {
  type: "object",
  // Neither half is required on its own: a client changing only the tracking
  // switch should not have to resend eighteen groups it did not touch, and one
  // changing a group should not have to restate a decision about tracking.
  anyOf: [{ required: ["preferences"] }, { required: ["tracking"] }],
  properties: {
    tracking: trackingPreferenceSchema,
    preferences: {
      type: "array",
      minItems: 1,
      maxItems: 200,
      items: {
        type: "object",
        required: ["groupKey", "channelKind"],
        properties: {
          groupKey: { type: "string", enum: NOTIFICATION_GROUP_KEYS },
          channelKind: { type: "string", enum: CHANNEL_KINDS },
          enabled: { type: "boolean" },
          cadence: { type: "string", enum: CADENCES },
        },
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
} as const;

export interface UpdateNotificationPreferencesBody {
  preferences?: Array<{
    groupKey: string;
    channelKind: string;
    enabled?: boolean;
    cadence?: string;
  }>;
  tracking?: { enabled: boolean };
}
