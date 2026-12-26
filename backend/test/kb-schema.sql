-- Ручной DDL ТОЛЬКО для тестов (в песочнице нельзя скачать движок миграций Prisma).
-- Боевая схема создаётся через `prisma migrate dev` по prisma/schema.prisma.
-- Отличие: KbChunk.embedding здесь text, потому что в тестовом Postgres нет pgvector.
DROP SCHEMA public CASCADE; CREATE SCHEMA public;

CREATE TYPE "SourceKind" AS ENUM ('HTML','PDF','MIXED');
CREATE TYPE "TrustLevel" AS ENUM ('LAW','OFFICIAL','SECONDARY');
CREATE TYPE "PageStatus" AS ENUM ('OK','GONE','ERROR','BLOCKED');
CREATE TYPE "DraftStatus" AS ENUM ('PENDING','APPROVED','REJECTED','SUPERSEDED');
CREATE TYPE "Risk" AS ENUM ('NORMAL','HIGH');
CREATE TYPE "BenefitStatus" AS ENUM ('DRAFT','ACTIVE','RETIRED');

CREATE TABLE "Source" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "slug" text UNIQUE NOT NULL, "name" text NOT NULL, "authority" text NOT NULL, "topic" text NOT NULL,
  "wave" int NOT NULL, "jurisdiction" text NOT NULL DEFAULT 'national',
  "trustLevel" "TrustLevel" NOT NULL DEFAULT 'OFFICIAL', "kind" "SourceKind" NOT NULL DEFAULT 'HTML',
  "entryUrls" text[] NOT NULL, "allowPrefixes" text[] NOT NULL,
  "maxDepth" int NOT NULL DEFAULT 2, "maxPages" int NOT NULL DEFAULT 200,
  "renderJs" boolean NOT NULL DEFAULT false, "active" boolean NOT NULL DEFAULT true,
  "needsCuration" boolean NOT NULL DEFAULT true, "robotsOk" boolean, "tosCheckedAt" timestamp(3), "tosNote" text,
  "lastCrawledAt" timestamp(3)
);

CREATE TABLE "Page" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "sourceId" uuid NOT NULL REFERENCES "Source"("id") ON DELETE CASCADE,
  "url" text NOT NULL, "etag" text, "lastModified" text,
  "status" "PageStatus" NOT NULL DEFAULT 'OK', "errorCount" int NOT NULL DEFAULT 0, "lastError" text,
  "lastSeenAt" timestamp(3) NOT NULL DEFAULT now(), "lastChangedAt" timestamp(3), "currentDocId" uuid,
  UNIQUE ("sourceId","url")
);

CREATE TABLE "RawDocument" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "sourceId" uuid NOT NULL REFERENCES "Source"("id") ON DELETE CASCADE,
  "url" text NOT NULL, "fetchedAt" timestamp(3) NOT NULL DEFAULT now(),
  "contentType" text NOT NULL, "contentHash" text NOT NULL, "blobKey" text NOT NULL,
  "title" text, "lang" text DEFAULT 'he', "text" text NOT NULL, "sections" jsonb NOT NULL,
  "needsOcr" boolean NOT NULL DEFAULT false, "links" text[] NOT NULL DEFAULT '{}',
  "extractedAt" timestamp(3),
  UNIQUE ("sourceId","url","contentHash")
);

CREATE TABLE "Benefit" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "slug" text UNIQUE NOT NULL, "nameHe" text NOT NULL, "nameRu" text, "provider" text, "category" text,
  "jurisdiction" text NOT NULL DEFAULT 'national', "status" "BenefitStatus" NOT NULL DEFAULT 'DRAFT'
);

CREATE TABLE "BenefitVersion" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "benefitId" uuid NOT NULL REFERENCES "Benefit"("id") ON DELETE CASCADE,
  "version" int NOT NULL, "validFrom" timestamp(3), "validTo" timestamp(3),
  "data" jsonb NOT NULL, "criteria" jsonb NOT NULL, "sourceRefs" jsonb NOT NULL,
  "approvedBy" text NOT NULL, "approvedAt" timestamp(3) NOT NULL DEFAULT now(),
  UNIQUE ("benefitId","version")
);

CREATE TABLE "RuleDraft" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "benefitId" uuid REFERENCES "Benefit"("id"),
  "rawDocumentId" uuid NOT NULL REFERENCES "RawDocument"("id"),
  "proposedSlug" text NOT NULL, "proposed" jsonb NOT NULL, "diff" jsonb, "droppedFields" jsonb,
  "risk" "Risk" NOT NULL DEFAULT 'HIGH', "status" "DraftStatus" NOT NULL DEFAULT 'PENDING',
  "createdAt" timestamp(3) NOT NULL DEFAULT now(), "reviewerId" text, "reviewedAt" timestamp(3), "note" text
);

CREATE TABLE "KbChunk" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "benefitVersionId" uuid NOT NULL REFERENCES "BenefitVersion"("id") ON DELETE CASCADE,
  "sectionAnchor" text, "contentHe" text NOT NULL, "contentRu" text, "embedding" text
);

CREATE TABLE "SubmissionChannel" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "benefitId" uuid NOT NULL REFERENCES "Benefit"("id") ON DELETE CASCADE,
  "jurisdiction" text NOT NULL DEFAULT 'national', "kind" text NOT NULL,
  "url" text, "address" text, "formCode" text, "notes" text
);
