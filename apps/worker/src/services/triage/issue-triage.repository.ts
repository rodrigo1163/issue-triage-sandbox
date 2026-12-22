import { Injectable } from '@nestjs/common';
import {
  HumanReviewReason,
  Prisma,
  PublicationStatus,
  TriageCategory,
  TriageStatus,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  AnalysisResultSchema,
  type AnalysisResult,
} from '../../graph/analysis/analysis-schemas.js';

export type HumanReviewDetails = {
  category?: TriageCategory;
  missingInformation?: string[];
  analysisError?: string | null;
};

export type IssueTriageRecord = NonNullable<
  Awaited<ReturnType<PrismaService['issueTriage']['findUnique']>>
>;

@Injectable()
export class IssueTriageRepository {
  constructor(private readonly prisma: PrismaService) {}

  findByEventId(eventId: string) {
    return this.prisma.issueTriage.findUnique({
      where: { eventId },
    });
  }

  findById(id: string): Promise<IssueTriageRecord | null> {
    return this.prisma.issueTriage.findUnique({
      where: { id },
    });
  }

  private claimablePublication(
    staleBefore: Date,
  ): Prisma.IssueTriageWhereInput {
    return {
      status: TriageStatus.ANALYZED,
      OR: [
        { publicationStatus: PublicationStatus.PENDING },
        {
          publicationStatus: PublicationStatus.PUBLISHING,
          publicationClaimedAt: { lt: staleBefore },
        },
      ],
    };
  }

  findRecoverablePublicationIds(
    staleBefore: Date,
    limit: number,
    afterId?: string,
  ) {
    return this.prisma.issueTriage.findMany({
      where: {
        ...this.claimablePublication(staleBefore),
        ...(afterId ? { id: { gt: afterId } } : {}),
      },
      orderBy: { id: 'asc' },
      take: limit,
      select: { id: true },
    });
  }

  markHumanReview(
    id: string,
    reason: HumanReviewReason,
    details: HumanReviewDetails = {},
  ) {
    const data: Prisma.IssueTriageUpdateManyMutationInput = {
      status: TriageStatus.HUMAN_REVIEW,
      humanReviewReason: reason,
      publicationStatus: PublicationStatus.NOT_REQUIRED,
    };

    if (details.category !== undefined) {
      data.category = details.category;
    }
    if (details.missingInformation !== undefined) {
      data.missingInformation = details.missingInformation;
    }
    if (details.analysisError !== undefined) {
      data.analysisError = details.analysisError;
    }

    return this.prisma.issueTriage.updateMany({
      where: {
        id,
        status: TriageStatus.QUEUED,
      },
      data,
    });
  }

  markAnalyzed(id: string, analysis: AnalysisResult) {
    const validatedAnalysis = AnalysisResultSchema.parse(analysis);

    return this.prisma.issueTriage.updateMany({
      where: {
        id,
        status: TriageStatus.QUEUED,
      },
      data: {
        status: TriageStatus.ANALYZED,
        category: validatedAnalysis.category,
        summary: validatedAnalysis.summary,
        nextStep: validatedAnalysis.nextStep,
        evidence: validatedAnalysis.evidence,
        missingInformation: validatedAnalysis.missingInformation,
        humanReviewReason: null,
        analysisError: null,
        publicationStatus: PublicationStatus.PENDING,
        publicationAttempts: 0,
        publicationError: null,
        publicationClaimId: null,
        publicationClaimedAt: null,
      },
    });
  }

  claimPublication(id: string, claimId: string, now: Date, staleBefore: Date) {
    return this.prisma.issueTriage.updateMany({
      where: { id, ...this.claimablePublication(staleBefore) },
      data: {
        publicationStatus: PublicationStatus.PUBLISHING,
        publicationClaimId: claimId,
        publicationClaimedAt: now,
        publicationAttempts: { increment: 1 },
        publicationError: null,
      },
    });
  }

  renewPublicationClaim(id: string, claimId: string, now: Date) {
    return this.prisma.issueTriage.updateMany({
      where: {
        id,
        status: TriageStatus.ANALYZED,
        publicationStatus: PublicationStatus.PUBLISHING,
        publicationClaimId: claimId,
      },
      data: {
        publicationClaimedAt: now,
      },
    });
  }

  markPublicationPublished(
    id: string,
    claimId: string,
    confirmation: { commentId: string; commentUrl: string },
    publishedAt: Date,
  ) {
    return this.prisma.issueTriage.updateMany({
      where: {
        id,
        status: TriageStatus.ANALYZED,
        publicationStatus: PublicationStatus.PUBLISHING,
        publicationClaimId: claimId,
      },
      data: {
        publicationStatus: PublicationStatus.PUBLISHED,
        githubCommentId: confirmation.commentId,
        githubCommentUrl: confirmation.commentUrl,
        publicationPublishedAt: publishedAt,
        publicationError: null,
        publicationClaimId: null,
        publicationClaimedAt: null,
      },
    });
  }

  markPublicationFailed(id: string, claimId: string, reason: string) {
    return this.prisma.issueTriage.updateMany({
      where: {
        id,
        status: TriageStatus.ANALYZED,
        publicationStatus: PublicationStatus.PUBLISHING,
        publicationClaimId: claimId,
      },
      data: {
        publicationStatus: PublicationStatus.FAILED,
        publicationError: reason.replace(/\s+/g, ' ').trim().slice(0, 500),
        publicationClaimId: null,
        publicationClaimedAt: null,
      },
    });
  }
}
