import {
  HumanReviewReason,
  PublicationStatus,
  TriageStatus,
} from '@prisma/client';
import { IssueTriageRepository } from './issue-triage.repository';
import type { AnalysisResult } from '../../graph/analysis/analysis-schemas.js';
import type { PrismaService } from '../../prisma/prisma.service.js';

describe('IssueTriageRepository analysis persistence', () => {
  it('writes ANALYZED and PENDING publication in one conditional transition', async () => {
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
        publicationStatus: PublicationStatus.PENDING,
        publicationAttempts: 0,
        publicationError: null,
        publicationClaimId: null,
        publicationClaimedAt: null,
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
        publicationStatus: PublicationStatus.NOT_REQUIRED,
        category: 'BUG',
        missingInformation: [],
        analysisError: 'evidence quote is not present in the issue',
      },
    });
  });

  it('finds a triage by id', async () => {
    const findUnique = jest.fn().mockResolvedValue({ id: 'triage-id' });
    const repository = new IssueTriageRepository({
      issueTriage: { findUnique },
    } as unknown as PrismaService);

    await repository.findById('triage-id');

    expect(findUnique).toHaveBeenCalledWith({
      where: { id: 'triage-id' },
    });
  });

  it('pages only analyzed pending or expired publishing claims for recovery', async () => {
    const findMany = jest.fn().mockResolvedValue([{ id: 'triage-id' }]);
    const repository = new IssueTriageRepository({
      issueTriage: { findMany },
    } as unknown as PrismaService);

    const staleBefore = new Date('2026-12-22T12:59:00.000Z');
    await expect(
      repository.findRecoverablePublicationIds(staleBefore, 5, 'previous-id'),
    ).resolves.toEqual([{ id: 'triage-id' }]);
    expect(findMany).toHaveBeenCalledWith({
      where: {
        id: { gt: 'previous-id' },
        status: TriageStatus.ANALYZED,
        OR: [
          { publicationStatus: PublicationStatus.PENDING },
          {
            publicationStatus: PublicationStatus.PUBLISHING,
            publicationClaimedAt: { lt: staleBefore },
          },
        ],
      },
      orderBy: { id: 'asc' },
      take: 5,
      select: { id: true },
    });
  });

  it('claims a pending publication atomically', async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const repository = new IssueTriageRepository({
      issueTriage: { updateMany },
    } as unknown as PrismaService);
    const now = new Date('2026-12-22T13:00:00.000Z');
    const staleBefore = new Date('2026-12-22T12:59:00.000Z');

    await repository.claimPublication(
      'triage-id',
      'claim-id',
      now,
      staleBefore,
    );

    expect(updateMany).toHaveBeenCalledWith({
      where: {
        id: 'triage-id',
        status: TriageStatus.ANALYZED,
        OR: [
          { publicationStatus: PublicationStatus.PENDING },
          {
            publicationStatus: PublicationStatus.PUBLISHING,
            publicationClaimedAt: { lt: staleBefore },
          },
        ],
      },
      data: {
        publicationStatus: PublicationStatus.PUBLISHING,
        publicationClaimId: 'claim-id',
        publicationClaimedAt: now,
        publicationAttempts: { increment: 1 },
        publicationError: null,
      },
    });
  });

  it('renews an active publication claim atomically', async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const repository = new IssueTriageRepository({
      issueTriage: { updateMany },
    } as unknown as PrismaService);
    const claimedAt = new Date('2026-12-22T13:00:30.000Z');

    await repository.renewPublicationClaim('triage-id', 'claim-id', claimedAt);

    expect(updateMany).toHaveBeenCalledWith({
      where: {
        id: 'triage-id',
        status: TriageStatus.ANALYZED,
        publicationStatus: PublicationStatus.PUBLISHING,
        publicationClaimId: 'claim-id',
      },
      data: { publicationClaimedAt: claimedAt },
    });
  });

  it('persists a GitHub confirmation only for the active claim', async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const repository = new IssueTriageRepository({
      issueTriage: { updateMany },
    } as unknown as PrismaService);
    const publishedAt = new Date('2026-12-22T13:00:05.000Z');

    await repository.markPublicationPublished(
      'triage-id',
      'claim-id',
      {
        commentId: '12345678901234567890',
        commentUrl:
          'https://github.com/equipe/projeto/issues/42#issuecomment-1',
      },
      publishedAt,
    );

    expect(updateMany).toHaveBeenCalledWith({
      where: {
        id: 'triage-id',
        status: TriageStatus.ANALYZED,
        publicationStatus: PublicationStatus.PUBLISHING,
        publicationClaimId: 'claim-id',
      },
      data: {
        publicationStatus: PublicationStatus.PUBLISHED,
        githubCommentId: '12345678901234567890',
        githubCommentUrl:
          'https://github.com/equipe/projeto/issues/42#issuecomment-1',
        publicationPublishedAt: publishedAt,
        publicationError: null,
        publicationClaimId: null,
        publicationClaimedAt: null,
      },
    });
  });

  it('persists a bounded failure only for the active claim', async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const repository = new IssueTriageRepository({
      issueTriage: { updateMany },
    } as unknown as PrismaService);
    const reason = `GitHub\r\nrequest failed ${'x'.repeat(600)}`;

    await repository.markPublicationFailed('triage-id', 'claim-id', reason);

    expect(updateMany).toHaveBeenCalledWith({
      where: {
        id: 'triage-id',
        status: TriageStatus.ANALYZED,
        publicationStatus: PublicationStatus.PUBLISHING,
        publicationClaimId: 'claim-id',
      },
      data: {
        publicationStatus: PublicationStatus.FAILED,
        publicationError: reason.replace(/\s+/g, ' ').trim().slice(0, 500),
        publicationClaimId: null,
        publicationClaimedAt: null,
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
