import type { NotificationAudience } from "../../../generated/prisma/enums.js";
import {
  findAnyTemplate,
  findTemplate,
} from "../../../repositories/notifications/notification.repository.js";
import { BUILT_IN_COPY_LOCALE } from "../events/define.js";
import { getEventDefinition } from "../events/registry.js";
import type { ChannelKind } from "../channels/kinds.js";
import type { TemplateSource } from "./for-contract.js";

/**
 * The template a send uses, with ONE fallback chain (T41.1d, extracted at
 * M51 T51.3a).
 *
 *   recipient locale → default locale → any locale → the event's built-in
 *   default → null, which the caller records as a SKIPPED delivery.
 *
 * It lived inside `notify.ts` until the preview needed it. Two copies of this
 * chain would diverge, and the symptom is a message sent in the wrong language
 * — which nobody reports as a bug, they just stop reading. So the preview now
 * resolves through this function rather than through the admin surface's
 * shorter chain, and what an operator is shown is what a recipient would get.
 *
 * The last step is why the difference mattered: the admin chain stops at "no
 * row exists" and 404s, while this one falls back to the copy the event ships
 * with. An event nobody has saved a template for is exactly the one an operator
 * wants to preview.
 */
export async function resolveTemplateForSend(
  eventKey: string,
  kind: ChannelKind,
  audience: NotificationAudience,
  locale: string,
  defaultLocale: string,
): Promise<TemplateSource | null> {
  const exact = await findTemplate(eventKey, kind, audience, locale);
  if (exact) return exact;
  if (locale !== defaultLocale) {
    const fallback = await findTemplate(eventKey, kind, audience, defaultLocale);
    if (fallback) return fallback;
  }
  const any = await findAnyTemplate(eventKey, kind, audience);
  if (any) return any;

  // The last resort before skipping: the copy the event itself ships with, so a
  // shop that has customised nothing still sends something (T41.1d AC6).
  const definition = getEventDefinition(eventKey);
  if (definition && definition.channels.includes(kind)) {
    const copy = definition.defaultsByKind?.[kind] ?? definition.defaults;
    return {
      subject: copy.subject,
      body: copy.body,
      patternRef: null,
      patternArgs: [] as string[],
      locale: BUILT_IN_COPY_LOCALE,
    };
  }
  return null;
}
