import { defineNotificationEvent, type NotificationEventDefinition } from "./define.js";

/**
 * Internal collaboration (M51 T51.7a, #228).
 *
 * One event, and it is a disclosure surface: it tells somebody that a record
 * exists and quotes part of what a colleague said about it. Which is why the
 * producer resolves its recipient through `remarks/mentions.ts`, where the
 * mentioned operator's own read of the record is checked before their address
 * is ever handed to `notify()`.
 */
export const remarkEvents: NotificationEventDefinition[] = [
  defineNotificationEvent({
    key: "remark.mention",
    label: "You were mentioned in a note",
    description:
      "A colleague wrote @you in an internal remark on a record you can read. Carries a reference " +
      "and a short excerpt, never the whole note (#228 AC9).",
    audience: { admin: true },
    group: "ops_collaboration",
    transactional: true,
    channels: ["EMAIL_SMTP", "INBOX"],
    variables: ["author", "targetType", "targetId", "excerpt", "remarkId"],
    // What travels into the inbox row: enough to link to the record and the
    // note, and no more of the note than the excerpt already carries.
    inboxData: ["targetType", "targetId", "remarkId"],
    defaults: {
      subject: "{{author}} mentioned you in a note on a {{targetType}}",
      body:
        "<p><strong>{{author}}</strong> mentioned you in an internal note on a " +
        "{{targetType}}.</p><blockquote>{{excerpt}}</blockquote>",
    },
  }),
];
