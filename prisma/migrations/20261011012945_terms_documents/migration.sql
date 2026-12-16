-- CreateTable
CREATE TABLE "terms_documents" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "is_required" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "terms_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "terms_document_versions" (
    "id" TEXT NOT NULL,
    "document_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "bodies" JSONB NOT NULL,
    "effective_at" TIMESTAMP(3),
    "published_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "terms_document_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "terms_acceptances" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "document_id" TEXT NOT NULL,
    "version_id" TEXT NOT NULL,
    "accepted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ip_address" TEXT,
    "device_id" TEXT,
    CONSTRAINT "terms_acceptances_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "terms_documents_key_key" ON "terms_documents"("key");

-- CreateIndex
CREATE INDEX "terms_document_versions_document_id_published_at_effective__idx" ON "terms_document_versions"("document_id", "published_at", "effective_at");

-- CreateIndex
CREATE UNIQUE INDEX "terms_document_versions_document_id_version_key" ON "terms_document_versions"("document_id", "version");

-- CreateIndex
CREATE INDEX "terms_acceptances_user_id_document_id_idx" ON "terms_acceptances"("user_id", "document_id");

-- CreateIndex
CREATE UNIQUE INDEX "terms_acceptances_user_id_version_id_key" ON "terms_acceptances"("user_id", "version_id");

-- AddForeignKey
ALTER TABLE "terms_document_versions" ADD CONSTRAINT "terms_document_versions_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "terms_documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "terms_acceptances" ADD CONSTRAINT "terms_acceptances_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "terms_acceptances" ADD CONSTRAINT "terms_acceptances_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "terms_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "terms_acceptances" ADD CONSTRAINT "terms_acceptances_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "terms_document_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
