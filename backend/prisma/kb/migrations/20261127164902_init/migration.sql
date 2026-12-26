-- CreateEnum
CREATE TYPE "SourceKind" AS ENUM ('HTML', 'PDF', 'MIXED');

-- CreateEnum
CREATE TYPE "TrustLevel" AS ENUM ('LAW', 'OFFICIAL', 'SECONDARY');

-- CreateEnum
CREATE TYPE "PageStatus" AS ENUM ('OK', 'GONE', 'ERROR', 'BLOCKED');

-- CreateEnum
CREATE TYPE "DraftStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'SUPERSEDED');

-- CreateEnum
CREATE TYPE "Risk" AS ENUM ('NORMAL', 'HIGH');

-- CreateEnum
CREATE TYPE "BenefitStatus" AS ENUM ('DRAFT', 'ACTIVE', 'RETIRED');

-- CreateTable
CREATE TABLE "Source" (
    "id" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "authority" TEXT NOT NULL,
    "topic" TEXT NOT NULL,
    "wave" INTEGER NOT NULL,
    "jurisdiction" TEXT NOT NULL DEFAULT 'national',
    "trustLevel" "TrustLevel" NOT NULL DEFAULT 'OFFICIAL',
    "kind" "SourceKind" NOT NULL DEFAULT 'HTML',
    "entryUrls" TEXT[],
    "allowPrefixes" TEXT[],
    "maxDepth" INTEGER NOT NULL DEFAULT 2,
    "maxPages" INTEGER NOT NULL DEFAULT 200,
    "renderJs" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "needsCuration" BOOLEAN NOT NULL DEFAULT true,
    "robotsOk" BOOLEAN,
    "tosCheckedAt" TIMESTAMP(3),
    "tosNote" TEXT,
    "lastCrawledAt" TIMESTAMP(3),

    CONSTRAINT "Source_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Page" (
    "id" UUID NOT NULL,
    "sourceId" UUID NOT NULL,
    "url" TEXT NOT NULL,
    "etag" TEXT,
    "lastModified" TEXT,
    "status" "PageStatus" NOT NULL DEFAULT 'OK',
    "errorCount" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastChangedAt" TIMESTAMP(3),
    "currentDocId" UUID,

    CONSTRAINT "Page_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RawDocument" (
    "id" UUID NOT NULL,
    "sourceId" UUID NOT NULL,
    "url" TEXT NOT NULL,
    "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "contentType" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "blobKey" TEXT NOT NULL,
    "title" TEXT,
    "lang" TEXT DEFAULT 'he',
    "text" TEXT NOT NULL,
    "sections" JSONB NOT NULL,
    "needsOcr" BOOLEAN NOT NULL DEFAULT false,
    "links" TEXT[],
    "extractedAt" TIMESTAMP(3),

    CONSTRAINT "RawDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Benefit" (
    "id" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "nameHe" TEXT NOT NULL,
    "nameRu" TEXT,
    "provider" TEXT,
    "category" TEXT,
    "jurisdiction" TEXT NOT NULL DEFAULT 'national',
    "status" "BenefitStatus" NOT NULL DEFAULT 'DRAFT',

    CONSTRAINT "Benefit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BenefitVersion" (
    "id" UUID NOT NULL,
    "benefitId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "validFrom" TIMESTAMP(3),
    "validTo" TIMESTAMP(3),
    "data" JSONB NOT NULL,
    "criteria" JSONB NOT NULL,
    "sourceRefs" JSONB NOT NULL,
    "approvedBy" TEXT NOT NULL,
    "approvedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BenefitVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RuleDraft" (
    "id" UUID NOT NULL,
    "benefitId" UUID,
    "rawDocumentId" UUID NOT NULL,
    "proposedSlug" TEXT NOT NULL,
    "proposed" JSONB NOT NULL,
    "diff" JSONB,
    "droppedFields" JSONB,
    "risk" "Risk" NOT NULL DEFAULT 'HIGH',
    "status" "DraftStatus" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewerId" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "note" TEXT,

    CONSTRAINT "RuleDraft_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "KbChunk" (
    "id" UUID NOT NULL,
    "benefitVersionId" UUID NOT NULL,
    "sectionAnchor" TEXT,
    "contentHe" TEXT NOT NULL,
    "contentRu" TEXT,
    "embedding" vector(1024),

    CONSTRAINT "KbChunk_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SubmissionChannel" (
    "id" UUID NOT NULL,
    "benefitId" UUID NOT NULL,
    "jurisdiction" TEXT NOT NULL DEFAULT 'national',
    "kind" TEXT NOT NULL,
    "url" TEXT,
    "address" TEXT,
    "formCode" TEXT,
    "notes" TEXT,

    CONSTRAINT "SubmissionChannel_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Source_slug_key" ON "Source"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "Page_sourceId_url_key" ON "Page"("sourceId", "url");

-- CreateIndex
CREATE INDEX "RawDocument_extractedAt_idx" ON "RawDocument"("extractedAt");

-- CreateIndex
CREATE UNIQUE INDEX "RawDocument_sourceId_url_contentHash_key" ON "RawDocument"("sourceId", "url", "contentHash");

-- CreateIndex
CREATE UNIQUE INDEX "Benefit_slug_key" ON "Benefit"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "BenefitVersion_benefitId_version_key" ON "BenefitVersion"("benefitId", "version");

-- CreateIndex
CREATE INDEX "RuleDraft_status_idx" ON "RuleDraft"("status");

-- AddForeignKey
ALTER TABLE "Page" ADD CONSTRAINT "Page_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "Source"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RawDocument" ADD CONSTRAINT "RawDocument_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "Source"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BenefitVersion" ADD CONSTRAINT "BenefitVersion_benefitId_fkey" FOREIGN KEY ("benefitId") REFERENCES "Benefit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RuleDraft" ADD CONSTRAINT "RuleDraft_benefitId_fkey" FOREIGN KEY ("benefitId") REFERENCES "Benefit"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RuleDraft" ADD CONSTRAINT "RuleDraft_rawDocumentId_fkey" FOREIGN KEY ("rawDocumentId") REFERENCES "RawDocument"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KbChunk" ADD CONSTRAINT "KbChunk_benefitVersionId_fkey" FOREIGN KEY ("benefitVersionId") REFERENCES "BenefitVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SubmissionChannel" ADD CONSTRAINT "SubmissionChannel_benefitId_fkey" FOREIGN KEY ("benefitId") REFERENCES "Benefit"("id") ON DELETE CASCADE ON UPDATE CASCADE;
