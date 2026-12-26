-- AlterTable
ALTER TABLE "Child" ADD COLUMN     "facts" JSONB NOT NULL DEFAULT '{}';

-- AlterTable
ALTER TABLE "Document" ADD COLUMN     "failureCode" TEXT,
ADD COLUMN     "kind" TEXT;
