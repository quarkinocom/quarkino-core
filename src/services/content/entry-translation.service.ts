import { entryAddressFor } from "./entry-addresses.js";
import { randomUUID } from "node:crypto";
import type { AdminAccess } from "../authz/admin-access.js";
import { maySeeSister } from "./sister-reach.js";
import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import {
  createEntry,
  findEntryInOrganization,
  findSisterInLocale,
  findSisters,
  listUrlEncodesForType,
  type SisterRow,
} from "../../repositories/content/entry.repository.js";
import { buildUrlKey } from "../../lib/url-key.js";
import { assertEnabledLocale, getEnabledLocales } from "../i18n/locale-settings.js";
import { snapshotEntry } from "./entry-version.service.js";
import { bustContentPagesForEntry } from "./content-page.service.js";
import { duplicateEntry } from "./entry-duplicate.service.js";
import { TRANSLATION_COPY_SCOPE } from "./duplicate/scope.js";
import { resolveSlugTransliteration, slugify } from "./entry-slug.js";
import { getEntryForAdmin } from "./entry-admin.service.js";
import { toEntryDTO } from "./entry-mappers.js";
import { recordAudit, AuditAction } from "../audit/audit.service.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import type { EntryDTO } from "../../models/content/content-entry.types.js";
import { inheritSharedValues, moveClaims, sharedFieldsOf } from "./shared-fields.js";
import { resolveFields } from "./entry-mappers.js";
import { findContentTypeById } from "../../repositories/content/content-type.repository.js";
import { resolveAdminActors } from "../actor/actor.js";
import { machineFieldsWithStaleness } from "./machine-origin.service.js";
import { withheldFieldsForActor } from "./entry-field-access.js";
import { isUniqueViolation, isUniqueViolationOn } from "../../database/unique-violation.js";

/**
 * Entry translation management (M28 T28.4). An entry's sisters are the same
 * content in other locales, linked by `translationGroupId`. Admins create a
 * translation (optionally cloning the source as a starting draft), link/unlink
 * existing entries as sisters, and read a group's availability (which locales
 * exist + which are missing) so the panel can route to edit vs. create.
 *
 * Invariants enforced here (the DB only guarantees url-key/slug uniqueness):
 *   - a group never holds two entries of the same locale (409);
 *   - sisters are always the same content type (422).
 */

export type TranslationMode = "clone" | "blank";

export interface CreateTranslationInput {
  locale: string;
  slug?: string;
  mode?: TranslationMode;
}

export interface TranslationGroupEntry {
  id: string;
  locale: string;
  slug: string;
  urlEncode: string;
  status: string;
  title: string;
  updatedAt: string;
}

export interface TranslationGroupView {
  groupId: string;
  entries: TranslationGroupEntry[];
  /** Enabled locales with no sister yet — the "create a translation" targets. */
  missingLocales: string[];
}

function toGroupEntry(s: SisterRow): TranslationGroupEntry {
  return {
    id: s.id,
    locale: s.locale,
    slug: s.slug,
    urlEncode: s.urlEncode,
    status: s.status,
    title: s.title,
    updatedAt: s.updatedAt.toISOString(),
  };
}

/**
 * The entry, narrowed by the caller (#1025).
 *
 * Every function in this file reaches an entry by an id that came from a URL or
 * a request body, and none of them narrowed — so the whole sisterhood surface
 * (create, link, unlink, read the group) crossed tenants. `linkAsSisters` is
 * the sharpest of the four: it takes TWO ids, and the second arrives in the
 * BODY, so one call could splice another tenant's entry into this one's
 * translation group.
 */
async function requireEntry(id: string, access: AdminAccess) {
  const entry = await findEntryInOrganization(id, access);
  if (!entry) throw new NotFoundError({ messageKey: "entry.not_found" });
  return entry;
}

/** The index that holds one live entry per translation group and language (F-402). */
const GROUP_LOCALE_INDEX = "entries_translation_group_locale_live";

/**
 * Create a translation of `sourceId` in `locale`, joining its sisterhood group
 * as a DRAFT. `clone` copies the source's data/seo/blocks/specs as a starting
 * point (edges are rebuilt from the copied data); `blank` starts empty.
 */
export async function createTranslation(
  sourceId: string,
  input: CreateTranslationInput,
  actorId: string,
  access: AdminAccess,
): Promise<EntryDTO> {
  const source = await requireEntry(sourceId, access);
  await assertEnabledLocale(input.locale, "locale");

  if (await findSisterInLocale(source.translationGroupId, input.locale)) {
    throw new ConflictError({
      messageKey: "entry.translation_locale_exists",
      params: { locale: input.locale },
    });
  }

  const mode: TranslationMode = input.mode ?? "clone";
  const slug = slugify(input.slug ?? source.slug, await resolveSlugTransliteration());

  try {
    // `clone` IS a duplication, and after M45 T45.1a there is exactly one
    // copier. This path used to clone blocks and spec values itself, which
    // meant every field type had to be honoured in two places — and one of
    // them, `addBlock`, put each cloned block in a full-width row of its own,
    // so a two-column source came back as a stack. What stays here is what is
    // genuinely about LANGUAGE: the locale, the sisterhood group, the
    // conflict rules and the audit event.
    if (mode === "clone") {
      const result = await duplicateEntry(
        source.id,
        {
          scope: TRANSLATION_COPY_SCOPE,
          locale: input.locale,
          translationGroupId: source.translationGroupId,
          title: source.title,
          slug,
          audit: false,
        },
        actorId,
        access,
      );
      const created = result.entries[0]!;
      await recordTranslationCreated(source, created.id, input.locale, mode, actorId);
      return created;
    }

    // A `blank` sister is not a copy of anything, so it does not go through the
    // copier. A SHARED field is the exception (#533): it belongs to the product
    // rather than to the language, so a new sister inherits it in both modes.
    const type = await findContentTypeById(source.contentTypeId);
    const shared = type ? sharedFieldsOf(resolveFields(type)) : [];
    const sourceData = (source.data ?? {}) as Record<string, unknown>;
    const urlEncode = buildUrlKey(source.title, {
      existing: await listUrlEncodesForType(source.contentTypeId, input.locale),
    });
    const created = await createEntry({
      // A sister belongs with its source, not with whoever asked for it (#1025).
      organizationId: source.organizationId,
      contentTypeId: source.contentTypeId,
      title: source.title,
      slug,
      urlEncode,
      locale: input.locale,
      status: "DRAFT",
      data: inheritSharedValues(shared, sourceData, {}) as Prisma.InputJsonValue,
      seo: null,
      authorId: actorId,
      translationGroupId: source.translationGroupId,
    });
    await snapshotEntry(created, "SAVE", actorId);
    await bustContentPagesForEntry(created.id);
    await recordTranslationCreated(source, created.id, input.locale, mode, actorId);
    return getEntryForAdmin(created.id, access);
  } catch (error) {
    if (isUniqueViolationOn(error, GROUP_LOCALE_INDEX)) {
      throw new ConflictError({
        messageKey: "entry.translation_locale_exists",
        params: { locale: input.locale },
      });
    }
    if (isUniqueViolation(error)) {
      throw new ConflictError({ messageKey: "entry.slug_exists" });
    }
    throw error;
  }
}

/** The one audit event for a sister's creation, whichever mode made it. */
async function recordTranslationCreated(
  source: { id: string; translationGroupId: string },
  createdId: string,
  locale: string,
  mode: TranslationMode,
  actorId: string,
): Promise<void> {
  await recordAudit({
    actorId,
    action: AuditAction.ContentTranslationCreated,
    targetType: "entry",
    targetId: createdId,
    metadata: {
      sourceId: source.id,
      locale,
      mode,
      groupId: source.translationGroupId,
    },
  });
}

/**
 * Link two entries as sisters, merging their groups. They must be the same
 * content type (422) and their groups' locales must be disjoint (409). Already
 * being in the same group is a no-op success.
 */
export async function linkAsSisters(
  aId: string,
  bId: string,
  actorId: string,
  access: AdminAccess,
): Promise<TranslationGroupView> {
  // BOTH, and the second is the one that matters: `bId` arrives in the request
  // BODY, so without this a caller could splice another tenant's entry into
  // their own translation group by naming it.
  const a = await requireEntry(aId, access);
  const b = await requireEntry(bId, access);

  if (a.contentTypeId !== b.contentTypeId) {
    throw new ValidationError(
      { targetEntryId: "entry.translation_type_mismatch" },
      { messageKey: "entry.translation_type_mismatch" },
    );
  }
  if (a.translationGroupId === b.translationGroupId) {
    return getTranslationGroup(a.id, access);
  }

  const [aSisters, bSisters] = await Promise.all([
    findSisters(a.translationGroupId),
    findSisters(b.translationGroupId),
  ]);
  const aLocales = new Set(aSisters.map((s) => s.locale));
  const overlap = bSisters.find((s) => aLocales.has(s.locale));
  if (overlap) {
    throw new ConflictError({
      messageKey: "entry.translation_locale_exists",
      params: { locale: overlap.locale },
    });
  }

  try {
    await prisma.$transaction(async (tx) => {
      await tx.entry.updateMany({
        where: { translationGroupId: b.translationGroupId },
        data: { translationGroupId: a.translationGroupId },
      });
      // The codes the entries of the group that went had claimed are the merged group's now, so
      // their next save finds them held (F-401).
      await moveClaims(tx, {
        organizationId: b.organizationId,
        fromGroupId: b.translationGroupId,
        toGroupId: a.translationGroupId,
      });
    });
  } catch (error) {
    // Two links, or a link and a new sister, that met in one language at once (F-402).
    if (isUniqueViolationOn(error, GROUP_LOCALE_INDEX)) {
      throw new ConflictError({
        messageKey: "entry.translation_locale_exists",
        params: { locale: b.locale },
      });
    }
    throw error;
  }
  // Every page of both groups lists its languages, and each has gained the
  // other group's (#1311).
  for (const sister of [...aSisters, ...bSisters]) await bustContentPagesForEntry(sister.id);
  await recordAudit({
    actorId,
    action: AuditAction.ContentTranslationLinked,
    targetType: "entry",
    targetId: a.id,
    metadata: {
      linkedEntryId: b.id,
      fromGroupId: b.translationGroupId,
      intoGroupId: a.translationGroupId,
    },
  });
  return getTranslationGroup(a.id, access);
}

/** Detach an entry from its group into a fresh singleton group. */
export async function unlinkTranslation(
  id: string,
  actorId: string,
  access: AdminAccess,
): Promise<EntryDTO> {
  const entry = await requireEntry(id, access);
  const newGroupId = randomUUID();
  const sisters = await findSisters(entry.translationGroupId);
  await prisma.$transaction(async (tx) => {
    await tx.entry.update({ where: { id }, data: { translationGroupId: newGroupId } });
    // When nobody else of the group is live, the codes it claimed go with the entry. Otherwise the
    // sisters keep them: the entry is another thing now, and its next save claims a code of its
    // own, refused if it is still the sisters' (F-401).
    const others = sisters.filter((sister) => sister.id !== id).length;
    if (others === 0) {
      await moveClaims(tx, {
        organizationId: entry.organizationId,
        fromGroupId: entry.translationGroupId,
        toGroupId: newGroupId,
      });
    }
  });
  // The entry's page loses its sisters' languages, and each of theirs loses
  // this one (#1311). `sisters` was read before the write, and holds the entry.
  for (const sister of sisters) await bustContentPagesForEntry(sister.id);
  await recordAudit({
    actorId,
    action: AuditAction.ContentTranslationUnlinked,
    targetType: "entry",
    targetId: id,
    metadata: { fromGroupId: entry.translationGroupId, newGroupId },
  });
  const fresh = await requireEntry(id, access);
  return toEntryDTO(
    fresh,
    await resolveAdminActors([fresh.authorId, fresh.duplicatedByUserId]),
    await withheldFieldsForActor(fresh.contentTypeId, actorId, access.organizationId),
    await entryAddressFor(fresh),
    await machineFieldsWithStaleness(fresh),
  );
}

/** The availability resource for an entry's group: sisters + missing locales (D6). */
export async function getTranslationGroup(
  id: string,
  access: AdminAccess,
): Promise<TranslationGroupView> {
  const entry = await requireEntry(id, access);
  const [sisters, enabled] = await Promise.all([
    findSisters(entry.translationGroupId),
    getEnabledLocales(),
  ]);
  // A locale another sister holds is not missing, even when that sister is out
  // of the caller's sight: offering it would end in a conflict.
  const present = new Set(sisters.map((s) => s.locale));
  return {
    groupId: entry.translationGroupId,
    entries: sisters.filter((sister) => maySeeSister(access, sister)).map(toGroupEntry),
    missingLocales: enabled.filter((l) => !present.has(l)),
  };
}
