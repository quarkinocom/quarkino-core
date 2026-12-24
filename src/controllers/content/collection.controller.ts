import { storefrontReadScope } from "../../services/organization/storefront-key.service.js";
import type { FastifyReply, FastifyRequest } from "fastify";
import {
  createCollectionForAdmin,
  deleteCollectionForAdmin,
  getCollection,
  listCollectionsForAdmin,
  updateCollectionForAdmin,
  addCollectionMember,
  listCollectionMembers,
  removeCollectionMember,
  reorderCollectionForAdmin,
  type CollectionActor,
} from "../../services/content/collection-admin.service.js";
import {
  memberOf,
  toCollectionDTO,
  toCollectionItemDTO,
} from "../../models/content/collection.mappers.js";
import type { CollectionItem } from "../../generated/prisma/client.js";
import { resolveRecordNames } from "../../services/records/record-names.js";
import { permissionGranted } from "../../services/authz/catalog.js";
import { readPublicCollection } from "../../services/content/collection-read.service.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { orgScopeFor } from "../../services/authz/scope.js";
import { viewerForAdmin } from "../../services/authz/visibility.js";
import { ROOT_ORGANIZATION_ID } from "../../services/organization/constants.js";
import { pageMeta, resolvePage } from "../../utils/pagination.js";
import type { CollectionMemberType } from "../../models/content/collection.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";

/** Curated collection administration (M52 T52.3). */

/**
 * The acting organisation travels with the actor.
 *
 * `orgScopeFor`, not `scopeFor`: this is the ORGANISATION reach, so an operator
 * holding `collections.view:all_orgs` sees every tenant's rails and everybody
 * else is narrowed to their own. Reading it from the grants rather than from a
 * request parameter is what stops the narrowing being client input.
 */
function actor(request: FastifyRequest, permission: string): CollectionActor {
  const admin = request.adminUser!;
  return {
    id: admin.id,
    organizationId: admin.organization?.id ?? ROOT_ORGANIZATION_ID,
    orgScope: orgScopeFor(admin.grants, permission),
    // Curating a row into a public rail must not be reachable without being
    // able to see the row (#867).
    viewer: viewerForAdmin(admin),
  };
}

/** What each member is called, to this operator and in their language (#222). */
async function itemNames(
  request: FastifyRequest,
  permission: string,
  items: readonly CollectionItem[],
): Promise<(item: CollectionItem) => string | null> {
  const nameOf = await resolveRecordNames(items.map(memberOf), {
    ...actor(request, permission),
    mayReadUsers: permissionGranted(request.adminUser!.grants, "users.view"),
    locale: await resolveRequestLocale(request),
  });
  return (item) => nameOf(memberOf(item));
}

export async function getCollections(
  request: FastifyRequest<{ Querystring: ListQueryInput }>,
  reply: FastifyReply,
) {
  const { items, total } = await listCollectionsForAdmin(
    request.query,
    actor(request, "collections.list"),
  );
  return reply.code(200).send({
    collections: items.map(toCollectionDTO),
    ...pageMeta(total, resolvePage(request.query)),
  });
}

export async function getCollectionById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const collection = await getCollection(request.params.id, actor(request, "collections.view"));
  return reply.code(200).send({ collection: toCollectionDTO(collection) });
}

export async function postCollection(
  request: FastifyRequest<{ Body: { key: string; title: string; purpose?: string | null } }>,
  reply: FastifyReply,
) {
  const collection = await createCollectionForAdmin(
    actor(request, "collections.create"),
    request.body,
  );
  return reply.code(201).send({ collection: toCollectionDTO(collection) });
}

export async function patchCollection(
  request: FastifyRequest<{
    Params: { id: string };
    Body: { title?: string; purpose?: string | null };
  }>,
  reply: FastifyReply,
) {
  const collection = await updateCollectionForAdmin(
    actor(request, "collections.edit"),
    request.params.id,
    request.body,
  );
  return reply.code(200).send({ collection: toCollectionDTO(collection) });
}

export async function deleteCollectionById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  await deleteCollectionForAdmin(actor(request, "collections.destroy"), request.params.id);
  return reply.code(204).send();
}

// --- membership (M52 T52.4) -------------------------------------------------

export async function getCollectionItems(
  request: FastifyRequest<{
    Params: { id: string };
    Querystring: { page?: number; pageSize?: number };
  }>,
  reply: FastifyReply,
) {
  const page = resolvePage(request.query);
  const { items, total, visibleIds } = await listCollectionMembers(
    request.params.id,
    actor(request, "collections.view"),
    page,
  );
  const nameOf = await itemNames(request, "collections.view", items);
  return reply.code(200).send({
    items: items.map((item) => toCollectionItemDTO(item, visibleIds.has(item.id), nameOf(item))),
    ...pageMeta(total, page),
  });
}

export async function postCollectionItem(
  request: FastifyRequest<{
    Params: { id: string };
    Body: { memberType: CollectionMemberType; memberId: string };
  }>,
  reply: FastifyReply,
) {
  const { item, visible } = await addCollectionMember(
    actor(request, "collections.edit"),
    request.params.id,
    request.body,
  );
  const nameOf = await itemNames(request, "collections.edit", [item]);
  return reply.code(201).send({ item: toCollectionItemDTO(item, visible, nameOf(item)) });
}

export async function deleteCollectionItem(
  request: FastifyRequest<{ Params: { id: string; itemId: string } }>,
  reply: FastifyReply,
) {
  await removeCollectionMember(
    actor(request, "collections.edit"),
    request.params.id,
    request.params.itemId,
  );
  return reply.code(204).send();
}

export async function patchCollectionOrder(
  request: FastifyRequest<{
    Params: { id: string };
    Body: { version: string; itemIds: string[] };
  }>,
  reply: FastifyReply,
) {
  const collection = await reorderCollectionForAdmin(
    actor(request, "collections.edit"),
    request.params.id,
    request.body,
  );
  return reply.code(200).send({ collection: toCollectionDTO(collection) });
}

// --- the public read (M52 T52.6) --------------------------------------------

/**
 * A curated collection, as a visitor sees it.
 *
 * Reads the caller's identity where there is one — a signed-in member may be
 * entitled to entries a guest is not — and passes it through. Nothing else
 * about the request narrows the read: the organisation comes from the
 * collection, never from a parameter.
 */
export async function getPublicCollection(
  request: FastifyRequest<{
    Params: { key: string };
    Querystring: { page?: number; pageSize?: number; locale?: string };
  }>,
  reply: FastifyReply,
) {
  const page = resolvePage(request.query);
  const { collection, items, total } = await readPublicCollection(
    request.params.key,
    page,
    request.authUserId ?? null,
    // The negotiated locale, not `request.query.locale`: `resolveRequestLocale`
    // already puts the query parameter first and then falls through
    // `Accept-Language`, the signed-in reader's stored preference and the
    // instance default — validating each against the ENABLED set, so a hostile
    // `?locale=` can only ever produce the default (M27 T27.2).
    await resolveRequestLocale(request),
    storefrontReadScope(request),
    request.server.config.PUBLIC_APP_URL,
  );
  return reply.code(200).send({ collection, items, ...pageMeta(total, page) });
}
