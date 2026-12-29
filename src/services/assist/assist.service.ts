import { resolveMessage } from "../../i18n/message-catalog.js";
import type { Readable } from "node:stream";
import type { AdminAccess } from "../authz/admin-access.js";
import { prisma } from "../../database/prisma.js";
import { findEntryInOrganization } from "../../repositories/content/entry.repository.js";
import { findContentTypeById } from "../../repositories/content/content-type.repository.js";
import { listTermIdsForEntry } from "../../repositories/taxonomy/taxonomy.repository.js";
import {
  BadRequestError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "../../utils/app-error.js";
import { unpublishEntryForAdmin, updateEntryForAdmin } from "../content/entry-admin.service.js";
import { setEntryTermsDirect } from "../taxonomy/entry-term.service.js";
import { recordMachineFields, sourceDigest } from "../content/machine-origin.service.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import { invokeProvider } from "../automation/invoke.js";
import { getGenerationProvider, getVisionProvider } from "../automation/providers/index.js";
import {
  answerDigest,
  ownSuggestionAction,
  recordAnswerVerdict,
} from "../automation/suggestion-quality.service.js";
import { hasCapability, type CapabilitySet } from "../authz/capabilities.js";
import { isFeatureEnabled } from "../features/feature-flags.service.js";
import { storageForTarget } from "../../lib/storage/s3-storage.js";
import { logger } from "../../lib/logger.js";
import { whereForOrg } from "../authz/scope.js";
import { ROOT_ORGANIZATION_ID } from "../organization/constants.js";
import { buildAssistInput, type BuiltInput } from "./input.js";
import { getAssistAction } from "./registry.js";
import { composeInstructions, getVoice } from "./voice.js";
import type { AssistActionDefinition } from "./types.js";

/**
 * Running an assist action (M45 T45.3a–T45.3e).
 *
 * **It returns a suggestion and writes nothing.** Not "writes nothing unless
 * asked" — nothing, on every path. Accepting a suggestion is a separate,
 * ordinary write through `updateEntryForAdmin`, which is what makes a model's
 * output pass the same validation a typed value does. An action that wrote
 * would be a model editing a customer's storefront, which is not a feature
 * anybody asked for.
 *
 * Everything that reaches a vendor goes through `invokeProvider`, so the kill
 * switch, the rate limits and the usage ledger apply here exactly as they do to
 * a translation — one ledger, one set of controls, one place they can be got
 * wrong.
 */

/**
 * Required, with no defaults (#1025) — it IS `AdminAccess`.
 *
 * Kept under its own name because this surface's docstring argues for it:
 * content from an organisation the operator cannot read, or restricted to roles
 * they lack, must not reach a vendor.
 */
export type AssistAccess = AdminAccess;

export interface AssistSuggestion {
  action: string;
  /** The entry field this is FOR. The editor still decides. */
  outputField: string;
  suggestions: string[];
  /** What was sent, so an operator can see it — the same map the vendor got. */
  sentFields: string[];
  /** What was left out, and why. */
  omitted: BuiltInput["omitted"];
  truncated: boolean;
  providerKey: string;
  /** The ledger row this run wrote (M61 T61.4) — the verdict's landing place. */
  usageId: string | null;
  /** The asset whose bytes were sent (M61 T61.8) — image actions only. */
  assetId?: string;
}

/** The terms on an entry, by name — the only taxonomy fact an action ever sees. */
async function termNamesFor(entryId: string): Promise<string[]> {
  const ids = await listTermIdsForEntry(entryId);
  if (ids.length === 0) return [];
  const terms = await prisma.term.findMany({
    where: { id: { in: ids } },
    select: { name: true },
    orderBy: { name: "asc" },
  });
  return terms.map((term) => term.name);
}

/**
 * The vocabulary a suggestion may choose from (F-190): the terms of every active
 * taxonomy that applies to the entry's type, by name. Bounded, because it is sent
 * to a vendor and a vocabulary can be long.
 */
const MAX_CANDIDATE_TERMS = 200;
async function candidateTermsFor(typeKey: string): Promise<string[]> {
  const terms = await prisma.term.findMany({
    where: {
      taxonomy: {
        isActive: true,
        OR: [{ contentTypeKeys: { isEmpty: true } }, { contentTypeKeys: { has: typeKey } }],
      },
    },
    select: { name: true },
    orderBy: { name: "asc" },
    take: MAX_CANDIDATE_TERMS,
  });
  return [...new Set(terms.map((term) => term.name))];
}

/**
 * Run one action against one entry and return what it suggested.
 *
 * The entry is read through BOTH access axes, reusing the same read the
 * duplication source uses (T45.1d): content from an organisation the operator
 * cannot read, or restricted to roles they lack, must not reach a vendor
 * (D45.4). A source they cannot see is a 404, not a 403.
 */
export async function runAssistAction(
  actionKey: string,
  entryId: string,
  actorId: string,
  access: AssistAccess,
  /** The image to describe (M61 T61.8) — required by image actions, refused by the rest. */
  assetId?: string,
): Promise<AssistSuggestion> {
  const action = getAssistAction(actionKey);
  if (!action) throw new NotFoundError({ messageKey: "assist.action_unknown" });

  const entry = await findEntryInOrganization(entryId, access);
  if (!entry) throw new NotFoundError({ messageKey: "entry.not_found" });
  const type = await findContentTypeById(entry.contentTypeId);
  if (!type) throw new NotFoundError({ messageKey: "content.type_not_found" });

  if (action.media === "image") {
    return runDescribeImage(action, entry, assetId, actorId, access);
  }
  if (assetId !== undefined) {
    // Strict per part (#530): a text action given an asset is a caller
    // confused about which action it is running, and refusing beats guessing.
    throw new BadRequestError({ messageKey: "assist.asset_not_applicable" });
  }

  const built = buildAssistInput(action, {
    entry: {
      title: entry.title,
      locale: entry.locale,
      data: (entry.data ?? {}) as Record<string, unknown>,
    },
    type,
    termNames: action.context.includes("terms") ? await termNamesFor(entry.id) : [],
    candidateTermNames: action.context.includes("candidateTerms")
      ? await candidateTermsFor(type.key)
      : [],
  });

  const instructions = composeInstructions(action, await getVoice(entry.locale));

  const invoked = await invokeProvider(
    {
      purpose: "assist",
      actionKey: action.key,
      actorId,
      actorKind: "ADMIN",
      targetType: "entry",
      targetId: entry.id,
      ...(access.organizationId ? { organizationId: access.organizationId } : {}),
    },
    async (provider) => {
      // The assist half of the seam. A configuration naming an adapter that
      // cannot generate is a configuration error, and it says so rather than
      // failing at the vendor.
      const adapter = getGenerationProvider(provider.providerKey);
      if (!adapter) throw new NotFoundError({ messageKey: "assist.provider_cannot_generate" });
      const result = await adapter.generate(
        {
          actionKey: action.key,
          instructions,
          input: built.input,
          locale: entry.locale,
          maxSuggestions: action.maxSuggestions,
        },
        provider.context,
      );
      return {
        value: result,
        usage: result.usage,
        // Digest per answer (T61.4 AC 6): what lets a later verdict prove the
        // "original" it measures against came from THIS call — no answer text
        // is stored anywhere.
        answerDigests: result.suggestions.map(answerDigest),
      };
    },
  );

  // T45.3d AC1 — an audit entry per invocation, with the actor, the action, the
  // target and what it cost. The FIELD NAMES sent are recorded; their values
  // are not, because the audit log has a wider readership than the people who
  // may run the action.
  await recordAudit({
    actorId,
    action: AuditAction.AssistInvoked,
    targetType: AuditTargetType.Entry,
    targetId: entry.id,
    metadata: {
      assistAction: action.key,
      costClass: action.costClass,
      providerKey: invoked.provider.providerKey,
      sentFields: Object.keys(built.input).sort(),
      units: invoked.value.usage.units,
      suggestions: invoked.value.suggestions.length,
    },
  });

  return {
    action: action.key,
    outputField: action.outputField,
    suggestions: invoked.value.suggestions,
    sentFields: Object.keys(built.input).sort(),
    omitted: built.omitted,
    truncated: built.truncated,
    providerKey: invoked.provider.providerKey,
    usageId: invoked.usageId,
  };
}

/**
 * The image payload bound (M61 T61.8). A code constant rather than a setting:
 * it exists to stop a mis-tagged giant file from being base64'd into memory
 * and a vendor request, not to be tuned — vendors carry their own caps.
 */
const DESCRIBE_IMAGE_MAX_BYTES = 10 * 1024 * 1024;

/** Collect a storage stream into a buffer, refusing past the cap mid-read. */
async function bufferWithCap(stream: Readable, cap: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const piece = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    total += piece.length;
    if (total > cap) {
      stream.destroy();
      throw new BadRequestError({ messageKey: "assist.asset_too_large" });
    }
    chunks.push(piece);
  }
  return Buffer.concat(chunks);
}

/**
 * Alt text from the image itself (M61 T61.8) — the one action whose payload is
 * the picture, which is why everything about it is stricter than the text path.
 *
 * ## 🔴 The private refusal comes first, and is unconditional (AC 2)
 *
 * A case document or an identity photograph leaving the instance is a
 * disclosure, and this is the task that could do it by default. The check sits
 * before the feature flag and before any byte is read: an asset that is
 * private — itself or through its upload policy — answers "private" even on an
 * instance where the feature is off, because the property is about the ASSET,
 * not about configuration.
 *
 * ## 🔒 What was sent is recorded (AC 3)
 *
 * The ledger row IS the disclosure record: purpose `vision`, `targetType`
 * "asset", `targetId` the asset, the provider and the price — so "which of our
 * images has this vendor seen" is one ledger query, including the FAILED sends
 * (the vendor received the image before erroring). The audit row carries the
 * operator's act with the asset id beside it.
 */
async function runDescribeImage(
  action: AssistActionDefinition,
  entry: { id: string; locale: string },
  assetId: string | undefined,
  actorId: string,
  access: AssistAccess,
): Promise<AssistSuggestion> {
  if (!assetId) throw new BadRequestError({ messageKey: "assist.asset_required" });

  const asset = await prisma.asset.findFirst({
    where: {
      id: assetId,
      ...whereForOrg("own_org", access.organizationId ?? ROOT_ORGANIZATION_ID),
    },
    include: { uploadPolicy: { select: { isPrivate: true } } },
  });
  if (!asset) throw new NotFoundError({ messageKey: "media.asset_not_found" });

  // 🔴 AC 2 — the refusal this task exists to get right. Sabotage-verified.
  if (asset.isPrivate || asset.uploadPolicy?.isPrivate) {
    throw new ForbiddenError({ messageKey: "assist.private_asset" });
  }

  if (asset.kind !== "IMAGE" || !asset.mimeType.startsWith("image/")) {
    throw new BadRequestError({ messageKey: "assist.asset_not_image" });
  }
  // Its own flag (AC 6), over and above the kill switch the invoke path
  // checks: sending the image itself is a disclosure no other action makes,
  // and enabling it is an explicit act.
  if (!(await isFeatureEnabled("image_description"))) {
    throw new BadRequestError({ messageKey: "assist.image_description_disabled" });
  }
  if (asset.sizeBytes > DESCRIBE_IMAGE_MAX_BYTES) {
    throw new BadRequestError({ messageKey: "assist.asset_too_large" });
  }

  const object = await storageForTarget(asset.storageTarget).getObject(asset.storageKey);
  const bytes = await bufferWithCap(object.body, DESCRIBE_IMAGE_MAX_BYTES);
  const instructions = composeInstructions(action, await getVoice(entry.locale));

  const invoked = await invokeProvider(
    {
      purpose: "vision",
      actionKey: action.key,
      actorId,
      actorKind: "ADMIN",
      targetType: "asset",
      targetId: asset.id,
      ...(access.organizationId ? { organizationId: access.organizationId } : {}),
    },
    async (provider) => {
      const adapter = getVisionProvider(provider.providerKey);
      if (!adapter) throw new NotFoundError({ messageKey: "assist.provider_cannot_describe" });
      const result = await adapter.describeImage(
        {
          imageBase64: bytes.toString("base64"),
          mimeType: asset.mimeType,
          locale: entry.locale,
          instructions,
        },
        provider.context,
      );
      // An empty answer is DECORATIVE (AC 8) — digested like any other so a
      // later verdict can still prove what this call produced.
      return {
        value: result,
        usage: result.usage,
        answerDigests: [answerDigest(result.altText)],
      };
    },
  );

  await recordAudit({
    actorId,
    action: AuditAction.AssistInvoked,
    targetType: AuditTargetType.Entry,
    targetId: entry.id,
    metadata: {
      assistAction: action.key,
      costClass: action.costClass,
      providerKey: invoked.provider.providerKey,
      assetId: asset.id,
      sentFields: [],
      units: invoked.value.usage.units,
      suggestions: 1,
    },
  });

  return {
    action: action.key,
    outputField: action.outputField,
    suggestions: [invoked.value.altText],
    // Nothing textual from the entry was sent — the asset line below is the
    // whole egress, and the response says so rather than leaving it implied.
    sentFields: [],
    omitted: [],
    truncated: false,
    providerKey: invoked.provider.providerKey,
    usageId: invoked.usageId,
    assetId: asset.id,
  };
}

/** The catalogue an editor's panel renders. Never the prompts — those are code. */
export function describeAction(action: AssistActionDefinition, locale: string) {
  // In the reader's words (#358); a module's own action with no message keeps what it declared.
  const words = (what: "label" | "description") =>
    resolveMessage(`assist.action_${what}.${action.key}`, locale, { fallback: action[what] });
  return {
    key: action.key,
    label: words("label"),
    description: words("description"),
    outputField: action.outputField,
    capability: action.capability,
    costClass: action.costClass,
    maxSuggestions: action.maxSuggestions,
  };
}

/**
 * Accept a suggestion (M45 T45.3c).
 *
 * A separate, ORDINARY write. The value goes through `updateEntryForAdmin`, so
 * it is validated exactly as a typed one is — a model's output that skipped
 * validation is how an invalid value lands in a field everything downstream
 * trusts. The field is then marked machine-assisted, and the acceptance is
 * audited: "a model proposed this" and "a person chose it" are different facts,
 * and only the second makes anybody answerable.
 *
 * Nothing here publishes, and nothing here is public (#258). A published entry
 * goes back to a draft with the answer in it, as a forced translation takes its
 * sister back (F-187): the review queue lists drafts with a machine field, and
 * D45.1's guard decides what leaves it. On a live row the model's text was on the
 * site the moment somebody pressed "accept".
 */
/**
 * Write an accepted answer where its action says it goes (#1000).
 *
 * Every acceptance used to land in `entry.data[outputField]`, which is right
 * for four of the six actions and silently wrong for the other two: an SEO
 * suggestion filled `data.seo` while the `seo` COLUMN that renders the page
 * stayed empty, and a term suggestion became a comma-separated string called
 * `data.terms` rather than a term assignment. Both answered 200.
 *
 * Each branch goes through the ordinary validated write for its destination —
 * `updateEntryForAdmin` for the entry's own columns, `setEntryTermsDirect` for
 * the join — so a model's output is validated exactly as a typed one is.
 */
async function applyAccepted(
  action: AssistActionDefinition,
  entry: { id: string; status: string; seo: unknown },
  value: string,
  actorId: string,
  access: AssistAccess,
): Promise<void> {
  if (action.outputTarget === "seo") {
    /*
     * The action returns two lines — the search title, then the meta
     * description — and its prompt says so. The existing `seo` object is
     * MERGED rather than replaced: it also carries `ogImage` and whatever else
     * M6 put there, and an acceptance that silently cleared them would be this
     * same defect pointing the other way.
     */
    const lines = value
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    // `metaTitle`/`metaDescription` — the canonical keys `resolveSeo` reads.
    // `title`/`description` are its LEGACY fallback, and writing those would
    // work today and silently stop the day the fallback goes.
    const seo = {
      ...((entry.seo ?? {}) as Record<string, unknown>),
      metaTitle: lines[0] ?? "",
      metaDescription: lines.slice(1).join(" "),
    };
    await updateEntryForAdmin(entry.id, { seo }, actorId, access, { offline: true });
    return;
  }

  if (action.outputTarget === "terms") {
    /*
     * The action names EXISTING terms — "a term that is not in the list does
     * not exist" is its own prompt — so acceptance resolves names to ids and
     * assigns them.
     *
     * 🔴 All-or-nothing, which is the risk this destination carries. Resolving
     * as we go and assigning what matched would leave the entry holding some of
     * the terms the operator accepted and not the others, with a 200 and no way
     * to tell which. A name that resolves to nothing refuses the whole
     * acceptance and says which name.
     */
    const names = [
      ...new Set(
        value
          .split(",")
          .map((name) => name.trim())
          .filter(Boolean),
      ),
    ];
    // Accepting ADDS to what the entry has (F-190): the action is offered the
    // vocabulary and names what applies beyond it, so replacing the assignment
    // would remove every term a person had set.
    if (names.length === 0) return;
    const found = await prisma.term.findMany({
      where: { name: { in: names } },
      select: { id: true, name: true },
    });
    const byName = new Map(found.map((term) => [term.name, term.id]));
    const missing = names.filter((name) => !byName.has(name));
    if (missing.length > 0) {
      throw new BadRequestError({
        messageKey: "assist.suggested_term_unknown",
        params: { name: missing.join(", ") },
      });
    }
    const have = await listTermIdsForEntry(entry.id);
    await setEntryTermsDirect(entry.id, [...new Set([...have, ...byName.values()])], access);
    // After, not before: a term this type refuses must not take the page down. The
    // names are an editor's own, so nothing of the model's is public in between.
    if (entry.status === "PUBLISHED") await unpublishEntryForAdmin(entry.id, access, actorId);
    return;
  }

  const data = {
    ...(((entry as { data?: unknown }).data ?? {}) as Record<string, unknown>),
    [action.outputField]: value,
  };
  await updateEntryForAdmin(entry.id, { data }, actorId, access, { offline: true });
}

export async function acceptSuggestion(
  actionKey: string,
  entryId: string,
  value: string,
  actorId: string,
  access: AssistAccess,
  /** The caller's reach for `content.*.publish`, or null when they do not hold it. */
  publish: AssistAccess | null,
  /**
   * The run this acceptance answers (M61 T61.4): its ledger row and the
   * untouched suggestion the editor started from. Optional — an accept
   * without them still writes; the quality record stays unknown, which is the
   * honest default (AC 3).
   */
  provenance: { usageId?: string; suggestion?: string } = {},
): Promise<{ entryId: string; fieldPath: string; unpublished: boolean }> {
  const action = getAssistAction(actionKey);
  if (!action) throw new NotFoundError({ messageKey: "assist.action_unknown" });

  // F-314: for alt text an empty answer is "decorative" and is a real value to
  // keep; for every other action nothing is nothing.
  if (value === "" && action.outputField !== "alt") {
    throw new ValidationError({ value: "assist.value_required" });
  }

  const entry = await findEntryInOrganization(entryId, access);
  if (!entry) throw new NotFoundError({ messageKey: "entry.not_found" });

  // 🔒 Accepting takes a live page off the site (#258), and this route's own gate
  // is the action's: somebody who may only describe pictures could take any page
  // down, and could not put it back. So it asks what unpublishing asks.
  if (
    entry.status === "PUBLISHED" &&
    !(publish && (await findEntryInOrganization(entryId, publish)))
  ) {
    throw new ForbiddenError({ messageKey: "assist.published_needs_publish" });
  }

  await applyAccepted(action, entry, value, actorId, access);
  // Said in the answer, because the page the editor has open is off the site now.
  const unpublished = entry.status === "PUBLISHED";

  // Marked AFTER the write, because the validated write path clears the marker
  // for a field it sees change — which is correct for a person typing and has
  // to be undone here, where a person chose a machine's words.
  await recordMachineFields(
    entryId,
    [
      {
        fieldPath: action.outputField,
        sourceLocale: entry.locale,
        sourceRevision: 0,
        sourceHash: sourceDigest(value),
      },
    ],
    "assist",
  );

  await recordAudit({
    actorId,
    action: AuditAction.AssistAccepted,
    targetType: AuditTargetType.Entry,
    targetId: entryId,
    metadata: {
      assistAction: action.key,
      field: action.outputField,
      length: value.length,
      unpublished,
    },
  });

  // The verdict (M61 T61.4 AC 1): accepted vs edited is DERIVED from the
  // texts here and only the measure is stored. Best-effort — the entry write
  // above is the operator's act, and a quality record must never undo it.
  if (provenance.usageId && provenance.suggestion !== undefined) {
    try {
      await recordAnswerVerdict({
        usageId: provenance.usageId,
        actorId,
        outcome: { kind: "kept", original: provenance.suggestion, value },
      });
    } catch (err) {
      logger.error({ err, usageId: provenance.usageId }, "suggestion verdict write failed");
    }
  }

  return { entryId, fieldPath: action.outputField, unpublished };
}

/**
 * The operator's explicit "no" (M61 T61.4): the machine answered, and nothing
 * of it was kept. Recorded on the row that paid for the answer, so cost per
 * kept suggestion stays derivable — silence, by contrast, records nothing.
 *
 * 🔒 Gated by the capability of the action that PRODUCED the answer (#1105), the
 * same check run and accept make — one lookup later, because the body names a
 * ledger row rather than an action. The route used to carry a blanket
 * `content.*.edit` hook instead, so a media operator could run and accept
 * `describe_image` and could not record a "no" on it.
 *
 * The row is resolved BEFORE the capability is asked, and only among the
 * caller's own rows: another operator's row, a translation's row and a made-up
 * id are the same 404, so the 403 can only ever describe the caller's own call.
 */
export async function discardSuggestion(
  usageId: string,
  actor: { id: string; capabilities: CapabilitySet },
): Promise<{ verdict: "discarded" }> {
  const actionKey = await ownSuggestionAction(usageId, actor.id);
  // An action that has since left the registry declares no capability to
  // check, so it fails closed as not found rather than open as ungated.
  const action = actionKey ? getAssistAction(actionKey) : undefined;
  if (!action) throw new NotFoundError({ messageKey: "automation.usage_not_found" });
  if (!hasCapability(actor.capabilities, action.capability)) {
    throw new ForbiddenError({ messageKey: "auth.you_do_not_have_permission_to" });
  }
  await recordAnswerVerdict({ usageId, actorId: actor.id, outcome: { kind: "discarded" } });
  return { verdict: "discarded" };
}
