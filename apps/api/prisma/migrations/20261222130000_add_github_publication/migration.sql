-- CreateEnum
CREATE TYPE "PublicationStatus" AS ENUM ('NOT_REQUIRED', 'PENDING', 'PUBLISHING', 'PUBLISHED', 'FAILED');

-- AlterTable
ALTER TABLE "IssueTriage"
ADD COLUMN "publicationStatus" "PublicationStatus" NOT NULL DEFAULT 'NOT_REQUIRED',
ADD COLUMN "githubCommentId" TEXT,
ADD COLUMN "githubCommentUrl" TEXT,
ADD COLUMN "publicationError" TEXT,
ADD COLUMN "publicationAttempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "publicationClaimId" TEXT,
ADD COLUMN "publicationClaimedAt" TIMESTAMP(3),
ADD COLUMN "publicationPublishedAt" TIMESTAMP(3);

-- Backfill completed analyses so they remain eligible for publication.
UPDATE "IssueTriage"
SET "publicationStatus" = 'PENDING'
WHERE "status" = 'ANALYZED'
  AND "category" IS NOT NULL
  AND "summary" IS NOT NULL
  AND btrim("summary") <> ''
  AND "nextStep" IS NOT NULL
  AND btrim("nextStep") <> '';
