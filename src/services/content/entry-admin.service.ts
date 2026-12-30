import { refusingStale, versionRead } from "../../utils/stale-write.js";
import { assertRolesExist } from "../authz/role-admin.service.js";
import type { AdminAccess } from "../authz/admin-access.js";
import type { ScopedQuery } from "../authz/scope.js";
import { mayViewRecord, type Viewer } from "../authz/visibility.js";
import { findContentTypeById } from "../../repositories/content/content-type.repository.js";
import {
  type BeforeEntryWrite,
  createEntry,
  findEntryInOrganization,
  findSisterInLocale,
  findSisters,
  listEntries,
  listUrlEncodesForType,
  publishEntry,
  setEntrySchedule,
  softDeleteEntry,
  unpublishEntry,
  updateEntry,
} from "../../repositories/content/entry.repository.js";
import {
  entryPurgeBlockers,
  purgeDeletedEntryRow,
} from "../../repositories/content/entry-purge.repository.js";
import { buildUrlKey } from "../../lib/url-key.js";
import { replaceEdgesForEntry } from "../../repositories/content/entry-reference.repository.js";
import { reanchorCollectionItems } from "../../repositories/content/collection.repository.js";
import {
  contentValidationContext,
  validateContentData,
  type ContentWriteAccess,
} from "./field-validation.js";
import { validateSeo } from "./seo/seo-validation.js";
import { entryAddressFor, entryAddressesFor } from "./entry-addresses.js";
import { redactEntryData, resolveFields, toEntryDTO } from "./entry-mappers.js";
import {
  unwritableFieldsForActor,
  withheldFields,
  withheldFieldsForActor,
  withheldFieldsForViewer,
} from "./entry-field-access.js";
import { fieldAccessForActor } from "../authz/field-access.js";
import type { FieldAccess } from "../fields/permission.js";
import {
  assertNoIncomingReferences,
  assertReferencesPublishable,
  syncEntryReferences,
} from "./reference.service.js";
import { syncEntryAttachments } from "./attachment-mirror.js";
import { detachAll } from "../media/attachments/attachment.service.js";
import { assertEntryDataTermsValid, syncEntryTerms } from "../taxonomy/entry-term.service.js";
import {
  holdTaxClassFor,
  taxClassExists,
  taxClassIsChoosable,
  taxClassProblem,
} from "../commerce/tax/tax.service.js";
import { assertEntryPriceFieldsValid } from "../catalog/price-validation.js";
import { resolveGeneratedProductCode } from "../catalog/product-code.js";
import {
  assertNoInheritanceCycle,
  inheritContext,
  resolveInheritanceBreakdown,
  type InheritContext,
} from "./content-inherit.service.js";
import { bustContentPagesForEntry, bustPageDependency } from "./content-page.service.js";
import { alertIfMissingDefaultLocale } from "./content-i18n-alert.service.js";
import { snapshotEntry } from "./entry-version.service.js";
import { findVersionById } from "../../repositories/content/entry-version.repository.js";
import { readContentTypeConfig } from "../../models/content/content-relations.config.js";
import { pinningEnabledFor } from "./entry-pin.service.js";
import { reparentChildrenToGrandparent } from "./entry-hierarchy.service.js";
import { bustRedirects } from "../../lib/cache/redirect-cache.js";
import { bustSubtreePages } from "./entry-move.service.js";
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from "../../utils/app-error.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type { ContentTypeWithFields } from "../../repositories/content/content-type.repository.js";
import type {
  CreateEntryBody,
  EntryDTO,
  EntryListResult,
  ListEntriesQuery,
  UpdateEntryBody,
} from "../../models/content/content-entry.types.js";
import { prisma } from "../../database/prisma.js";
import { entryListContract } from "../../models/content/content-entry.schemas.js";
import { pageMeta } from "../../utils/pagination.js";
import { resolveAdminActors } from "../actor/actor.js";
import {
  assertHumanPublish,
  clearMachineFields,
  clearMachineFieldsChangedBy,
  machineFieldsWithStaleness,
  machineFieldsWithStalenessForEntries,
} from "./machine-origin.service.js";
import {
  claimSharedValues,
  releaseGroupClaims,
  mirrorSharedValues,
  releaseStaleClaims,
  sharedFieldsOf,
  type SharedFieldSpec,
} from "./shared-fields.js";
import { resolveSlugTransliteration, slugify } from "./entry-slug.js";
import { isUniqueViolation, isUniqueViolationOn } from "../../database/unique-violation.js";
import { listDateContext } from "../settings/report-settings.js";
import { knownLocaleCodes } from "../../i18n/locales.js";
import { assertEnabledLocale, localeOrDefault } from "../i18n/locale-settings.js";

/**
 * The validation context, bound to the acting organisation (M33 T33.5b).
 *
 * A function rather than a constant because `resolveAssetKinds` now narrows: an
 * admin in one organisation attaching another's asset id is REFUSED at write
 * time rather than validated and rendered later. `resolveReferenceTypes` stays
 * unnarrowed — it maps an id to a type key and exposes no content, which is the
 * exemption T33.3c already recorded for it.
 */

/**
 * Resolve the sisterhood group a new translation should join (link-at-creation,
 * D4). The source entry must be the same content type (422) and must not already
 * have a sister in the new locale (409). Returns its `translationGroupId`.
 */
async function resolveTranslationGroup(
  sourceId: string,
  contentTypeId: string,
  locale: string,
  access: AdminAccess,
): Promise<string> {
  // Read through the caller's reach (F-050): an entry in another organisation,
  // or restricted to roles the caller lacks, is not found, so it can neither be
  // joined nor confirmed to exist.
  const source = await findEntryInOrganization(sourceId, access);
  if (!source) {
    throw new NotFoundError({ messageKey: "entry.translation_source_not_found" });
  }
  if (source.contentTypeId !== contentTypeId) {
    throw new ValidationError(
      { translationOf: "entry.translation_type_mismatch" },
      { messageKey: "entry.translation_type_mismatch" },
    );
  }
  if (await findSisterInLocale(source.translationGroupId, locale)) {
    throw new ConflictError({ messageKey: "entry.translation_locale_exists", params: { locale } });
  }
  return source.translationGroupId;
}

async function requireType(contentTypeId: string): Promise<ContentTypeWithFields> {
  const type = await findContentTypeById(contentTypeId);
  if (!type) {
    throw new NotFoundError({ messageKey: "content.type_not_found" });
  }
  return type;
}

/** Validates a data payload against a type's fields, throwing 422 on any error. */
/** Validates + normalizes an SEO input for persistence (422 on invalid). */
function seoForWrite(seo: unknown): Prisma.InputJsonValue | null {
  const result = validateSeo(seo);
  if (!result.ok) {
    throw new ValidationError(result.errors, {
      messageKey: "entry.seo_fields_invalid",
      fieldParams: result.errorParams ?? {},
    });
  }
  return (result.value ?? null) as Prisma.InputJsonValue | null;
}

async function validateData(
  type: ContentTypeWithFields,
  data: Record<string, unknown>,
  organizationId: string,
  /** 🔒 Who is writing, and what the record holds now (M58 T58.3). */
  access: ContentWriteAccess = {},
): Promise<Prisma.InputJsonValue> {
  const { values, errors } = await validateContentData(
    resolveFields(type),
    data,
    contentValidationContext(organizationId),
    access,
  );
  if (Object.keys(errors).length > 0) {
    throw new ValidationError(errors, { messageKey: "validation.failed" });
  }
  return values as Prisma.InputJsonValue;
}

export async function listEntriesForAdmin(
  query: ListEntriesQuery,
  /**
   * Record-level scope (M33 T33.3a) — a `where` fragment, so `total`,
   * `skip`/`take` and any aggregate operate on exactly the visible set.
   */
  scope?: Pick<ScopedQuery, "where" | "sql">,
  viewer?: Viewer,
): Promise<EntryListResult> {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = entryListContract.resolve(query, dateContext);
  // Relevance is not a column, so it is not an alias. Rather than silently
  // dropping one of the two orderings, the combination is refused — the same
  // reason an unparseable date is a 400 here and not an ignored predicate.
  if (query.q && query.sort) {
    throw new BadRequestError({ messageKey: "content.sort_with_search" });
  }
  // Pinned first, unless the caller asked for a sort or a search (M44 T44.4b).
  // The interaction is the ambiguous one, so it is decided ONCE: an explicit
  // sort wins, because a caller who named an order meant it; the DEFAULT order
  // leads with the pinned block. Documented in `docs/content-engagement.md` and
  // applied identically by the storefront list.
  const pinnedFirst =
    !query.sort &&
    !query.q &&
    Boolean(query.contentTypeId) &&
    (await pinningEnabledFor(query.contentTypeId!));

  const { items, total } = await listEntries({
    contentTypeId: query.contentTypeId,
    status: query.status,
    q: query.q,
    // The languages `q` searches: the one asked for, else every one there is. Not
    // only the enabled ones: the list shows the entries of a language switched
    // off since, and the box over it must find what it shows.
    ...(query.q ? { searchLocales: query.locale ? [query.locale] : knownLocaleCodes() } : {}),
    // The trash (#1103). Its capability is checked by the controller, which
    // holds the grants; here it is a clause like any other.
    ...(query.deleted ? { deleted: query.deleted } : {}),
    // Folded into the contract's `where` rather than passed as its own option:
    // it is a filter on a column like any other, and `listEntries` already
    // applies `filter` to both the page and the `total`.
    filter: {
      ...where,
      ...(query.isTemplate === undefined ? {} : { isTemplate: query.isTemplate }),
      // A search names its languages itself (above), so the filter is not said twice.
      ...(query.locale && !query.q ? { locale: query.locale } : {}),
    },
    // A `?q` search keeps its relevance ordering; anything else takes the
    // contract's, whose default reproduces the order this list already had.
    ...(query.q || pinnedFirst ? {} : { orderBy }),
    ...(pinnedFirst ? { pinnedFirst: true } : {}),
    skip: page.skip,
    take: page.take,
    ...(scope ? { scope } : {}),
    ...(viewer ? { viewer } : {}),
  });
  // One lookup for every person the page NAMES — its authors and, since
  // M45 T45.1d, whoever duplicated an entry into existence.
  const authors = await resolveAdminActors(
    items.flatMap((item) => [item.authorId, item.duplicatedByUserId]),
  );
  // One read of the types for the whole page's addresses, and one of the ancestors.
  const addresses = await entryAddressesFor(items);
  // One query for the whole page's markers, never one per row.
  const markers = await machineFieldsWithStalenessForEntries(items);
  // 🔒 …and one permission resolution for the whole page, for the same reason.
  const withheld = await withheldFieldsForViewer(
    items.map((item) => item.contentTypeId),
    viewer,
  );
  return {
    entries: items.map((item) =>
      toEntryDTO(
        item,
        authors,
        withheld,
        addresses.get(item.id) ?? null,
        markers.get(item.id) ?? [],
      ),
    ),
    ...pageMeta(total, page),
  };
}

export async function getEntryForAdmin(
  id: string,
  /**
   * BOTH access axes, in one value (#1062, #867).
   *
   * REQUIRED, with no default. This is the function behind
   * `GET /admin/entries/{id}`, and it answered 200 for another organisation's
   * draft while the LIST beside it correctly excluded the same row. An optional
   * parameter here would be the defect #1025's registry exists to refuse, newly
   * written by the person who wrote the registry.
   *
   * It used to be an `OrgReach` with the viewer as a SEPARATE optional argument
   * beside it, which is the arrangement `AdminAccess` was created to end: "a
   * row can be out of reach for two unrelated reasons, and passing them
   * separately is what lets a caller apply one and forget the other". Every
   * caller but one forgot (#867).
   */
  access: AdminAccess,
  /**
   * 🔒 Who is asking, when a `Viewer` is not what the caller holds
   * (M58 T58.3, #192).
   *
   * The write paths return the entry through this function and know their actor
   * by ID rather than as a viewer. Without it they resolved the PUBLIC reader's
   * access and withheld a restricted field from the very operator who had just
   * written it — fail-closed, so not a leak, and wrong in a way that would have
   * been read as a bug in the permission rather than in the plumbing. Found by
   * T58.5's first end-to-end case.
   */
  fieldAccess?: FieldAccess,
): Promise<EntryDTO> {
  // A restricted entry the viewer may not see is a 404, not a 403 (T33.3b), and
  // an entry outside the caller's organisation is the same 404 for the same
  // reason.
  const entry = await findEntryInOrganization(id, access);
  if (!entry) {
    throw new NotFoundError({ messageKey: "entry.not_found" });
  }
  return toEntryDTO(
    entry,
    await resolveAdminActors([entry.authorId, entry.duplicatedByUserId]),
    fieldAccess
      ? await withheldFields([entry.contentTypeId], fieldAccess)
      : await withheldFieldsForViewer([entry.contentTypeId], access.viewer),
    await entryAddressFor(entry),
    await machineFieldsWithStaleness(entry),
  );
}

/** The editor's inheritance view: own vs inherited vs effective field data. */
export async function getEntryEffectiveForAdmin(id: string, access: AdminAccess) {
  const entry = await findEntryInOrganization(id, access);
  if (!entry) {
    throw new NotFoundError({ messageKey: "entry.not_found" });
  }
  // As the caller, not as the system (F-047): a parent the caller may not open
  // is not walked, as if the entry had none, and every field the caller may not
  // read is withheld from all three views, whichever entry of the chain it
  // came from.
  const base = inheritContext({ publishedOnly: false });
  const types = new Set([entry.contentTypeId]);
  const ctx: InheritContext = {
    getType: base.getType,
    async getEntry(parentId) {
      const parent = await findEntryInOrganization(parentId, access);
      if (!parent) return null;
      types.add(parent.contentTypeId);
      return {
        id: parent.id,
        contentTypeId: parent.contentTypeId,
        status: parent.status,
        data: parent.data,
      };
    },
  };
  const breakdown = await resolveInheritanceBreakdown(
    { id: entry.id, contentTypeId: entry.contentTypeId, status: entry.status, data: entry.data },
    ctx,
  );
  const withheld = await withheldFieldsForViewer([...types], access.viewer);
  return {
    own: redactEntryData(breakdown.own, withheld),
    inherited: redactEntryData(breakdown.inherited, withheld),
    effective: redactEntryData(breakdown.effective, withheld),
  };
}

/**
 * A restriction names roles that exist, and leaves the entry in its writer's own
 * sight (#349). Naming only roles they do not hold was saved and then answered 404:
 * their own entry, out of their reach, with no word of it. Whoever sees every
 * entry (the install tier) may restrict one to anybody.
 */
async function assertRestrictionKeepsWriter(
  roleIds: readonly string[],
  access: AdminAccess,
): Promise<void> {
  await assertRolesExist(roleIds);
  if (mayViewRecord(access.viewer, roleIds)) return;
  throw new ValidationError(
    { visibleToRoleIds: "entry.restriction_excludes_you" },
    { messageKey: "entry.restriction_excludes_you" },
  );
}

const taxClassGone = (key: string) =>
  new ValidationError(
    { tax_class: "tax.class_not_found" },
    // `params` even though the banner is the generic one: the field value is
    // localised with these, and `tax.class_not_found` interpolates `{key}`.
    { messageKey: "validation.failed", params: { key } },
  );

/** The same answer inside the write, for a class deleted since the check (#356). */
const holdingTaxClassOf =
  (data: Record<string, unknown> | undefined): BeforeEntryWrite =>
  (tx) =>
    holdTaxClassFor(tx, data?.tax_class, taxClassGone);

/**
 * An entry may pin its own tax class (M29 T29.6). An unknown key must fail HERE,
 * at save time, rather than at read time — a product whose tax class silently
 * does not exist would be discovered at checkout, on a real order.
 */
async function assertEntryTaxClassValid(
  data: Record<string, unknown> | undefined,
  stored?: Record<string, unknown> | null,
): Promise<void> {
  const key = data?.tax_class;
  if (typeof key !== "string" || key === "") return;
  if (!(await taxClassExists(key))) {
    throw taxClassGone(key);
  }
  // A retired class stays on the product that already names it (#20); only choosing it is refused.
  if (stored?.tax_class !== key && !(await taxClassIsChoosable(key))) {
    throw new ValidationError(
      { tax_class: "tax.class_inactive" },
      { messageKey: "validation.failed", params: { key } },
    );
  }
}

/** The same rule for a row of a file, inside the import's own transaction: the message key, or null. */
export function importedTaxClassProblem(
  tx: Prisma.TransactionClient,
  key: unknown,
  stored: unknown,
): Promise<string | null> {
  if (typeof key !== "string" || key === "" || key === stored) return Promise.resolve(null);
  return taxClassProblem(tx, key);
}

export async function createEntryForAdmin(
  body: CreateEntryBody,
  /**
   * Who wrote it. Null for the system: a recipe (M71 T71.8) writes content
   * nobody authored, and a sentinel id would break the `users` foreign key.
   * A null author has full field access, as every system path does.
   */
  authorId: string | null,
  /**
   * The organisation this write acts as, and the viewer it reads back as
   * (M33 T33.5a, #867).
   *
   * 🔴 The comment here used to say "Only the shared-field CLAIMS use it today —
   * entries take their own column in T33.5b". T33.5b duly added the column and
   * nothing wired this value into it, so the sentence stayed literally true and
   * stopped being the whole truth: the claims were scoped and the entry was not.
   * It now reaches `createEntry` as well.
   *
   * It was an `organizationId` defaulted to root; it is both axes now, because
   * the post-write read at the bottom returns the entry and has to answer the
   * visibility question too. A seed or a script that genuinely acts as the
   * instance says so with `systemAccessFor(ROOT_ORGANIZATION_ID)` — named,
   * rather than inherited from a default nobody sees.
   */
  access: AdminAccess,
): Promise<EntryDTO> {
  const type = await requireType(body.contentTypeId);
  // No foreign key can back an array column, so the ids are checked here or not
  // at all — an unknown one would hide the entry from everyone (T33.3b).
  if (body.visibleToRoleIds) await assertRestrictionKeepsWriter(body.visibleToRoleIds, access);
  const values = await validateData(type, body.data, access.organizationId, {
    // 🔒 Nothing stored yet, so there is nothing to preserve — but a field this
    // actor may not write is still refused rather than accepted at birth.
    unwritable: await unwritableFieldsForActor(type.id, authorId, access.organizationId),
  });
  await assertEntryDataTermsValid(type.fields, body.data);
  await assertEntryTaxClassValid(body.data);
  assertEntryPriceFieldsValid(body.data);
  // Mint the unique piece code when the shop type asks for one and the author
  // left `reference` blank (M29 T29.16) — never overwriting a supplied code.
  const dataRecord = values as Record<string, unknown>;
  const generatedCode = await resolveGeneratedProductCode(type.key, dataRecord.reference);
  if (generatedCode !== null) dataRecord.reference = generatedCode;
  const slug = slugify(body.slug, await resolveSlugTransliteration());
  const locale = await localeOrDefault(body.locale);
  // A language this instance has not enabled is refused, as a translation's is (F-383).
  await assertEnabledLocale(locale, "locale");
  // Optionally create this entry directly into an existing entry's sisterhood
  // group (link-at-creation, D4): same content type, and no sister already in
  // this locale.
  const translationGroupId = body.translationOf
    ? await resolveTranslationGroup(body.translationOf, type.id, locale, access)
    : undefined;
  // Generate a stable, collision-free public url-key from the title (D5). It's
  // frozen after creation (never regenerated on a title edit) so links persist.
  const urlEncode = buildUrlKey(body.title, {
    existing: await listUrlEncodesForType(type.id, locale),
  });

  try {
    const created = await createEntry(
      {
        organizationId: access.organizationId,
        contentTypeId: type.id,
        title: body.title,
        slug,
        urlEncode,
        locale,
        data: values,
        seo: seoForWrite(body.seo),
        sortOrder: body.sortOrder ?? 0,
        isTemplate: body.isTemplate ?? false,
        authorId,
        visibleToRoleIds: body.visibleToRoleIds ?? [],
        ...(translationGroupId !== undefined ? { translationGroupId } : {}),
      },
      holdingTaxClassOf(body.data),
    );
    // A shared field identifies the THING, so it is claimed for the whole
    // translation group and mirrored onto every sister (#533).
    const shared = sharedFieldsOf(resolveFields(type));
    await claimSharedValues(prisma, {
      organizationId: access.organizationId,
      fields: shared,
      data: dataRecord,
      translationGroupId: created.translationGroupId,
    });
    await mirrorSharedValues(prisma, {
      fields: shared,
      data: dataRecord,
      translationGroupId: created.translationGroupId,
      exceptEntryId: created.id,
      organizationId: access.organizationId,
    });
    await syncEntryReferences(created.id);
    await syncEntryAttachments(created.id);
    await syncEntryTerms(created.id);
    await snapshotEntry(created, "SAVE", authorId);
    await bustContentPagesForEntry(created.id);
    return getEntryForAdmin(
      created.id,
      access,
      await fieldAccessForActor(authorId, access.organizationId),
    );
  } catch (error) {
    // A sister of this language joined the group between the check and the write (F-402).
    if (isUniqueViolationOn(error, "entries_translation_group_locale_live")) {
      throw new ConflictError({
        messageKey: "entry.translation_locale_exists",
        params: { locale },
      });
    }
    if (isUniqueViolation(error)) {
      throw new ConflictError({ messageKey: "entry.slug_exists" });
    }
    throw error;
  }
}

export async function updateEntryForAdmin(
  id: string,
  body: UpdateEntryBody,
  actorId: string | null = null,
  /**
   * BOTH access axes, required (#867, #1062).
   *
   * This was `organizationId: string = ROOT_ORGANIZATION_ID` and the lookup
   * below was `findEntryById(id, { viewer: SYSTEM_VIEWER })` — no organisation clause and no viewer. The
   * organisation was used only to claim shared field values, so `PATCH
   * /admin/entries/{id}`, the main content write, resolved any entry in the
   * instance by id and applied a restricted-row rule it never consulted.
   */
  access: AdminAccess,
  opts: {
    /**
     * A person typed this (M61 T61.1 AC 5). Opt-in and fail-closed: the
     * translation job and the assist apply write through here with a named
     * operator as `actorId`, so the flag — not the actor — is what marks a
     * human edit. Only the admin controller declares it.
     */
    humanEdit?: boolean;
    /**
     * These words are a machine's (#258): a published entry goes back to a draft
     * in the same write, where the review queue lists it and a person publishes it.
     */
    offline?: boolean;
  } = {},
): Promise<EntryDTO> {
  const existing = await findEntryInOrganization(id, access);
  if (!existing) {
    throw new NotFoundError({ messageKey: "entry.not_found" });
  }
  // Asked here as well as in the write: the shared values below are claimed
  // before it, and an edit that is refused must not have taken one (#95).
  const expected = versionRead(body.version);
  if (expected && expected.getTime() !== existing.updatedAt.getTime()) {
    throw new ConflictError({ messageKey: "common.changed_since_read" });
  }
  if (body.visibleToRoleIds) await assertRestrictionKeepsWriter(body.visibleToRoleIds, access);
  // M52 T52.8 AC 6 — converting a LIVE entry into a template is refused rather
  // than performed with a silent unpublish. The row cannot be both (the
  // database says so), so the only two implementations are "refuse" and "take
  // the page off the internet without saying so", and a checkbox must not do
  // the second. Unpublish first, then convert: two acts, both visible.
  if (body.isTemplate === true && existing.status === "PUBLISHED") {
    throw new BadRequestError({ messageKey: "entry.template_needs_unpublish" });
  }

  // Re-validate against the entry's (immutable) content type when data changes.
  let values: Prisma.InputJsonValue | undefined;
  let shared: SharedFieldSpec[] = [];
  if (body.data !== undefined) {
    const type = await requireType(existing.contentTypeId);
    shared = sharedFieldsOf(resolveFields(type));
    values = await validateData(type, body.data, access.organizationId, {
      unwritable: await unwritableFieldsForActor(type.id, actorId, access.organizationId),
      // 🔴 AC 3. The client sent back what it was given, and what it was given
      // had every unreadable field removed — so the stored record is the only
      // thing that still knows their values.
      stored: (existing.data ?? {}) as Record<string, unknown>,
    });
    await assertEntryDataTermsValid(type.fields, body.data);
    await assertEntryTaxClassValid(body.data, existing.data as Record<string, unknown> | null);
    assertEntryPriceFieldsValid(body.data);
    // If this type inherits, changing the parent must not form a cycle (A→B→A).
    const inheritsField = readContentTypeConfig(type.config).inheritsFrom?.fieldKey;
    if (inheritsField) {
      const parentId = body.data[inheritsField];
      if (typeof parentId === "string" && parentId) {
        await assertNoInheritanceCycle(id, parentId);
      }
    }
  }

  // Claim BEFORE the write: a code another product holds must be refused
  // without having half-saved this one (#533).
  // As stored, not as typed: a value in Persian digits is kept in ASCII ones, and
  // the claim and the sisters must hold the same.
  const stored = (values ?? {}) as Record<string, unknown>;
  if (body.data !== undefined) {
    await claimSharedValues(prisma, {
      organizationId: access.organizationId,
      fields: shared,
      data: stored,
      translationGroupId: existing.translationGroupId,
    });
  }

  try {
    const updated = await refusingStale(
      updateEntry(
        id,
        {
          title: body.title,
          slug:
            body.slug !== undefined
              ? slugify(body.slug, await resolveSlugTransliteration())
              : undefined,
          data: values,
          seo: body.seo === undefined ? undefined : seoForWrite(body.seo),
          sortOrder: body.sortOrder,
          isTemplate: body.isTemplate,
          // Absent leaves the restriction alone; `[]` clears it. The two have to be
          // distinguishable, which is why this is not `?? []` (T33.3b).
          visibleToRoleIds: body.visibleToRoleIds,
        },
        expected,
        { offline: opts.offline, before: holdingTaxClassOf(body.data) },
      ),
    );
    if (body.data !== undefined) {
      // Only once the write succeeded: a failed save must never free a code the
      // product still wears.
      await releaseStaleClaims(prisma, {
        organizationId: access.organizationId,
        fields: shared,
        data: stored,
        translationGroupId: existing.translationGroupId,
      });
      await mirrorSharedValues(prisma, {
        fields: shared,
        data: stored,
        translationGroupId: existing.translationGroupId,
        exceptEntryId: updated.id,
        organizationId: access.organizationId,
      });
      await syncEntryReferences(updated.id);
      await syncEntryAttachments(updated.id);
      await syncEntryTerms(updated.id);
      // A person editing a field makes it theirs (M45 T45.2d AC3) — but only
      // the fields they actually changed. The translation job writes through
      // this same path and re-marks immediately afterwards, which is the right
      // order: the write is what a person would have made, and the marking is
      // what says a person did not. When the caller DECLARED a human edit, the
      // corrected fields also enter the translation memory (M61 T61.1).
      await clearMachineFieldsChangedBy(
        updated.id,
        (existing.data ?? {}) as Record<string, unknown>,
        body.data,
        opts.humanEdit ? actorId : null,
      );
    }
    // F-337: the search strings are not in `data`, so the comparison above never
    // sees them. A person who changed them has made them theirs, as for a field.
    if (
      body.seo !== undefined &&
      JSON.stringify(existing.seo ?? null) !== JSON.stringify(updated.seo ?? null)
    ) {
      await clearMachineFields(updated.id, ["seo"]);
    }
    await snapshotEntry(updated, "SAVE", actorId);
    if (existing.status === "PUBLISHED" && updated.status !== "PUBLISHED") {
      await snapshotEntry(updated, "UNPUBLISH", actorId);
    }
    await bustContentPagesForEntry(updated.id);
    // A renamed ancestor changes the trail and the address of every page below it (F-379).
    if (updated.slug !== existing.slug || updated.title !== existing.title) {
      await bustSubtreePages(updated.id);
    }
    return getEntryForAdmin(
      updated.id,
      access,
      await fieldAccessForActor(actorId, access.organizationId),
    );
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError({ messageKey: "entry.slug_exists" });
    }
    throw error;
  }
}

/**
 * Every refusal a publish makes before it writes, and nothing else. The real
 * call and a bulk rehearsal (F-296) both run it, so they cannot disagree.
 */
export async function checkPublishEntry(
  id: string,
  access: AdminAccess,
  actorId: string | null,
): Promise<void> {
  const existing = await findEntryInOrganization(id, access);
  if (!existing) {
    throw new NotFoundError({ messageKey: "entry.not_found" });
  }
  await assertPublishable(id, actorId);
}

async function assertPublishable(id: string, actorId: string | null): Promise<void> {
  await assertReferencesPublishable(id);
  // D45.1 — machine output leaves a draft only through a human action
  // attributed to a named user. Enforced here rather than on the route, so a
  // worker, a script and any endpoint added later meet the same refusal.
  await assertHumanPublish(id, actorId);
}

export async function publishEntryForAdmin(
  id: string,
  access: AdminAccess,
  actorId: string | null = null,
): Promise<EntryDTO> {
  const existing = await findEntryInOrganization(id, access);
  if (!existing) {
    throw new NotFoundError({ messageKey: "entry.not_found" });
  }
  await assertPublishable(id, actorId);
  const published = await publishEntry(id);
  await snapshotEntry(published, "PUBLISH", actorId);
  await bustContentPagesForEntry(id);
  await alertIfMissingDefaultLocale(published); // opt-in SEO guard (M28 T28.11)
  return toEntryDTO(
    published,
    await resolveAdminActors([published.authorId, published.duplicatedByUserId]),
    await withheldFieldsForActor(published.contentTypeId, actorId, access.organizationId),
    await entryAddressFor(published),
    await machineFieldsWithStaleness(published),
  );
}

/** The refusals of an unpublish, without the write (see {@link checkPublishEntry}). */
export async function checkUnpublishEntry(id: string, access: AdminAccess): Promise<void> {
  const existing = await findEntryInOrganization(id, access);
  if (!existing) {
    throw new NotFoundError({ messageKey: "entry.not_found" });
  }
}

export async function unpublishEntryForAdmin(
  id: string,
  access: AdminAccess,
  actorId: string | null = null,
): Promise<EntryDTO> {
  const existing = await findEntryInOrganization(id, access);
  if (!existing) {
    throw new NotFoundError({ messageKey: "entry.not_found" });
  }
  const unpublished = await unpublishEntry(id);
  await snapshotEntry(unpublished, "UNPUBLISH", actorId);
  await bustContentPagesForEntry(id);
  return toEntryDTO(
    unpublished,
    await resolveAdminActors([unpublished.authorId, unpublished.duplicatedByUserId]),
    await withheldFieldsForActor(unpublished.contentTypeId, actorId, access.organizationId),
    await entryAddressFor(unpublished),
    await machineFieldsWithStaleness(unpublished),
  );
}

export interface ScheduleInput {
  publishAt?: string | null;
  unpublishAt?: string | null;
}

/**
 * Set/clear an entry's publish/unpublish schedule (M16). Times must be in the
 * future; when both are set, `unpublishAt` must be after `publishAt`. `null`
 * clears; `undefined` leaves a field as-is. Does NOT publish immediately.
 */
export async function setEntryScheduleForAdmin(
  id: string,
  input: ScheduleInput,
  /**
   * 🔒 Who is asking. Required, not defaulted — this returns the whole entry,
   * so a caller that forgot would hand back the fields T58.3 withholds. The
   * publish/unpublish paths beside it take the same argument for the same
   * reason, and a null here means a system path (see `fieldAccessForActor`).
   */
  actorId: string | null,
  access: AdminAccess,
): Promise<EntryDTO> {
  const existing = await findEntryInOrganization(id, access);
  if (!existing) {
    throw new NotFoundError({ messageKey: "entry.not_found" });
  }
  const now = Date.now();
  const parse = (value: string | null | undefined, label: string): Date | null | undefined => {
    if (value === undefined) return undefined;
    if (value === null) return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      throw new BadRequestError({
        messageKey: "entry.schedule_invalid_datetime",
        params: { label },
      });
    }
    if (date.getTime() <= now) {
      throw new BadRequestError({
        messageKey: "entry.schedule_must_be_future",
        params: { label },
      });
    }
    return date;
  };

  // A schedule that publishes has to be able to fire (F-390): a live entry has nothing to
  // publish, and a template can never go live.
  if (input.publishAt !== undefined && input.publishAt !== null) {
    if (existing.isTemplate) {
      throw new ValidationError(
        { publishAt: "entry.schedule_template" },
        { messageKey: "entry.template_cannot_publish" },
      );
    }
    if (existing.status === "PUBLISHED") {
      throw new ConflictError({ messageKey: "entry.schedule_already_published" });
    }
  }
  const scheduledPublishAt = parse(input.publishAt, "publishAt");
  const scheduledUnpublishAt = parse(input.unpublishAt, "unpublishAt");
  const effPublish =
    scheduledPublishAt !== undefined ? scheduledPublishAt : existing.scheduledPublishAt;
  const effUnpublish =
    scheduledUnpublishAt !== undefined ? scheduledUnpublishAt : existing.scheduledUnpublishAt;
  if (effPublish && effUnpublish && effUnpublish.getTime() <= effPublish.getTime()) {
    throw new BadRequestError({ messageKey: "entry.unpublish_after_publish" });
  }

  const updated = await setEntrySchedule(id, { scheduledPublishAt, scheduledUnpublishAt });
  return toEntryDTO(
    updated,
    await resolveAdminActors([updated.authorId, updated.duplicatedByUserId]),
    await withheldFieldsForActor(updated.contentTypeId, actorId, access.organizationId),
    await entryAddressFor(updated),
    await machineFieldsWithStaleness(updated),
  );
}

/**
 * Roll an entry back to a past version: re-validate the snapshot against the
 * (current) content type, restore the entry's fields as a **DRAFT** (a human
 * re-publishes), re-sync references/terms, bust the page, and record a new
 * ROLLBACK version. A version of another entry → 404; an invalid snapshot → 422.
 */
export async function rollbackEntryForAdmin(
  id: string,
  versionId: string,
  access: AdminAccess,
  actorId: string | null = null,
): Promise<EntryDTO> {
  // A rollback rewrites the entry's whole payload from a stored version, so it
  // is the most consequential of the by-id writes and was as unscoped as the
  // rest (#1062).
  const existing = await findEntryInOrganization(id, access);
  if (!existing) {
    throw new NotFoundError({ messageKey: "entry.not_found" });
  }
  const version = await findVersionById(versionId);
  if (!version || version.entryId !== id) {
    throw new NotFoundError({ messageKey: "entry.version_not_found" });
  }

  const type = await requireType(existing.contentTypeId);
  const snapshotData = (version.data ?? {}) as Record<string, unknown>;
  // A rollback replays a SNAPSHOT, not an operator's edit: the values are the
  // ones this system stored, not ones the actor typed, so refusing a field they
  // may not write would make a past version unrestorable by anybody but a
  // super-admin — and restoring it half-way would be worse. The gate on the
  // whole act is the route's own permission.
  // The entry's own organisation (F-051): a file it names is checked as its
  // other writes check it, not against the root's library.
  const values = await validateData(type, snapshotData, existing.organizationId); // 422 if the snapshot is now invalid
  await assertEntryDataTermsValid(type.fields, snapshotData);
  // A class deleted since: a product naming it could not be sold (#356). One that is
  // only retired is what the version had, and stays.
  const snapshotClass = snapshotData.tax_class;
  if (typeof snapshotClass === "string" && snapshotClass !== "") {
    if (!(await taxClassExists(snapshotClass))) throw taxClassGone(snapshotClass);
  }

  // A rollback is a save of old data, so a shared field is treated as a save
  // treats it (F-183): the code the snapshot carries is claimed for the whole
  // translation group BEFORE the write, refused (409) if another product holds
  // it now, and mirrored onto every sister after. Without this a rolled-back
  // entry and its translations showed two codes, and the entry's own next save
  // was refused by a claim it no longer held.
  const shared = sharedFieldsOf(resolveFields(type));
  await claimSharedValues(prisma, {
    organizationId: existing.organizationId,
    fields: shared,
    data: snapshotData,
    translationGroupId: existing.translationGroupId,
  });

  try {
    const restored = await updateEntry(
      id,
      {
        title: version.title,
        slug: version.slug,
        locale: version.locale,
        data: values,
        seo: version.seo ?? null,
        sortOrder: version.sortOrder,
        status: "DRAFT",
        publishedAt: null,
        // F-184: a draft with a publish time in the past is published by the next
        // sweep, so a restore that keeps the schedule is a publication nobody
        // pressed. The unpublish time means nothing on a draft.
        scheduledPublishAt: null,
        scheduledUnpublishAt: null,
      },
      undefined,
      { before: holdingTaxClassOf(snapshotData) },
    );
    await releaseStaleClaims(prisma, {
      organizationId: existing.organizationId,
      fields: shared,
      data: snapshotData,
      translationGroupId: existing.translationGroupId,
    });
    await mirrorSharedValues(prisma, {
      fields: shared,
      data: snapshotData,
      translationGroupId: existing.translationGroupId,
      exceptEntryId: restored.id,
      organizationId: existing.organizationId,
    });
    await syncEntryReferences(id);
    await syncEntryAttachments(id);
    await syncEntryTerms(id);
    await snapshotEntry(restored, "ROLLBACK", actorId);
    await bustContentPagesForEntry(id);
    return getEntryForAdmin(id, access, await fieldAccessForActor(actorId, access.organizationId));
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError({ messageKey: "entry.slug_exists" });
    }
    throw error;
  }
}

/** What a delete moved, so the caller can say so (M44 T44.5c AC8). */
export interface DeleteEntryResult {
  /** Children lifted to the grandparent. Zero on a leaf and on a flat type. */
  reparented: number;
}

/**
 * Delete an entry in the trash for good (M71 T71.8). The admin API has no
 * such route, and deliberately: an entry is kept, with its versions, once it
 * existed. Removing a recipe is the exception, for the entries it created and
 * nobody touched, so its sample pages do not sit in the trash forever and
 * pin their content type. It refuses anything a person or a sale made that
 * points at the entry: a review, a cart, an order line.
 */
export async function purgeDeletedEntry(id: string, access: AdminAccess): Promise<void> {
  const existing = await findEntryInOrganization(id, { ...access, includeDeleted: true });
  if (!existing) throw new NotFoundError({ messageKey: "entry.not_found" });
  if (!existing.deletedAt) throw new ConflictError({ messageKey: "entry.purge_needs_trash" });
  const blockers = await entryPurgeBlockers(id);
  if (Object.keys(blockers).length > 0) {
    throw new ConflictError({
      messageKey: "entry.purge_in_use",
      params: {
        what: Object.entries(blockers)
          .map(([kind, count]) => `${count} ${kind}`)
          .join(", "),
      },
    });
  }
  await purgeDeletedEntryRow(id);
}

/**
 * The refusals of a delete, without the write (see {@link checkPublishEntry}).
 * Returns the entry, which the delete reads its group from (F-403).
 */
export async function checkDeleteEntry(id: string, access: AdminAccess) {
  const existing = await findEntryInOrganization(id, { ...access, includeDeleted: true });
  if (!existing) {
    throw new NotFoundError({ messageKey: "entry.not_found" });
  }
  await assertNoIncomingReferences(id);
  return existing;
}

export async function deleteEntryForAdmin(
  id: string,
  access: AdminAccess,
): Promise<DeleteEntryResult> {
  const existing = await checkDeleteEntry(id, access);
  // D44.2 — the children are LIFTED to the grandparent before the row goes.
  // Not a cascade (one confirm would destroy an invisible amount of work) and
  // not a refusal (an operator with a deep tree could then delete nothing).
  // A root's children become roots. The count comes back so the response and
  // the audit row can say how many nodes moved — an operator who did not
  // expect to restructure the tree finds out here rather than from the site.
  const { reparented, redirects, affectedIds } = await reparentChildrenToGrandparent(id);
  if (redirects) await bustRedirects();
  // Every page that was below it now has a trail without it (F-385).
  for (const below of affectedIds ?? []) await bustPageDependency("entry", below);
  // Bust while the outgoing edges still exist, so the targets' pages refresh.
  await bustContentPagesForEntry(id);
  await softDeleteEntry(id);
  // The last live entry of a group no longer wears the codes it claimed: its trash does not
  // hold them, and a new product may use them (F-403). Restoring claims them again.
  if ((await findSisters(existing.translationGroupId)).length === 0) {
    await releaseGroupClaims(prisma, {
      organizationId: existing.organizationId,
      translationGroupId: existing.translationGroupId,
    });
  }
  // And again once the row is gone (F-185): a reader arriving between the bust
  // above and this delete re-caches the page, and nothing else would clear it
  // before the TTL. The first bust is still needed, for the edges the removal
  // below takes away.
  await bustContentPagesForEntry(id);
  // M52 T52.7 AC 4 — a curated rail points at ONE locale's entry and renders
  // the reader's sister, so deleting the anchor would take the member out of
  // every locale's rail rather than its own. Moved onto a surviving sister
  // BEFORE the edges go, and a no-op for an entry no collection holds.
  await reanchorCollectionItems(id);
  // A deleted entry has no outgoing edges, so it never blocks deleting its targets.
  await replaceEdgesForEntry(id, []);
  // …and no media either (M36 T36.2b AC4). The attachment rows are a derived
  // index of an entry nobody can access; leaving them would make a deleted
  // entry's photographs count as usages and refuse the asset's own deletion.
  await detachAll({ ownerType: "entry", ownerId: id });
  return { reparented };
}
