-- Two more ends for a messenger's update (F-546, F-545). An update no handler is
-- composed for is "received by nobody", not handled; an operator who has looked
-- at a failed or kept one closes it as settled.
ALTER TYPE "chat_bots_update_status" ADD VALUE 'UNHANDLED';
ALTER TYPE "chat_bots_update_status" ADD VALUE 'SETTLED';
