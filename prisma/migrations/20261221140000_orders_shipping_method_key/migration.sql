-- F-140: a carrier turns one method into several services, each with its own
-- price, and all of them share the method's id. A draft remembers which one was
-- chosen by the offer's own key. Null: the method has one offer, or none was
-- chosen. Nullable, no default, no rewrite.
ALTER TABLE "orders" ADD COLUMN "shipping_method_key" TEXT;
