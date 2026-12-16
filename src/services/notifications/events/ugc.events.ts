import { defineNotificationEvent, type NotificationEventDefinition } from "./define.js";

/**
 * UGC events (M24). T24.3 introduces the ops alert fired when a post is
 * submitted for moderation; author-facing approve/reject events are added when
 * the moderation surface lands (T24.8).
 */
/**
 * A review's news is the reviews feature's, a comment's the comments' (M72
 * T72.9): one event carries both, told apart by the `kind` its producer passes.
 * An event without one is sent, which is the direction a producer that forgot
 * the variable should fail in.
 */
const ugcFeature = (context: Readonly<Record<string, unknown>>): string | undefined =>
  context.kind === "review" ? "reviews" : context.kind === "comment" ? "comments" : undefined;

export const ugcEvents: NotificationEventDefinition[] = [
  defineNotificationEvent({
    key: "ugc.submitted.ops",
    label: "New UGC submitted (ops)",
    description: "Alerts the moderation inbox that a review/comment awaits (or auto-published).",
    audience: { admin: true },
    group: "ops_inbox",
    feature: ugcFeature,
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["kind", "entryTitle", "status", "author"],
    defaults: {
      subject: "New {{kind}} on {{entryTitle}} — {{status}}",
      body: "<p>A new {{kind}} on <strong>{{entryTitle}}</strong> is {{status}} (by {{author}}).</p>",
    },
  }),
  defineNotificationEvent({
    key: "ugc.approved",
    label: "Your post was approved",
    description: "Tells the author their review/comment is now public.",
    audience: { user: true },
    group: "community",
    feature: ugcFeature,
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["kind", "entryTitle"],
    defaults: {
      subject: "Your {{kind}} on {{entryTitle}} is now live",
      body: "<p>Thanks! Your {{kind}} on <strong>{{entryTitle}}</strong> has been approved and is now visible.</p>",
    },
  }),
  defineNotificationEvent({
    key: "ugc.rejected",
    label: "Your post was not published",
    description: "Tells the author their review/comment was rejected.",
    audience: { user: true },
    group: "community",
    feature: ugcFeature,
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["kind", "entryTitle", "note"],
    defaults: {
      subject: "Your {{kind}} on {{entryTitle}} was not published",
      body: "<p>Your {{kind}} on <strong>{{entryTitle}}</strong> wasn't published.</p><p>{{note}}</p>",
    },
  }),
  defineNotificationEvent({
    key: "ugc.replied",
    label: "An official reply to your post",
    description: "Tells a post's author that an official/admin reply was posted.",
    audience: { user: true },
    group: "community",
    feature: ugcFeature,
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["kind", "entryTitle"],
    defaults: {
      subject: "You have an official reply on {{entryTitle}}",
      body: "<p>An official reply was posted to your comment on <strong>{{entryTitle}}</strong>.</p>",
    },
  }),
  defineNotificationEvent({
    key: "profile.approved",
    label: "Your public profile was approved",
    description: "Tells the user their public profile is now live.",
    audience: { user: true },
    group: "community",
    feature: "public_profiles",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["handle"],
    defaults: {
      subject: "Your public profile is now live",
      body: "<p>Your public profile <strong>@{{handle}}</strong> has been approved and is now visible.</p>",
    },
  }),
  defineNotificationEvent({
    key: "profile.rejected",
    label: "Your public profile was not approved",
    description: "Tells the user their public profile was rejected.",
    audience: { user: true },
    group: "community",
    feature: "public_profiles",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["note"],
    defaults: {
      subject: "Your public profile needs changes",
      body: "<p>Your public profile wasn't approved.</p><p>{{note}}</p>",
    },
  }),
  defineNotificationEvent({
    key: "ugc.reported.ops",
    label: "UGC auto-held after reports (ops)",
    description: "Alerts moderation that a post crossed the community-report threshold.",
    audience: { admin: true },
    group: "ops_inbox",
    feature: ugcFeature,
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["kind", "postId", "reportCount"],
    defaults: {
      subject: "A post was auto-held after {{reportCount}} reports",
      body: "<p>Post {{postId}} was auto-held for re-moderation after {{reportCount}} community reports.</p>",
    },
  }),
];
