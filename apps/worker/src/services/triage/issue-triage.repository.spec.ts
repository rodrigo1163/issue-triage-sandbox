import { HumanReviewReason, TriageStatus } from '@prisma/client';
import { IssueTriageRepository } from './issue-triage.repository';
import type { AnalysisResult } from '../../graph/analysis/analysis-schemas.js';
import type { PrismaService } from '../../prisma/prisma.service.js';

describe('IssueTriageRepository analysis persistence', () => {
  it('writes the complete analysis in one conditional transition', async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const repository = new IssueTriageRepository({
      issueTriage: { updateMany },
    } as unknown as PrismaService);
    const result: AnalysisResult = {
      category: 'BUG',
      summary: 'Relato de falha: ‘Ao enviar o formulário, recebo erro 500.’',
      nextStep:
        'Pedir os passos de reprodução e o log ou a mensagem completa do erro.',
      evidence: [
        {
          source: 'ISSUE_DESCRIPTION',
          quote: 'Ao enviar o formulário, recebo erro 500.',
        },
      ],
      missingInformation: [
        'Passos de reprodução',
        'Log ou mensagem completa do erro',
      ],
    };

    const persisted = await repository.markAnalyzed('triage-id', result);

    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'triage-id', status: TriageStatus.QUEUED },
      data: {
        status: TriageStatus.ANALYZED,
        category: result.category,
        summary: result.summary,
        nextStep: result.nextStep,
        evidence: result.evidence,
        missingInformation: result.missingInformation,
        humanReviewReason: null,
        analysisError: null,
      },
    });
    expect(persisted).toEqual({ count: 1 });
  });

  it('persists a human-review decision with category, gaps, and technical reason atomically', async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const repository = new IssueTriageRepository({
      issueTriage: { updateMany },
    } as unknown as PrismaService);

    await repository.markHumanReview(
      'triage-id',
      HumanReviewReason.INVALID_SPECIALIST_RESULT,
      {
        category: 'BUG',
        missingInformation: [],
        analysisError: 'evidence quote is not present in the issue',
      },
    );

    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'triage-id', status: TriageStatus.QUEUED },
      data: {
        status: TriageStatus.HUMAN_REVIEW,
        humanReviewReason: HumanReviewReason.INVALID_SPECIALIST_RESULT,
        category: 'BUG',
        missingInformation: [],
        analysisError: 'evidence quote is not present in the issue',
      },
    });
  });

  it('does not write an analysis that violates the persisted result schema', () => {
    const updateMany = jest.fn();
    const repository = new IssueTriageRepository({
      issueTriage: { updateMany },
    } as unknown as PrismaService);

    expect(() =>
      repository.markAnalyzed('triage-id', {
        category: 'BUG',
        summary: 'relato',
        nextStep: 'próximo passo',
        evidence: [
          {
            source: 'ISSUE_DESCRIPTION',
            quote: 'evidência',
          },
        ],
        missingInformation: [],
        unexpected: 'not allowed',
      } as never),
    ).toThrow();
    expect(updateMany).not.toHaveBeenCalled();
  });
});
