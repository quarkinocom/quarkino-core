import { resolveMessage } from "../../../i18n/message-catalog.js";
import { randomUUID } from "node:crypto";
import { logger } from "../../../lib/logger.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import { broadcastFanOutQueue, notificationDeliveryQueue } from "../../../lib/queue/queues.js";
import {
  cancelBroadcastRow,
  countBroadcastDeliveries,
  countDeliveriesOfBroadcasts,
  countSkippedByReason,
  createBroadcast as insertBroadcast,
  deleteDraftBroadcast,
  finalCountsOf,
  findBroadcast,
  listBroadcastDeliveries as readBroadcastDeliveries,
  listBroadcastsPage,
  queueDraftBroadcast,
  revertQueuedBroadcast,
  updateDraftBroadcast,
  type BroadcastCounts,
  type BroadcastStatus,
} from "../../../repositories/notifications/broadcast.repository.js";
import { findInstanceAsset } from "../../organization/instance-references.js";
import { resolveAdminActors, type ActorRef } from "../../actor/actor.js";
import {
  createDelivery,
  findChannelById,
  findEventWithRoutes,
} from "../../../repositories/notifications/notification.repository.js";
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
  ServiceUnavailableError,
  ValidationError,
  type MessageTerms,
} from "../../../utils/app-error.js";
import {
  cursorOrderBy,
  cursorPage,
  cursorWhere,
  resolveCursor,
  type CursorPage,
  type CursorRequest,
} from "../../../utils/cursor.js";
import type { ListQueryInput } from "../../../utils/list-query.js";
import { pageMeta } from "../../../utils/pagination.js";
import { FALLBACK_LOCALE } from "../../../i18n/locales.js";
import { currentRequestLocale } from "../../../lib/request-context.js";
import { getDefaultLocale, isEnabledLocale } from "../../i18n/locale-settings.js";
import { listDateContext } from "../../settings/report-settings.js";
import { apiBaseUrl } from "../api-base-url.js";
import { channelAccepts } from "../channels/destination-match.js";
import { isMeteredKind, type ChannelKind } from "../channels/kinds.js";
import { reachOf } from "../channels/reach.js";
import { getEmailBrand } from "../email-brand.js";
import { kindStoppedBecause, type KindStop } from "../limits.js";
import { marketingOptOutUrl } from "../marketing-opt-out.js";
import { sampleUnsubscribeUrlFor } from "../consent.js";
import { deliveryJobIdFor, type NotificationDeliveryJobData } from "../notify.js";
import { findProvider } from "../providers/registry.js";
import type { NotificationChannelProvider } from "../providers/types.js";
import { smsPartsFor } from "../sms-parts.js";
import {
  assertChatButtons,
  ChatMessageError,
  type ChannelMessage,
  type ChatButton,
} from "../render/contracts.js";
import { RenderContractError } from "../render/for-contract.js";
import { resolveTemplateForSend } from "../render/resolve-template.js";
import { ownDestinationFor } from "../test-send.service.js";
import { BroadcastAudienceParamsError, type DeclaredBroadcastAudience } from "./define.js";
import {
  BROADCAST_CLASSES,
  BROADCAST_EVENT,
  contentForLocale,
  copyRefusal,
  KIND_HAS_TITLE,
  renderBroadcastMessage,
  type BroadcastClass,
  type BroadcastContent,
  type BroadcastLocaleContent,
} from "./message.js";
import { declaredBroadcastAudience, declaredBroadcastAudiences } from "./registry.js";
import { broadcastListContract } from "../../../models/admin/broadcast.schemas.js";

/**
 * A broadcast, as an operator drafts, previews, sends and stops it (M81
 * T81.17).
 *
 * The life is one direction: `DRAFT` (edited freely, reaches nobody), then
 * `send`, after which nothing of it is edited: `QUEUED`, `SENDING`, and one of
 * `SENT`, `CANCELLED`, `FAILED`. What it says and to whom is checked when the
 * draft is saved AND when it is sent, because the instance can change between
 * the two: a module is switched off and its audience goes with it, a channel
 * is deleted, a locale is disabled.
 */

/** What a send is told when the channel's kind may not send now, per switch. */
const KIND_STOPPED: Readonly<Record<KindStop["by"], string>> = {
  feature_off: "broadcast.kind_feature_off",
  kill_switch: "broadcast.kill_switch",
};

const notFound = () => new NotFoundError({ messageKey: "broadcast.not_found" });

type BroadcastRow = NonNullable<Awaited<ReturnType<typeof findBroadcast>>>;

export interface BroadcastInput {
  title: string;
  channelId: string;
  audience: { key: string; params?: Record<string, unknown> };
  /** Marketing when omitted (F-540). */
  class?: BroadcastClass;
  /** Required with `class: "service"`: the operator says it sells nothing. Not stored. */
  confirmService?: boolean;
  content: BroadcastContent;
  scheduledAt?: string | null;
}
export type BroadcastPatch = Partial<BroadcastInput>;

function refuse(
  field: string,
  messageKey: string,
  params?: Record<string, string | number>,
  terms?: MessageTerms,
): ValidationError {
  return new ValidationError(
    { [field]: messageKey },
    { messageKey, ...(params ? { params } : {}), ...(terms ? { terms } : {}) },
  );
}

/** The channel a broadcast names, with its provider: one that can send now. */
async function usableChannel(channelId: string) {
  const channel = await findChannelById(channelId);
  const provider = channel ? findProvider(channel.type) : undefined;
  if (!channel || !channel.isActive || !provider) {
    throw refuse("channelId", "broadcast.channel_unusable");
  }
  return { channel, provider, kind: provider.kind };
}

/** The audience a broadcast names, and its parameters as it stores them. */
function resolvedAudience(input: { key: string; params?: unknown }): {
  audience: DeclaredBroadcastAudience;
  params: Record<string, unknown>;
} {
  const audience = declaredBroadcastAudience(input.key);
  if (!audience) {
    throw refuse("audience.key", "broadcast.audience_unknown", { audience: input.key });
  }
  const given = (input.params ?? {}) as Record<string, unknown>;
  const refuseParams = (error: BroadcastAudienceParamsError) =>
    refuse(
      `audience.params.${error.field}`,
      "broadcast.audience_params_invalid",
      { audience: audience.label, reason: error.message },
      {
        ...(audience.labelKey ? { audience: audience.labelKey } : {}),
        ...(error.reason ? { reason: error.reason } : {}),
      },
    );
  if (!audience.params) {
    const extra = Object.keys(given)[0];
    if (extra !== undefined) {
      throw refuseParams(
        new BroadcastAudienceParamsError(extra, "it takes none", {
          key: "broadcast.audience_reason.takes_none",
        }),
      );
    }
    return { audience, params: {} };
  }
  try {
    return { audience, params: (audience.params(given) ?? {}) as Record<string, unknown> };
  } catch (err) {
    if (err instanceof BroadcastAudienceParamsError) throw refuseParams(err);
    throw err;
  }
}

/**
 * The content, held to the channel's kind and the instance's locales, as it
 * is stored. A locale is written in full or not at all; the default locale's
 * is required, because it is what a person of any other locale is sent.
 */
async function checkedContent(content: BroadcastContent, kind: ChannelKind) {
  const defaultLocale = await getDefaultLocale();
  const locales = Object.keys(content);
  if (!locales.includes(defaultLocale)) {
    throw refuse(`content.${defaultLocale}`, "broadcast.default_locale_missing", {
      locale: defaultLocale,
    });
  }
  const out: BroadcastContent = {};
  for (const locale of locales) {
    const at = `content.${locale}`;
    const kindWord = `notification.kind_word.${kind}`;
    if (!(await isEnabledLocale(locale))) {
      throw refuse(at, "broadcast.locale_not_enabled", { locale });
    }
    const given = content[locale]!;
    const text = given.text.trim();
    if (text === "") throw refuse(`${at}.text`, "broadcast.text_required", { locale });
    const subject = given.subject?.trim() ?? "";
    if (KIND_HAS_TITLE[kind] && subject === "") {
      throw refuse(`${at}.subject`, "broadcast.subject_required", { locale }, { kind: kindWord });
    }
    const notForKind = (field: string) =>
      refuse(`${at}.${field}`, "broadcast.content_not_for_kind", undefined, {
        kind: kindWord,
        field: `broadcast.part.${field}`,
      });
    if (!KIND_HAS_TITLE[kind] && subject !== "") throw notForKind("subject");
    const buttons: ChatButton[] = given.buttons ?? [];
    if (kind !== "chat" && buttons.length > 0) throw notForKind("buttons");
    if (kind !== "chat" && given.assetId !== undefined) throw notForKind("assetId");
    try {
      assertChatButtons(buttons);
    } catch (err) {
      if (err instanceof ChatMessageError) {
        throw refuse(`${at}.buttons`, "broadcast.buttons_invalid", { reason: err.message });
      }
      throw err;
    }
    if (given.assetId !== undefined && !(await findInstanceAsset(given.assetId))) {
      throw refuse(`${at}.assetId`, "broadcast.asset_unknown");
    }
    out[locale] = {
      text,
      ...(subject !== "" ? { subject } : {}),
      ...(given.assetId !== undefined ? { assetId: given.assetId } : {}),
      ...(buttons.length > 0 ? { buttons } : {}),
    } satisfies BroadcastLocaleContent;
  }
  return out;
}

function previewUnsubscribeUrl(operatorId: string): string {
  return sampleUnsubscribeUrlFor(apiBaseUrl()) ?? marketingOptOutUrl(operatorId, apiBaseUrl());
}

function checkedClass(
  value: string | undefined,
  confirmService: boolean | undefined,
): BroadcastClass {
  if (value === undefined) return "marketing";
  if (!(BROADCAST_CLASSES as readonly string[]).includes(value)) {
    throw refuse("class", "broadcast.class_invalid");
  }
  // F-540: a service message asks no consent, so choosing it is a deliberate
  // answer to "does this sell anything?", never a default or a slip.
  if (value === "service" && confirmService !== true) {
    throw refuse("confirmService", "broadcast.service_needs_confirmation");
  }
  return value as BroadcastClass;
}

function checkedSchedule(value: string | null | undefined): Date | null {
  if (value === undefined || value === null) return null;
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) throw refuse("scheduledAt", "broadcast.schedule_invalid");
  return at;
}

/**
 * A broadcast's counts as the back office reads them (review Q8): the ones its
 * row kept when it ended, which outlive the purge of its deliveries, and
 * until then its deliveries' as they stand. `final` says which.
 */
export interface BroadcastCountsView extends BroadcastCounts {
  final: boolean;
}

function countsView(row: BroadcastRow, live: BroadcastCounts | undefined): BroadcastCountsView {
  const kept = finalCountsOf(row);
  if (kept) return { ...kept, final: true };
  return { ...(live ?? { total: 0, sent: 0, failed: 0, skipped: 0, pending: 0 }), final: false };
}

/** A broadcast as the back office reads it. */
function broadcastView(
  row: BroadcastRow,
  counts: BroadcastCountsView,
  actors: ReadonlyMap<string, ActorRef>,
  locale: string = currentRequestLocale() ?? FALLBACK_LOCALE,
) {
  const actor = (id: string | null) => (id ? (actors.get(id) ?? null) : null);
  const audience = declaredBroadcastAudience(row.audienceKey);
  return {
    id: row.id,
    title: row.title,
    status: row.status as BroadcastStatus,
    class: row.messageClass as BroadcastClass,
    channelId: row.channelId,
    channelKind: row.channelKind,
    audience: {
      key: row.audienceKey,
      params: row.audienceParams as Record<string, unknown>,
      // False once the module that declared it is no longer composed: the
      // row keeps the key, and the broadcast cannot be sent.
      available: audience !== undefined,
      label: audience ? audienceWords(audience, locale).label : null,
    },
    content: row.content as unknown as BroadcastContent,
    scheduledAt: row.scheduledAt,
    counts,
    failure: row.failure,
    createdById: row.createdById,
    createdBy: actor(row.createdById),
    sentById: row.sentById,
    sentBy: actor(row.sentById),
    cancelledById: row.cancelledById,
    cancelledBy: actor(row.cancelledById),
    queuedAt: row.queuedAt,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    cancelledAt: row.cancelledAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export type BroadcastView = ReturnType<typeof broadcastView>;

async function loaded(id: string): Promise<BroadcastRow> {
  const row = await findBroadcast(id);
  if (!row) throw notFound();
  return row;
}

/** The operators a page of broadcasts names, in one read. */
function actorsOf(rows: readonly BroadcastRow[]) {
  return resolveAdminActors(
    rows.flatMap((row) => [row.createdById, row.sentById, row.cancelledById]),
  );
}

async function viewOf(row: BroadcastRow) {
  // The deliveries are counted only while the row has kept nothing.
  const [live, actors] = await Promise.all([
    finalCountsOf(row) ? undefined : countBroadcastDeliveries(row.id),
    actorsOf([row]),
  ]);
  return { broadcast: broadcastView(row, countsView(row, live), actors) };
}

export async function createBroadcast(input: BroadcastInput, operatorId: string) {
  const { channel, kind } = await usableChannel(input.channelId);
  const { audience, params } = resolvedAudience(input.audience);
  const row = await insertBroadcast({
    title: input.title.trim(),
    channelId: channel.id,
    channelKind: kind,
    audienceKey: audience.key,
    audienceParams: params as Prisma.InputJsonValue,
    content: (await checkedContent(input.content, kind)) as unknown as Prisma.InputJsonValue,
    messageClass: checkedClass(input.class, input.confirmService),
    scheduledAt: checkedSchedule(input.scheduledAt),
    createdById: operatorId,
  });
  return viewOf(row);
}

/**
 * Change a draft. What is given replaces what was there, and the whole is
 * checked again: content written for an email is not content for a chat, so a
 * change of channel is answered about the content it leaves behind.
 */
export async function updateBroadcast(id: string, patch: BroadcastPatch) {
  const before = await loaded(id);
  if (before.status !== "DRAFT") throw new ConflictError({ messageKey: "broadcast.not_a_draft" });

  const { channel, kind } = await usableChannel(patch.channelId ?? before.channelId);
  const { audience, params } = resolvedAudience(
    patch.audience ?? { key: before.audienceKey, params: before.audienceParams },
  );
  const content = await checkedContent(
    patch.content ?? (before.content as unknown as BroadcastContent),
    kind,
  );
  const changed = (Object.keys(patch) as (keyof BroadcastPatch)[]).filter(
    (field) => patch[field] !== undefined && field !== "confirmService",
  );
  const updated = await updateDraftBroadcast(id, {
    ...(patch.title !== undefined ? { title: patch.title.trim() } : {}),
    channelId: channel.id,
    channelKind: kind,
    audienceKey: audience.key,
    audienceParams: params as Prisma.InputJsonValue,
    content: content as unknown as Prisma.InputJsonValue,
    ...(patch.class !== undefined
      ? { messageClass: checkedClass(patch.class, patch.confirmService) }
      : {}),
    ...(patch.scheduledAt !== undefined ? { scheduledAt: checkedSchedule(patch.scheduledAt) } : {}),
  });
  // Sent between the read and the write: the same refusal as one already sent.
  if (!updated) throw new ConflictError({ messageKey: "broadcast.not_a_draft" });
  return { ...(await viewOf(await loaded(id))), changed };
}

/**
 * Remove a draft. It reached nobody and no delivery carries its id (a preview's
 * does not), so nothing refers to it; a broadcast that was sent is the record
 * of who was written to, and stays. The write is conditional on the status, so
 * of a delete and a send at once one wins and the other is told.
 */
export async function deleteBroadcast(id: string) {
  const row = await loaded(id);
  if (!(await deleteDraftBroadcast(id))) {
    // Gone meanwhile is a 404, sent meanwhile a 409.
    await loaded(id);
    throw new ConflictError({ messageKey: "broadcast.not_a_draft" });
  }
  return { title: row.title, class: row.messageClass, channelId: row.channelId };
}

/**
 * One broadcast, with why people were passed over, counted by reason.
 *
 * The reasons are the deliveries' and are purged with them, while the count of
 * the skipped is kept on the row. So once the deliveries no longer add up to
 * the kept count, the reasons are null and not a smaller number.
 */
export async function getBroadcast(id: string) {
  const [result, reasons] = await Promise.all([loaded(id).then(viewOf), countSkippedByReason(id)]);
  const { counts } = result.broadcast;
  const told = reasons.reduce((sum, { count }) => sum + count, 0);
  return {
    ...result,
    skippedByReason: counts.final && told < counts.skipped ? null : reasons,
  };
}

/** An audience's words in the reader's language; a null key says the word is a literal. */
function audienceWords(audience: DeclaredBroadcastAudience, locale: string) {
  const { label, labelKey, description, descriptionKey } = audience;
  const word = (key: string | undefined, literal: string) =>
    key === undefined ? literal : resolveMessage(key, locale, { fallback: literal });
  return {
    label: word(labelKey, label),
    labelKey: labelKey ?? null,
    description: word(descriptionKey, description),
    descriptionKey: descriptionKey ?? null,
  };
}

export async function listBroadcasts(query: ListQueryInput & { status?: string }, locale: string) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = broadcastListContract.resolve(query, dateContext);
  const { rows, total } = await listBroadcastsPage({
    where: { AND: [where, query.status ? { status: query.status } : {}] },
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  // Only the broadcasts whose row has kept nothing are counted from deliveries.
  const [live, actors] = await Promise.all([
    countDeliveriesOfBroadcasts(rows.filter((row) => !finalCountsOf(row)).map((row) => row.id)),
    actorsOf(rows),
  ]);
  return {
    broadcasts: rows.map((row) =>
      broadcastView(row, countsView(row, live.get(row.id)), actors, locale),
    ),
    availableAudiences: declaredBroadcastAudiences().map((audience) => ({
      key: audience.key,
      ...audienceWords(audience, locale),
      takesParams: audience.params !== undefined,
      paramOptions: audience.paramOptions?.(locale) ?? {},
    })),
    ...pageMeta(total, page),
  };
}

// --- the estimate -------------------------------------------------------------

export interface BroadcastEstimate {
  /** How many accounts the audience holds now. Not how many will be sent to. */
  recipients: number;
  /** Whether the channel's kind bills per message. */
  metered: boolean;
  /** What one billing unit costs on the channel, or null where it does not say. */
  unitCostMinor: number | null;
  unitKind: string | null;
  currencyCode: string | null;
  /**
   * The parts one text message is sent as: the default locale's text, through
   * the class's copy, counted here (#1385). Null for any kind but a text
   * message, or where the copy does not render.
   */
  unitsPerMessage: number | null;
  /**
   * `recipients` times the unit cost, times `unitsPerMessage` where the unit is
   * a part: what a send to everybody costs, read from the default locale's
   * text. Null: not priced.
   */
  costMinor: number | null;
}

/**
 * What sending would cost, before it is sent: the audience's count times the
 * channel's price for one unit, and on a gateway that bills by the part, times
 * the parts the text is sent as. The parts are counted from the default
 * locale's text rendered through the class's copy, by the one count every SMS
 * gateway shares (`sms-parts.ts`), with no call to the vendor.
 *
 * What the figure still does not know, and says: a person who reads another
 * locale is sent that locale's text, which may be longer or shorter (a Persian
 * text is 70 characters to a part, not 160); a marketing message's opt-out
 * link is each person's own, and the one measured is the operator's; and a
 * person passed over costs nothing.
 *
 * There is deliberately no ceiling that refuses a send (the standing metered
 * policy: a ledger, a kill switch and two alerts, and no hard cap); the
 * figure is put in front of the operator, who decides.
 */
async function estimateFor(row: BroadcastRow, operatorId: string): Promise<BroadcastEstimate> {
  const { audience, params } = resolvedAudience({
    key: row.audienceKey,
    params: row.audienceParams,
  });
  const recipients = await audience.count(params);
  const channel = await findChannelById(row.channelId);
  const provider = channel ? findProvider(channel.type) : undefined;
  const metered = provider ? isMeteredKind(provider.kind) : false;
  const price = metered && channel ? (provider?.pricePerUnit?.(channel.config) ?? null) : null;
  const unitsPerMessage = provider ? await textPartsOf(row, provider, operatorId) : null;
  const perPerson = price
    ? price.costMinor * (price.unitKind === "segments" && unitsPerMessage ? unitsPerMessage : 1)
    : null;
  return {
    recipients,
    metered,
    unitCostMinor: price?.costMinor ?? null,
    unitKind: price?.unitKind ?? null,
    currencyCode: price?.currencyCode ?? null,
    unitsPerMessage,
    costMinor: perPerson === null ? null : perPerson * recipients,
  };
}

/**
 * The parts the default locale's text is sent as on a text-message gateway:
 * rendered through the class's copy as a delivery renders it, then counted.
 * Null for any other kind or contract, or where the copy would not be sent
 * (no template, a copy without the text or the opt-out link, a render the
 * contract refuses): the preview's own answer says why.
 */
async function textPartsOf(
  row: BroadcastRow,
  provider: NotificationChannelProvider,
  operatorId: string,
): Promise<number | null> {
  if (provider.kind !== "sms" || provider.renderContract !== "text") return null;
  const defaultLocale = await getDefaultLocale();
  const chosen = contentForLocale(
    row.content as unknown as BroadcastContent,
    defaultLocale,
    defaultLocale,
  );
  if (!chosen) return null;
  const messageClass = row.messageClass as BroadcastClass;
  const copy = await resolveTemplateForSend(
    BROADCAST_EVENT[messageClass],
    provider.kind,
    "USER",
    defaultLocale,
    defaultLocale,
  );
  if (!copy || copyRefusal(copy, messageClass)) return null;
  const brand = await getEmailBrand();
  try {
    const message = renderBroadcastMessage(copy, chosen.content, {
      contract: "text",
      to: "",
      siteName: brand.name,
      ...(messageClass === "marketing"
        ? { unsubscribeUrl: previewUnsubscribeUrl(operatorId) }
        : {}),
    });
    return message.shape === "text" ? smsPartsFor(message.text) : null;
  } catch (err) {
    if (err instanceof RenderContractError) return null;
    throw err;
  }
}

// --- preview --------------------------------------------------------------------

type ChosenContent = NonNullable<ReturnType<typeof contentForLocale>>;

/** The content an operator looks at: the locale they name, or the default's. */
async function contentToShow(row: BroadcastRow, locale?: string): Promise<ChosenContent> {
  const defaultLocale = await getDefaultLocale();
  const wanted = locale ?? defaultLocale;
  if (!(await isEnabledLocale(wanted))) {
    throw refuse("locale", "broadcast.locale_not_enabled", { locale: wanted });
  }
  const chosen = contentForLocale(
    row.content as unknown as BroadcastContent,
    wanted,
    defaultLocale,
  );
  if (!chosen) throw refuse("locale", "broadcast.default_locale_missing", { locale: wanted });
  return chosen;
}

/**
 * The message a recipient would be handed, through the class's copy, with the
 * operator's own way out in it; or why no recipient would be sent one. The
 * preview sends this and the message read shows it, so they cannot differ.
 */
async function renderForOperator(
  row: BroadcastRow,
  provider: NotificationChannelProvider,
  chosen: ChosenContent,
  operatorId: string,
  to: string,
): Promise<{ message: ChannelMessage } | { refusal: string }> {
  const messageClass = row.messageClass as BroadcastClass;
  const copy = await resolveTemplateForSend(
    BROADCAST_EVENT[messageClass],
    provider.kind,
    "USER",
    chosen.locale,
    await getDefaultLocale(),
  );
  if (!copy) return { refusal: "no template" };
  const refusal = copyRefusal(copy, messageClass);
  if (refusal) return { refusal };
  const brand = await getEmailBrand();
  try {
    return {
      message: renderBroadcastMessage(copy, chosen.content, {
        contract: provider.renderContract,
        to,
        siteName: brand.name,
        brand,
        ...(messageClass === "marketing"
          ? { unsubscribeUrl: previewUnsubscribeUrl(operatorId) }
          : {}),
        data: { broadcastId: row.id },
      }),
    };
  } catch (err) {
    return { refusal: err instanceof RenderContractError ? err.message : "render failed" };
  }
}

/** A broadcast's message as text to look at: nothing is sent. */
export interface BroadcastMessageView {
  channelKind: ChannelKind;
  /** The locale whose content it is: the default's where the one asked for has none. */
  locale: string;
  /** An email's subject, a push's or an inbox row's title; null for a kind without one. */
  subject: string | null;
  /** The words, as plain text. Null where `refusal` says why there is no message. */
  text: string | null;
  /** An email's HTML; null for any other kind. */
  html: string | null;
  buttons: ChatButton[];
  assetId: string | null;
  refusal: string | null;
}

/**
 * What a broadcast says, rendered as a recipient's message is, without
 * sending it: no address of the operator's is needed, nothing is billed and
 * nothing is written. For any status: of one that was sent, it is the kept
 * content through the copy as it stands now.
 */
export async function readBroadcastMessage(
  id: string,
  operatorId: string,
  options: { locale?: string } = {},
): Promise<{ message: BroadcastMessageView }> {
  const row = await loaded(id);
  const { provider, kind } = await usableChannel(row.channelId);
  const chosen = await contentToShow(row, options.locale);
  const rendered = await renderForOperator(row, provider, chosen, operatorId, "");
  const view: BroadcastMessageView = {
    channelKind: kind,
    locale: chosen.locale,
    subject: null,
    text: null,
    html: null,
    buttons: [],
    assetId: null,
    refusal: null,
  };
  if ("refusal" in rendered) return { message: { ...view, refusal: rendered.refusal } };
  const { message } = rendered;
  switch (message.shape) {
    case "email":
      return {
        message: { ...view, subject: message.subject, text: message.text, html: message.html },
      };
    case "push":
    case "inbox":
      return { message: { ...view, subject: message.title, text: message.body } };
    case "text":
      return { message: { ...view, text: message.text } };
    case "chat":
      return {
        message: {
          ...view,
          text: message.text,
          buttons: [...(message.buttons ?? [])],
          assetId: message.media?.assetId ?? null,
        },
      };
    case "pattern":
      // The gateway holds the words; what is sent is their arguments, in order.
      return { message: { ...view, text: message.args.join("\n") } };
  }
}

export interface BroadcastPreviewResult {
  status: "QUEUED" | "SKIPPED";
  channelKind: ChannelKind;
  locale: string;
  /** Where the operator will receive it, so they know where to look. */
  destination: string;
  error?: string;
}

/**
 * One real message, to the operator who asked, through the broadcast's own
 * channel, and what sending the whole would cost.
 *
 * There is no destination parameter (the rule of the template test send,
 * `test-send.service.ts`): the address is the acting account's own, read
 * here. The delivery is a test send (`isTest`), so it is billed and is not in
 * the delivery analytics, and it carries NO broadcast id: a preview is not
 * one of the broadcast's recipients, and its counts must not say it was.
 *
 * A marketing preview carries the operator's own account-level way out,
 * whatever their consent: they are checking the message, not receiving it.
 */
export async function previewBroadcast(
  id: string,
  operatorId: string,
  options: { locale?: string } = {},
): Promise<{ preview: BroadcastPreviewResult; estimate: BroadcastEstimate }> {
  const row = await loaded(id);
  if (row.status !== "DRAFT") throw new ConflictError({ messageKey: "broadcast.not_a_draft" });
  const { channel, provider, kind } = await usableChannel(row.channelId);
  const estimate = await estimateFor(row, operatorId);
  const eventKey = BROADCAST_EVENT[row.messageClass as BroadcastClass];

  const chosen = await contentToShow(row, options.locale);

  const own = await ownDestinationFor(operatorId, kind);
  // The test send's own refusals, with its status: the operator has no
  // verified address, or no device, on this kind.
  if ("refusal" in own) throw new BadRequestError({ messageKey: own.refusal });
  const to = own.to;

  const skip = async (error: string) => {
    await createDelivery({
      eventKey,
      channelType: channel.type,
      channelKind: kind,
      channelId: null,
      audience: "USER",
      recipient: to,
      locale: chosen.locale,
      status: "SKIPPED",
      dedupeKey: null,
      error,
      userId: operatorId,
      isTest: true,
    });
    const preview: BroadcastPreviewResult = {
      status: "SKIPPED",
      channelKind: kind,
      locale: chosen.locale,
      destination: to,
      error,
    };
    return { preview, estimate };
  };

  const stopped = await kindStoppedBecause(kind);
  if (stopped) return skip(stopped.reason);
  if (!channelAccepts(channel.destinationMatch, to)) {
    return skip(`no ${kind} channel accepts this destination`);
  }
  const reach = await reachOf(provider, channel.config, to);
  if (!reach.reached) return skip(reach.reason);
  const rendered = await renderForOperator(row, provider, chosen, operatorId, to);
  if ("refusal" in rendered) return skip(rendered.refusal);
  const { message } = rendered;

  // A fresh key every time: two previews in a row are two messages.
  const dedupeKey = `broadcast-preview:${row.id}:${operatorId}:${randomUUID()}`;
  const delivery = await createDelivery({
    eventKey,
    channelType: channel.type,
    channelKind: kind,
    channelId: channel.id,
    audience: "USER",
    recipient: to,
    locale: chosen.locale,
    status: "QUEUED",
    dedupeKey,
    userId: operatorId,
    isTest: true,
  });
  if (!delivery) return skip("a preview with this key is already queued");
  const job: NotificationDeliveryJobData = {
    deliveryId: delivery.id,
    channelKind: kind,
    route: [{ channelId: channel.id, channelType: channel.type }],
    to,
    locale: chosen.locale,
    rendered: { [provider.renderContract]: message },
  };
  await notificationDeliveryQueue.add("deliver", job, { jobId: deliveryJobIdFor(dedupeKey) });
  return {
    preview: { status: "QUEUED", channelKind: kind, locale: chosen.locale, destination: to },
    estimate,
  };
}

// --- send and cancel -----------------------------------------------------------

/** How a broadcast's one fan-out job is named: a second add of it is ignored. */
export const fanOutJobId = (broadcastId: string): string => `broadcast-${broadcastId}`;

/** The queue did not take a broadcast's fan-out job: a named fault, not a bug's. */
export class FanOutNotQueuedError extends Error {
  constructor(cause: unknown) {
    super("the queue did not take the fan-out job", { cause });
    this.name = "FanOutNotQueuedError";
  }
}

/**
 * Put a broadcast's one fan-out job on the queue.
 *
 * Under {@link fanOutJobId}, which has no `:` (BullMQ refuses one) and is the
 * broadcast's alone, so a second add, by a retry or by the sweep that gives a
 * stranded broadcast its job again, is one job; and the fan-out resumes at the
 * page it had not finished and writes each delivery under a unique key, so no
 * recipient is sent it twice.
 */
export async function enqueueFanOut(
  id: string,
  scheduledAt: Date | null,
  now: Date = new Date(),
): Promise<void> {
  const delay = scheduledAt ? Math.max(0, scheduledAt.getTime() - now.getTime()) : 0;
  try {
    await broadcastFanOutQueue.add(
      "fan-out",
      { broadcastId: id },
      {
        jobId: fanOutJobId(id),
        delay,
        // A fan-out is resumed, not restarted, so trying again is cheap; eight
        // tries a minute apart at the longest outlast a database's restart.
        attempts: 8,
        backoff: { type: "exponential", delay: 5_000 },
      },
    );
  } catch (err) {
    throw new FanOutNotQueuedError(err);
  }
}

/**
 * Send a draft: check it once more as it stands, take it out of `DRAFT`, and
 * put its one fan-out job on the queue.
 *
 * Two requests at once meet `queueDraftBroadcast`, a write conditional on the
 * status, and one of them is told the broadcast is a draft no longer. A
 * repeat of one request with its `Idempotency-Key` never reaches here: the
 * route answers it from the first.
 *
 * Answers the audience's size as it was when sent, which the audit entry
 * records. It is not the count of deliveries: that is read from them.
 */
export async function sendBroadcast(id: string, operatorId: string, now: Date = new Date()) {
  const row = await loaded(id);
  if (row.status !== "DRAFT") throw new ConflictError({ messageKey: "broadcast.not_a_draft" });

  const { kind } = await usableChannel(row.channelId);
  const { audience, params } = resolvedAudience({
    key: row.audienceKey,
    params: row.audienceParams,
  });
  await checkedContent(row.content as unknown as BroadcastContent, kind);
  const messageClass = checkedClass(row.messageClass, true);
  const event = await findEventWithRoutes(BROADCAST_EVENT[messageClass]);
  if (!event?.isEnabled) {
    throw new ConflictError({
      messageKey: "broadcast.class_switched_off",
      params: { event: BROADCAST_EVENT[messageClass] },
    });
  }
  // Refused here, where the operator is, and not recorded two hundred and
  // fifty times as skipped: the switch is thrown, and they can be told.
  const stopped = await kindStoppedBecause(kind);
  if (stopped) throw new ConflictError({ messageKey: KIND_STOPPED[stopped.by] });

  const audienceCount = await audience.count(params);
  if (!(await queueDraftBroadcast(id, operatorId, now))) {
    throw new ConflictError({ messageKey: "broadcast.not_a_draft" });
  }
  try {
    await enqueueFanOut(id, row.scheduledAt, now);
  } catch (err) {
    if (!(err instanceof FanOutNotQueuedError)) throw err;
    // The queue refused, so nothing will run this broadcast: it goes back to a
    // draft, which is what it is, and the operator is told to send it again
    // (F-238). A process that dies between the write above and the add leaves it
    // QUEUED, and `redriveStrandedBroadcasts` gives it its job.
    await revertQueuedBroadcast(id);
    logger.error({ err, broadcastId: id }, "the fan-out job could not be queued");
    throw new ServiceUnavailableError({ messageKey: "broadcast.queue_unavailable" });
  }
  return { ...(await viewOf(await loaded(id))), audienceCount };
}

/**
 * Stop a broadcast that has not finished. Every delivery of it still waiting
 * is closed as skipped in the cancel's own transaction, and the fan-out,
 * which reads the status under the same row's lock before each page, writes
 * no further page. Asked of one already cancelled, it answers it as it is.
 */
export async function cancelBroadcast(id: string, operatorId: string, now: Date = new Date()) {
  const row = await loaded(id);
  if (row.status === "CANCELLED") return { ...(await viewOf(row)), cancelled: false, stopped: 0 };
  const { cancelled, stopped } = await cancelBroadcastRow(id, operatorId, now);
  const after = await loaded(id);
  if (!cancelled && after.status !== "CANCELLED") {
    throw new ConflictError({
      messageKey: "broadcast.not_cancellable",
      terms: { status: `broadcast.status_word.${after.status}` },
    });
  }
  return { ...(await viewOf(after)), cancelled, stopped };
}

// --- its deliveries ---------------------------------------------------------------

const DELIVERIES_LIST = "admin-broadcast-deliveries";

export interface BroadcastDeliveriesQuery extends CursorRequest {
  status?: "FAILED" | "SKIPPED";
}

export interface BroadcastDeliveryView {
  id: string;
  userId: string | null;
  status: string;
  /** Why: the provider's class for a failure, the reason for a person passed over. */
  reason: string | null;
  failureClass: string | null;
  channelType: string;
  locale: string;
  attempts: number;
  createdAt: Date;
}

/**
 * The deliveries of a broadcast that did not go: the failures (the default),
 * or the people passed over, newest first, by cursor. A person is named by
 * their account's id and never by their address: the list answers "who, and
 * why", and an address is a click away for whoever may read the account.
 */
export async function listBroadcastDeliveries(
  id: string,
  query: BroadcastDeliveriesQuery,
): Promise<CursorPage<BroadcastDeliveryView>> {
  await loaded(id);
  const status = query.status ?? "FAILED";
  const list = `${DELIVERIES_LIST}:${id}:${status}`;
  const resolved = resolveCursor(list, query);
  const rows = await readBroadcastDeliveries({
    broadcastId: id,
    status,
    after: cursorWhere(resolved.after, { key: "createdAt" }),
    orderBy: cursorOrderBy({ key: "createdAt" }),
    take: resolved.take,
  });
  const page = cursorPage(list, rows, resolved, (row) => ({ key: row.createdAt, id: row.id }));
  return {
    ...page,
    items: page.items.map((row) => ({
      id: row.id,
      userId: row.userId,
      status: row.status,
      reason: row.error,
      failureClass: row.failureClass,
      channelType: row.channelType,
      locale: row.locale,
      attempts: row.attempts,
      createdAt: row.createdAt,
    })),
  };
}
