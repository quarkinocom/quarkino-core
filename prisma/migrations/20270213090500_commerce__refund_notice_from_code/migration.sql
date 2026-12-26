-- depends-on: 00000000000000_baseline
-- Takes back what 20270213090100 stored on the `refund` move. The release before
-- refuses to start on a stored key that names an event it does not send, so an
-- instance that upgraded could not go back. The code announces `order.refunded`
-- now, where the move names no notice of its own (`post-effects.ts`). Exactly
-- the value that migration wrote: any other is an operator's, and stays.
UPDATE "order_transitions"
SET "post_effect_keys" = ARRAY[]::text[]
WHERE "key" = 'refund' AND "post_effect_keys" = ARRAY['post.notify:order.refunded'];
