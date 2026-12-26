-- depends-on: 00000000000000_baseline
-- The `refund` move announces `order.refunded` (#69). The workflow's shipped
-- fields are written when a row is created and never again, so an instance that
-- has the move is given the notice here. Only where the move still has no
-- notice of its own: one an operator gave it is theirs. Every route of the
-- event is seeded off, so nothing is sent until an operator turns one on.
UPDATE "order_transitions"
SET "post_effect_keys" = ARRAY['post.notify:order.refunded']
WHERE "key" = 'refund' AND COALESCE(cardinality("post_effect_keys"), 0) = 0;

-- A return's notices and a confirmed step may now go as a text. On a gateway
-- that sends approved patterns they go as one, as the order's do. These events
-- had no text before, so no operator has chosen a form for theirs.
UPDATE "notification_events"
SET "sms_form" = 'pattern'
WHERE "key" IN (
  'claim.raised', 'claim.received', 'claim.finalised', 'claim.rejected', 'timeline.node_confirmed'
);
