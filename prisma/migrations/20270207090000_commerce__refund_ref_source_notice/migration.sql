-- depends-on: 00000000000000_baseline
-- A refund attempt can say that the gateway announced the refund on its own,
-- in a notice, rather than answering a call of ours. One enum value is added;
-- no table is read or rewritten, and no row changes.

-- AlterEnum
ALTER TYPE "refund_ref_source" ADD VALUE 'NOTICE';
