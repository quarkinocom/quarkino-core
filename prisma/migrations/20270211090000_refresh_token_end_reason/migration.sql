-- Why a session was ended (#205, D-014): `reuse` when an older refresh token of its chain was
-- presented again, so its holder's next refresh can say so. Nullable with no default: no rewrite.
ALTER TABLE "refresh_tokens" ADD COLUMN "end_reason" TEXT;
