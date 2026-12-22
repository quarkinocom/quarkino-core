import { defineNotificationEvent, type NotificationEventDefinition } from "./define.js";

/**
 * What a broadcast is sent AS (M81 T81.17).
 *
 * A broadcast is one message because an operator decided, and it has a class
 * the operator chooses with no default (Q81.4). Each class is an event here,
 * for the three things an event already decides and a broadcast must not
 * decide a second way:
 *
 * - **its group**, so a person switches announcements off per channel on the
 *   screen where they switch everything else, and so neither class can be
 *   mandatory: `groups.test.ts` pins the mandatory set, and a broadcast is in
 *   none of its groups;
 * - **`transactional`**, so `marketing` asks consent and carries the way out
 *   by the rule every non-transactional event is held to, and `service` does
 *   not ask;
 * - **its copy**, per kind and per locale. The operator's text is the
 *   variable `text` (and `subject`, where the kind has a title), sent as
 *   written: a value, never markup. What surrounds it, the unsubscribe line
 *   of a marketing message first of all, is this copy, which an operator
 *   translates once in the template editor and no broadcast can leave out.
 *
 * The routes an event has are NOT read: a broadcast names its channel. An
 * event switched off refuses the broadcasts of its class.
 */
export const BROADCAST_SERVICE_EVENT = "broadcasts.service";
export const BROADCAST_MARKETING_EVENT = "broadcasts.marketing";
export const BROADCAST_FINISHED_EVENT = "broadcasts.finished";
export const BROADCAST_FAILED_EVENT = "broadcasts.failed";

const EVERY_KIND = ["email", "inbox", "sms", "push", "chat"] as const;

export const broadcastEvents: NotificationEventDefinition[] = [
  defineNotificationEvent({
    key: BROADCAST_SERVICE_EVENT,
    label: "Announcement (service)",
    description:
      "What a broadcast of class `service` is sent as: an announcement about the service a " +
      "person already uses. No consent is asked; a person may still switch the group off. " +
      "The copy is the frame around the operator's text (`{{text}}`). A broadcast names its " +
      "own channel, so this event's routes are not read.",
    audience: { user: true },
    group: "account_updates",
    transactional: true,
    channels: [...EVERY_KIND],
    smsForm: "text",
    variables: ["subject", "text"],
    defaults: { subject: "{{subject}}", body: "<p>{{text}}</p>" },
    defaultsByKind: {
      inbox: { subject: "{{subject}}", body: "{{text}}" },
      push: { subject: "{{subject}}", body: "{{text}}" },
      sms: { subject: "{{siteName}}", body: "{{text}}" },
      chat: { subject: "{{siteName}}", body: "{{text}}" },
    },
  }),
  defineNotificationEvent({
    key: BROADCAST_MARKETING_EVENT,
    label: "Announcement (marketing)",
    description:
      "What a broadcast of class `marketing` is sent as. It reaches only a person whose " +
      "marketing consent is recorded, and every message carries the link that withdraws it: " +
      "the copy must render `{{unsubscribeUrl}}`, and a locale whose copy does not is not " +
      "sent. A broadcast names its own channel, so this event's routes are not read.",
    audience: { user: true },
    group: "marketing",
    transactional: false,
    channels: [...EVERY_KIND],
    smsForm: "text",
    variables: ["subject", "text", "unsubscribeUrl"],
    defaults: {
      subject: "{{subject}}",
      body: '<p>{{text}}</p><p><small><a href="{{unsubscribeUrl}}">Unsubscribe</a></small></p>',
    },
    defaultsByKind: {
      inbox: { subject: "{{subject}}", body: "{{text}} Unsubscribe: {{unsubscribeUrl}}" },
      push: { subject: "{{subject}}", body: "{{text}} Unsubscribe: {{unsubscribeUrl}}" },
      sms: { subject: "{{siteName}}", body: "{{text}} Unsubscribe: {{unsubscribeUrl}}" },
      chat: { subject: "{{siteName}}", body: "{{text}}\n\nUnsubscribe: {{unsubscribeUrl}}" },
    },
  }),
  defineNotificationEvent({
    key: BROADCAST_FINISHED_EVENT,
    label: "A broadcast finished",
    description:
      "To the operator who sent a broadcast, when its last delivery has settled: how many it " +
      "reached, how many failed and how many were passed over. Addressed to that operator " +
      "alone, never to the instance's ops recipients.",
    audience: { admin: true },
    group: "ops_platform",
    transactional: true,
    channels: ["email", "inbox"],
    variables: ["title", "total", "sent", "failed", "skipped", "broadcastId"],
    inboxData: ["broadcastId"],
    defaults: {
      subject: "Broadcast finished: {{title}}",
      body:
        "<p>The broadcast “{{title}}” has finished.</p>" +
        "<p>Of {{total}} people: {{sent}} sent, {{failed}} failed, {{skipped}} passed over.</p>",
    },
    defaultsByKind: {
      inbox: {
        subject: "Broadcast finished: {{title}}",
        body: "{{sent}} of {{total}} sent, {{failed}} failed, {{skipped}} passed over.",
      },
    },
  }),
  defineNotificationEvent({
    key: BROADCAST_FAILED_EVENT,
    label: "A broadcast could not be sent",
    description:
      "To the operator who sent a broadcast, when its fan-out gave up after repeated errors " +
      "(F-539): what had been written is still sent, the rest is not, and the broadcast can be " +
      "cancelled to stop the deliveries still waiting. Addressed to that operator alone.",
    audience: { admin: true },
    group: "ops_platform",
    transactional: true,
    channels: ["email", "inbox"],
    variables: ["title", "total", "sent", "failed", "skipped", "broadcastId"],
    inboxData: ["broadcastId"],
    defaults: {
      subject: "Broadcast stopped: {{title}}",
      body:
        "<p>The broadcast “{{title}}” stopped before it reached everyone.</p>" +
        "<p>So far: {{sent}} sent, {{failed}} failed, {{skipped}} passed over, of {{total}} written. " +
        "Open the broadcast to see why, and cancel it to stop what still waits.</p>",
    },
    defaultsByKind: {
      inbox: {
        subject: "Broadcast stopped: {{title}}",
        body: "{{sent}} of {{total}} sent so far; the rest was not written. Cancel it to stop what waits.",
      },
    },
  }),
];
