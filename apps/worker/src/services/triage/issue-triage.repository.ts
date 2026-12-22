import { Injectable } from '@nestjs/common';
import {
  HumanReviewReason,
  Prisma,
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

@Injectable()
export class IssueTriageRepository {
  constructor(private readonly prisma: PrismaService) {}

  findByEventId(eventId: string) {
    return this.prisma.issueTriage.findUnique({
      where: { eventId },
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
      },
    });
  }
}
