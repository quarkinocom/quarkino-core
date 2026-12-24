import { notificationDeliveryQueue } from "../../../lib/queue/queues.js";
import { logger } from "../../../lib/logger.js";
import {
  claimWindowClose,
  releaseWindowClose,
  findWindow,
  listDueWindows,
  listWindowItems,
  markWindowDelivered,
} from "../../../repositories/notifications/digest.repository.js";
import { markDeliverySkipped } from "../../../repositories/notifications/notification.repository.js";
import { resolveMessage } from "../../../i18n/message-catalog.js";
import { getDefaultLocale } from "../../i18n/locale-settings.js";
import { channelsForKind } from "../channels/for-kind.js";
import type { ChannelKind } from "../channels/kinds.js";
import { getEventDefinition } from "../events/registry.js";
import type { EmailBrand } from "../../../lib/email/theme.js";
import { getEmailBrand } from "../email-brand.js";
import { deliveryJobIdFor, type NotificationDeliveryJobData } from "../notify.js";
import { findProvider } from "../providers/registry.js";
import type { ChannelMessage, RenderContract } from "../render/contracts.js";
import { renderForContract, RenderContractError } from "../render/for-contract.js";
import { wrapEmailHtml } from "../render/wrap.js";
import { contextForReader, readerFormat, type ReaderFormat } from "../render/reader.js";
import { resolveTemplateForSend } from "../render/resolve-template.js";

/**
 * Closing a window, once (M51 T51.5b, #346).
 *
 * ## Why there is no "digest message" and no digest event
 *
 * A digest is **one carrier message whose body is the items concatenated**, not
 * a new kind of message with a template of its own. That is what guarantees
 * #346 AC2 — "1 update" as a wrapper is the reader-facing failure — by SHAPE
 * rather than by a check: with a single item there is nothing to concatenate, so
 * a window of one delivers the ordinary message the producer would have sent,
 * down to its own subject. There is no branch to forget and no wrapper to
 * accidentally render around one thing.
 *
 * What the count does change is the SUBJECT. Two or more items get a subject
 * from the message catalogue in the recipient's locale; one item keeps its own.
 * The catalogue carries a singular key as well, which nothing can currently
 * reach — deliberately, so that if the rule above is ever broken the reader gets
 * correct grammar rather than "1 updates".
 *
 * ## The claim
 *
 * `claimWindowClose` is a conditional UPDATE against `closed_at IS NULL`.
 * Exactly one racer sees a row affected and that racer sends; everybody else
 * returns without doing anything. It is the same guarantee `claimOccurrence`
 * gives a reminder, and for the same reason: checking first and writing second
 * leaves a window two workers both pass through.
 */

export interface DigestCloseReport {
  /** Did THIS call win the claim? */
  claimed: boolean;
  sent: boolean;
  /** How many items the carrier message carried. */
  carried: number;
  /** Items that could not be rendered and were left out (#346 AC7). */
  omitted: number;
  reason?: string;
}

const NOTHING: DigestCloseReport = { claimed: false, sent: false, carried: 0, omitted: 0 };

/**
 * One rendered item, ready to be concatenated.
 *
 * The delivery is kept beside the message because the carrier is one of these
 * rows rather than a row of its own, and the siblings need naming afterwards.
 */
interface RenderedItem {
  deliveryId: string;
  eventKey: string;
  message: ChannelMessage;
  /** The language of the copy it was rendered from — the shell's (#1276). */
  locale: string | null;
}

export async function closeDigestWindow(
  windowId: string,
  now: Date = new Date(),
): Promise<DigestCloseReport> {
  const window = await findWindow(windowId);
  if (!window) return { ...NOTHING, reason: "no such window" };

  // 🔒 The claim, before anything is rendered or sent. A second worker reaching
  // this line one millisecond later gets `false` and stops.
  if (!(await claimWindowClose(windowId, now))) {
    return { ...NOTHING, reason: "another worker closed it" };
  }

  const items = await listWindowItems(windowId);
  if (items.length === 0) return { claimed: true, sent: false, carried: 0, omitted: 0 };

  const kind = window.channelKind as ChannelKind;
  const destination = items[0]!.delivery.recipient;
  const defaultLocale = await getDefaultLocale();
  const brand = await getEmailBrand();
  const siteName = brand.name;
  const format = await readerFormat();

  // Resolved once: the channel decides the render CONTRACT, and asking per item
  // would be one query per waiting event for an answer that cannot differ.
  const channels = await channelsForKind(kind, destination);
  const provider = channels[0] ? findProvider(channels[0].type) : null;

  const rendered: RenderedItem[] = [];
  let omitted = 0;

  for (const item of items) {
    const outcome = provider
      ? await renderOne(
          item,
          window.locale,
          defaultLocale,
          siteName,
          format,
          kind,
          destination,
          provider,
        )
      : null;
    if (outcome) {
      rendered.push(outcome);
      continue;
    }
    omitted += 1;
    // #346 AC7: the omission is recorded rather than swallowed. The row already
    // exists, so what changes is its status and the reason on it — "why did I
    // not get this" stays answerable from the delivery log.
    await markDeliverySkipped(item.deliveryId, "could not be rendered when the digest closed");
  }

  if (rendered.length === 0) {
    return { claimed: true, sent: false, carried: 0, omitted, reason: "nothing renderable" };
  }

  if (channels.length === 0 || !provider) {
    for (const item of rendered) {
      await markDeliverySkipped(item.deliveryId, `no ${kind} channel accepts this destination`);
    }
    return { claimed: true, sent: false, carried: 0, omitted, reason: "no channel" };
  }

  const carrier = rendered[0]!;
  const message = concatenate(rendered, window.locale, brand);

  const jobData: NotificationDeliveryJobData = {
    deliveryId: carrier.deliveryId,
    channelKind: kind,
    route: channels.map((channel) => ({ channelId: channel.id, channelType: channel.type })),
    to: destination,
    locale: window.locale,
    rendered: { [provider.renderContract]: message },
  };
  try {
    await notificationDeliveryQueue.add("deliver", jobData, {
      // Derived from the WINDOW, so a re-enqueue of the same close collapses onto
      // one job — the second half of the guarantee whose first half is the claim.
      jobId: deliveryJobIdFor(`digest:${windowId}`),
    });
  } catch (err) {
    // A window closed with no job would hold its events for good (#1336). The
    // claim is given back and the failure kept, so the sweep closes it again.
    await releaseWindowClose(windowId, now);
    throw err;
  }
  await markWindowDelivered(windowId, carrier.deliveryId);

  return { claimed: true, sent: true, carried: rendered.length, omitted };
}

/**
 * Render one item from the variables kept on it.
 *
 * The template is resolved at CLOSE and not at accumulation, so a template
 * edited while the window was open reaches the reader. Returns null when the
 * item cannot be rendered at all — an event that has since been retired, a
 * template that has been deleted, a payload the contract refuses.
 */
async function renderOne(
  item: { deliveryId: string; eventKey: string; payload: unknown },
  locale: string,
  defaultLocale: string,
  siteName: string,
  format: ReaderFormat,
  kind: ChannelKind,
  destination: string,
  provider: { renderContract: RenderContract },
): Promise<RenderedItem | null> {
  const definition = getEventDefinition(item.eventKey);
  if (!definition) return null;

  const template = await resolveTemplateForSend(item.eventKey, kind, "USER", locale, defaultLocale);
  if (!template) return null;

  try {
    const message = renderForContract(
      template,
      contextForReader(
        { siteName, ...(item.payload as Record<string, unknown>) },
        template.locale ?? locale,
        format,
      ),
      // Bare: the items are bodies, and `concatenate` puts ONE shell around
      // them — several stacked documents are not one message (#1275).
      { contract: provider.renderContract, to: destination, data: {}, bare: true },
    );
    return {
      deliveryId: item.deliveryId,
      eventKey: item.eventKey,
      message,
      locale: template.locale ?? null,
    };
  } catch (err) {
    logger.warn(
      { eventKey: item.eventKey, err: err instanceof RenderContractError ? err.message : err },
      "digest item could not be rendered — omitted",
    );
    return null;
  }
}

/**
 * One message out of several.
 *
 * The subject is the catalogue's when there is more than one item and the
 * item's own when there is exactly one — see the note at the top of this file
 * for why that is not a special case but the absence of one.
 *
 * An email item arrives as a bare body and the shell goes on HERE, once. Before
 * #1275 each item carried its own, and a digest of three was three complete
 * HTML documents — three headers, three footers — joined by a rule.
 */
function concatenate(items: RenderedItem[], locale: string, brand: EmailBrand): ChannelMessage {
  const first = items[0]!.message;
  if (items.length === 1) {
    return first.shape === "email"
      ? {
          ...first,
          html: wrapEmailHtml(first.html, {
            preview: first.subject,
            brand,
            locale: items[0]!.locale,
          }),
        }
      : first;
  }

  const params = { count: items.length, siteName: brand.name };
  const subject = resolveMessage("notification.digest.subject_many", locale, { params });

  if (first.shape === "email") {
    const bodies = items.map((item) => (item.message as { html: string }).html);
    return {
      ...first,
      subject,
      // The first item's language: the subject is the window's, and a window
      // is one recipient's, so its items resolve to the same copy language
      // unless a translation is missing — then the first one decides.
      html: wrapEmailHtml(bodies.join("\n<hr />\n"), {
        preview: subject,
        brand,
        locale: items[0]!.locale,
      }),
      text: items.map((item) => (item.message as { text: string }).text).join("\n\n---\n\n"),
    };
  }
  if (first.shape === "text") {
    return {
      ...first,
      text: items.map((item) => (item.message as { text: string }).text).join("\n\n"),
    };
  }
  // A chat shows line breaks, so the messages are joined as a text's are. The
  // buttons are the first message's: eight is the most one message carries,
  // and which of several messages' buttons to keep is nobody's to guess.
  if (first.shape === "chat") {
    return {
      ...first,
      text: items.map((item) => (item.message as { text: string }).text).join("\n\n"),
    };
  }
  if (first.shape === "push" || first.shape === "inbox") {
    return {
      ...first,
      title: subject,
      body: items.map((item) => (item.message as { body: string }).body).join("\n"),
    };
  }
  // A pattern-approved transport holds the copy at the provider, so several
  // messages cannot be concatenated into one — the first goes and the rest wait
  // for a window that will send them individually.
  return first;
}

/**
 * Every window whose time is up, enqueued for closing.
 *
 * Bounded, like the reminder scan and for the same reason: the first tick after
 * a deployment sees the whole backlog, and a sweep that enqueued all of it would
 * be a self-inflicted send storm.
 */
export async function sweepDigestWindows(
  now: Date = new Date(),
  enqueue: (windowId: string) => Promise<void>,
  limit = 200,
): Promise<{ due: number }> {
  const due = await listDueWindows(now, limit);
  for (const window of due) await enqueue(window.id);
  return { due: due.length };
}
