import type { FastifyReply, FastifyRequest } from "fastify";
import {
  countMyOrders,
  getGuestOrderStatus,
  getMyOrder,
  listMyOrders,
} from "../../services/order/order-read.service.js";
import { cancelMyOrder, requestWithdrawal } from "../../services/order/order-cancel.service.js";
import {
  getGuestOrderTracker,
  getMyOrderTracker,
} from "../../services/order/order-tracker.service.js";
import {
  getMyDocumentPdf,
  getMyInvoice,
  getMyOrderDocuments,
} from "../../services/order/order-invoice.service.js";
import type { PageRequest } from "../../utils/pagination.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";

/** The reader a customer's order is rendered for: their language, and the API's address for images. */
async function readerOf(request: FastifyRequest) {
  return {
    locale: await resolveRequestLocale(request),
    baseUrl: request.server.config.PUBLIC_APP_URL,
  };
}

function noStore(reply: FastifyReply) {
  return reply.header("cache-control", "private, no-store");
}

export async function getMyOrderCounts(request: FastifyRequest, reply: FastifyReply) {
  return noStore(reply)
    .code(200)
    .send(await countMyOrders(request.user.userId));
}

export async function getMyOrders(
  request: FastifyRequest<{ Querystring: PageRequest & { category?: string } }>,
  reply: FastifyReply,
) {
  return noStore(reply)
    .code(200)
    .send(await listMyOrders(request.user.userId, request.query, await readerOf(request)));
}

export async function getMyOrderById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const order = await getMyOrder(request.user.userId, request.params.id, await readerOf(request));
  return noStore(reply).code(200).send({ order });
}

/**
 * The customer's own order tracker (M50 T50.8, #229).
 *
 * Refused on exactly the terms the order read is — the service shares the
 * loader, so a caller who does not own the order gets the same 404 for the same
 * reason, and there is no new visibility path to reason about separately.
 */
export async function getMyOrderTrackerById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  // `resolveRequestLocale`, not `request.localeCode`: the locale plugin
  // negotiates on the way OUT (`onSend`), so the memo is empty while a handler
  // is still running and reading it would answer every customer in English.
  const tracker = await getMyOrderTracker(
    request.user.userId,
    request.params.id,
    await resolveRequestLocale(request),
  );
  return noStore(reply).code(200).send(tracker);
}

/**
 * The guest lookup, now carrying the tracker with it (M50 T50.8, D50.21).
 *
 * Two reads of the same order rather than one, and deliberately so: the loader
 * is shared with the tracker service, so a guest who fails the email check
 * fails it once, in one place, and gets the same 404 a signed-in stranger gets.
 */
export async function postOrderLookup(
  request: FastifyRequest<{ Body: { orderNumber: string; email: string } }>,
  reply: FastifyReply,
) {
  const order = await getGuestOrderStatus(
    request.body.orderNumber,
    request.body.email,
    await readerOf(request),
  );
  const tracker = await getGuestOrderTracker(
    request.body.orderNumber,
    request.body.email,
    await resolveRequestLocale(request),
  );
  return noStore(reply).code(200).send({ order, tracker });
}

export async function postCancelMyOrder(
  request: FastifyRequest<{ Params: { id: string }; Body: { confirm: boolean; reason?: string } }>,
  reply: FastifyReply,
) {
  const order = await cancelMyOrder(
    request.user.userId,
    request.params.id,
    request.body,
    await readerOf(request),
  );
  return noStore(reply).code(200).send({ order });
}

export async function postWithdrawMyOrder(
  request: FastifyRequest<{ Params: { id: string }; Body: { reason?: string } }>,
  reply: FastifyReply,
) {
  const result = await requestWithdrawal(
    request.user.userId,
    request.params.id,
    request.body.reason,
    await readerOf(request),
  );
  return noStore(reply).code(200).send(result);
}

export async function getMyOrderInvoice(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const invoice = await getMyInvoice(request.user.userId, request.params.id);
  return noStore(reply).code(200).send({ invoice });
}

export async function getMyOrderDocumentList(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const documents = await getMyOrderDocuments(request.user.userId, request.params.id);
  return noStore(reply).code(200).send({ documents });
}

export async function getMyOrderDocumentPdf(
  request: FastifyRequest<{ Params: { id: string; documentId: string } }>,
  reply: FastifyReply,
) {
  const result = await getMyDocumentPdf(
    request.user.userId,
    request.params.id,
    request.params.documentId,
    // Resolved here, not read off `request.localeCode` (#685): the page's
    // language follows the requester the same way every message does.
    await resolveRequestLocale(request),
  );
  if (result.kind === "file") {
    return noStore(reply)
      .header("content-type", "application/pdf")
      .header("content-disposition", `attachment; filename="${result.fileName}"`)
      .code(200)
      .send(result.pdf);
  }
  // Not finished, or failed. Asking again re-queues, so 202 + the state is
  // the whole retry contract (the D42.2 export shape).
  return noStore(reply).code(202).send({ render: result.render });
}
