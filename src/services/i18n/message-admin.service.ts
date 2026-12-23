import { FALLBACK_LOCALE, isKnownLocale } from "../../i18n/locales.js";
import {
  baseMessage,
  baseMessageFor,
  sortedCatalogKeys,
  messageNamespaceOwners,
  resolveMessage,
} from "../../i18n/message-catalog.js";
import {
  countInstanceMessageOverrides,
  deleteInstanceMessageOverride,
  findInstanceMessageOverride,
  instanceMessageOverrideFingerprint,
  listInstanceMessageOverrides,
  saveInstanceMessageOverride,
  type MessageOverrideRow,
} from "../../repositories/i18n/message-override.repository.js";
import { currentActor } from "../../lib/request-context.js";
import { resolveAdminActors, type ActorRef } from "../actor/actor.js";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "../../utils/app-error.js";
import type { OrganizationContext } from "../settings/setting-resolution.js";
import type { CaptureOperation } from "../history/capture.js";
import { messageOverridesChanged } from "./message-override-runtime.js";
import {
  digestOf,
  MESSAGE_OVERRIDE_CAP,
  overrideProblem,
  overrideState,
  placeholdersOf,
  type MessageState,
  type OverrideState,
} from "./message-override-rules.js";

/**
 * The operator's view of the catalogue and its overrides (#20 D14, ADR D-012
 * C, "Override endpoints").
 *
 * Every rule lives in `message-override-rules.ts`; this composes them over
 * the catalogue and the rows. What a reader is answered comes from the
 * snapshot, which the write reloads before it returns.
 */

/** One message as the panel shows it. */
export interface MessageView {
  key: string;
  /** The unit whose catalogue owns the key's namespace, or null for an orphaned key. */
  unit: string | null;
  locale: string;
  /** The `en` base, or null when the key is no longer in the catalogue. */
  english: string | null;
  /** The base in exactly this locale, or null when the locale falls back for this key. */
  base: string | null;
  /** What a reader of this locale is answered now. */
  effective: string;
  override: {
    message: string;
    updatedAt: string;
    updatedById: string | null;
    updatedBy: ActorRef | null;
  } | null;
  /** The `en` base's placeholders: what an override must carry. */
  placeholders: string[];
  state: MessageState;
}

/** How many overrides of the instance are in each state that needs an operator. */
export interface OverrideSummary {
  overrides: number;
  outdated: number;
  orphaned: number;
  invalid: number;
}

function unitOf(key: string): string | null {
  const namespace = key.slice(0, key.indexOf(".") === -1 ? key.length : key.indexOf("."));
  return messageNamespaceOwners().get(namespace) ?? null;
}

function viewOf(locale: string, key: string, row: MessageOverrideRow | null): MessageView {
  const english = baseMessage(FALLBACK_LOCALE, key) ?? null;
  const state: MessageState = row ? overrideState(row) : "base";
  return {
    key,
    unit: unitOf(key),
    locale,
    english,
    base: baseMessage(locale, key) ?? null,
    effective: resolveMessage(key, locale),
    override: row
      ? {
          message: row.message,
          updatedAt: row.updatedAt.toISOString(),
          updatedById: row.updatedById,
          updatedBy: null,
        }
      : null,
    // The base the reader sees here, whose set an override may always keep.
    placeholders: english === null ? [] : placeholdersOf(baseMessageFor(locale, key) ?? english),
    state,
  };
}

/** Name the operator behind each override, in one query (#545). */
async function withActors(views: MessageView[]): Promise<MessageView[]> {
  const actors = await resolveAdminActors(views.map((view) => view.override?.updatedById));
  for (const view of views) {
    if (view.override?.updatedById) {
      view.override.updatedBy = actors.get(view.override.updatedById) ?? null;
    }
  }
  return views;
}

function summaryOf(rows: readonly MessageOverrideRow[]): OverrideSummary {
  const summary: OverrideSummary = { overrides: rows.length, outdated: 0, orphaned: 0, invalid: 0 };
  for (const row of rows) {
    const state: OverrideState = overrideState(row);
    if (state === "outdated" || state === "orphaned" || state === "invalid") summary[state]++;
  }
  return summary;
}

/** The instance's overrides that need an operator, by state, with the first keys of each (`quarkino doctor`). */
export async function overridesNeedingAttention(): Promise<{
  summary: OverrideSummary;
  first: Record<"outdated" | "orphaned" | "invalid", string[]>;
}> {
  const rows = await listInstanceMessageOverrides();
  const first = { outdated: [] as string[], orphaned: [] as string[], invalid: [] as string[] };
  for (const row of rows) {
    const state = overrideState(row);
    if (state !== "overridden" && first[state].length < 3) {
      first[state].push(`${row.locale}:${row.key}`);
    }
  }
  return { summary: summaryOf(rows), first };
}

function assertKnownLocale(locale: string): void {
  if (!isKnownLocale(locale)) {
    throw new ValidationError(
      { locale: "message_override.unknown_locale" },
      { messageKey: "message_override.unknown_locale", params: { locale } },
    );
  }
}

export interface ListMessagesQuery {
  locale: string;
  unit?: string;
  q?: string;
  state?: MessageState;
  page: number;
  pageSize: number;
}

/**
 * The instance's override rows, decoded again only when their fingerprint
 * moves: the list reads them on every request, and with 1,000 stored the
 * decoding was most of its time (#20 D14, measured). The fingerprint is the
 * one D-012 E trusts, `(count, max(updated_at))`: a create or an edit moves
 * the latest change and a delete the count. Read before the rows, so a write
 * between the two leaves a newer set under an older fingerprint, and the next
 * request reads again.
 */
let heldRows: { fingerprint: string; rows: MessageOverrideRow[] } | null = null;

async function instanceRows(): Promise<MessageOverrideRow[]> {
  const fingerprint = await instanceMessageOverrideFingerprint();
  if (heldRows?.fingerprint === fingerprint) return heldRows.rows;
  const rows = await listInstanceMessageOverrides();
  heldRows = { fingerprint, rows };
  return rows;
}

/**
 * What `q` is matched against for each catalogued key in a locale, lowercased
 * once: the key, its `en` base and its base in the locale. Remembered while
 * both key lists are the same arrays, which `sortedCatalogKeys` keeps for as
 * long as the catalogue does not change.
 */
const haystacks = new Map<
  string,
  { english: readonly string[]; here: readonly string[]; texts: ReadonlyMap<string, string> }
>();

function searchTexts(locale: string): ReadonlyMap<string, string> {
  const english = sortedCatalogKeys(FALLBACK_LOCALE);
  const here = sortedCatalogKeys(locale);
  const held = haystacks.get(locale);
  if (held && held.english === english && held.here === here) return held.texts;
  const texts = new Map<string, string>();
  for (const key of english) {
    texts.set(
      key,
      [key, baseMessage(FALLBACK_LOCALE, key), baseMessage(locale, key) ?? ""]
        .join("\u0000")
        .toLowerCase(),
    );
  }
  haystacks.set(locale, { english, here, texts });
  return texts;
}

/**
 * Browse the catalogue in one locale: every key of the `en` baseline, and every
 * override of this locale whose key is gone (orphaned), by key.
 */
export async function listMessagesForAdmin(query: ListMessagesQuery) {
  assertKnownLocale(query.locale);
  const rows = await instanceRows();
  const here = new Map(
    rows.filter((row) => row.locale === query.locale).map((row) => [row.key, row]),
  );
  const catalogued = sortedCatalogKeys(FALLBACK_LOCALE);
  // An orphaned override's key is not in the catalogue; there are few, so the
  // list is sorted again only when one exists.
  const orphans = [...here.keys()].filter((key) => baseMessage(FALLBACK_LOCALE, key) === undefined);
  const keys = orphans.length === 0 ? catalogued : [...catalogued, ...orphans].sort();
  const needle = query.q?.trim().toLowerCase();
  const texts = needle ? searchTexts(query.locale) : null;
  const has = (text: string | undefined) =>
    text !== undefined && text.toLowerCase().includes(needle!);
  // Filtered on the raw texts, and a view built for the page alone: a view
  // resolves the message and reads its placeholders, and the catalogue is
  // thousands of keys (#20 D14, measured).
  const matching = keys.filter((key) => {
    const row = here.get(key);
    if (query.unit && unitOf(key) !== query.unit) return false;
    if (query.state && (row ? overrideState(row) : "base") !== query.state) return false;
    return !needle || (texts!.get(key)?.includes(needle) ?? has(key)) || has(row?.message);
  });
  const start = (query.page - 1) * query.pageSize;
  const page = matching
    .slice(start, start + query.pageSize)
    .map((key) => viewOf(query.locale, key, here.get(key) ?? null));
  return {
    locale: query.locale,
    summary: summaryOf(rows),
    items: await withActors(page),
    total: matching.length,
    page: query.page,
    pageSize: query.pageSize,
  };
}

/** One message in one locale. 404 when neither the catalogue nor an override has the key. */
export async function getMessageForAdmin(locale: string, key: string): Promise<MessageView> {
  assertKnownLocale(locale);
  const row = await findInstanceMessageOverride(locale, key);
  if (!row && baseMessage(FALLBACK_LOCALE, key) === undefined) {
    throw new NotFoundError({ messageKey: "message_override.unknown_key", params: { key } });
  }
  const [view] = await withActors([viewOf(locale, key, row)]);
  return view!;
}

export interface SetOverrideResult {
  view: MessageView;
  before: MessageOverrideRow | null;
  changed: boolean;
}

/**
 * Set or replace the override of `key` in `locale`, held to decision C's rules
 * as they stand now. Idempotent: the same text again changes nothing.
 */
export async function setMessageOverride(
  locale: string,
  key: string,
  message: string,
  actorId: string | null,
  operation?: CaptureOperation,
): Promise<SetOverrideResult> {
  const text = message.trim();
  const problem = overrideProblem(locale, key, text);
  if (problem) {
    throw new ValidationError(
      { message: problem.messageKey },
      { messageKey: problem.messageKey, ...(problem.params ? { params: problem.params } : {}) },
    );
  }
  const existing = await findInstanceMessageOverride(locale, key);
  if (!existing && (await countInstanceMessageOverrides()) >= MESSAGE_OVERRIDE_CAP) {
    throw new ValidationError(
      { message: "message_override.limit" },
      { messageKey: "message_override.limit", params: { max: String(MESSAGE_OVERRIDE_CAP) } },
    );
  }
  const base = baseMessageFor(locale, key)!;
  const { before, after, changed } = await saveInstanceMessageOverride({
    locale,
    key,
    message: text,
    baseDigest: digestOf(base),
    actorId,
    ...(operation ? { operation } : {}),
  });
  if (changed) {
    heldRows = null;
    await messageOverridesChanged();
  }
  const [view] = await withActors([viewOf(locale, key, after)]);
  return { view: view!, before, changed };
}

/** Delete the override of `key` in `locale`, bringing the base back. 404 when there is none. */
export async function removeMessageOverride(
  locale: string,
  key: string,
): Promise<{ view: MessageView; removed: MessageOverrideRow }> {
  const removed = await deleteInstanceMessageOverride(locale, key);
  if (!removed) {
    throw new NotFoundError({
      messageKey: "message_override.not_found",
      params: { locale, key },
    });
  }
  heldRows = null;
  await messageOverridesChanged();
  return { view: viewOf(locale, key, null), removed };
}

/** A history target id: `<locale>:<key>`, stable across a delete and a re-create. */
export function messageOverrideTargetId(locale: string, key: string): string {
  return `${locale}:${key}`;
}

/** The locale and key of a history target id. */
export function parseMessageOverrideTargetId(targetId: string): { locale: string; key: string } {
  const at = targetId.indexOf(":");
  return { locale: targetId.slice(0, at), key: targetId.slice(at + 1) };
}

/**
 * Put back a recorded text of one override (`/admin/history`, D-012 C).
 *
 * Through `setMessageOverride`, so the recorded text is held to the rules as
 * they stand now: a key that left the catalogue, or a base whose placeholders
 * changed since, refuses the restore rather than storing what would not answer.
 * Restoring a removal writes the override again.
 */
export async function restoreMessageOverrideForAdmin(
  targetId: string,
  recorded: readonly { field: string; text: string | null }[],
  organization?: OrganizationContext | null,
): Promise<MessageView> {
  if (organization && !organization.isRoot) {
    throw new ForbiddenError({ messageKey: "history.restore_belongs_to_the_instance" });
  }
  const other = recorded.find((field) => field.field !== "message");
  if (other) {
    throw new ConflictError({
      messageKey: "history.field_not_in_batch",
      params: { field: other.field },
    });
  }
  const text = recorded.find((field) => field.field === "message")?.text ?? null;
  if (text === null) throw new ConflictError({ messageKey: "history.nothing_to_restore" });
  const { locale, key } = parseMessageOverrideTargetId(targetId);
  try {
    const { view } = await setMessageOverride(
      locale,
      key,
      text,
      currentActor()?.id ?? null,
      "RESTORE",
    );
    return view;
  } catch (error) {
    if (error instanceof ValidationError) {
      throw new ConflictError({ messageKey: "history.value_no_longer_valid" });
    }
    throw error;
  }
}
