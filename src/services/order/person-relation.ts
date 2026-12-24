import { listOrderContacts } from "../../repositories/order/order-contacts.repository.js";
import { definePersonRelation } from "../user/person-reach.js";

/**
 * Who is this organisation's customer, by its orders: whoever placed one signed
 * in, or paid one themselves (`Order.customerActedAt`). The contact details are
 * those on ANY order of theirs there, a desk order's included: the organisation
 * holds them already.
 */
export const orderedHere = definePersonRelation({
  key: "commerce.orders",
  because: "placed an order while signed in, or started its payment",
  where: (organizationId) => ({
    orders: { some: { organizationId, customerActedAt: { not: null } } },
  }),
  contacts: listOrderContacts,
  matching: (term, organizationId) => ({
    orders: { some: { organizationId, email: { contains: term, mode: "insensitive" } } },
  }),
});

/**
 * A piece held in their own basket. An organisation sees its holds already, and
 * who holds a piece is the point of the page. A hold on a desk order is the
 * operator's and has no basket.
 */
export const heldHere = definePersonRelation({
  key: "commerce.reservations",
  because: "put a piece in their basket while signed in, and it is held for them",
  where: (organizationId) => ({
    carts: { some: { organizationId, reservations: { some: { status: "ACTIVE" } } } },
  }),
});
