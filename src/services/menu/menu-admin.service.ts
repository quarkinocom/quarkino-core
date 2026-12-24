import {
  createMenu,
  deleteMenu,
  findMenuById,
  listItems,
  listMenusPage,
  updateMenu,
  type MenuScalarData,
} from "../../repositories/menu/menu.repository.js";
import {
  toMenuDetail,
  toMenuSummary,
  type MenuDetail,
  type MenuSummary,
} from "../../models/menu/menu.mappers.js";
import { bustMenu } from "../../lib/cache/menu-cache.js";
import { ConflictError, NotFoundError } from "../../utils/app-error.js";
import { pageMeta } from "../../utils/pagination.js";
import { defaultAscendingListContract, type ListQueryInput } from "../../utils/list-query.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { listDateContext } from "../settings/report-settings.js";

async function loadMenu(id: string) {
  const menu = await findMenuById(id);
  if (!menu) throw new NotFoundError({ messageKey: "menu.menu_not_found" });
  return menu;
}

export async function listMenusForAdmin(query: ListQueryInput & { isActive?: boolean } = {}) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = defaultAscendingListContract.resolve(query, dateContext);
  const { rows, total } = await listMenusPage({
    filter: { AND: [where, query.isActive === undefined ? {} : { isActive: query.isActive }] },
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  return { menus: rows.map(toMenuSummary), ...pageMeta(total, page) };
}

/** A single menu with its fully-assembled item tree (all items, active or not). */
export async function getMenuDetailForAdmin(id: string): Promise<MenuDetail> {
  const menu = await loadMenu(id);
  const items = await listItems(id);
  return toMenuDetail(menu, items);
}

export async function createMenuForAdmin(
  data: MenuScalarData & { slug: string; name: string },
): Promise<MenuSummary> {
  try {
    const menu = await createMenu(data);
    await bustMenu(menu.slug);
    return toMenuSummary(menu);
  } catch (error) {
    if (isUniqueViolation(error))
      throw new ConflictError({ messageKey: "menu.a_menu_with_that_slug_already" });
    throw error;
  }
}

export async function updateMenuForAdmin(id: string, data: MenuScalarData): Promise<MenuSummary> {
  await loadMenu(id);
  const menu = await updateMenu(id, data);
  await bustMenu(menu.slug);
  return toMenuSummary(menu);
}

/** Returns the name and slug it had, for the audit row (F-621). */
export async function deleteMenuForAdmin(id: string): Promise<{ slug: string; name: string }> {
  const menu = await loadMenu(id);
  await deleteMenu(id);
  await bustMenu(menu.slug);
  return { slug: menu.slug, name: menu.name };
}
