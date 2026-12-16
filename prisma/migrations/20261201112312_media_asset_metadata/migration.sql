-- The words an operator writes about an asset, as a map of locale to text, and the folder it is
-- filed under (#1470). Constant defaults and a nullable column: no row is rewritten.
-- AlterTable
ALTER TABLE "assets" ADD COLUMN     "alt_text" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "caption" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "folder" TEXT,
ADD COLUMN     "title" JSONB NOT NULL DEFAULT '{}';
