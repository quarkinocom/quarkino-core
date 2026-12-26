import { Prisma } from "../../generated/prisma/client.js";
import { definePersonRelation } from "../user/person-reach.js";

/**
 * Who is this organisation's customer, by its orders: whoever placed one signed
 * in, or paid one themselves (`Order.customerActedAt`). A desk order nobody but
 * the operator touched ties nobody, and its contact details are still the
 * organisation's.
 */
export const orderedHere = definePersonRelation({
  key: "commerce.orders",
  because: "placed an order while signed in, or started its payment",
  records: (organizationId) => Prisma.sql`
    SELECT o.user_id, COALESCE(o.customer_acted_at, o.created_at) AS first_at,
      COALESCE(o.customer_acted_at, o.created_at) AS last_at,
      o.customer_acted_at IS NOT NULL AS ties, o.email, COALESCE(o.phone, o.ship_to ->> 'phone') AS phone
    FROM orders o WHERE o.organization_id = ${organizationId} AND o.user_id IS NOT NULL`,
});

/**
 * A piece held in their own basket. An organisation sees its holds already, and
 * who holds a piece is the point of the page. A hold on a desk order is the
 * operator's and has no basket.
 */
export const heldHere = definePersonRelation({
  key: "commerce.reservations",
  because: "put a piece in their basket while signed in, and it is held for them",
  records: (organizationId) => Prisma.sql`
    SELECT c.user_id, r.created_at AS first_at, r.created_at AS last_at, true AS ties,
      NULL::text AS email, NULL::text AS phone
    FROM reservations r JOIN carts c ON c.id = r.cart_id
    WHERE c.organization_id = ${organizationId} AND c.user_id IS NOT NULL
      AND r.status = 'ACTIVE' AND r.order_id IS NULL`,
});

/**
 * Asked to be told when a piece is back. The entry's address is not offered as a
 * contact detail: where the person typed none, it is a copy of their account's.
 */
export const waitsHere = definePersonRelation({
  key: "commerce.waitlist",
  because: "asked to be told when a piece is back, while signed in, and still waits",
  records: (organizationId) => Prisma.sql`
    SELECT w.user_id, w.created_at AS first_at, w.created_at AS last_at, true AS ties,
      NULL::text AS email, NULL::text AS phone
    FROM stock_waitlist_entries w JOIN product_units p ON p.id = w.product_unit_id
    WHERE p.organization_id = ${organizationId} AND w.user_id IS NOT NULL
      AND w.unsubscribed_at IS NULL`,
});
