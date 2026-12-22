import { PublicationStatus, TriageStatus } from '@prisma/client';
import type {
  GithubIssueComment,
  GithubIssueCommentsClient,
} from '../github/github-issue-comments.client.js';
import type { IssueTriageRepository } from './issue-triage.repository.js';
import { TriagePublicationService } from './triage-publication.service';
import { renderTriageComment } from './triage-comment-renderer';

jest.mock(
  '../../env/env.service.js',
  () => ({ EnvService: class EnvService {} }),
  { virtual: true },
);

describe('TriagePublicationService', () => {
  const triage = {
    id: 'triage-id',
    status: TriageStatus.ANALYZED,
    repository: 'equipe/projeto',
    issueNumber: 42,
    category: 'BUG' as const,
    summary: 'Relato de falha',
    nextStep: 'Pedir os passos de reprodução',
    publicationStatus: PublicationStatus.PENDING,
    publicationClaimedAt: null,
  };

  function buildService(
    triageOverrides: Record<string, unknown> = {},
    repositoryOverrides: Record<string, unknown> = {},
    clientOverrides: Record<string, unknown> = {},
  ) {
    const issueTriageRepository = {
      findById: jest.fn().mockResolvedValue({ ...triage, ...triageOverrides }),
      findPendingPublicationIds: jest.fn().mockResolvedValue([]),
      claimPublication: jest.fn().mockResolvedValue({ count: 1 }),
      renewPublicationClaim: jest.fn().mockResolvedValue({ count: 1 }),
      markPublicationPublished: jest.fn().mockResolvedValue({ count: 1 }),
      markPublicationFailed: jest.fn().mockResolvedValue({ count: 1 }),
      ...repositoryOverrides,
    } as unknown as IssueTriageRepository;
    const githubIssueCommentsClient = {
      list: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue({
        id: 'comment-id',
        htmlUrl: 'https://github.com/equipe/projeto/issues/42#issuecomment-1',
        body: 'created body\n<!-- issue-triage-assistant:v1:triage:triage-id -->',
        createdAt: '2026-12-22T13:00:00.000Z',
      }),
      ...clientOverrides,
    } as unknown as GithubIssueCommentsClient;

    return {
      service: new TriagePublicationService(
        issueTriageRepository,
        githubIssueCommentsClient,
      ),
      issueTriageRepository,
      githubIssueCommentsClient,
    };
  }

  function markedComment(id: string): GithubIssueComment {
    const marker = renderTriageComment({
      triageId: triage.id,
      category: triage.category,
      summary: triage.summary,
      nextStep: triage.nextStep,
    }).marker;

    return {
      id,
      htmlUrl: `https://github.com/equipe/projeto/issues/42#issuecomment-${id}`,
      body: `comment body\n${marker}`,
      createdAt: '2026-12-22T13:00:00.000Z',
    };
  }

  it('creates and persists a comment for a pending analyzed triage', async () => {
    const { service, issueTriageRepository, githubIssueCommentsClient } =
      buildService();

    await expect(service.publishIfPending(triage.id)).resolves.toEqual({
      status: 'PUBLISHED',
      commentId: 'comment-id',
      commentUrl: 'https://github.com/equipe/projeto/issues/42#issuecomment-1',
      duplicate: false,
    });
    expect(issueTriageRepository.claimPublication).toHaveBeenCalledWith(
      triage.id,
      expect.any(String),
      expect.any(Date),
      expect.any(Date),
    );
    expect(githubIssueCommentsClient.list).toHaveBeenCalledWith(
      triage.repository,
      triage.issueNumber,
    );
    expect(githubIssueCommentsClient.create).toHaveBeenCalledWith(
      triage.repository,
      triage.issueNumber,
      expect.stringContaining(
        '<!-- issue-triage-assistant:v1:triage:triage-id -->',
      ),
    );
    expect(issueTriageRepository.markPublicationPublished).toHaveBeenCalledWith(
      triage.id,
      expect.any(String),
      {
        commentId: 'comment-id',
        commentUrl:
          'https://github.com/equipe/projeto/issues/42#issuecomment-1',
      },
      expect.any(Date),
    );
  });

  it('reuses an existing marked comment after a previous attempt crashed', async () => {
    const existing = markedComment('existing-comment');
    const { service, issueTriageRepository, githubIssueCommentsClient } =
      buildService({}, {}, { list: jest.fn().mockResolvedValue([existing]) });

    await expect(service.publishIfPending(triage.id)).resolves.toEqual({
      status: 'PUBLISHED',
      commentId: existing.id,
      commentUrl: existing.htmlUrl,
      duplicate: true,
    });
    expect(githubIssueCommentsClient.create).not.toHaveBeenCalled();
    expect(issueTriageRepository.markPublicationPublished).toHaveBeenCalledWith(
      triage.id,
      expect.any(String),
      { commentId: existing.id, commentUrl: existing.htmlUrl },
      expect.any(Date),
    );
  });

  it('does not create another comment when multiple marked comments already exist', async () => {
    const first = markedComment('first-comment');
    const second = markedComment('second-comment');
    const { service, issueTriageRepository, githubIssueCommentsClient } =
      buildService(
        {},
        {},
        {
          list: jest.fn().mockResolvedValue([first, second]),
        },
      );

    await service.publishIfPending(triage.id);

    expect(githubIssueCommentsClient.create).not.toHaveBeenCalled();
    expect(
      issueTriageRepository.markPublicationPublished,
    ).toHaveBeenCalledTimes(1);
    expect(issueTriageRepository.markPublicationPublished).toHaveBeenCalledWith(
      triage.id,
      expect.any(String),
      { commentId: first.id, commentUrl: first.htmlUrl },
      expect.any(Date),
    );
  });

  it('returns ALREADY_PUBLISHED without calling GitHub', async () => {
    const { service, issueTriageRepository, githubIssueCommentsClient } =
      buildService({ publicationStatus: PublicationStatus.PUBLISHED });

    await expect(service.publishIfPending(triage.id)).resolves.toEqual({
      status: 'SKIPPED',
      reason: 'ALREADY_PUBLISHED',
    });
    expect(issueTriageRepository.claimPublication).not.toHaveBeenCalled();
    expect(githubIssueCommentsClient.list).not.toHaveBeenCalled();
  });

  it('publishes backfilled pending triages when the worker starts', async () => {
    const { service, issueTriageRepository, githubIssueCommentsClient } =
      buildService(
        {},
        {
          findPendingPublicationIds: jest
            .fn()
            .mockResolvedValue([{ id: triage.id }]),
        },
      );

    await service.onModuleInit();

    expect(
      issueTriageRepository.findPendingPublicationIds,
    ).toHaveBeenCalledWith();
    expect(githubIssueCommentsClient.create).toHaveBeenCalledTimes(1);
  });

  it('returns ALREADY_FAILED without retrying automatically', async () => {
    const { service, issueTriageRepository, githubIssueCommentsClient } =
      buildService({ publicationStatus: PublicationStatus.FAILED });

    await expect(service.publishIfPending(triage.id)).resolves.toEqual({
      status: 'SKIPPED',
      reason: 'ALREADY_FAILED',
    });
    expect(issueTriageRepository.claimPublication).not.toHaveBeenCalled();
    expect(githubIssueCommentsClient.list).not.toHaveBeenCalled();
  });

  it('returns IN_PROGRESS for an active claim', async () => {
    const { service, issueTriageRepository, githubIssueCommentsClient } =
      buildService({
        publicationStatus: PublicationStatus.PUBLISHING,
        publicationClaimedAt: new Date(Date.now() - 1_000),
      });

    await expect(service.publishIfPending(triage.id)).resolves.toEqual({
      status: 'SKIPPED',
      reason: 'IN_PROGRESS',
    });
    expect(issueTriageRepository.claimPublication).not.toHaveBeenCalled();
    expect(githubIssueCommentsClient.list).not.toHaveBeenCalled();
  });

  it('reclaims a stale publishing lease', async () => {
    const existing = markedComment('stale-comment');
    const { service, issueTriageRepository, githubIssueCommentsClient } =
      buildService(
        {
          publicationStatus: PublicationStatus.PUBLISHING,
          publicationClaimedAt: new Date(Date.now() - 61_000),
        },
        {},
        { list: jest.fn().mockResolvedValue([existing]) },
      );

    await expect(service.publishIfPending(triage.id)).resolves.toMatchObject({
      status: 'PUBLISHED',
      commentId: existing.id,
      duplicate: true,
    });
    expect(issueTriageRepository.claimPublication).toHaveBeenCalled();
    expect(githubIssueCommentsClient.list).toHaveBeenCalled();
  });

  it('fails closed when analyzed triage lacks summary or next step', async () => {
    const { service, issueTriageRepository, githubIssueCommentsClient } =
      buildService({ summary: null });

    await expect(service.publishIfPending(triage.id)).resolves.toMatchObject({
      status: 'FAILED',
      reason: expect.stringContaining('summary'),
    });
    expect(githubIssueCommentsClient.list).not.toHaveBeenCalled();
    expect(githubIssueCommentsClient.create).not.toHaveBeenCalled();
    expect(issueTriageRepository.markPublicationFailed).toHaveBeenCalledWith(
      triage.id,
      expect.any(String),
      expect.stringContaining('summary'),
    );
  });

  it('marks a GitHub API failure without persisting publication confirmation', async () => {
    const { service, issueTriageRepository } = buildService(
      {},
      {},
      {
        list: jest
          .fn()
          .mockRejectedValue(new Error('GitHub API responded with 403')),
      },
    );

    await expect(service.publishIfPending(triage.id)).resolves.toMatchObject({
      status: 'FAILED',
      reason: expect.stringContaining('403'),
    });
    expect(issueTriageRepository.markPublicationFailed).toHaveBeenCalled();
    expect(
      issueTriageRepository.markPublicationPublished,
    ).not.toHaveBeenCalled();
  });

  it('does not create a comment after the publication claim is lost during listing', async () => {
    const { service, issueTriageRepository, githubIssueCommentsClient } =
      buildService(
        {},
        { renewPublicationClaim: jest.fn().mockResolvedValue({ count: 0 }) },
      );

    await expect(service.publishIfPending(triage.id)).rejects.toThrow(
      'Publication claim',
    );
    expect(githubIssueCommentsClient.create).not.toHaveBeenCalled();
    expect(issueTriageRepository.markPublicationFailed).not.toHaveBeenCalled();
  });

  it('marks a created comment as failed when the response does not contain its marker', async () => {
    const { service, issueTriageRepository } = buildService(
      {},
      {},
      {
        create: jest.fn().mockResolvedValue({
          id: 'comment-id',
          htmlUrl: 'https://github.com/equipe/projeto/issues/42#issuecomment-1',
          body: 'comment without the deterministic marker',
          createdAt: '2026-12-22T13:00:00.000Z',
        }),
      },
    );

    await expect(service.publishIfPending(triage.id)).resolves.toMatchObject({
      status: 'FAILED',
      reason: expect.stringContaining('marker'),
    });
    expect(
      issueTriageRepository.markPublicationPublished,
    ).not.toHaveBeenCalled();
    expect(issueTriageRepository.markPublicationFailed).toHaveBeenCalled();
  });

  it('fails closed when an existing comment repeats the deterministic marker', async () => {
    const existing = markedComment('malformed-comment');
    const { service, issueTriageRepository, githubIssueCommentsClient } =
      buildService(
        {},
        {},
        {
          list: jest.fn().mockResolvedValue([
            {
              ...existing,
              body: `${existing.body}\n${existing.body}`,
            },
          ]),
        },
      );

    await expect(service.publishIfPending(triage.id)).resolves.toMatchObject({
      status: 'FAILED',
      reason: expect.stringContaining('exactly once'),
    });
    expect(githubIssueCommentsClient.create).not.toHaveBeenCalled();
    expect(issueTriageRepository.markPublicationFailed).toHaveBeenCalled();
  });

  it('does not hide a failure to persist the publication state', async () => {
    const persistenceError = new Error('database unavailable');
    const { service } = buildService(
      {},
      {
        markPublicationFailed: jest.fn().mockRejectedValue(persistenceError),
      },
      {
        list: jest.fn().mockRejectedValue(new Error('GitHub timeout')),
      },
    );

    await expect(service.publishIfPending(triage.id)).rejects.toThrow(
      'database unavailable',
    );
  });
});
