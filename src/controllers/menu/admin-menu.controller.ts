import type { FastifyReply, FastifyRequest } from "fastify";
import type { MenuLayout, MenuLinkType } from "../../generated/prisma/enums.js";
import {
  createMenuForAdmin,
  deleteMenuForAdmin,
  getMenuDetailForAdmin,
  listMenusForAdmin,
  updateMenuForAdmin,
} from "../../services/menu/menu-admin.service.js";
import {
  createItemForAdmin,
  deleteItemForAdmin,
  reorderItemsForAdmin,
  updateItemForAdmin,
  type CreateMenuItemInput,
  type UpdateMenuItemInput,
} from "../../services/menu/menu-item-admin.service.js";
import {
  AuditAction,
  AuditTargetType,
  recordAudit,
  type AuditActionValue,
} from "../../services/audit/audit.service.js";
import type { PageRequest } from "../../utils/pagination.js";

function audit(
  request: FastifyRequest,
  action: AuditActionValue,
  id: string,
  metadata?: Record<string, string | string[] | null>,
) {
  return recordAudit(
    {
      actorId: request.user.userId,
      action,
      targetType: AuditTargetType.Menu,
      targetId: id,
      ...(metadata ? { metadata } : {}),
    },
    request.log,
  );
}

function auditItem(request: FastifyRequest, action: AuditActionValue, id: string, menuId: string) {
  return recordAudit(
    {
      actorId: request.user.userId,
      action,
      targetType: AuditTargetType.MenuItem,
      targetId: id,
      metadata: { menuId },
    },
    request.log,
  );
}

interface MenuBody {
  slug?: string;
  name?: string;
  location?: string | null;
  layout?: MenuLayout;
  locale?: string | null;
  isActive?: boolean;
}

export async function getMenus(
  request: FastifyRequest<{ Querystring: PageRequest }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await listMenusForAdmin(request.query));
}

export async function getMenu(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply.code(200).send({ menu: await getMenuDetailForAdmin(request.params.id) });
}

export async function postMenu(
  request: FastifyRequest<{ Body: MenuBody & { slug: string; name: string } }>,
  reply: FastifyReply,
) {
  const menu = await createMenuForAdmin(request.body);
  await audit(request, AuditAction.MenuCreate, menu.id);
  return reply.code(201).send({ menu });
}

export async function patchMenu(
  request: FastifyRequest<{ Params: { id: string }; Body: MenuBody }>,
  reply: FastifyReply,
) {
  const menu = await updateMenuForAdmin(request.params.id, request.body);
  await audit(request, AuditAction.MenuUpdate, menu.id);
  return reply.code(200).send({ menu });
}

export async function deleteMenuHandler(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const gone = await deleteMenuForAdmin(request.params.id);
  // By name, so "who removed the footer" is answerable after the row is gone (F-621).
  await audit(request, AuditAction.MenuDelete, request.params.id, {
    slug: gone.slug,
    name: gone.name,
  });
  return reply.code(204).send();
}

// --- items -----------------------------------------------------------------

interface ItemBody extends CreateMenuItemInput {
  linkType?: MenuLinkType;
}

export async function postItem(
  request: FastifyRequest<{ Params: { id: string }; Body: ItemBody & { label: string } }>,
  reply: FastifyReply,
) {
  const item = await createItemForAdmin(request.params.id, request.body);
  await auditItem(request, AuditAction.MenuItemCreate, item.id, request.params.id);
  return reply.code(201).send({ item });
}

export async function patchItem(
  request: FastifyRequest<{ Params: { id: string; itemId: string }; Body: UpdateMenuItemInput }>,
  reply: FastifyReply,
) {
  const item = await updateItemForAdmin(request.params.id, request.params.itemId, request.body);
  await auditItem(request, AuditAction.MenuItemUpdate, item.id, request.params.id);
  return reply.code(200).send({ item });
}

export async function deleteItemHandler(
  request: FastifyRequest<{ Params: { id: string; itemId: string } }>,
  reply: FastifyReply,
) {
  await deleteItemForAdmin(request.params.id, request.params.itemId);
  await auditItem(request, AuditAction.MenuItemDelete, request.params.itemId, request.params.id);
  return reply.code(204).send();
}

export async function patchReorder(
  request: FastifyRequest<{
    Params: { id: string };
    Body: { parentId?: string | null; orderedItemIds: string[] };
  }>,
  reply: FastifyReply,
) {
  const menu = await reorderItemsForAdmin(
    request.params.id,
    request.body.parentId ?? null,
    request.body.orderedItemIds,
  );
  // The ordering belongs to the MENU (F-620): filed as an item whose id was the
  // menu's, the link from the log led nowhere.
  await audit(request, AuditAction.MenuItemReorder, request.params.id, {
    parentId: request.body.parentId ?? null,
    orderedItemIds: request.body.orderedItemIds,
  });
  return reply.code(200).send({ menu });
}
