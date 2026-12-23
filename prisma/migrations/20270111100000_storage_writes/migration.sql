-- CreateTable
CREATE TABLE "storage_writes" (
    "id" TEXT NOT NULL,
    "location" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "left_behind" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "storage_writes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "storage_writes_location_key_key" ON "storage_writes"("location", "key");

-- CreateIndex
CREATE INDEX "storage_writes_left_behind_created_at_idx" ON "storage_writes"("left_behind", "created_at");
