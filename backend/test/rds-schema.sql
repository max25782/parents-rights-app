-- Ручной DDL ТОЛЬКО для тестов (в песочнице нельзя скачать движок миграций Prisma).
-- Боевая схема: `npm run prisma:migrate:rds`.
DROP SCHEMA public CASCADE; CREATE SCHEMA public;
CREATE TYPE "RetentionMode" AS ENUM ('DEFAULT_30D','UNTIL_DATE','FOREVER');
CREATE TYPE "DocumentStatus" AS ENUM ('UPLOADING','UPLOADED','PROCESSING','NEEDS_REVIEW','READY','FAILED');
CREATE TYPE "MessageRole" AS ENUM ('USER','ASSISTANT','SYSTEM');
CREATE TYPE "Verdict" AS ENUM ('LIKELY','UNLIKELY','UNKNOWN');
CREATE TYPE "AppealStatus" AS ENUM ('DRAFTING','READY','SUBMITTED','CLOSED');

CREATE TABLE "OwnerSettings" ("ownerId" uuid PRIMARY KEY, "retentionMode" "RetentionMode" NOT NULL DEFAULT 'DEFAULT_30D',
  "keepUntil" timestamp(3), "consentAt" timestamp(3), "consentTextVer" text, "updatedAt" timestamp(3) NOT NULL DEFAULT now());
CREATE TABLE "Child" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid(), "ownerId" uuid NOT NULL, "nickname" text NOT NULL,
  "birthDate" date NOT NULL, "facts" jsonb NOT NULL DEFAULT '{}', "createdAt" timestamp(3) NOT NULL DEFAULT now());
CREATE TABLE "Diagnosis" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid(), "childId" uuid NOT NULL REFERENCES "Child"("id") ON DELETE CASCADE,
  "code" text NOT NULL, "name" text, "sourceDocumentId" uuid, "confirmedByParent" boolean NOT NULL DEFAULT false, "createdAt" timestamp(3) NOT NULL DEFAULT now());
CREATE TABLE "Document" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid(), "ownerId" uuid NOT NULL,
  "childId" uuid REFERENCES "Child"("id") ON DELETE SET NULL, "s3Key" text UNIQUE NOT NULL, "mime" text NOT NULL, "sizeBytes" int,
  "status" "DocumentStatus" NOT NULL DEFAULT 'UPLOADING', "kind" text, "failureCode" text, "uploadedAt" timestamp(3) NOT NULL DEFAULT now(), "expiresAt" timestamp(3),
  "expiryNoticeStage" int NOT NULL DEFAULT 0);
CREATE TABLE "ExtractedField" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid(), "documentId" uuid NOT NULL REFERENCES "Document"("id") ON DELETE CASCADE,
  "fieldKey" text NOT NULL, "value" text NOT NULL, "page" int, "quote" text, "ocrMatch" boolean, "parentConfirmed" boolean NOT NULL DEFAULT false);
CREATE TABLE "Conversation" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid(), "ownerId" uuid NOT NULL, "childId" uuid,
  "state" jsonb NOT NULL DEFAULT '{}', "createdAt" timestamp(3) NOT NULL DEFAULT now(), "lastMessageAt" timestamp(3) NOT NULL DEFAULT now(), "expiresAt" timestamp(3));
CREATE TABLE "Message" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid(), "conversationId" uuid NOT NULL REFERENCES "Conversation"("id") ON DELETE CASCADE,
  "role" "MessageRole" NOT NULL, "content" text NOT NULL, "createdAt" timestamp(3) NOT NULL DEFAULT now());
CREATE TABLE "EligibilityAssessment" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid(), "childId" uuid NOT NULL REFERENCES "Child"("id") ON DELETE CASCADE,
  "benefitSlug" text NOT NULL, "benefitVersion" int NOT NULL, "verdict" "Verdict" NOT NULL, "missingFacts" jsonb NOT NULL DEFAULT '[]', "createdAt" timestamp(3) NOT NULL DEFAULT now());
CREATE TABLE "Reminder" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid(), "ownerId" uuid NOT NULL, "childId" uuid REFERENCES "Child"("id") ON DELETE CASCADE,
  "kind" text NOT NULL, "dueAt" timestamp(3) NOT NULL, "payload" jsonb NOT NULL DEFAULT '{}', "sentAt" timestamp(3));
CREATE TABLE "Appeal" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid(), "ownerId" uuid NOT NULL, "childId" uuid REFERENCES "Child"("id") ON DELETE CASCADE,
  "benefitSlug" text, "refusalDocumentId" uuid, "deadline" timestamp(3), "status" "AppealStatus" NOT NULL DEFAULT 'DRAFTING', "createdAt" timestamp(3) NOT NULL DEFAULT now());
CREATE TABLE "AppealDraft" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid(), "appealId" uuid NOT NULL REFERENCES "Appeal"("id") ON DELETE CASCADE,
  "version" int NOT NULL, "text" text NOT NULL, "createdAt" timestamp(3) NOT NULL DEFAULT now(), UNIQUE ("appealId","version"));
CREATE TABLE "AgentRun" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid(), "conversationId" uuid, "agent" text NOT NULL, "model" text NOT NULL,
  "tokensIn" int NOT NULL DEFAULT 0, "tokensOut" int NOT NULL DEFAULT 0, "latencyMs" int NOT NULL DEFAULT 0, "inputHash" text, "createdAt" timestamp(3) NOT NULL DEFAULT now());
CREATE TABLE "AuditLog" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid(), "actorId" uuid, "action" text NOT NULL, "entity" text, "entityId" text,
  "meta" jsonb, "at" timestamp(3) NOT NULL DEFAULT now());
CREATE TABLE "DeletionRequest" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid(), "ownerId" uuid NOT NULL, "requestedAt" timestamp(3) NOT NULL DEFAULT now(),
  "completedAt" timestamp(3), "steps" jsonb NOT NULL DEFAULT '[]');

-- CreateEnum
CREATE TYPE "AuthTokenKind" AS ENUM ('VERIFY_EMAIL', 'RESET_PASSWORD');

-- CreateTable
CREATE TABLE "User" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "emailVerifiedAt" TIMESTAMP(3),
    "totpSecret" TEXT,
    "totpEnabledAt" TIMESTAMP(3),
    "totpLastStep" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Session" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "refreshHash" TEXT NOT NULL,
    "mfaAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuthToken" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "kind" "AuthTokenKind" NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuthToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RecoveryCode" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "codeHash" TEXT NOT NULL,
    "usedAt" TIMESTAMP(3),

    CONSTRAINT "RecoveryCode_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "Session_refreshHash_key" ON "Session"("refreshHash");

-- CreateIndex
CREATE INDEX "Session_userId_idx" ON "Session"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "AuthToken_tokenHash_key" ON "AuthToken"("tokenHash");

-- CreateIndex
CREATE INDEX "AuthToken_userId_idx" ON "AuthToken"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "RecoveryCode_userId_codeHash_key" ON "RecoveryCode"("userId", "codeHash");

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuthToken" ADD CONSTRAINT "AuthToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecoveryCode" ADD CONSTRAINT "RecoveryCode_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Вход через Google: у такой учётной записи может не быть пароля
ALTER TABLE "User" ALTER COLUMN "passwordHash" DROP NOT NULL;
ALTER TABLE "User" ADD COLUMN "googleSub" TEXT;
CREATE UNIQUE INDEX "User_googleSub_key" ON "User"("googleSub");
