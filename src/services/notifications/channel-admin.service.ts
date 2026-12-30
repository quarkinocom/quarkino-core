import { nameAsked } from "./channel-name.js";
import type { NotificationChannel } from "../../generated/prisma/client.js";
import { logger } from "../../lib/logger.js";
import {
  classifyProviderFailure,
  failureReasonMessageKey,
  newCorrelationId,
  type FailureReason,
} from "./providers/failure-reason.js";
import { eventsLosingTheirRoute } from "./notify.js";
import { reachOf } from "./channels/reach.js";
import {
  clearOtherDefaults,
  createChannel,
  deleteChannel,
  findChannelById,
  findChannelByName,
  findChannelHealth,
  listChannelHealth,
  listChannels,
  updateChannel,
} from "../../repositories/notifications/notification.repository.js";
import { encryptSecret } from "../../lib/crypto/secret-box.js";
import {
  IDENTITY_LOCALE_PATTERN,
  identityFieldsOf,
  type ChannelIdentities,
} from "./channels/identity.js";
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from "../../utils/app-error.js";
import { findProvider, resolveProvider } from "./providers/registry.js";
import type { ChannelConfigField, NotificationChannelProvider } from "./providers/types.js";
import { describeConfigField, type ChannelConfigFieldDescription } from "./providers/describe.js";
import { renderForContract, RenderContractError } from "./render/for-contract.js";
import { ownDestinationFor } from "./test-send.service.js";
import { getEmailBrand } from "./email-brand.js";
import { BUILT_IN_COPY_LOCALE } from "./events/define.js";
import { CHANNEL_KIND_FEATURE, type ChannelKind } from "./channels/kinds.js";
import { KIND_STOP_MESSAGE, kindStoppedBecause } from "./limits.js";
import { isFeatureEnabled } from "../features/feature-state.js";
import { CATCH_ALL } from "./channels/destination-match.js";
import {
  breakerStateOf,
  deliveryHealthFor,
  type BreakerState,
  type DeliveryHealth,
} from "./channel-health.service.js";

/**
 * Managing channel configurations (M10 T10.6, generalised by M41 T41.1b).
 *
 * The change M41 makes is that nothing here knows what an SMTP channel is any
 * more. A provider declares its config fields and marks the secret ones, and
 * this service stores, masks and validates from that declaration — so adding a
 * field to a plugin changes the admin form with no route change, and a new
 * plugin cannot forget to encrypt its credential because it no longer performs
 * that step.
 */

/** A config as it arrives on write: plain values, secrets in the clear. */
export type ChannelConfigInput = Record<
  string,
  string | number | boolean | null | undefined | ChannelIdentities
>;

export interface CreateChannelInput {
  name: string;
  type: string;
  config: ChannelConfigInput;
  isActive?: boolean;
  isDefault?: boolean;
  /** Ordered destination prefixes; `*` is the catch-all (M41 T41.1e). */
  destinationMatch?: string[];
}

export interface UpdateChannelInput {
  name?: string;
  config?: ChannelConfigInput;
  isActive?: boolean;
  isDefault?: boolean;
  destinationMatch?: string[];
}

/**
 * The masked DTO.
 *
 * A secret field NEVER appears — it is replaced by `has<Field>: true|false`, so
 * the form can say "a password is set" without the endpoint ever being a way to
 * read one back out.
 */
export interface ChannelDTO {
  id: string;
  name: string;
  type: string;
  kind: ChannelKind;
  /**
   * Whether a unit composed here declares the type (M81 T81.15). False for a
   * channel whose provider came with a module this instance does not run: it
   * is kept and listed, sends nothing, and `kind` and `configFields` are then
   * not known.
   */
  available: boolean;
  isActive: boolean;
  isDefault: boolean;
  destinationMatch: string[];
  config: Record<string, unknown>;
  /** The declared schema, so the admin form is generated rather than authored. */
  configFields: readonly ChannelConfigFieldDescription[];
  health?: BreakerState;
  /**
   * How much of what this channel accepted actually arrived (M51 T51.4a).
   *
   * Beside `health` rather than folded into it: one says whether the provider
   * can be reached, the other whether its messages land, and an operator
   * looking at a channel that is up and delivering to nobody needs to see both
   * facts separately to understand what they are looking at.
   */
  deliveryHealth?: DeliveryHealth;
  createdAt: Date;
  updatedAt: Date;
}

// The stored shape is a JSON object of primitives; naming it as one keeps the
// Prisma boundary typed rather than cast at the call site.
type StoredConfig = Record<string, string | number | boolean | ChannelIdentities>;

function fieldsFor(type: string): readonly ChannelConfigField[] {
  return findProvider(type)?.configFields ?? [];
}

function capitalise(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/**
 * The masked projection of a stored config.
 *
 * Driven entirely by the declaration: a field the plugin marks secret cannot be
 * returned even by accident, because the only branch that copies a value is the
 * one for fields that are NOT secret.
 */
function maskConfig(type: string, stored: Partial<StoredConfig>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of fieldsFor(type)) {
    if (field.secret) {
      const value = stored[field.name];
      out[`has${capitalise(field.name)}`] = typeof value === "string" && value.length > 0;
      continue;
    }
    out[field.name] = stored[field.name] ?? null;
  }
  // Not masked, deliberately (#350 AC5, AC7): a sender identity is what an
  // operator came to the screen to read, and it holds no credential — the
  // registry refuses a provider that declares a field as both.
  out.identities = stored.identities ?? {};
  return out;
}

function toDTO(
  channel: NotificationChannel,
  health?: BreakerState,
  deliveryHealth?: DeliveryHealth,
): ChannelDTO {
  const provider = findProvider(channel.type);
  return {
    id: channel.id,
    name: channel.name,
    type: channel.type,
    kind: provider?.kind ?? "email",
    available: provider !== undefined,
    isActive: channel.isActive,
    isDefault: channel.isDefault,
    destinationMatch: channel.destinationMatch,
    config: maskConfig(channel.type, (channel.config ?? {}) as StoredConfig),
    configFields: fieldsFor(channel.type).map(describeConfigField),
    ...(health ? { health } : {}),
    ...(deliveryHealth ? { deliveryHealth } : {}),
    createdAt: channel.createdAt,
    updatedAt: channel.updatedAt,
  };
}

/**
 * 🔒 Refuse a config write that re-points a stored credential (#918).
 *
 * The rule is on the RESULTING state, like every other guard this codebase
 * learned to write that way: a scoped field whose stored value and merged value
 * differ is a rebinding, whether the caller changed it deliberately or sent it
 * alongside something else.
 *
 * It fires only when there is a credential to protect — a channel that holds no
 * secret yet, and a create, have nothing to replay — and only when the caller
 * did not supply one. Every held secret must be re-supplied, not just one: a
 * provider with two credentials would otherwise have its second one replayed at
 * the new destination while the first was rotated.
 */
function assertScopedSecretsResupplied(
  fields: readonly ChannelConfigField[],
  input: ChannelConfigInput,
  existing: Partial<StoredConfig>,
  merged: Partial<StoredConfig>,
): void {
  const rebound = fields
    .filter((field) => field.scopesSecret)
    .filter((field) => merged[field.name] !== existing[field.name])
    .map((field) => field.name);
  if (rebound.length === 0) return;

  // A secret that is STORED and not being replaced is one that would be
  // replayed at the new destination. Not a system-owned one (M81 review A2):
  // nobody can supply it, it is never sent anywhere, and the caller drops it.
  const held = fields.filter(
    (field) =>
      field.secret &&
      !field.systemOwned &&
      existing[field.name] !== undefined &&
      existing[field.name] !== "",
  );
  const stale = held.filter((field) => {
    const supplied = input[field.name];
    return !(typeof supplied === "string" && supplied !== "");
  });
  if (held.length === 0 || stale.length === 0) return;

  const fieldErrors: Record<string, string> = {};
  for (const name of [...rebound, ...stale.map((field) => field.name)]) {
    fieldErrors[name] = "notification.channel_rebind_needs_secret";
  }
  throw new ValidationError(fieldErrors, {
    messageKey: "notification.channel_rebind_needs_secret",
    params: { fields: rebound.join(", "), secrets: stale.map((f) => f.name).join(", ") },
  });
}

/**
 * Whether a request's value for a system-owned field differs from what is
 * stored (M81 review A2).
 *
 * A secret cannot be compared (it is boxed, and the form was never given it),
 * so any value at all is a change, and the empty string keeps its meaning of
 * "leave the stored one alone". Anything else is compared as text with what is
 * stored, `null` and the empty string both reading as "nothing".
 */
function wouldChangeSystemField(
  field: ChannelConfigField,
  supplied: unknown,
  stored: unknown,
): boolean {
  const text = (value: unknown): string =>
    value === null || value === undefined
      ? ""
      : typeof value === "string"
        ? value
        : JSON.stringify(value);
  if (field.secret) return text(supplied) !== "";
  return text(supplied) !== text(stored);
}

/**
 * Validate an incoming config against the plugin's declared schema and build
 * what is stored — secret fields encrypted, per the declaration.
 *
 * Per-field errors rather than one "invalid config": an operator setting up a
 * gateway with six fields needs to know which one, and a 400 saying "invalid"
 * leaves them guessing.
 */
function buildStoredConfig(
  type: string,
  input: ChannelConfigInput,
  existing: Partial<StoredConfig> = {},
  writer: "operator" | "system" = "operator",
): Partial<StoredConfig> {
  const fields = fieldsFor(type);
  // Asked of the registry, not of the field count: the inbox has nothing to
  // configure and was refused here as a type nobody registered (#210).
  if (!findProvider(type)) {
    throw new BadRequestError({
      messageKey: "notification.channel_type_unregistered",
      params: { type },
    });
  }

  const merged: Partial<StoredConfig> = { ...existing };
  /*
   * Path → reason key, not a list of names (#1099, carried from W8.1).
   *
   * This function already knew every offending field and threw the knowledge
   * away, joining the names into one sentence behind a 400 with no
   * `details.fields`. Its own neighbour twenty lines up — the rebind refusal —
   * answers 422 with the map, so one request to one endpoint answered a bad
   * config two ways depending on which half caught it.
   *
   * The reason travels with the path because the causes differ and the operator
   * cannot tell them apart from the field name: `senderId` may be absent, may
   * be the wrong type, or may be present and not match the provider's pattern,
   * and "invalid or incomplete" covers all three without naming any.
   */
  const errors: Record<string, string> = {};

  for (const field of fields) {
    const supplied = input[field.name];
    if (supplied === undefined) continue;
    // 🔒 M81 review A2. A field the system writes is not an operator's to set:
    // the webhook secret of a bot, replaced with one the operator knows, lets
    // them post updates as anybody. Refused by field, and only when the
    // request would CHANGE it, so a form that sends back what it read is not
    // punished for it.
    if (field.systemOwned && writer === "operator") {
      if (wouldChangeSystemField(field, supplied, existing[field.name])) {
        errors[field.name] = "validation.system_owned";
      }
      continue;
    }
    // #146: an optional field is cleared by `null`, or by `""` where it is text.
    // Before this a field with a format refused `""` as the wrong format, and
    // `null` as an object, so a value once set could never be taken away. A
    // secret keeps its own meaning of `""` (leave it alone, below), and a
    // required field is not clearable: the sweep below reports it missing.
    if (!field.secret && (supplied === null || (supplied === "" && field.type === "string"))) {
      if (field.required) errors[field.name] = "validation.required";
      else delete merged[field.name];
      continue;
    }
    // A declared field is a string, a number or a boolean. `identities` is the
    // one object this config takes, and it is validated below rather than here
    // — anything else arriving as an object is a caller error, refused by name.
    if (typeof supplied === "object") {
      errors[field.name] = "validation.invalid";
      continue;
    }

    if (field.secret) {
      // An empty string means "leave the stored secret alone" — the form cannot
      // echo it back, so it has nothing to resubmit.
      if (typeof supplied === "string" && supplied !== "") {
        merged[field.name] = encryptSecret(supplied);
      }
      continue;
    }

    if (field.type === "number") {
      const value = typeof supplied === "number" ? supplied : Number(supplied);
      if (!Number.isFinite(value)) errors[field.name] = "validation.invalid";
      else if (
        (field.min !== undefined && value < field.min) ||
        (field.max !== undefined && value > field.max)
      ) {
        // The range is the field's own declaration (#135), the one the catalogue
        // publishes. No limit in the reason: it may interpolate nothing, below.
        errors[field.name] = "validation.invalid";
      } else merged[field.name] = value;
      continue;
    }
    if (field.type === "boolean") {
      merged[field.name] = supplied === true || supplied === "true";
      continue;
    }
    const value = String(supplied);
    if (field.pattern && !field.pattern.test(value)) errors[field.name] = "validation.pattern";
    else if (field.options && !field.options.includes(value))
      errors[field.name] = "validation.invalid";
    else merged[field.name] = value;
  }

  // 🔒 #918 / W8.1 — a stored credential is not usable against a destination
  // the caller has just changed.
  //
  // The read mask holds: a secret is stored boxed and served as
  // `has<Field>: true`. The EGRESS path defeated it, because three correct
  // properties compose. `host` is an ordinary field a PATCH may change; the
  // merge above keeps a stored secret the request did not mention, which is
  // necessary or every edit would demand the password; and `/verify` then
  // opens an authenticated connection to whatever `host` now says. Two
  // requests, and an operator who cannot READ the password has made the
  // instance offer it to a relay they control.
  //
  // So: changing a field the credential is scoped to invalidates the stored
  // one. Supplying it again is the proof the caller holds what they are about
  // to point somewhere else.
  //
  // This runs on the merged value rather than on the input, so the comparison
  // is "what will be stored" against "what is stored" — a PATCH re-sending the
  // same host is not a rebinding.
  assertScopedSecretsResupplied(fields, input, existing, merged);

  // What the system wrote, it wrote for the destination the channel had (M81
  // review A2): a webhook registered with one messenger means nothing at
  // another. Re-pointing the channel drops it, and the command is run again.
  if (
    writer === "operator" &&
    fields.some((field) => field.scopesSecret && merged[field.name] !== existing[field.name])
  ) {
    for (const field of fields) if (field.systemOwned) delete merged[field.name];
  }

  // The per-locale sender identities (M51 T51.6a, #350). Validated HERE, at
  // configuration time, because a sender id that is one character too long
  // fails every send it is ever used for — and discovering that at send time
  // means discovering it from a delivery log (#350 AC3).
  const identities = validateIdentities(type, input.identities, errors);
  if (identities) merged.identities = identities;

  for (const field of fields) {
    if (!field.required) continue;
    const value: unknown = merged[field.name];
    // 🔴 Only where nothing more specific was already recorded. This sweep runs
    // AFTER the per-field loop and asks a weaker question — is the merged value
    // empty — which is true of every field the loop rejected, because a
    // rejected value is never merged. A plain assignment here therefore
    // rewrites "Has an invalid format" as "This field is required" for the one
    // population that knows exactly what is wrong: the operator who typed a
    // port of `not-a-number` would be told the port was missing.
    if (value === undefined || value === null || value === "") {
      errors[field.name] ??= "validation.required";
    }
  }

  const offenders = Object.keys(errors);
  if (offenders.length > 0) {
    // Deliberately names the FIELDS and never echoes a value: an error message
    // that quoted the offending input would quote a credential.
    //
    // 🔴 Every per-field reason is a `validation.*` key that interpolates
    // NOTHING, and that is a constraint rather than a preference: the error
    // handler localises a `details.fields` value with the ERROR's params —
    // `{ fields }` here — so a value keyed on `validation.type` would render
    // "Must be of type {type}" with the brace still in it, in the map a panel
    // puts next to the input.
    throw new ValidationError(errors, {
      messageKey: "notification.channel_config_invalid",
      params: { fields: offenders.join(", ") },
    });
  }
  return merged;
}

/**
 * An ordered destination match, validated.
 *
 * A prefix is `*` or a dialing code. Anything else is refused, because a match
 * rule that never matches is a channel that silently never receives traffic —
 * and the symptom is "the SMS just does not arrive".
 */
function normaliseDestinationMatch(rules: string[] | undefined): string[] | undefined {
  if (rules === undefined) return undefined;
  const out: string[] = [];
  for (const raw of rules) {
    const rule = raw.trim();
    if (rule === CATCH_ALL) {
      out.push(CATCH_ALL);
      continue;
    }
    if (!/^\+\d{1,6}$/.test(rule)) {
      throw new BadRequestError({
        messageKey: "notification.destination_match_invalid",
        params: { rule },
      });
    }
    out.push(rule);
  }
  return out;
}

/**
 * Check a submitted `identities` map and return what to store.
 *
 * Every refusal is named as `identities.<locale>.<field>`, in the same shape
 * the per-field errors above use — an operator with six locales needs to know
 * which one, and a 400 saying "invalid" leaves them guessing.
 *
 * An empty map is stored as an empty map rather than dropped, so clearing every
 * override is expressible.
 */
function validateIdentities(
  type: string,
  supplied: unknown,
  errors: Record<string, string>,
): ChannelIdentities | undefined {
  if (supplied === undefined) return undefined;
  if (typeof supplied !== "object" || supplied === null || Array.isArray(supplied)) {
    errors.identities = "validation.invalid";
    return undefined;
  }

  const allowed = new Map(identityFieldsOf(type).map((field) => [field.name, field]));
  const out: ChannelIdentities = {};

  for (const [locale, values] of Object.entries(supplied as Record<string, unknown>)) {
    // Loose on purpose: a locale added next year needs a KEY, not a migration
    // and not an entry in a list this file would then have to be kept in step
    // with (#350 AC6).
    if (!IDENTITY_LOCALE_PATTERN.test(locale)) {
      errors[`identities.${locale}`] = "validation.pattern";
      continue;
    }
    if (typeof values !== "object" || values === null || Array.isArray(values)) {
      errors[`identities.${locale}`] = "validation.invalid";
      continue;
    }
    const entry: Record<string, string> = {};
    for (const [name, value] of Object.entries(values as Record<string, unknown>)) {
      const field = allowed.get(name);
      // Not an identity field — which includes every secret field, since a
      // provider may not declare one as both (#350 AC5).
      if (!field) {
        errors[`identities.${locale}.${name}`] = "validation.additionalProperties";
        continue;
      }
      if (typeof value !== "string") {
        errors[`identities.${locale}.${name}`] = "validation.invalid";
        continue;
      }
      if (value === "") continue; // an empty override is a removed override
      const pattern = field.identityPattern ?? field.pattern;
      if (pattern && !pattern.test(value)) {
        errors[`identities.${locale}.${name}`] = "validation.pattern";
        continue;
      }
      entry[name] = value;
    }
    out[locale] = entry;
  }
  return out;
}

export async function listChannelsForAdmin(): Promise<ChannelDTO[]> {
  const [channels, health] = await Promise.all([listChannels(), listChannelHealth()]);
  const byChannel = new Map(health.map((row) => [row.channelId, row]));
  return Promise.all(
    channels.map(async (channel) =>
      toDTO(
        channel,
        breakerStateOf(byChannel.get(channel.id)),
        await deliveryHealthFor(channel.id, channel.type),
      ),
    ),
  );
}

export async function getChannelForAdmin(id: string): Promise<ChannelDTO> {
  const channel = await findChannelById(id);
  if (!channel)
    throw new NotFoundError({ messageKey: "notification.notification_channel_not_found" });
  return toDTO(
    channel,
    breakerStateOf(await findChannelHealth(id)),
    await deliveryHealthFor(channel.id, channel.type),
  );
}

export async function createChannelForAdmin(input: CreateChannelInput): Promise<ChannelDTO> {
  if (await findChannelByName(input.name)) {
    throw new ConflictError({ messageKey: "notification.a_notification_channel_with_this_name" });
  }
  // The registry decides what a channel type IS. A type with no plugin is
  // refused here rather than saved and discovered on the first send.
  const provider = findProvider(input.type);
  if (!provider) {
    throw new BadRequestError({
      messageKey: "notification.channel_type_unregistered",
      params: { type: input.type },
    });
  }
  // A kind whose feature is off is not offered (M72 T72.9): an SMS gateway is
  // configured after somebody decided SMS may spend, not before. A channel
  // created while it was on is kept when it goes off, and sends nothing.
  // The kind is the provider's own word, not the shipped table's: a module's
  // type is not in that table, and its kind's switch stops it all the same.
  const kind = provider.kind;
  const feature = CHANNEL_KIND_FEATURE[kind];
  if (feature && !(await isFeatureEnabled(feature))) {
    throw new BadRequestError({
      messageKey: "notification.channel_kind_feature_off",
      params: { kind, feature },
    });
  }
  const config = buildStoredConfig(input.type, input.config);
  const isDefault = input.isDefault ?? false;
  const created = await createChannel({
    name: input.name,
    type: input.type,
    config,
    isActive: input.isActive ?? true,
    isDefault,
    destinationMatch: normaliseDestinationMatch(input.destinationMatch) ?? [],
  });
  if (isDefault) await clearOtherDefaults(input.type, created.id);
  return toDTO(created);
}

export async function updateChannelForAdmin(
  id: string,
  { ...input }: UpdateChannelInput,
  /** The language of the form that is saved (`nameAsked`). */
  locale: string,
): Promise<ChannelDTO> {
  const existing = await findChannelById(id);
  if (!existing)
    throw new NotFoundError({ messageKey: "notification.notification_channel_not_found" });
  if (input.name !== undefined) input.name = nameAsked(existing, input.name, locale);

  if (input.name && input.name !== existing.name) {
    const clash = await findChannelByName(input.name);
    if (clash && clash.id !== id) {
      throw new ConflictError({ messageKey: "notification.a_notification_channel_with_this_name" });
    }
  }

  // AC5: deactivating the last reachable channel is the SAME silent drop
  // through a different door. `candidateChannels` skips an inactive channel
  // exactly as it skips a deleted one, so a guard on delete alone would have
  // been a patch — the operator who cannot delete it can switch it off instead,
  // and nothing would have said a word.
  if (input.isActive === false && existing.isActive) {
    await assertNothingLosesItsRoute(id, "deactivate");
  }

  const data: Parameters<typeof updateChannel>[1] = {};
  if (input.name !== undefined) data.name = input.name;
  if (input.isActive !== undefined) data.isActive = input.isActive;
  if (input.isDefault !== undefined) data.isDefault = input.isDefault;
  if (input.config !== undefined) {
    data.config = buildStoredConfig(
      existing.type,
      input.config,
      (existing.config ?? {}) as StoredConfig,
    );
  }
  const destinationMatch = normaliseDestinationMatch(input.destinationMatch);
  if (destinationMatch !== undefined) data.destinationMatch = destinationMatch;

  const updated = await updateChannel(id, data);
  if (input.isDefault === true) await clearOtherDefaults(existing.type, id);
  return toDTO(updated);
}

/**
 * The system writing the fields that are its own (M81 review A2).
 *
 * The one door to a `systemOwned` field, and it opens on nothing else: a name
 * that is not such a field of the channel's type is a programming error and
 * throws, so this cannot become a way round the checks an operator's edit
 * goes through. Never called with anything that came from a request.
 */
export async function writeSystemChannelConfig(
  id: string,
  config: Readonly<Record<string, string>>,
): Promise<void> {
  const existing = await findChannelById(id);
  if (!existing)
    throw new NotFoundError({ messageKey: "notification.notification_channel_not_found" });
  const owned = new Set(
    fieldsFor(existing.type)
      .filter((field) => field.systemOwned)
      .map((field) => field.name),
  );
  const foreign = Object.keys(config).filter((name) => !owned.has(name));
  if (foreign.length > 0) {
    throw new Error(
      `writeSystemChannelConfig: ${foreign.join(", ")} of a ${existing.type} channel is not a ` +
        "system-owned field",
    );
  }
  await updateChannel(id, {
    config: buildStoredConfig(
      existing.type,
      config,
      (existing.config ?? {}) as StoredConfig,
      "system",
    ),
  });
}

/**
 * Refuse if this channel is the last one some enabled event can reach (#919).
 *
 * 🔴 The guard this replaces was on `isDefault`, and `isDefault` is a FLAG that
 * `PATCH` can clear. Clear it, then delete: the protection was one request away
 * from being switched off by somebody who did not know that is what they were
 * doing. A guard on a property one of the guarded endpoints can change is not a
 * guard.
 *
 * The property that matters is REACHABILITY, and it is computed by
 * `eventsLosingTheirRoute` from the same grouping and channel resolution the
 * send uses — not by a second predicate here, which would agree with the send
 * until the day it did not.
 *
 * §6.10 chose refuse over fall-back: a fallback needs a default that is
 * guaranteed to exist, and the guarantee is exactly what this issue shows is
 * missing. The refusal NAMES the events, because a refusal an operator cannot
 * act on is a wall.
 */
async function assertNothingLosesItsRoute(id: string, action: "delete" | "deactivate") {
  const losing = await eventsLosingTheirRoute(id, action === "delete" ? "deleted" : "inactive");
  if (losing.length === 0) return;
  throw new ConflictError({
    messageKey:
      action === "delete"
        ? "notification.channel_last_reachable_delete"
        : "notification.channel_last_reachable_deactivate",
    params: { events: losing.join(", "), count: losing.length },
  });
}

export async function deleteChannelForAdmin(id: string): Promise<void> {
  const existing = await findChannelById(id);
  if (!existing)
    throw new NotFoundError({ messageKey: "notification.notification_channel_not_found" });
  await assertNothingLosesItsRoute(id, "delete");
  await deleteChannel(id);
}

/**
 * Which switch stopped a test send, when one did (#931).
 *
 * `null` means nothing stopped it: the message was handed to the provider, and
 * `ok` then says whether the provider accepted it. That distinction is the whole
 * point — "we refused to try" and "we tried and it failed" are different facts
 * with different next actions, and an operator shown one sentence for both goes
 * looking in the wrong place.
 */
export type TestBlockedBy =
  | "event_disabled"
  | "route_disabled"
  | "no_route"
  | "channel_inactive"
  | "no_template"
  | "no_provider"
  // The kind's feature is off, or the kill switch is thrown (M72 T72.9): the
  // same two refusals an ordinary send of the kind gets.
  | "feature_off"
  | "kill_switch";

export interface TestResult {
  ok: boolean;
  /**
   * What the operator is told. A CLASSIFIED sentence, never the provider's own
   * words (#917) — see `providerFailure` below.
   */
  error?: string;
  /** Which of the five things went wrong, from a closed set. */
  reason?: FailureReason;
  /** What support quotes to find the log line carrying the provider's message. */
  correlationId?: string;
  /** The switch that stopped it, or `null` when the provider was actually called. */
  blockedBy?: TestBlockedBy | null;
}

/**
 * 🔒 Turn a provider exception into an answer that discloses nothing (#917).
 *
 * `safeError` used to be `err.message.slice(0, 200)`, and **truncation is not
 * redaction**: the first 200 characters of an SMTP rejection are exactly the
 * part that names the account, the host and the credential. The SMS provider in
 * the same tree already refused to carry the vendor message, with a comment
 * saying why — "an error string can carry a key back" — so this surface had two
 * providers with opposite postures and only one of them was safe.
 *
 * The body gets a classification and a correlation id. The LOG gets that id and
 * the provider's own words, so support loses nothing (AC2).
 */
export function providerFailure(
  err: unknown,
  context: { channelId: string; channelType: string; surface: string },
): TestResult {
  const reason = classifyProviderFailure(err);
  const correlationId = newCorrelationId();
  logger.warn(
    { err, correlationId, reason, ...context },
    "a notification provider refused; the caller was given the classification and this id",
  );
  return {
    ok: false,
    reason,
    correlationId,
    error: failureReasonMessageKey(reason),
    blockedBy: null,
  };
}

/** Connection test — proves the credentials work without sending anything. */
export async function verifyChannelForAdmin(id: string): Promise<TestResult> {
  const channel = await findChannelById(id);
  if (!channel)
    throw new NotFoundError({ messageKey: "notification.notification_channel_not_found" });
  try {
    await resolveProvider(channel.type).verify(channel.config);
    return { ok: true, blockedBy: null };
  } catch (err) {
    return providerFailure(err, {
      channelId: channel.id,
      channelType: channel.type,
      surface: "verify",
    });
  }
}

/**
 * Where a chat's test goes: the acting operator's own subject at the channel's
 * identity provider, never an id somebody typed (M81 T81.15). An operator the messenger does not know has
 * nowhere to be sent a test, which is refused as one with no email address is.
 */
async function testChatFor(
  provider: Pick<NotificationChannelProvider, "kind" | "reaches" | "addressedIdentity">,
  config: unknown,
  operatorId: string,
): Promise<string> {
  const reach = await reachOf(provider, config, operatorId);
  if (!reach.reached) {
    throw new BadRequestError({ messageKey: "notification.test_no_chat_identity" });
  }
  return reach.to;
}

/**
 * Where a channel's test goes, and an event's, by the kind of the channel (F-239, F-542).
 *
 * An email test goes to the operator's email, and only an email test needs
 * one. A text goes to their verified phone, a push to the account (with a
 * registered browser), an inbox test to the account, a chat to their subject
 * at the channel's identity provider. Never an address somebody typed. A kind
 * the operator cannot be reached on is refused as a 400 with a message of its
 * own.
 */
export async function testDestinationFor(
  provider: Pick<NotificationChannelProvider, "kind" | "reaches" | "addressedIdentity">,
  config: unknown,
  operator: { id: string; email: string | null },
): Promise<string> {
  if (provider.kind === "email") {
    if (!operator.email) {
      throw new BadRequestError({ messageKey: "notification.the_acting_admin_has_no_email" });
    }
    return operator.email;
  }
  if (provider.kind === "chat") {
    return testChatFor(provider, config, operator.id);
  }
  const own = await ownDestinationFor(operator.id, provider.kind);
  if ("refusal" in own) throw new BadRequestError({ messageKey: own.refusal });
  return own.to;
}

/** Sends a test notification through this channel to the acting admin, on the channel's kind. */
export async function testChannelForAdmin(
  id: string,
  operator: { id: string; email: string | null },
): Promise<TestResult> {
  const channel = await findChannelById(id);
  if (!channel)
    throw new NotFoundError({ messageKey: "notification.notification_channel_not_found" });

  const provider = findProvider(channel.type);
  if (!provider) {
    return { ok: false, blockedBy: "no_provider", error: "notification.test_no_provider" };
  }
  // A test through an SMS gateway is an SMS, and bills as one.
  const stopped = await kindStoppedBecause(provider.kind);
  if (stopped) return { ok: false, blockedBy: stopped.by, error: KIND_STOP_MESSAGE[stopped.by] };

  const to = await testDestinationFor(provider, channel.config, operator);

  const brand = await getEmailBrand();
  try {
    const message = renderForContract(
      {
        subject: "Test notification — {{siteName}}",
        body: "<p>This is a test notification sent from the <strong>{{channelName}}</strong> channel.</p><p>If you received it, this channel is configured correctly.</p>",
        // A pattern-approved gateway cannot render an arbitrary test body, so the
        // test uses whatever reference the operator put on the channel; without
        // one the render refuses and the operator is told, which is the honest
        // answer rather than a message the gateway would reject.
        patternRef: (channel.config as StoredConfig)?.testPatternRef as string | undefined,
        patternArgs: [],
        locale: BUILT_IN_COPY_LOCALE,
      },
      { channelName: channel.name, siteName: brand.name },
      { contract: provider.renderContract, to, brand },
    );
    await provider.send(channel.config, message);
    return { ok: true, blockedBy: null };
  } catch (err) {
    // The contract refusing the test text is an answer about the channel, not a
    // fault of the server (F-239).
    if (err instanceof RenderContractError) {
      return { ok: false, blockedBy: null, error: "notification.test_render_refused" };
    }
    return providerFailure(err, {
      channelId: channel.id,
      channelType: channel.type,
      surface: "test",
    });
  }
}
