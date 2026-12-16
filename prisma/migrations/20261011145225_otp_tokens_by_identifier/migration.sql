-- AlterTable
ALTER TABLE "otp_tokens" ADD COLUMN     "challenge_id" TEXT,
ADD COLUMN     "code_length" INTEGER,
ADD COLUMN     "phone" TEXT,
ALTER COLUMN "email" DROP NOT NULL;

-- lock-ok: otp_tokens holds sign-in codes that live for minutes and are purged by retention, so the table is small and the build is brief; every existing row has a null here.
-- CreateIndex
CREATE UNIQUE INDEX "otp_tokens_challenge_id_key" ON "otp_tokens"("challenge_id");

-- lock-ok: the same small, short-lived table; every existing row has a null phone.
-- CreateIndex
CREATE INDEX "otp_tokens_phone_consumed_at_idx" ON "otp_tokens"("phone", "consumed_at");
