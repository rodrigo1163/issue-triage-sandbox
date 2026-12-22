import { Logger } from '@nestjs/common';
import { HumanReviewReason, TriageStatus } from '@prisma/client';
import { SqsConsumerService } from './sqs-consumer.service';
import type { IssueTriageRepository } from '../triage/issue-triage.repository.js';
import type { ProjectCatalogService } from '../catalog/project-catalog.service.js';
import type { TriageGraphService } from '../../graph/triage-graph.service.js';
import type { TriagePublicationService } from '../triage/triage-publication.service.js';

jest.mock('../../graph/triage-graph.service.js', () => ({
  TriageGraphService: class TriageGraphService {},
}));
jest.mock('../triage/triage-publication.service.js', () => ({
  TriagePublicationService: class TriagePublicationService {},
}));

describe('SqsConsumerService analysis decisions', () => {
  const event = {
    eventId: 'event-1',
    type: 'issue.created' as const,
    occurredAt: '2026-12-22T12:00:00.000Z',
    data: {
      repository: 'equipe/projeto-teste',
      issueNumber: 42,
      title: 'Erro ao entrar no sistema',
      description: 'Ao enviar o formulário, recebo erro 500.',
      missingInformation: [],
    },
  };
  const queuedTriage = {
    id: 'triage-id',
    eventId: event.eventId,
    repository: event.data.repository,
    issueNumber: event.data.issueNumber,
    title: event.data.title,
    description: event.data.description,
    status: TriageStatus.QUEUED,
    humanReviewReason: null,
  };
  const project = {
    repository: event.data.repository,
    responsibles: ['time-plataforma'],
    triageInstructions: ['coletar passos de reprodução'],
  };
  const analysisResult = {
    category: 'BUG' as const,
    summary: 'Relato de falha: ‘Ao enviar o formulário, recebo erro 500.’',
    nextStep:
      'Pedir os passos de reprodução e o log ou a mensagem completa do erro.',
    evidence: [
      {
        source: 'ISSUE_DESCRIPTION' as const,
        quote: 'Ao enviar o formulário, recebo erro 500.',
      },
    ],
    missingInformation: [
      'Passos de reprodução',
      'Log ou mensagem completa do erro',
    ],
  };

  function buildService(
    overrides: Record<string, unknown> = {},
    publicationOverrides: Record<string, unknown> = {},
  ) {
    const issueTriageRepository = {
      findByEventId: jest.fn().mockResolvedValue(queuedTriage),
      markHumanReview: jest.fn().mockResolvedValue({ count: 1 }),
      markAnalyzed: jest.fn().mockResolvedValue({ count: 1 }),
      ...overrides,
    } as unknown as IssueTriageRepository;
    const projectCatalogService = {
      findByRepository: jest.fn().mockResolvedValue(project),
    } as unknown as ProjectCatalogService;
    const triageGraphService = {
      analyze: jest.fn(),
    } as unknown as TriageGraphService;
    const triagePublicationService = {
      publishIfPending: jest.fn().mockResolvedValue({
        status: 'PUBLISHED',
        commentId: 'comment-id',
        commentUrl:
          'https://github.com/equipe/projeto-teste/issues/42#issuecomment-1',
        duplicate: false,
      }),
      ...publicationOverrides,
    } as unknown as TriagePublicationService;

    return {
      service: new SqsConsumerService(
        issueTriageRepository,
        projectCatalogService,
        triageGraphService,
        triagePublicationService,
      ),
      issueTriageRepository,
      projectCatalogService,
      triageGraphService,
      triagePublicationService,
    };
  }

  function message() {
    return { Body: JSON.stringify(event), MessageId: 'message-1' } as never;
  }

  it('persists a valid specialist result as ANALYZED', async () => {
    const {
      service,
      issueTriageRepository,
      triageGraphService,
      triagePublicationService,
    } = buildService();
    jest.mocked(triageGraphService.analyze).mockResolvedValue({
      issue: {
        repository: event.data.repository,
        issueNumber: event.data.issueNumber,
        title: event.data.title,
        description: event.data.description,
      },
      intent: 'BUG',
      reason: 'há falha descrita',
      missingInformation: [],
      analysisDecision: 'ANALYZED',
      analysisResult,
    } as never);

    await service.handleMessage(message());

    expect(issueTriageRepository.markAnalyzed).toHaveBeenCalledWith(
      queuedTriage.id,
      analysisResult,
    );
    expect(triagePublicationService.publishIfPending).toHaveBeenCalledWith(
      queuedTriage.id,
    );
    expect(
      (issueTriageRepository.markAnalyzed as jest.Mock).mock
        .invocationCallOrder[0],
    ).toBeLessThan(
      (triagePublicationService.publishIfPending as jest.Mock).mock
        .invocationCallOrder[0],
    );
  });

  it('keeps a sufficient QUESTION in human review with its category', async () => {
    const { service, issueTriageRepository, triageGraphService } =
      buildService();
    jest.mocked(triageGraphService.analyze).mockResolvedValue({
      intent: 'QUESTION',
      reason: 'a issue pede orientação',
      missingInformation: [],
    } as never);

    await service.handleMessage(message());

    expect(issueTriageRepository.markHumanReview).toHaveBeenCalledWith(
      queuedTriage.id,
      HumanReviewReason.QUESTION_REQUIRES_REVIEW,
      { category: 'QUESTION', missingInformation: [] },
    );
  });

  it('uses INSUFFICIENT_INFORMATION for a QUESTION with missing details', async () => {
    const { service, issueTriageRepository, triageGraphService } =
      buildService();
    jest.mocked(triageGraphService.analyze).mockResolvedValue({
      intent: 'QUESTION',
      reason: 'não há contexto suficiente',
      missingInformation: ['qual comportamento é esperado'],
    } as never);

    await service.handleMessage(message());

    expect(issueTriageRepository.markHumanReview).toHaveBeenCalledWith(
      queuedTriage.id,
      HumanReviewReason.INSUFFICIENT_INFORMATION,
      {
        category: 'QUESTION',
        missingInformation: ['qual comportamento é esperado'],
      },
    );
  });

  it('sends an invalid specialist response to human review without persisting an analysis', async () => {
    const { service, issueTriageRepository, triageGraphService } =
      buildService();
    jest.mocked(triageGraphService.analyze).mockResolvedValue({
      intent: 'BUG',
      missingInformation: [],
      failureKind: 'INVALID_RESPONSE',
      analysisDecision: 'INVALID_SPECIALIST_RESULT',
      analysisError: 'evidence quote is not present in the issue',
    } as never);

    await service.handleMessage(message());

    expect(issueTriageRepository.markAnalyzed).not.toHaveBeenCalled();
    expect(issueTriageRepository.markHumanReview).toHaveBeenCalledWith(
      queuedTriage.id,
      HumanReviewReason.INVALID_SPECIALIST_RESULT,
      {
        category: 'BUG',
        missingInformation: [],
        analysisError: 'evidence quote is not present in the issue',
      },
    );
  });

  it('sends an invalid classifier response to human review without a category', async () => {
    const { service, issueTriageRepository, triageGraphService } =
      buildService();
    jest.mocked(triageGraphService.analyze).mockResolvedValue({
      failureKind: 'INVALID_RESPONSE',
      error: 'classifier schema is invalid',
      missingInformation: [],
    } as never);

    await service.handleMessage(message());

    expect(issueTriageRepository.markHumanReview).toHaveBeenCalledWith(
      queuedTriage.id,
      HumanReviewReason.INVALID_SPECIALIST_RESULT,
      { analysisError: 'classifier schema is invalid' },
    );
  });

  it('rejects an analyzed result whose category differs from the selected route', async () => {
    const { service, issueTriageRepository, triageGraphService } =
      buildService();
    jest.mocked(triageGraphService.analyze).mockResolvedValue({
      intent: 'BUG',
      missingInformation: [],
      analysisDecision: 'ANALYZED',
      analysisResult: { ...analysisResult, category: 'IMPROVEMENT' },
    } as never);

    await service.handleMessage(message());

    expect(issueTriageRepository.markAnalyzed).not.toHaveBeenCalled();
    expect(issueTriageRepository.markHumanReview).toHaveBeenCalledWith(
      queuedTriage.id,
      HumanReviewReason.INVALID_SPECIALIST_RESULT,
      {
        category: 'BUG',
        missingInformation: [],
        analysisError: 'Analysis category does not match the selected route',
      },
    );
  });

  it('propagates operational failures without creating a human-review decision', async () => {
    const { service, issueTriageRepository, triageGraphService } =
      buildService();
    jest.mocked(triageGraphService.analyze).mockResolvedValue({
      error: 'provider timeout',
      failureKind: 'OPERATIONAL_FAILURE',
      missingInformation: [],
    } as never);

    await expect(service.handleMessage(message())).rejects.toThrow(
      'Triage graph failed: provider timeout',
    );
    expect(issueTriageRepository.markHumanReview).not.toHaveBeenCalled();
    expect(issueTriageRepository.markAnalyzed).not.toHaveBeenCalled();
  });

  it('publishes an ANALYZED redelivery without invoking the graph', async () => {
    const {
      service,
      triageGraphService,
      issueTriageRepository,
      triagePublicationService,
    } = buildService({
      findByEventId: jest.fn().mockResolvedValue({
        ...queuedTriage,
        status: TriageStatus.ANALYZED,
      }),
    });

    await service.handleMessage(message());

    expect(triageGraphService.analyze).not.toHaveBeenCalled();
    expect(issueTriageRepository.markAnalyzed).not.toHaveBeenCalled();
    expect(triagePublicationService.publishIfPending).toHaveBeenCalledWith(
      queuedTriage.id,
    );
  });

  it('keeps an SQS message for redelivery while another publication claim is active', async () => {
    const { service } = buildService(
      {
        findByEventId: jest.fn().mockResolvedValue({
          ...queuedTriage,
          status: TriageStatus.ANALYZED,
        }),
      },
      {
        publishIfPending: jest.fn().mockResolvedValue({
          status: 'SKIPPED',
          reason: 'IN_PROGRESS',
        }),
      },
    );

    await expect(service.handleMessage(message())).rejects.toThrow(
      'publication is already in progress',
    );
  });

  it('does not publish a HUMAN_REVIEW triage', async () => {
    const { service, triagePublicationService } = buildService({
      findByEventId: jest.fn().mockResolvedValue({
        ...queuedTriage,
        status: TriageStatus.HUMAN_REVIEW,
      }),
    });

    await service.handleMessage(message());

    expect(triagePublicationService.publishIfPending).not.toHaveBeenCalled();
  });

  it.each([
    [
      'GITHUB_HTTP_403',
      'GitHub API responded with 403: {"message":"private details","token":"test-token"}',
    ],
    ['GITHUB_HTTP_502', 'GitHub API responded with 502'],
    ['INVALID_JSON', 'GitHub API returned invalid JSON: private excerpt'],
    ['INVALID_SCHEMA', 'GitHub API returned an invalid comment response'],
    ['INVALID_SCHEMA', 'GitHub API returned an invalid comments response'],
    ['TRANSPORT_ERROR', 'GitHub request failed: Bearer test-token'],
    [
      'INVALID_MARKER',
      'GitHub comment must contain the triage marker exactly once',
    ],
    ['UNKNOWN', 'GitHub API responded with 4030: private details'],
    ['UNKNOWN', 'private details\r\nAuthorization: Bearer test-token'],
  ])(
    'logs FAILED with only the allowed reason %s and skips reanalysis (case %#)',
    async (code, reason) => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const { service, triageGraphService, issueTriageRepository } =
        buildService(
          {
            findByEventId: jest.fn().mockResolvedValue({
              ...queuedTriage,
              status: TriageStatus.ANALYZED,
            }),
          },
          {
            publishIfPending: jest.fn().mockResolvedValue({
              status: 'FAILED',
              reason,
            }),
          },
        );

      try {
        await service.handleMessage(message());

        expect(warn.mock.calls).toEqual([
          [
            `Triage publication for equipe/projeto-teste#42: publicationStatus=FAILED reason=${code}`,
          ],
        ]);
        expect(triageGraphService.analyze).not.toHaveBeenCalled();
        expect(issueTriageRepository.markAnalyzed).not.toHaveBeenCalled();
      } finally {
        warn.mockRestore();
      }
    },
  );

  it('publishes after another consumer won the analysis transition', async () => {
    const findByEventId = jest
      .fn()
      .mockResolvedValueOnce(queuedTriage)
      .mockResolvedValueOnce({
        ...queuedTriage,
        status: TriageStatus.ANALYZED,
      });
    const {
      service,
      issueTriageRepository,
      triageGraphService,
      triagePublicationService,
    } = buildService({
      findByEventId,
      markAnalyzed: jest.fn().mockResolvedValue({ count: 0 }),
    });
    jest.mocked(triageGraphService.analyze).mockResolvedValue({
      intent: 'BUG',
      missingInformation: [],
      analysisDecision: 'ANALYZED',
      analysisResult,
    } as never);

    await service.handleMessage(message());

    expect(issueTriageRepository.markAnalyzed).toHaveBeenCalled();
    expect(triagePublicationService.publishIfPending).toHaveBeenCalledWith(
      queuedTriage.id,
    );
  });

  it('does not overwrite a decision made concurrently', async () => {
    const { service, issueTriageRepository, triageGraphService } = buildService(
      {
        markAnalyzed: jest.fn().mockResolvedValue({ count: 0 }),
        findByEventId: jest.fn().mockResolvedValue({
          ...queuedTriage,
          status: TriageStatus.HUMAN_REVIEW,
        }),
      },
    );
    jest.mocked(triageGraphService.analyze).mockResolvedValue({
      intent: 'BUG',
      missingInformation: [],
      analysisDecision: 'ANALYZED',
      analysisResult,
    } as never);

    await service.handleMessage(message());

    expect(issueTriageRepository.markHumanReview).not.toHaveBeenCalled();
  });

  it('publishes when a concurrent human-review transition loses to ANALYZED', async () => {
    const findByEventId = jest
      .fn()
      .mockResolvedValueOnce({ ...queuedTriage, description: null })
      .mockResolvedValueOnce({
        ...queuedTriage,
        status: TriageStatus.ANALYZED,
      });
    const { service, issueTriageRepository, triagePublicationService } =
      buildService({
        findByEventId,
        markHumanReview: jest.fn().mockResolvedValue({ count: 0 }),
      });

    await service.handleMessage(message());

    expect(issueTriageRepository.markHumanReview).toHaveBeenCalled();
    expect(triagePublicationService.publishIfPending).toHaveBeenCalledWith(
      queuedTriage.id,
    );
  });
});
