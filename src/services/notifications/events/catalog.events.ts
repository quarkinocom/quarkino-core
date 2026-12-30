import { defineNotificationEvent, type NotificationEventDefinition } from "./define.js";

/**
 * What a person's own list tells them (M55 T55.5, #556, D-6, D-7).
 *
 * Its own file rather than two more entries in `inventory.events.ts`, on that
 * file's own precedent: the distinction that matters is the PROMISE, not the
 * subject. A waitlist entry is a rationed promise about one unit, made to
 * somebody who asked in as many words. A favourite is a list somebody keeps,
 * and until now it produced nothing at all.
 *
 * Both are `transactional: true` and live in `watchlist`, whose `marketing` is
 * `false`. Those two must agree or `groups.test.ts` fails naming the event —
 * they are two statements of one fact, read at different times by different
 * code, and #671 is what a disagreement costs.
 *
 * `inboxData` is declared explicitly on both. Left off, the in-app inbox stores
 * whatever the render context happened to carry, which is how a template
 * variable added next year becomes a column of somebody's inbox nobody decided
 * to keep.
 */
export const catalogEvents: NotificationEventDefinition[] = [
  defineNotificationEvent({
    key: "catalog.favourite_price_drop",
    label: "A favourite got cheaper (customer)",
    description:
      "Sent to everybody who favourited a product whose price closed below the previous period's close. Close-to-close between days, so a price that dropped and recovered inside one day sends nothing (T55.5 AC4).",
    audience: { user: true },
    group: "watchlist",
    feature: "catalog",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: [
      "product",
      "formattedOldPrice",
      "formattedNewPrice",
      "oldPrice",
      "newPrice",
      "currency",
      "url",
    ],
    inboxData: ["product", "oldPrice", "newPrice", "currency", "url"],
    defaults: {
      subject: "{{product}} is now {{formattedNewPrice}}",
      body: '<p><strong>{{product}}</strong> is on your list, and it has come down from {{formattedOldPrice}} to <strong>{{formattedNewPrice}}</strong>.</p><p><a href="{{url}}">See it</a>.</p>',
    },
  }),
  defineNotificationEvent({
    key: "catalog.favourite_back_in_stock",
    label: "A favourite came back (customer)",
    description:
      "Sent to everybody who favourited a product that returned to stock — EXCEPT anyone holding a live waitlist entry on it, who gets the waitlist message instead (D-7). One person, two lists, exactly one message.",
    audience: { user: true },
    group: "watchlist",
    feature: "catalog",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["product", "url"],
    inboxData: ["product", "url"],
    defaults: {
      subject: "{{product}} is back",
      body: '<p><strong>{{product}}</strong> is on your list and it is available again.</p><p><a href="{{url}}">See it</a>.</p>',
    },
  }),
];
