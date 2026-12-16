import { defineFeature } from "./define.js";
import type { FeatureDefinition } from "./types.js";

/**
 * Security + back-office platform features. `two_factor` gates new enrolment,
 * and only that (M72 T72.9): the four routes that start a TOTP secret or a
 * passkey answer 404 while it is off, and a factor somebody already has goes
 * on protecting them at sign-in and stays theirs to replace and remove. A
 * switch that stripped every account's second factor at once is the first one
 * an attacker holding the panel would throw. The toggle service also refuses
 * to disable it while an admin role's policy = `required` (T23.2). The admin-UX
 * features (global search, saved views, bulk actions, dashboard widgets) let a
 * lean instance drop the M19/M21 conveniences it doesn't want.
 *
 * `scheduled_exports`, `sms_notifications`, `web_push_notifications` and
 * `chat_notifications` are enforced below any route group, each where its
 * work is: the export schedule service, and `CHANNEL_KIND_FEATURE`
 * (`notifications/channels/kinds.ts`) for the three channel kinds, read by every path a message of the kind can take.
 * `test/endpoint/_meta/feature-gates.test.ts` names each site.
 */
export const platformFeatures: FeatureDefinition[] = [
  defineFeature({
    key: "two_factor",
    label: "Two-factor authentication",
    description: "TOTP + passkeys, recovery codes, trusted devices and step-up re-auth.",
    group: "security",
    defaultEnabled: true,
    capability: null,
    public: true,
  }),
  defineFeature({
    key: "admin_search",
    label: "Global admin search",
    description: "The cross-resource back-office search (distinct from public search).",
    group: "platform",
    defaultEnabled: true,
    capability: null,
  }),
  defineFeature({
    key: "saved_views",
    label: "Saved views",
    description: "Per-admin, per-resource list presets with sharing.",
    group: "platform",
    defaultEnabled: true,
    capability: null,
  }),
  defineFeature({
    key: "bulk_actions",
    label: "Bulk actions",
    description: "Batch a capability-gated action across records.",
    group: "platform",
    defaultEnabled: true,
    capability: null,
  }),
  defineFeature({
    key: "dashboard_widgets",
    label: "Admin dashboard",
    description: "The customizable per-admin widget dashboard.",
    group: "platform",
    defaultEnabled: true,
    capability: null,
  }),
  // --- M57 T57.10: the kill switch over files leaving the building -----------
  //
  // OFF by default, and not out of caution. A destination that exists is not a
  // destination that is allowed to be delivered to — the same reasoning as the
  // metered channels below, applied to a surface that sends real data outside
  // the system unattended. Turning it on is a decision somebody makes.
  //
  // The switch is not silent (AC11): with it off, creating a schedule is
  // refused naming the feature, and the sweep reports that it did nothing and
  // why, rather than finding nothing due.
  defineFeature({
    key: "scheduled_exports",
    label: "Scheduled exports to an external destination",
    description:
      "Recurring exports delivered to S3-compatible storage outside this system. Off until " +
      "somebody decides otherwise: it is the largest disclosure surface here.",
    group: "platform",
    defaultEnabled: false,
    capability: null,
  }),
  // --- M41: the channels that cost money ------------------------------------
  //
  // Off by default, both of them, and not out of caution: a channel that exists
  // is not a channel that is allowed to spend. Turning one on is a decision
  // somebody makes after a contract exists, and until then the kind is not
  // offered on the admin channel screen at all.
  defineFeature({
    key: "sms_notifications",
    label: "SMS notifications",
    description:
      "Deliver notifications by SMS through a configured gateway. Metered: every message costs, and the usage ledger and rate alerts apply.",
    group: "notifications",
    defaultEnabled: false,
    capability: null,
  }),
  defineFeature({
    key: "web_push_notifications",
    label: "Push notifications (browsers and phone apps)",
    description:
      "Deliver notifications to a person's registered browsers and phone apps. Adds a device-registration surface to the account API.",
    group: "notifications",
    defaultEnabled: false,
    capability: null,
  }),
  // A message in a chat with a bot (M81 T81.15). Off by default, as the two
  // kinds above are: a bot is configured after somebody decided it may speak.
  // The kernel ships no provider of the kind; a module brings one.
  defineFeature({
    key: "chat_notifications",
    label: "Chat notifications",
    description:
      "Deliver notifications as messages in a chat with a bot, to a person the messenger's provider knows. Needs a module that brings a chat provider.",
    group: "notifications",
    defaultEnabled: false,
    capability: null,
  }),
  // The real-time layer (M81 T81.2). On by default: it costs nothing while no
  // kind is declared, and each kind may have a switch of its own. Off, nothing
  // is published and the transports answer 404; every client falls back to
  // reading the API, which stays the source of truth.
  defineFeature({
    key: "realtime",
    label: "Live updates",
    description:
      "Push events to connected clients as they happen (Server-Sent Events and WebSocket), and let a client resume what it missed. Off, clients read the API instead.",
    group: "platform",
    defaultEnabled: true,
    capability: null,
  }),
  // Outbound webhooks (#1246). Off by default: an instance that subscribes no
  // URL has nothing to send, and switching it on is the decision to let this
  // server call outside systems. Off, the admin routes answer 404, the
  // dispatcher writes no delivery, and a delivery already queued is not sent.
  defineFeature({
    key: "webhooks",
    label: "Outbound webhooks",
    description:
      "Tell outside systems of the instance's events: a URL subscribed to domain events is sent each one, signed, and retried for about three days.",
    group: "platform",
    defaultEnabled: false,
    capability: null,
  }),
];
