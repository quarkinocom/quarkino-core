import type { FastifyReply, FastifyRequest } from "fastify";
import { adminAccess } from "../../services/authz/admin-access.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { getCampaignForAdmin } from "../../services/commerce/campaign-admin.service.js";
import {
  getCustomerGroupForAdmin,
  getPriceListForAdmin,
} from "../../services/commerce/customer-group-admin.service.js";

/**
 * One campaign, one customer group and one price list, each as its list's item
 * (#129). A link to a record opens without paging the list to find it.
 */
type ById = FastifyRequest<{ Params: { id: string } }>;

export async function getAdminCampaign(request: ById, reply: FastifyReply) {
  return reply.code(200).send({
    campaign: await getCampaignForAdmin(request.params.id, {
      ...adminAccess(request.adminUser!, "coupons.list"),
      locale: await resolveRequestLocale(request),
    }),
  });
}

export async function getAdminCustomerGroup(request: ById, reply: FastifyReply) {
  return reply.code(200).send({
    group: await getCustomerGroupForAdmin(
      request.params.id,
      adminAccess(request.adminUser!, "customer_groups.list"),
    ),
  });
}

export async function getAdminPriceList(request: ById, reply: FastifyReply) {
  return reply.code(200).send({ priceList: await getPriceListForAdmin(request.params.id) });
}
