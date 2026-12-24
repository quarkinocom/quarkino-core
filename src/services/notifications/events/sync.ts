import { DEFAULT_SMS_FORM } from "../render/contracts.js";
import { prisma } from "../../../database/prisma.js";
import type { PrismaClient } from "../../../generated/prisma/client.js";
import type { NotificationAudience } from "../../../generated/prisma/enums.js";
import { FALLBACK_LOCALE } from "../../../i18n/locales.js";
import { everyNotificationEvent } from "./registry.js";
import type { ResolvedNotificationEventDefinition } from "./define.js";

/** Minimal client surface the sync needs — satisfied by the app + seed clients. */
type SyncClient = Pick<
  PrismaClient,
  "notificationEvent" | "notificationEventChannel" | "notificationTemplate"
>;

function audiencesFor(def: ResolvedNotificationEventDefinition): NotificationAudience[] {
  const list: NotificationAudience[] = [];
  if (def.audience.user) list.push("USER");
  if (def.audience.admin) list.push("ADMIN");
  return list;
}

/**
 * Mirrors the code event registry into the database. Idempotent and safe to run
 * on every boot / seed:
 *   - upserts each NotificationEvent (preserving admin-set `isEnabled`);
 *   - ensures a routing row per (event × channel × targeted audience), without
 *     touching an admin's enable/config binding on an existing one;
 *   - ensures a template row per the same tuple — created from the definition
 *     default, and refreshed to the current default ONLY while un-customized, so
 *     copy improvements propagate but an admin edit is never clobbered.
 */
export async function syncNotificationEvents(client: SyncClient = prisma): Promise<void> {
  for (const def of everyNotificationEvent()) {
    await client.notificationEvent.upsert({
      where: { key: def.key },
      create: {
        key: def.key,
        label: def.label,
        description: def.description ?? null,
        audienceUser: !!def.audience.user,
        audienceAdmin: !!def.audience.admin,
        // On create only, like `isEnabled`: an operator's choice wins.
        smsForm: def.smsForm ?? DEFAULT_SMS_FORM,
      },
      // Note: `isEnabled` is intentionally NOT updated — an admin toggle wins.
      update: {
        label: def.label,
        description: def.description ?? null,
        audienceUser: !!def.audience.user,
        audienceAdmin: !!def.audience.admin,
      },
    });

    for (const channelKind of def.channels) {
      for (const audience of audiencesFor(def)) {
        // Position 0 is the PRIMARY step of the route (M41 T41.2a). A sync only
        // ever ensures the primary exists; the fallbacks after it are an
        // operator's configuration and are never invented by a re-sync.
        await client.notificationEventChannel.upsert({
          where: {
            eventKey_channelKind_audience_position: {
              eventKey: def.key,
              channelKind,
              audience,
              position: 0,
            },
          },
          // A kind the event seeds off is created off, as the install's
          // reference data does (`routedOffByDefault`): a metered text per
          // order is the operator's choice, never this sync's.
          create: {
            eventKey: def.key,
            channelKind,
            audience,
            position: 0,
            isEnabled: !(def.routedOffByDefault ?? []).includes(channelKind),
          },
          update: {}, // never touch an admin's enable/binding
        });

        // The code registry is the fallback-locale (en) source of truth: sync
        // seeds/refreshes ONLY the en row. Translated (e.g. fa) rows are added by
        // admins / the fa seed and are never touched here (M27 T27.11).
        const existing = await client.notificationTemplate.findUnique({
          where: {
            eventKey_channelKind_audience_locale: {
              eventKey: def.key,
              channelKind,
              audience,
              locale: FALLBACK_LOCALE,
            },
          },
        });
        // An event's copy per KIND: its inbox line is not its email (M41
        // T41.1d). A kind with no override gets the shared default.
        const copy = def.defaultsByKind?.[channelKind] ?? def.defaults;
        if (!existing) {
          await client.notificationTemplate.create({
            data: {
              eventKey: def.key,
              channelKind,
              audience,
              locale: FALLBACK_LOCALE,
              subject: copy.subject,
              body: copy.body,
            },
          });
        } else if (!existing.isCustomized) {
          await client.notificationTemplate.update({
            where: { id: existing.id },
            data: { subject: copy.subject, body: copy.body },
          });
        }
      }
    }
  }
}
