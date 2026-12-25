import { speaksForTheInstance, type OrgReach } from "../authz/org-reach.js";
import {
  addUserToGroup,
  createCustomerGroup,
  countCustomerGroupReferences,
  countPriceListPrices,
  createPriceList,
  deleteCustomerGroup,
  deletePriceList,
  findCustomerGroupById,
  findCustomerGroupByKey,
  findGroupsForUser,
  findPriceListById,
  findPriceListByKey,
  removeUserFromGroup,
  updateCustomerGroup,
  updatePriceList,
  type CustomerGroupWrite,
  type PriceListWrite,
  listCustomerGroupsPage,
  listPriceListsPage,
} from "../../repositories/commerce/customer-group.repository.js";
import { isUniqueViolation, isUniqueViolationOn } from "../../database/unique-violation.js";
import { resolveCustomerGroup, type ResolvedCustomerGroup } from "./customer-group.service.js";
import { findCurrency } from "../currency/currency.service.js";
import { findUserById } from "../../repositories/user/user.repository.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import type { PriceDisplayMode } from "../../generated/prisma/enums.js";
import { pageMeta } from "../../utils/pagination.js";
import {
  customerGroupListContract,
  priceListListContract,
} from "../../models/commerce/customer-group.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { listDateContext } from "../settings/report-settings.js";

/**
 * Administering customer groups and price lists (M29 T29.10).
 *
 * The two guards that matter: exactly one group is the default (a storefront
 * with none would have nowhere to put a guest), and a group in use cannot be
 * deleted — its members and price lists are named in the 409 so the admin can
 * see what to move first.
 */

const KEY_RE = /^[a-z0-9][a-z0-9_-]*$/;

export interface CustomerGroupDTO {
  id: string;
  key: string;
  name: string;
  isDefault: boolean;
  taxExempt: boolean;
  priceDisplayMode: PriceDisplayMode;
  sortOrder: number;
  memberCount?: number;
}

export interface PriceListDTO {
  id: string;
  key: string;
  name: string;
  currencyCode: string;
  groupId: string | null;
  validFrom: string | null;
  validTo: string | null;
  priority: number;
  isActive: boolean;
}

/** A key somebody else has, marked at its field so a form can (#222). */
function keyTaken(messageKey: "customer_group.exists" | "price_list.exists", key: string) {
  return new ConflictError({
    messageKey,
    params: { key },
    details: { fields: { key: messageKey } },
  });
}

/** A unique violation on a group write, as the 409 it is; anything else is passed on. */
function groupWriteConflict(error: unknown, key: string): unknown {
  if (!isUniqueViolation(error)) return error;
  return isUniqueViolationOn(error, "key")
    ? keyTaken("customer_group.exists", key)
    : new ConflictError({ messageKey: "customer_group.default_conflict" });
}

function assertKey(key: string): void {
  if (!KEY_RE.test(key)) throw new ValidationError({ key: "customer_group.invalid_key" });
}

function parseDate(value: string | null | undefined, field: string): Date | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime()))
    throw new ValidationError({ [field]: "price_list.invalid_date" });
  return parsed;
}

/** Who is in a group is counted over every account, so only for who speaks for the instance (#222). */
const memberCountOf = async (id: string, reach: OrgReach) =>
  speaksForTheInstance(reach)
    ? { memberCount: (await countCustomerGroupReferences(id)).members }
    : {};

export async function listCustomerGroupsForAdmin(query: ListQueryInput, reach: OrgReach) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = customerGroupListContract.resolve(query, dateContext);
  const { rows, total } = await listCustomerGroupsPage({
    filter: where,
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  const withCounts = await Promise.all(
    rows.map(async (row) => ({
      ...toGroupDTO(row),
      ...(await memberCountOf(row.id, reach)),
    })),
  );
  return { groups: withCounts, ...pageMeta(total, page) };
}

/** One group with its member count, as the list shows it (#129). */
export async function getCustomerGroupForAdmin(id: string, reach: OrgReach) {
  const row = await findCustomerGroupById(id);
  if (!row) throw new NotFoundError({ messageKey: "customer_group.not_found" });
  return { ...toGroupDTO(row), ...(await memberCountOf(id, reach)) };
}

/** One price list, as the list shows it (#129). */
export async function getPriceListForAdmin(id: string): Promise<PriceListDTO> {
  const row = await findPriceListById(id);
  if (!row) throw new NotFoundError({ messageKey: "price_list.not_found" });
  return toListDTO(row);
}

function toGroupDTO(row: {
  id: string;
  key: string;
  name: string;
  isDefault: boolean;
  taxExempt: boolean;
  priceDisplayMode: PriceDisplayMode;
  sortOrder: number;
}): CustomerGroupDTO {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    isDefault: row.isDefault,
    taxExempt: row.taxExempt,
    priceDisplayMode: row.priceDisplayMode,
    sortOrder: row.sortOrder,
  };
}

export interface CustomerGroupBody extends CustomerGroupWrite {
  key: string;
  name: string;
}

export async function createCustomerGroupForAdmin(
  body: CustomerGroupBody,
): Promise<CustomerGroupDTO> {
  const key = body.key.trim().toLowerCase();
  assertKey(key);
  if (await findCustomerGroupByKey(key)) {
    throw keyTaken("customer_group.exists", key);
  }
  try {
    return toGroupDTO(await createCustomerGroup({ ...body, key, name: body.name }));
  } catch (error) {
    // The loser of a race is a 409, never a quiet overwrite of the winner (F-463).
    throw groupWriteConflict(error, key);
  }
}

export async function updateCustomerGroupForAdmin(
  id: string,
  body: CustomerGroupWrite,
): Promise<CustomerGroupDTO> {
  const existing = await findCustomerGroupById(id);
  if (!existing) throw new NotFoundError({ messageKey: "customer_group.not_found" });
  // Demoting the only default would leave guests with no group at all.
  if (existing.isDefault && body.isDefault === false) {
    throw new ConflictError({ messageKey: "customer_group.default_required" });
  }
  const { key: _ignored, ...rest } = body;
  try {
    return toGroupDTO(await updateCustomerGroup(id, rest));
  } catch (error) {
    throw groupWriteConflict(error, existing.key);
  }
}

export async function deleteCustomerGroupForAdmin(id: string): Promise<void> {
  const existing = await findCustomerGroupById(id);
  if (!existing) throw new NotFoundError({ messageKey: "customer_group.not_found" });
  if (existing.isDefault)
    throw new ConflictError({ messageKey: "customer_group.default_required" });

  const refs = await countCustomerGroupReferences(id);
  if (refs.members > 0 || refs.priceLists > 0 || refs.plans > 0) {
    throw new ConflictError({
      messageKey: "customer_group.in_use",
      params: { members: refs.members, priceLists: refs.priceLists, plans: refs.plans },
    });
  }
  await deleteCustomerGroup(id);
}

/** The group a person's prices and taxes are read with, and whether anybody put them there. */
export interface EffectiveGroupDTO extends ResolvedCustomerGroup {
  /** The shop's default, held by nobody's choice: the person has no membership. */
  implicit: boolean;
}

export interface CustomerGroupsOfUser {
  groups: CustomerGroupDTO[];
  effective: EffectiveGroupDTO;
}

/**
 * A user's memberships, strongest first, and the group in force: the first of
 * them, or the shop's default for a person in none (#222). The default is not
 * put among the memberships: nobody can take a person out of it.
 */
export async function listGroupsForUserForAdmin(userId: string): Promise<CustomerGroupsOfUser> {
  const user = await findUserById(userId);
  if (!user || user.deletedAt) throw new NotFoundError({ messageKey: "user.not_found" });
  const rows = await findGroupsForUser(userId);
  return {
    groups: rows.map((row) => toGroupDTO(row.group)),
    effective: { ...(await resolveCustomerGroup(userId)), implicit: rows.length === 0 },
  };
}

/** Every refusal of a membership change, without the write (F-296). */
export async function checkUserGroupMembership(userId: string, groupKey: string) {
  const user = await findUserById(userId);
  if (!user || user.deletedAt) throw new NotFoundError({ messageKey: "user.not_found" });
  const group = await findCustomerGroupByKey(groupKey);
  if (!group) throw new NotFoundError({ messageKey: "customer_group.not_found" });
  return group;
}

export async function setUserGroupMembership(
  userId: string,
  groupKey: string,
  member: boolean,
): Promise<CustomerGroupsOfUser> {
  const group = await checkUserGroupMembership(userId, groupKey);

  if (member) await addUserToGroup(userId, group.id);
  else await removeUserFromGroup(userId, group.id);
  return listGroupsForUserForAdmin(userId);
}

function toListDTO(row: {
  id: string;
  key: string;
  name: string;
  currencyCode: string;
  groupId: string | null;
  validFrom: Date | null;
  validTo: Date | null;
  priority: number;
  isActive: boolean;
}): PriceListDTO {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    currencyCode: row.currencyCode,
    groupId: row.groupId,
    validFrom: row.validFrom?.toISOString() ?? null,
    validTo: row.validTo?.toISOString() ?? null,
    priority: row.priority,
    isActive: row.isActive,
  };
}

export async function listPriceListsForAdmin(
  filter: { groupId?: string; currencyCode?: string } & ListQueryInput = {},
) {
  const dateContext = filter.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = priceListListContract.resolve(filter, dateContext);
  const { rows, total } = await listPriceListsPage(filter, {
    listFilter: where,
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  return { priceLists: rows.map(toListDTO), ...pageMeta(total, page) };
}

export interface PriceListBody extends Omit<PriceListWrite, "validFrom" | "validTo"> {
  key: string;
  name: string;
  currencyCode: string;
  validFrom?: string | null;
  validTo?: string | null;
}

function readWindow(
  body: { validFrom?: string | null; validTo?: string | null },
  stored?: { validFrom: Date | null; validTo: Date | null },
) {
  const validFrom = parseDate(body.validFrom, "validFrom");
  const validTo = parseDate(body.validTo, "validTo");
  // The window that will stand: what the edit says, else what is stored (F-469).
  const from = validFrom === undefined ? (stored?.validFrom ?? null) : validFrom;
  const to = validTo === undefined ? (stored?.validTo ?? null) : validTo;
  if (from && to && to.getTime() <= from.getTime()) {
    throw new ValidationError({ validTo: "price_list.window_inverted" });
  }
  return { validFrom, validTo };
}

export async function createPriceListForAdmin(body: PriceListBody): Promise<PriceListDTO> {
  const key = body.key.trim().toLowerCase();
  assertKey(key);
  if (await findPriceListByKey(key)) {
    throw keyTaken("price_list.exists", key);
  }
  const currency = await findCurrency(body.currencyCode);
  if (!currency) {
    // The key interpolates `{code}`, and a `details.fields` value is rendered
    // with the ERROR's params — so an unbound one reaches the panel as a brace.
    throw new ValidationError(
      { currencyCode: "currency.not_found" },
      { messageKey: "currency.not_found", params: { code: body.currencyCode } },
    );
  }
  if (body.groupId && !(await findCustomerGroupById(body.groupId))) {
    throw new NotFoundError({ messageKey: "customer_group.not_found" });
  }
  const { validFrom, validTo } = readWindow(body);
  return toListDTO(
    await createPriceList({
      key,
      name: body.name,
      currencyCode: currency.code,
      groupId: body.groupId ?? null,
      validFrom: validFrom ?? null,
      validTo: validTo ?? null,
      ...(body.priority === undefined ? {} : { priority: body.priority }),
      ...(body.isActive === undefined ? {} : { isActive: body.isActive }),
    }),
  );
}

export async function updatePriceListForAdmin(
  id: string,
  body: Partial<PriceListBody>,
): Promise<PriceListDTO> {
  const stored = await findPriceListById(id);
  if (!stored) throw new NotFoundError({ messageKey: "price_list.not_found" });
  // A group that is not there is a 404 here, not the database's refusal as a 500 (F-469).
  if (body.groupId && !(await findCustomerGroupById(body.groupId))) {
    throw new NotFoundError({ messageKey: "customer_group.not_found" });
  }
  const { validFrom, validTo } = readWindow(body, stored);
  return toListDTO(
    await updatePriceList(id, {
      ...(body.name === undefined ? {} : { name: body.name }),
      ...(body.groupId === undefined ? {} : { groupId: body.groupId }),
      ...(validFrom === undefined ? {} : { validFrom }),
      ...(validTo === undefined ? {} : { validTo }),
      ...(body.priority === undefined ? {} : { priority: body.priority }),
      ...(body.isActive === undefined ? {} : { isActive: body.isActive }),
    }),
  );
}

export async function deletePriceListForAdmin(
  id: string,
  options: { force?: boolean } = {},
): Promise<{ prices: number; key: string }> {
  const list = await findPriceListById(id);
  if (!list) throw new NotFoundError({ messageKey: "price_list.not_found" });
  // The list's own prices go with it (FK cascade, on purpose); an entry's base
  // rows have a NULL price_list_id and are untouched. What was missing is the
  // warning a group in use gets (F-150): a list holding prices is refused with
  // their count, and `force` is the operator saying they have read it.
  const prices = await countPriceListPrices(id);
  if (prices > 0 && !options.force) {
    throw new ConflictError({ messageKey: "price_list.has_prices", params: { prices } });
  }
  await deletePriceList(id);
  return { prices, key: list.key };
}
