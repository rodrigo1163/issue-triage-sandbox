-- CreateEnum
CREATE TYPE "TriageCategory" AS ENUM ('BUG', 'IMPROVEMENT', 'QUESTION');

-- AlterEnum
ALTER TYPE "TriageStatus" ADD VALUE 'ANALYZED';

-- AlterEnum
ALTER TYPE "HumanReviewReason" ADD VALUE 'INVALID_SPECIALIST_RESULT';

-- AlterTable
ALTER TABLE "IssueTriage"
ADD COLUMN "category" "TriageCategory",
ADD COLUMN "summary" TEXT,
ADD COLUMN "nextStep" TEXT,
ADD COLUMN "evidence" JSONB,
ADD COLUMN "missingInformation" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
ADD COLUMN "analysisError" TEXT;
