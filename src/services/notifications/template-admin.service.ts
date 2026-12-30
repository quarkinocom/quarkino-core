import { describeVariables, type VariableMeta } from "./events/variable-meta.js";
import type { NotificationAudience } from "../../generated/prisma/enums.js";
import { patchedValue } from "../../utils/patch.js";
import {
  createTemplate,
  deleteTemplate,
  findAnyTemplate,
  findTemplate,
  updateTemplate,
} from "../../repositories/notifications/notification.repository.js";
import { BadRequestError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import { FALLBACK_LOCALE } from "../../i18n/locales.js";
import { assertEnabledLocale, getDefaultLocale } from "../i18n/locale-settings.js";
import { getEventDefinition } from "./events/registry.js";
import { contextForReader, readerFormat } from "./render/reader.js";
import { assertTemplateVariables } from "./render/validate.js";
import { sanitizeTemplateBody } from "./render/sanitize.js";
import { isChannelKind, type ChannelKind } from "./channels/kinds.js";
import { renderForContract } from "./render/for-contract.js";
import { getEmailBrand } from "./email-brand.js";
import { resolveTemplateForSend } from "./render/resolve-template.js";
import { collectPlaceholders } from "./render/interpolate.js";
import { UNSUBSCRIBE_VARIABLE } from "./events/define.js";
import { contractForKind, kindSupportsPattern } from "./channels/contract-for-kind.js";
import {
  assertChatButtons,
  ChatMessageError,
  type ChannelMessage,
  type ChatButton,
} from "./render/contracts.js";
import { chatButtonsOf } from "./render/for-contract.js";
import { Prisma } from "../../generated/prisma/client.js";

export interface TemplateDTO {
  eventKey: string;
  channelKind: ChannelKind;
  audience: NotificationAudience;
  /** The locale the admin asked to manage (M27 T27.11). */
  locale: string;
  subject: string;
  body: string;
  isCustomized: boolean;
  /**
   * A pattern-approved gateway holds the copy and we send its id plus ordered
   * arguments (M41 T41.1c). Carried alongside the free-text copy rather than
   * instead of it, because one kind can have both sorts of gateway configured
   * and which is used is decided at send time by the channel that carries it.
   */
  patternRef: string | null;
  patternArgs: string[];
  /** Does this kind ever need the pattern fields? Drives the admin form. */
  supportsPattern: boolean;
  /** The buttons under a chat message (M81 T81.15). Empty for every other kind. */
  buttons: ChatButton[];
  /** Does this kind carry buttons? Drives the admin form. */
  supportsButtons: boolean;
  /**
   * True when `locale` has no template row of its own and the copy shown is the
   * default-locale (or any) fallback — the UI's "translate me" indicator.
   */
  fallsBack: boolean;
  variables: string[];
  /** The same variables, each with its label key and an example (#155). */
  variableInfo: VariableMeta[];
}

type TemplateRow = {
  eventKey: string;
  channelKind: string;
  audience: NotificationAudience;
  subject: string;
  body: string;
  patternRef: string | null;
  patternArgs: string[];
  buttons?: unknown;
  isCustomized: boolean;
};

/** A row's buttons as they are served. A stored value that is not a list of them is none. */
function storedButtons(row: TemplateRow): ChatButton[] {
  try {
    return chatButtonsOf(row.buttons);
  } catch {
    return [];
  }
}

/**
 * The event, and the assertion that it may deliver on this kind at all.
 *
 * The kind is checked against the registry FIRST: an unregistered kind is a
 * save-time validation error naming it, never a row that fails at send (T41.1a
 * AC2).
 */
function requireEvent(key: string, channelKind: string) {
  if (!isChannelKind(channelKind)) {
    throw new BadRequestError({
      messageKey: "notification.channel_kind_unregistered",
      params: { kind: channelKind },
    });
  }
  const def = getEventDefinition(key);
  if (!def) throw new NotFoundError({ messageKey: "notification.notification_event_not_found" });
  if (!def.channels.includes(channelKind)) {
    throw new BadRequestError({
      messageKey: "notification.event_channel_unsupported",
      params: { event: key, channel: channelKind },
    });
  }
  return def;
}

/**
 * The template to SHOW for a locale: its own row if present, else the
 * default-locale (or any) fallback — never 404 while some copy exists (T27.11).
 */
async function resolveExactOrFallback(
  key: string,
  channelKind: ChannelKind,
  audience: NotificationAudience,
  locale: string,
): Promise<{ row: TemplateRow; fallsBack: boolean }> {
  const exact = await findTemplate(key, channelKind, audience, locale);
  if (exact) return { row: exact, fallsBack: false };

  const defaultLocale = await getDefaultLocale();
  const fallback =
    (locale !== defaultLocale
      ? await findTemplate(key, channelKind, audience, defaultLocale)
      : null) ?? (await findAnyTemplate(key, channelKind, audience));
  if (!fallback)
    throw new NotFoundError({ messageKey: "notification.no_template_exists_for_this_event" });
  return { row: fallback, fallsBack: true };
}

function toDTO(
  row: TemplateRow,
  locale: string,
  fallsBack: boolean,
  variables: string[],
): TemplateDTO {
  return {
    eventKey: row.eventKey,
    channelKind: row.channelKind as ChannelKind,
    audience: row.audience,
    locale,
    subject: row.subject,
    body: row.body,
    patternRef: row.patternRef,
    patternArgs: row.patternArgs,
    supportsPattern: kindSupportsPattern(row.channelKind as ChannelKind),
    buttons: storedButtons(row),
    supportsButtons: contractForKind(row.channelKind as ChannelKind) === "chat",
    isCustomized: row.isCustomized,
    fallsBack,
    variables,
    variableInfo: describeVariables(variables),
  };
}

export async function getTemplateForAdmin(
  key: string,
  channelKind: ChannelKind,
  audience: NotificationAudience,
  locale: string,
): Promise<TemplateDTO> {
  const def = requireEvent(key, channelKind);
  const { row, fallsBack } = await resolveExactOrFallback(key, channelKind, audience, locale);
  return toDTO(row, locale, fallsBack, def.variables);
}

export interface SaveTemplateInput {
  subject: string;
  body: string;
  /** Pattern-approved gateways only: the provider-side id FOR THIS LOCALE. */
  patternRef?: string | null;
  /** The event's variables, in the order the gateway's pattern expects them. */
  patternArgs?: string[];
  /**
   * The `chat` kind only: the buttons under the message, in order. Omitted
   * keeps what is stored; an empty list removes them.
   */
  buttons?: ChatButton[];
}

export async function saveTemplateForAdmin(
  key: string,
  channelKind: ChannelKind,
  audience: NotificationAudience,
  locale: string,
  input: SaveTemplateInput,
): Promise<TemplateDTO> {
  const def = requireEvent(key, channelKind);
  await assertEnabledLocale(locale, "locale");
  // F-560: a text for an audience the event is not sent to would never be read,
  // and an operator would believe it was.
  const audienceOfEvent = audience === "ADMIN" ? def.audience.admin : def.audience.user;
  if (!audienceOfEvent) {
    throw new ValidationError(
      { audience: "notification.template_audience_not_of_event" },
      {
        messageKey: "notification.template_audience_not_of_event",
        params: { event: key, audience },
      },
    );
  }

  // Sanitize the body for the kinds that render markup; a plain SMS body is not
  // HTML and running an HTML sanitiser over it would rewrite an ampersand into
  // an entity in somebody's text message (T41.1c AC7).
  const body =
    contractForKind(channelKind) === "email" ? sanitizeTemplateBody(input.body) : input.body;
  assertTemplateVariables(input.subject, body, def.variables);
  // F-559: a message that needs consent carries the way out, and the send refuses
  // every one whose copy does not render it. Said here, where it is fixable.
  if (!def.transactional && !collectPlaceholders(body).includes(UNSUBSCRIBE_VARIABLE)) {
    throw new ValidationError(
      { body: "notification.template_needs_unsubscribe" },
      {
        messageKey: "notification.template_needs_unsubscribe",
        params: { variable: UNSUBSCRIBE_VARIABLE },
      },
    );
  }

  // Update the locale's own row if it exists; otherwise create the translation.
  const existing = await findTemplate(key, channelKind, audience, locale);

  // 🔴 `patchedValue`, not `?? null` (#934, the wave-7 rule). Writing
  // `input.patternRef ?? null` erased a stored pattern on every edit that did
  // not re-send it — so a template configured with a gateway pattern lost it the
  // first time anybody changed its subject line. Three separate states:
  //
  //   omitted   → unchanged   (this edit is not about the pattern)
  //   supplied  → stored
  //   null / [] → cleared     (a different request from omitting it)
  //
  // 🔴 And the validation runs only when the request MENTIONS the pattern.
  //
  // The first version validated the resolved values instead, which reads as
  // more thorough and refuses the exact edit this repair exists to allow: a
  // subject-only PUT on a row that carries a pattern would resolve one, enter
  // the block, and be told its channel kind does not support patterns — about a
  // value the caller never sent. A stored value passed these checks when it was
  // set; re-judging it on an unrelated edit turns a carry-forward into a
  // refusal.
  //
  // Mentioning EITHER field opens the block, and both resolved values are then
  // judged together: supplying `patternArgs` alone is a real request, and it
  // has to be checked against the reference already stored.
  const patternRef = patchedValue(input.patternRef, existing?.patternRef ?? null);
  const patternArgs = input.patternArgs ?? existing?.patternArgs ?? [];
  const mentionsPattern = input.patternRef !== undefined || input.patternArgs !== undefined;
  if (mentionsPattern && (patternArgs.length > 0 || patternRef)) {
    // 🔴 422 naming the field, not a 400 (AC5, §1 of the contract standards):
    // `patternRef` and `patternArgs` are REQUEST-BODY fields, and a body field
    // the caller can correct is a `VALIDATION_FAILED` carrying
    // `details.fields.<field>` — which is what tells a form which input to put
    // the message under. The same reconciliation W7.14 applied elsewhere.
    if (!kindSupportsPattern(channelKind)) {
      throw new ValidationError(
        { patternRef: "notification.pattern_not_supported_for_kind" },
        {
          messageKey: "notification.pattern_not_supported_for_kind",
          terms: { kind: `notification.kind_word.${channelKind}` },
        },
      );
    }
    // Every argument must be a variable the EVENT declares. A pattern whose
    // argument list does not match is refused HERE, naming the mismatch, rather
    // than sent to a gateway that answers with a rejection and a charge.
    const undeclared = patternArgs.filter((name) => !def.variables.includes(name));
    if (undeclared.length > 0) {
      throw new ValidationError(
        { patternArgs: "notification.pattern_args_undeclared" },
        {
          messageKey: "notification.pattern_args_undeclared",
          params: { undeclared: undeclared.join(", "), allowed: def.variables.join(", ") },
        },
      );
    }
    if (!patternRef?.trim()) {
      throw new ValidationError(
        { patternRef: "notification.pattern_ref_required" },
        { messageKey: "notification.pattern_ref_required" },
      );
    }
  }

  // Buttons are a chat message's (M81 T81.15), refused on any other kind, and
  // held to the contract here so that nine of them, or one that neither links
  // nor answers, is a named field of this request and not a skipped delivery.
  let buttons: ChatButton[] | undefined;
  if (input.buttons !== undefined) {
    if (contractForKind(channelKind) !== "chat" && input.buttons.length > 0) {
      throw new ValidationError(
        { buttons: "notification.buttons_not_supported_for_kind" },
        {
          messageKey: "notification.buttons_not_supported_for_kind",
          params: { kind: channelKind },
        },
      );
    }
    try {
      assertChatButtons(input.buttons, { template: true });
    } catch (err) {
      if (!(err instanceof ChatMessageError)) throw err;
      throw new ValidationError(
        { buttons: "notification.buttons_invalid" },
        { messageKey: "notification.buttons_invalid", params: { reason: err.message } },
      );
    }
    assertTemplateVariables(
      input.buttons.map((button) => button.text).join(" "),
      input.buttons.map((button) => `${button.url ?? ""} ${button.data ?? ""}`).join(" "),
      def.variables,
    );
    buttons = input.buttons.map((button) => ({
      text: button.text,
      ...(button.url ? { url: button.url } : {}),
      ...(button.data ? { data: button.data } : {}),
    }));
  }
  const storedAs =
    buttons === undefined
      ? {}
      : {
          buttons:
            buttons.length > 0 ? (buttons as unknown as Prisma.InputJsonValue) : Prisma.JsonNull,
        };

  const saved = existing
    ? await updateTemplate(existing.id, {
        subject: input.subject,
        body,
        patternRef,
        patternArgs,
        ...storedAs,
        isCustomized: true,
      })
    : await createTemplate({
        eventKey: key,
        channelKind,
        audience,
        locale,
        subject: input.subject,
        body,
        patternRef,
        patternArgs,
        ...storedAs,
        isCustomized: true,
      });
  return toDTO(saved, locale, false, def.variables);
}

export async function resetTemplateForAdmin(
  key: string,
  channelKind: ChannelKind,
  audience: NotificationAudience,
  locale: string,
): Promise<TemplateDTO> {
  const def = requireEvent(key, channelKind);
  const existing = await findTemplate(key, channelKind, audience, locale);

  // The fallback-locale row is the code-managed base: reset restores the seeded
  // default copy. A TRANSLATION row is instead removed, so the locale falls back.
  if (locale === FALLBACK_LOCALE) {
    if (!existing)
      throw new NotFoundError({ messageKey: "notification.no_template_exists_for_this_event" });
    const updated = await updateTemplate(existing.id, {
      // The copy of THIS KIND (F-558), as the boot sync and the send read it.
      subject: (def.defaultsByKind?.[channelKind] ?? def.defaults).subject,
      body: (def.defaultsByKind?.[channelKind] ?? def.defaults).body,
      patternRef: null,
      patternArgs: [],
      buttons: Prisma.JsonNull,
      isCustomized: false,
    });
    return toDTO(updated, locale, false, def.variables);
  }

  if (existing) await deleteTemplate(existing.id);
  const { row, fallsBack } = await resolveExactOrFallback(key, channelKind, audience, locale);
  return toDTO(row, locale, fallsBack, def.variables);
}

/** A preview, plus what an operator needs to be told about it (#343 AC2). */
export type TemplatePreview = ChannelMessage & {
  /**
   * Placeholders the message references that the event does not declare.
   *
   * Named rather than left to render as a literal `{{orderNumber}}` in the
   * output. The invisible failure is the one this feature exists to prevent,
   * and a marker in a body an operator is skimming is very nearly invisible —
   * `assertTemplateVariables` refuses these on SAVE, so a stored row carrying
   * one got there before the event dropped the variable, which is exactly the
   * case nobody is looking for.
   */
  unresolved: string[];
};

/**
 * Renders a preview from sample context — either a candidate subject/body the
 * admin is about to save (sanitized + validated first) or the template a SEND
 * would use for this locale. No send; the same render path as delivery, so
 * escaping is proven.
 *
 * Resolved through `resolveTemplateForSend` and not through this file's own
 * `resolveExactOrFallback` (T51.3a AC7). The admin chain answers "what is
 * stored", which is the right question for the editor and the wrong one here:
 * it 404s on an event nobody has saved a template for, and that is precisely
 * the event an operator wants to preview. The send chain falls back to the copy
 * the event ships with, so the preview shows what would actually go out.
 */
/**
 * A chat template's buttons as a preview renders them (M81 T81.15). A link
 * that is a placeholder is shown as a sample address: the sample value of a
 * variable is `[name]`, which is no address, and the render would refuse the
 * button an operator is trying to look at.
 */
function previewButtons(stored: unknown): unknown {
  if (!Array.isArray(stored)) return stored;
  return stored.map((button: unknown) => {
    const url = (button as { url?: unknown } | null)?.url;
    if (typeof url !== "string") return button;
    return {
      ...(button as object),
      url: url.replace(/^\s*\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/, "https://example.test/$1"),
    };
  });
}

export async function previewTemplateForAdmin(
  key: string,
  channelKind: ChannelKind,
  audience: NotificationAudience,
  locale: string,
  candidate?: { subject?: string; body?: string },
): Promise<TemplatePreview> {
  const def = requireEvent(key, channelKind);
  const row = await resolveTemplateForSend(
    key,
    channelKind,
    audience,
    locale,
    await getDefaultLocale(),
  );
  // Unreachable behind `requireEvent`, which has already refused an unknown
  // event and a kind this one does not route to — the two cases the chain
  // returns null for. Kept as the null guard the type asks for rather than
  // asserted away: a later change to `requireEvent` should surface as a 404,
  // not as a crash on `row.subject`.
  if (!row)
    throw new NotFoundError({ messageKey: "notification.no_template_exists_for_this_event" });

  let subject = row.subject;
  let body = row.body;
  // The copy's language: the resolved row's, or the one the operator is
  // editing when the preview is of an unsaved candidate (#1276).
  let copyLocale = row.locale ?? null;
  if (candidate?.subject !== undefined || candidate?.body !== undefined) {
    copyLocale = locale;
    subject = candidate.subject ?? row.subject;
    body =
      contractForKind(channelKind) === "email"
        ? sanitizeTemplateBody(candidate.body ?? row.body)
        : (candidate.body ?? row.body);
    assertTemplateVariables(subject, body, def.variables);
  }

  const context = contextForReader(
    Object.fromEntries(def.variables.map((v) => [v, `[${v}]`])),
    copyLocale ?? locale,
    await readerFormat(),
  );
  // The same render path as delivery, so the preview proves the escaping and
  // the truncation rather than approximating them.
  const message = renderForContract(
    {
      subject,
      body,
      patternRef: row.patternRef,
      patternArgs: row.patternArgs,
      locale: copyLocale,
      buttons: previewButtons((row as { buttons?: unknown }).buttons),
    },
    context,
    { contract: contractForKind(channelKind), to: "[recipient]", brand: await getEmailBrand() },
  );

  // Read off the source, not off the rendered output: a `text` contract strips
  // markup and a `pattern` one produces no body at all, so looking for leftover
  // markers in the result would miss them on two of the five shapes.
  const declared = new Set(def.variables);
  const unresolved = [
    ...new Set([...collectPlaceholders(subject), ...collectPlaceholders(body)]),
  ].filter((name) => !declared.has(name));

  return { ...message, unresolved };
}
