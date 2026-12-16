import { definePreference, type PreferenceDefinition } from "./define.js";

/**
 * What a person may choose to stop hearing about (M34 T34.6a).
 *
 * Two of them, and both are real: each names events that exist and that a
 * reasonable person would switch off. A registry seeded with plausible-sounding
 * preferences nothing consults would be the same mistake as a settings table
 * full of keys no code reads — it looks like a feature and answers nothing.
 *
 * What is NOT here is as much of the design as what is. Receipts, security
 * notices, case progress, wallet movements and anything addressed to an ops
 * inbox are unsilenceable by construction, and `silenceable.ts` refuses them
 * with a reason rather than trusting this file to have been careful.
 *
 * Each belongs to the module whose events it silences, and reaches the
 * registry through that module's manifest (`contributes.preferences`, M72
 * T72.1): with commerce off there is no order to hear about, and no switch.
 * `notificationPreferences` is every one of them, which the registry answers
 * from where nothing was composed.
 */
export const orderUpdatesPreference: PreferenceDefinition = definePreference({
  key: "notifications.order_updates",
  type: "boolean",
  // On, because a parcel that moves without telling anybody is the complaint
  // this notification exists to prevent. Off is a choice somebody makes after
  // the third email about one delivery.
  default: true,
  labelKey: "account.preference.order_updates",
  descriptionKey: "account.preference.order_updates_hint",
  // The PROGRESS of a delivery, and nothing that moves money. The receipt,
  // the cancellation and the cooling-off notice are protected — turning off
  // "where is my parcel" must not also turn off "you were charged".
  silences: [
    "order.state_changed",
    "order.handed_to_courier",
    "order.shipped",
    "order.out_for_delivery",
    "order.delivered",
  ],
});

export const communityRepliesPreference: PreferenceDefinition = definePreference({
  key: "notifications.community_replies",
  type: "boolean",
  default: true,
  labelKey: "account.preference.community_replies",
  descriptionKey: "account.preference.community_replies_hint",
  // Somebody who leaves a lot of reviews gets a lot of these. Moderation
  // outcomes belong with them: they are all "something happened to a thing
  // you posted", which is one decision rather than three.
  silences: ["ugc.replied", "ugc.approved", "ugc.rejected"],
});

export const notificationPreferences: readonly PreferenceDefinition[] = [
  orderUpdatesPreference,
  communityRepliesPreference,
];
