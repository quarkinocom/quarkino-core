import { CHANNEL_KINDS, type ChannelKind } from "./channels/kinds.js";

/**
 * The settings that override a plugin's declared limits, per channel kind (F-543).
 *
 * The bare key is the override for every kind. `<key>_<kind>` is the override
 * for one kind (`notifications_channel_rate_per_window_chat`) and wins over the
 * bare one, so an instance whose bots are all Telegram's raises the `chat`
 * kind's rate without raising an SMS gateway's. Plain data, so the setting
 * declarations can name the keys without loading the sender.
 */
export const RATE_PER_WINDOW_KEY = "notifications_channel_rate_per_window";
export const RATE_WINDOW_SECONDS_KEY = "notifications_channel_rate_window_seconds";
export const MAX_ATTEMPTS_KEY = "notifications_channel_max_attempts";

export const CHANNEL_LIMIT_KEYS = [
  RATE_PER_WINDOW_KEY,
  RATE_WINDOW_SECONDS_KEY,
  MAX_ATTEMPTS_KEY,
] as const;

/** The key that overrides `key` for one kind. */
export const limitKeyForKind = (key: (typeof CHANNEL_LIMIT_KEYS)[number], kind: ChannelKind) =>
  `${key}_${kind}`;

/** Every per-kind key: three limits for each kind. */
export const KIND_LIMIT_KEYS: readonly string[] = CHANNEL_LIMIT_KEYS.flatMap((key) =>
  CHANNEL_KINDS.map((kind) => limitKeyForKind(key, kind)),
);
