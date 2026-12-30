import { describeVariables, type VariableMeta } from "./events/variable-meta.js";
import { contextForReader, readerFormat } from "./render/reader.js";
import { DEFAULT_SMS_FORM, isSmsForm, type SmsForm } from "./render/contracts.js";
import type { NotificationAudience } from "../../generated/prisma/enums.js";
import {
  createEventChannelRow,
  deleteRouteStepUnlessLast,
  findChannelById,
  findEventChannelRow,
  findEventWithRoutes,
  findAnyTemplate,
  listActiveChannelsOfTypes,
  listEventsWithRoutesPage,
  listRouteSteps,
  reorderRouteSteps,
  setEventEnabled,
  setEventSmsForm,
  switchOffRouteUnlessLast,
  updateEventChannelRow,
} from "../../repositories/notifications/notification.repository.js";
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from "../../utils/app-error.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import {
  allNotificationEvents,
  eventKeysNotComposed,
  getEventDefinition,
} from "./events/registry.js";
import {
  NOTIFICATION_GROUPS,
  NOTIFICATION_GROUP_KEYS,
  type NotificationGroupKey,
} from "./events/groups.js";
import { findProvider, kindForType, resolveProvider, typesOfKind } from "./providers/registry.js";
import { isChannelKind, type ChannelKind } from "./channels/kinds.js";
import { renderForContract, RenderContractError } from "./render/for-contract.js";
import { getEmailBrand } from "./email-brand.js";
import { providerFailure, testDestinationFor, type TestResult } from "./channel-admin.service.js";
import { KIND_STOP_MESSAGE, kindStoppedBecause } from "./limits.js";
import { eventFeatureOff } from "./event-feature.js";
import { pageMeta, resolvePage } from "../../utils/pagination.js";
import { notificationEventListContract } from "../../models/notifications/notification.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";

export interface EventChannelDTO {
  id: string;
  channelKind: ChannelKind;
  audience: NotificationAudience;
  isEnabled: boolean;
  channelId: string | null;
  /** 0 is the primary; the rest are its fallbacks, in order (M41 T41.2a). */
  position: number;
}

export interface EventDTO {
  key: string;
  label: string;
  description: string | null;
  /** Which group this event belongs to (M51 T51.1a) — the code registry's answer. */
  group: NotificationGroupKey;
  audienceUser: boolean;
  audienceAdmin: boolean;
  isEnabled: boolean;
  /** The form its text messages take on a gateway that sends patterns (M80 T80.10). */
  smsForm: SmsForm;
  variables: string[];
  /** The same variables, each with its label key and an example (#155). */
  variableInfo: VariableMeta[];
  channels: EventChannelDTO[];
}

/** One group of events, as the admin screen reads it (M51 T51.1b, #344 AC3). */
export interface EventGroupDTO {
  key: string;
  /** Resolved in the caller's negotiated locale by the controller's translator. */
  label: string;
  labelKey: string;
  description: string;
  descriptionKey: string;
  /** A recipient may never switch these off (#341 AC3). */
  mandatory: boolean;
  /** These need marketing consent, and default to off in the preference surface. */
  marketing: boolean;
  /** Null when the group is never digested; otherwise its default window (#346). */
  digestWindowMinutes: number | null;
  events: EventDTO[];
}

type EventRow = NonNullable<Awaited<ReturnType<typeof findEventWithRoutes>>>;

/**
 * How many rows beyond the registry this read is willing to see.
 *
 * `NotificationEvent` mirrors the code registry and `syncNotificationEvents`
 * does not delete: an event removed from the code leaves its row, its routes and
 * its customised templates behind. Those rows are exactly what an operator needs
 * in order to notice and clean up, so the read must reach past the registry's
 * own count rather than stopping at it.
 */
const STALE_ROW_MARGIN = 50;

/**
 * The group an event row belongs to.
 *
 * Read from the CODE registry rather than from the row, because the group is a
 * property of the definition and `NotificationEvent` is its mirror. A row for an
 * event whose definition was deleted has no group and is filed under the ops
 * catch-all rather than crashing the screen — the row is stale, not the screen.
 */
function groupOf(key: string): NotificationGroupKey {
  const declared = getEventDefinition(key)?.group;
  return declared ?? "ops_platform";
}

function toDTO(event: EventRow): EventDTO {
  return {
    key: event.key,
    label: event.label,
    description: event.description,
    group: groupOf(event.key),
    audienceUser: event.audienceUser,
    audienceAdmin: event.audienceAdmin,
    isEnabled: event.isEnabled,
    smsForm: isSmsForm(event.smsForm) ? event.smsForm : DEFAULT_SMS_FORM,
    // Declared placeholders come from the code registry (source of truth).
    variables: getEventDefinition(event.key)?.variables ?? [],
    variableInfo: describeVariables(getEventDefinition(event.key)?.variables ?? []),
    channels: event.channels.map((c) => ({
      id: c.id,
      channelKind: c.channelKind as ChannelKind,
      audience: c.audience,
      isEnabled: c.isEnabled,
      channelId: c.channelId,
      position: c.position,
    })),
  };
}

async function loadOr404(key: string): Promise<EventRow> {
  // A disabled module's event keeps its row, and is not one this instance has
  // (M72 T72.3): it answers as a key that does not exist.
  const event = eventKeysNotComposed().includes(key) ? null : await findEventWithRoutes(key);
  if (!event) throw new NotFoundError({ messageKey: "notification.notification_event_not_found" });
  return event;
}

/**
 * Every registered event, grouped (M51 T51.1b, #344 AC3).
 *
 * ## The page unit is the GROUP, and that is the change
 *
 * It used to be the event, which is what made this a flat list of a hundred
 * rows. Paginating events and grouping them afterwards would be worse than
 * either: a group split across two pages renders as two groups with the same
 * name, and the second page's client cannot tell that from two real groups.
 *
 * So the read fetches every matching event and pages the GROUPS. That is safe
 * here and would not be elsewhere: the set is bounded by the code registry —
 * 101 events, a closed vocabulary, no user-generated growth — and pagination
 * exists for sets that grow with use. The filter and the sort still apply to the
 * events, so narrowing the list narrows what appears inside each group and drops
 * the groups that end up empty.
 *
 * `total` is the number of groups with at least one matching event, per #531:
 * the count of matching rows across all pages, in the unit the page is in.
 */
export async function listEventsForAdmin(
  query: ListQueryInput = {},
  translate: (key: string) => string = (key) => key,
) {
  const { where, orderBy } = notificationEventListContract.resolve(query);
  const page = resolvePage(query);

  // A disabled module's events keep their rows and are not listed (M72 T72.3).
  // A RETIRED event's row, which no unit defines any more, still is.
  const hidden = eventKeysNotComposed();
  const { rows } = await listEventsWithRoutesPage({
    filter: hidden.length === 0 ? where : { AND: [where, { key: { notIn: [...hidden] } }] },
    orderBy,
    skip: 0,
    // The registry is the ceiling. The margin is for rows whose definition has
    // since been deleted: `NotificationEvent` is a mirror and a retired event
    // leaves its row behind, so the table can be LARGER than the registry and a
    // `take` of exactly the registry's length would silently drop the stale
    // rows an operator most needs to see.
    take: allNotificationEvents().length + STALE_ROW_MARGIN,
  });

  const byGroup = new Map<NotificationGroupKey, EventDTO[]>();
  for (const row of rows) {
    const dto = toDTO(row);
    const list = byGroup.get(dto.group);
    if (list) list.push(dto);
    else byGroup.set(dto.group, [dto]);
  }

  // Declaration order, not alphabetical: `groups.ts` puts the mandatory groups
  // first and the operator ones last, which is the order the screen wants and
  // the order a person reads their own preferences in.
  const all: EventGroupDTO[] = NOTIFICATION_GROUP_KEYS.filter((key) => byGroup.has(key)).map(
    (key) => {
      const group = NOTIFICATION_GROUPS[key];
      return {
        key,
        label: translate(group.labelKey),
        labelKey: group.labelKey,
        description: translate(group.descriptionKey),
        descriptionKey: group.descriptionKey,
        mandatory: group.mandatory,
        marketing: group.marketing,
        digestWindowMinutes: group.digestible === false ? null : group.digestible.windowMinutes,
        events: byGroup.get(key)!,
      };
    },
  );

  return {
    groups: all.slice(page.skip, page.skip + page.take),
    ...pageMeta(all.length, page),
  };
}

export async function getEventForAdmin(key: string): Promise<EventDTO> {
  return toDTO(await loadOr404(key));
}

/**
 * An event of a mandatory group is not switched off (F-552).
 *
 * A mandatory event (a sign-in code, a security notice) that is off is the same
 * silent drop that deactivating the last reachable channel is, and that one is
 * refused with a 409. Switching it back on asks only for a route to go by.
 */
function assertMandatoryEventStaysOn(key: string, isEnabled: boolean): void {
  if (isEnabled) return;
  if (!NOTIFICATION_GROUPS[groupOf(key)].mandatory) return;
  throw new ConflictError({
    messageKey: "notification.event_mandatory_cannot_switch_off",
    params: { event: key },
  });
}

/** Switch an event on or off; back on only with a route to go by (the rule of {@link lastRoute}). */
async function switchEvent(key: string, isEnabled: boolean): Promise<void> {
  assertMandatoryEventStaysOn(key, isEnabled);
  if (await setEventEnabled(key, isEnabled)) return;
  throw new ConflictError({
    messageKey: "notification.event_without_route_cannot_switch_on",
    params: { event: key },
  });
}

export async function setEventEnabledForAdmin(key: string, isEnabled: boolean): Promise<EventDTO> {
  await loadOr404(key);
  await switchEvent(key, isEnabled);
  return toDTO(await loadOr404(key));
}

/** What an operator may tell an event's own row: whether it is sent, and in which form by text. */
export async function updateEventForAdmin(
  key: string,
  input: { isEnabled?: boolean; smsForm?: SmsForm },
): Promise<EventDTO> {
  await loadOr404(key);
  if (input.isEnabled !== undefined) await switchEvent(key, input.isEnabled);
  if (input.smsForm !== undefined) await setEventSmsForm(key, input.smsForm);
  return toDTO(await loadOr404(key));
}

export interface SetEventChannelInput {
  audience: NotificationAudience;
  isEnabled?: boolean;
  channelId?: string | null;
  /** Which step of the route. Omitted means the primary (M41 T41.2a). */
  position?: number;
}

/**
 * The event and the kind, with the kind validated against the REGISTRY.
 *
 * An unregistered kind is refused at save with a keyed error naming it, rather
 * than accepted and discovered at send time (T41.1a AC2). This is the write
 * point for routes; the template surface has its own, deliberately, because
 * asserting it once and hoping is how the second write path acquires a gap.
 */
function requireEventKind(key: string, channelKind: string) {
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

export async function setEventChannelForAdmin(
  key: string,
  channelKind: string,
  input: SetEventChannelInput,
): Promise<EventDTO> {
  requireEventKind(key, channelKind);

  const row = await findEventChannelRow(
    key,
    channelKind as ChannelKind,
    input.audience,
    input.position ?? 0,
  );
  if (!row) {
    throw new NotFoundError({
      messageKey: "notification.no_route_for_audience",
      params: { audience: input.audience },
    });
  }

  // A bound channel must exist and belong to the route's KIND — the type is
  // free to be any provider of that kind, which is the whole point of D41.2.
  if (input.channelId != null) {
    const channel = await findChannelById(input.channelId);
    if (!channel || kindForType(channel.type) !== channelKind) {
      throw new BadRequestError({ messageKey: "notification.the_chosen_channel_does_not_exist" });
    }
  }

  const data: { isEnabled?: boolean; channelId?: string | null } = {};
  if (input.isEnabled !== undefined) data.isEnabled = input.isEnabled;
  if (input.channelId !== undefined) data.channelId = input.channelId;
  if (input.isEnabled === false && row.isEnabled) {
    const taken = await switchOffRouteUnlessLast(key, row.id, data);
    if (taken === "last") throw lastRoute(key);
    if (taken === "gone") throw stepNotFound();
  } else {
    await updateEventChannelRow(row.id, data);
  }

  return toDTO(await loadOr404(key));
}

/**
 * F-552, #270: an event that is on keeps an enabled route. With none it is sent
 * to nobody and says so to nobody, which is what deactivating a channel is
 * refused for (`assertNothingLosesItsRoute`). Switching the EVENT off is the
 * operator's plain choice, and the way to stop one that may be stopped.
 */
function lastRoute(key: string): ConflictError {
  return new ConflictError({
    messageKey: "notification.event_last_route_cannot_switch_off",
    params: { event: key },
  });
}

function stepNotFound(): NotFoundError {
  return new NotFoundError({ messageKey: "notification.route_step_not_found" });
}

/**
 * Append a fallback step to a route (M41 T41.2a).
 *
 * Appended rather than inserted, because a position is part of the unique key
 * and an insert renumbers everything after it — the same reason a new endpoint
 * bundle is appended rather than inserted.
 */
export async function addRouteStepForAdmin(
  key: string,
  channelKind: string,
  audience: NotificationAudience,
  channelId: string,
): Promise<EventDTO> {
  requireEventKind(key, channelKind);
  const channel = await findChannelById(channelId);
  if (!channel || kindForType(channel.type) !== channelKind) {
    throw new BadRequestError({ messageKey: "notification.the_chosen_channel_does_not_exist" });
  }
  const steps = await listRouteSteps(key, channelKind, audience);
  if (steps.some((s) => s.channelId === channelId)) {
    throw new BadRequestError({ messageKey: "notification.route_step_already_present" });
  }
  try {
    await createEventChannelRow({
      eventKey: key,
      channelKind: channelKind,
      audience,
      position: (steps.at(-1)?.position ?? -1) + 1,
      channelId,
    });
  } catch (error) {
    // Two appends at once read the same last position; the unique index
    // (event, kind, audience, position) lets one through and refuses the other.
    if (isUniqueViolation(error)) {
      throw new ConflictError({ messageKey: "notification.route_changed_concurrently" });
    }
    throw error;
  }
  return toDTO(await loadOr404(key));
}

/** Remove one fallback step. The PRIMARY (position 0) is not removable. */
export async function removeRouteStepForAdmin(key: string, stepId: string): Promise<EventDTO> {
  const event = await loadOr404(key);
  const step = event.channels.find((c) => c.id === stepId);
  if (!step) throw stepNotFound();
  if (step.position === 0) {
    // Removing the primary would leave the route with a first step at position
    // 1, which reads as "there is a fallback but no primary". Disabling it is
    // the operation somebody actually wants.
    throw new BadRequestError({ messageKey: "notification.route_primary_not_removable" });
  }
  const taken = await deleteRouteStepUnlessLast(key, stepId);
  if (taken === "last") throw lastRoute(key);
  if (taken === "gone") throw stepNotFound();
  return toDTO(await loadOr404(key));
}

/**
 * Rewrite a route's order (M41 T41.2a AC3).
 *
 * The whole list is supplied, not a move: a partial reorder has to guess what
 * the operator meant about the rows they did not mention, and the guess is
 * wrong the first time two people reorder at once.
 */
export async function reorderRouteForAdmin(
  key: string,
  channelKind: string,
  audience: NotificationAudience,
  stepIds: string[],
): Promise<EventDTO> {
  requireEventKind(key, channelKind);
  const steps = await listRouteSteps(key, channelKind as ChannelKind, audience);
  const known = new Set(steps.map((s) => s.id));
  if (new Set(stepIds).size !== stepIds.length) {
    throw new ValidationError(
      { stepIds: "notification.route_order_duplicate_step" },
      { messageKey: "notification.route_order_duplicate_step" },
    );
  }
  if (stepIds.length !== steps.length || stepIds.some((id) => !known.has(id))) {
    throw new BadRequestError({ messageKey: "notification.route_order_must_list_every_step" });
  }
  await reorderRouteSteps(stepIds);
  return toDTO(await loadOr404(key));
}

/** Which of an event's routes a test tries; the one the server would choose when left out (#358). */
export interface EventTestTarget {
  channelKind?: ChannelKind;
  audience?: NotificationAudience;
}

/** Sends a test of this event to the acting admin via its routed/default config. */
export async function testEventForAdmin(
  key: string,
  operator: { id: string; email: string | null },
  which: EventTestTarget = {},
): Promise<TestResult> {
  const def = getEventDefinition(key);
  const event = await findEventWithRoutes(key);
  if (!def || !event)
    throw new NotFoundError({ messageKey: "notification.notification_event_not_found" });

  // 🔴 The switches, in the order `notify()` reads them (#931).
  //
  // This endpoint used to read NONE of the first two. `notify()` returns on a
  // disabled event and skips a disabled route; a test send went through both and
  // reported plain success — so an operator testing a switched-off event was
  // told it works, and somebody received a message the configuration says they
  // must never get. A test that does not go through the thing it is testing is
  // worse than no test, because it is believed.
  //
  // Three switches, not two: the channel's own `isActive` is the third, and it
  // was the only one honoured here. Enumerated rather than assumed — the task's
  // own risk note — and the enumeration is the reason `blockedBy` is a union
  // rather than a boolean.

  if (!event.isEnabled) {
    return { ok: false, blockedBy: "event_disabled", error: "notification.test_event_disabled" };
  }
  // The feature it belongs to, which `notify()` reads next (M72 T72.9).
  if (await eventFeatureOff(def, {})) {
    return { ok: false, blockedBy: "feature_off", error: "notification.test_event_feature_off" };
  }

  // Prefer a USER route, else any — a test always goes to the admin. Of those left,
  // one that is on: a real send skips the one that is off and takes it (#358).
  // A route for BOTH sends to users and to administrators, so either name finds
  // it, after a route of that audience's own.
  const ofKind = event.channels.filter(
    (c) => which.channelKind === undefined || c.channelKind === which.channelKind,
  );
  const named = ofKind.filter((c) => which.audience === undefined || c.audience === which.audience);
  const asked = named.length > 0 ? named : ofKind.filter((c) => c.audience === "BOTH");
  const forUsers = asked.filter((c) => c.audience === "USER");
  const choice = forUsers.length > 0 ? forUsers : asked;
  const route = choice.find((c) => c.isEnabled) ?? choice[0];
  if (!route)
    return { ok: false, blockedBy: "no_route", error: "notification.test_no_channel_route" };

  if (!route.isEnabled) {
    return { ok: false, blockedBy: "route_disabled", error: "notification.test_route_disabled" };
  }

  const kind = route.channelKind as ChannelKind;
  // The kind's own two switches, as an ordinary send of it meets them (M72
  // T72.9): its feature, and the kill switch over a metered kind. A test SMS
  // is an SMS, and bills as one.
  const stopped = await kindStoppedBecause(kind);
  if (stopped) return { ok: false, blockedBy: stopped.by, error: KIND_STOP_MESSAGE[stopped.by] };

  // A test send has no destination to match on, so it uses the route's bound
  // channel, or the first ACTIVE channel of the kind — which is what an
  // operator means by "send me one of these".
  const channel = route.channelId
    ? await findChannelById(route.channelId)
    : ((await listActiveChannelsOfTypes(typesOfKind(kind)))[0] ?? null);
  // A test send just needs SOME template to exist for the tuple (any locale).
  const template = await findAnyTemplate(key, kind, route.audience);
  // Told apart, because they are two different things for an operator to go and
  // fix: a channel that is off, and a template that was never written.
  if (!channel || !channel.isActive) {
    return {
      ok: false,
      blockedBy: "channel_inactive",
      error: "notification.test_channel_inactive",
    };
  }
  if (!template) {
    return { ok: false, blockedBy: "no_template", error: "notification.test_no_template" };
  }

  const provider = findProvider(channel.type);
  if (!provider) {
    return {
      ok: false,
      blockedBy: "no_provider",
      error: "notification.test_no_provider",
    };
  }

  // To the operator who asked, where this kind reaches them, as the channel's own
  // test (#259): a text sent to an email address could only fail.
  const to = await testDestinationFor(provider, channel.config, operator);

  // Sample context: fill each declared variable with a visible placeholder.
  const context = contextForReader(
    Object.fromEntries(def.variables.map((v) => [v, `[${v}]`])),
    template.locale,
    await readerFormat(),
  );
  try {
    const message = renderForContract(template, context, {
      contract: provider.renderContract,
      to,
      brand: await getEmailBrand(),
    });
    await resolveProvider(channel.type).send(channel.config, message);
    return { ok: true, blockedBy: null };
  } catch (err) {
    // F-551: a template the contract refuses with the sample values is the
    // operator's to fix, and says what is wrong: 422, not a 500.
    if (err instanceof RenderContractError) throw templateRefusal(err);
    // 🔒 The third copy of #917, and it was written out INLINE rather than
    // sharing `safeError` — so a repair applied to `channel-admin.service.ts`
    // alone would have left this endpoint echoing the provider's own words.
    // It now goes through the same classifier, which is why that function is
    // exported rather than private to its file.
    //
    // `blockedBy: null` with `ok: false` still means ATTEMPTED AND FAILED (the
    // W8.13 distinction): the provider was called and said no.
    return providerFailure(err, {
      channelId: channel.id,
      channelType: channel.type,
      surface: "event-test",
    });
  }
}

/** The 422 of a template the channel's contract refuses with the sample values (F-551). */
function templateRefusal(err: RenderContractError): ValidationError {
  return new ValidationError(
    { template: "notification.test_template_refused" },
    { messageKey: "notification.test_template_refused", params: { reason: err.message } },
  );
}
