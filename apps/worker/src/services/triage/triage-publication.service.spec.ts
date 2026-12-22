import { Logger } from '@nestjs/common';
import { PublicationStatus, TriageStatus } from '@prisma/client';
import type {
  GithubIssueComment,
  GithubIssueCommentsClient,
} from '../github/github-issue-comments.client.js';
import type { IssueTriageRepository } from './issue-triage.repository.js';
import {
  PUBLICATION_CLAIM_TTL_MS,
  TriagePublicationService,
  type PublicationResult,
} from './triage-publication.service';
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
      findRecoverablePublicationIds: jest.fn().mockResolvedValue([]),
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

  describe('background publication recovery', () => {
    beforeEach(() => {
      jest.useFakeTimers();
      jest.spyOn(Logger.prototype, 'error').mockImplementation();
    });

    afterEach(() => {
      jest.restoreAllMocks();
      jest.useRealTimers();
    });

    it.each([0, PUBLICATION_CLAIM_TTL_MS + 1])(
      'recovers the original POST after confirmation fails and the worker restarts %i ms later without SQS',
      async (restartDelay) => {
        let claimedAt: Date | undefined;
        const comments: GithubIssueComment[] = [];
        const databaseError = new Error('confirmation unavailable');
        const claimPublication = jest.fn(
          (_id: string, _claimId: string, now: Date) => {
            claimedAt = now;
            return Promise.resolve({ count: 1 });
          },
        );
        const markPublicationPublished = jest
          .fn()
          .mockRejectedValueOnce(databaseError)
          .mockResolvedValue({ count: 1 });
        const { service, issueTriageRepository, githubIssueCommentsClient } =
          buildService(
            {},
            {
              findById: jest.fn(() =>
                Promise.resolve(
                  claimedAt
                    ? {
                        ...triage,
                        publicationStatus: PublicationStatus.PUBLISHING,
                        publicationClaimedAt: claimedAt,
                      }
                    : triage,
                ),
              ),
              findRecoverablePublicationIds: jest.fn((staleBefore: Date) =>
                Promise.resolve(
                  !claimedAt || claimedAt < staleBefore
                    ? [{ id: triage.id }]
                    : [],
                ),
              ),
              claimPublication,
              markPublicationPublished,
            },
            {
              list: jest.fn(() => Promise.resolve(comments)),
              create: jest.fn((_repo: string, _issue: number, body: string) => {
                const created = { ...markedComment('123'), body };
                comments.push(created);
                return Promise.resolve(created);
              }),
            },
          );

        await expect(service.publishIfPending(triage.id)).rejects.toBe(
          databaseError,
        );
        expect(comments).toHaveLength(1);
        expect(claimPublication).toHaveBeenCalledTimes(1);
        await jest.advanceTimersByTimeAsync(restartDelay);

        const restarted = new TriagePublicationService(
          issueTriageRepository,
          githubIssueCommentsClient,
        );
        restarted.onModuleInit();
        await jest.advanceTimersByTimeAsync(0);
        if (restartDelay === 0) {
          await jest.advanceTimersByTimeAsync(PUBLICATION_CLAIM_TTL_MS);
          expect(claimPublication).toHaveBeenCalledTimes(1);
          await jest.advanceTimersByTimeAsync(1);
        }

        expect(claimPublication).toHaveBeenCalledTimes(2);
        const secondClaim = claimPublication.mock.calls[1][1];
        expect(secondClaim).not.toBe(claimPublication.mock.calls[0][1]);
        expect(githubIssueCommentsClient.list).toHaveBeenCalledTimes(2);
        expect(githubIssueCommentsClient.create).toHaveBeenCalledTimes(1);
        expect(markPublicationPublished).toHaveBeenLastCalledWith(
          triage.id,
          secondClaim,
          { commentId: '123', commentUrl: comments[0].htmlUrl },
          expect.any(Date),
        );
        expect(
          issueTriageRepository.markPublicationFailed,
        ).not.toHaveBeenCalled();
        await restarted.onModuleDestroy();
      },
    );

    it('publishes a backfilled triage even if another candidate fails', async () => {
      const { service, issueTriageRepository, githubIssueCommentsClient } =
        buildService(
          {},
          {
            findRecoverablePublicationIds: jest
              .fn()
              .mockResolvedValue([{ id: 'unavailable' }, { id: triage.id }]),
            findById: jest
              .fn()
              .mockRejectedValueOnce(new Error('database unavailable'))
              .mockResolvedValue(triage),
          },
        );

      service.onModuleInit();
      await jest.advanceTimersByTimeAsync(0);

      expect(issueTriageRepository.findById).toHaveBeenCalledWith(triage.id);
      expect(githubIssueCommentsClient.create).toHaveBeenCalledTimes(1);
      expect(
        issueTriageRepository.markPublicationPublished,
      ).toHaveBeenCalledTimes(1);
      expect(
        issueTriageRepository.markPublicationFailed,
      ).not.toHaveBeenCalled();
      await service.onModuleDestroy();
    });

    it('keeps startup available and retries a rejected scan without leaking a rejection', async () => {
      const findRecoverablePublicationIds = jest
        .fn()
        .mockRejectedValueOnce(new Error('database unavailable'))
        .mockResolvedValue([{ id: triage.id }]);
      const { service, githubIssueCommentsClient } = buildService(
        {},
        { findRecoverablePublicationIds },
      );

      service.onModuleInit();
      await jest.advanceTimersByTimeAsync(PUBLICATION_CLAIM_TTL_MS + 1);

      expect(findRecoverablePublicationIds).toHaveBeenCalledTimes(2);
      expect(githubIssueCommentsClient.create).toHaveBeenCalledTimes(1);
      await service.onModuleDestroy();
      await jest.advanceTimersByTimeAsync(2 * PUBLICATION_CLAIM_TTL_MS);
      expect(findRecoverablePublicationIds).toHaveBeenCalledTimes(2);
    });

    it('returns immediately and waits for a bounded batch before paging past failed rows', async () => {
      const firstPage = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id }));
      const findRecoverablePublicationIds = jest
        .fn()
        .mockResolvedValueOnce(firstPage)
        .mockResolvedValueOnce([{ id: 'f' }])
        .mockResolvedValue([]);
      const { service } = buildService({}, { findRecoverablePublicationIds });
      let finish!: (result: PublicationResult) => void;
      const slowAttempt = new Promise<PublicationResult>((resolve) => {
        finish = resolve;
      });
      const publish = jest
        .spyOn(service, 'publishIfPending')
        .mockReturnValueOnce(slowAttempt)
        .mockRejectedValueOnce(new Error('failed to claim'))
        .mockResolvedValue({ status: 'SKIPPED', reason: 'IN_PROGRESS' });

      expect(service.onModuleInit()).toBeUndefined();
      await jest.advanceTimersByTimeAsync(2 * PUBLICATION_CLAIM_TTL_MS);
      expect(findRecoverablePublicationIds).toHaveBeenCalledTimes(1);
      expect(publish).toHaveBeenCalledTimes(5);

      finish({ status: 'SKIPPED', reason: 'IN_PROGRESS' });
      await jest.advanceTimersByTimeAsync(1_000);
      expect(findRecoverablePublicationIds).toHaveBeenNthCalledWith(
        2,
        expect.any(Date),
        5,
        'e',
      );
      expect(publish).toHaveBeenLastCalledWith('f');
      await service.onModuleDestroy();
    });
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

  it('propagates a claim renewal database error for redelivery without posting or marking FAILED', async () => {
    const databaseError = new Error('renewal unavailable');
    const { service, issueTriageRepository, githubIssueCommentsClient } =
      buildService(
        {},
        { renewPublicationClaim: jest.fn().mockRejectedValue(databaseError) },
      );

    await expect(service.publishIfPending(triage.id)).rejects.toBe(
      databaseError,
    );
    expect(githubIssueCommentsClient.list).toHaveBeenCalledTimes(1);
    expect(githubIssueCommentsClient.create).not.toHaveBeenCalled();
    expect(issueTriageRepository.markPublicationFailed).not.toHaveBeenCalled();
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
