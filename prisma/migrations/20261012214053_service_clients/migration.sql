-- M81 T81.13: a caller that is not a person, and its keys. Two new tables;
-- no existing row is read or rewritten.
--
-- `secret_hash` is the SHA-256 of a key's secret part, which is 32 random
-- bytes shown once and never stored. `prefix` is the public part a key is
-- found by. `status` is ACTIVE or DISABLED, checked in code and held here.

-- CreateTable
CREATE TABLE "service_clients" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "scopes" TEXT[],
    "allowed_ips" TEXT[],
    "rate_per_minute" INTEGER,
    "created_by_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "service_clients_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "service_clients_status_check" CHECK ("status" IN ('ACTIVE', 'DISABLED')),
    CONSTRAINT "service_clients_rate_per_minute_check" CHECK ("rate_per_minute" IS NULL OR "rate_per_minute" > 0)
);

-- CreateTable
CREATE TABLE "service_client_keys" (
    "id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "secret_hash" TEXT NOT NULL,
    "label" TEXT,
    "expires_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),
    "last_used_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "service_client_keys_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "service_clients_key_key" ON "service_clients"("key");

-- CreateIndex
CREATE UNIQUE INDEX "service_client_keys_prefix_key" ON "service_client_keys"("prefix");

-- CreateIndex
CREATE INDEX "service_client_keys_client_id_idx" ON "service_client_keys"("client_id");

-- AddForeignKey
ALTER TABLE "service_client_keys" ADD CONSTRAINT "service_client_keys_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "service_clients"("id") ON DELETE CASCADE ON UPDATE CASCADE;
