import { randomUUID } from 'node:crypto';
import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { PublicationStatus, TriageStatus } from '@prisma/client';
import {
  GithubIssueCommentsClient,
  type GithubIssueComment,
} from '../github/github-issue-comments.client.js';
import { IssueTriageRepository } from './issue-triage.repository.js';
import { renderTriageComment } from './triage-comment-renderer.js';

export const PUBLICATION_CLAIM_TTL_MS = 60_000;
const RECOVERY_BATCH_SIZE = 5;
const RECOVERY_BATCH_DELAY_MS = 1_000;
// A lease is reclaimable only when strictly older than the TTL.
const RECOVERY_SCAN_DELAY_MS = PUBLICATION_CLAIM_TTL_MS + 1;

export type PublicationResult =
  | {
      status: 'PUBLISHED';
      commentId: string;
      commentUrl: string;
      duplicate: boolean;
    }
  | {
      status: 'SKIPPED';
      reason:
        'NOT_REQUIRED' | 'ALREADY_PUBLISHED' | 'ALREADY_FAILED' | 'IN_PROGRESS';
    }
  | {
      status: 'FAILED';
      reason: string;
    };

class PublicationClaimLostError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PublicationClaimLostError';
  }
}

@Injectable()
export class TriagePublicationService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TriagePublicationService.name);
  private recoveryTimer?: NodeJS.Timeout;
  private recovery?: Promise<void>;
  private stopping = false;

  constructor(
    private readonly issueTriageRepository: IssueTriageRepository,
    private readonly githubIssueCommentsClient: GithubIssueCommentsClient,
  ) {}

  onModuleInit(): void {
    this.startRecovery();
  }

  onModuleDestroy(): Promise<void> | undefined {
    this.stopping = true;
    clearTimeout(this.recoveryTimer);
    return this.recovery;
  }

  private startRecovery(afterId?: string): void {
    this.recovery = this.recoverBatch(afterId).catch(() => {
      this.logger.error('Could not scan triages for publication recovery');
      this.scheduleRecovery();
    });
  }

  private scheduleRecovery(afterId?: string): void {
    if (this.stopping) return;

    this.recoveryTimer = setTimeout(
      () => this.startRecovery(afterId),
      afterId ? RECOVERY_BATCH_DELAY_MS : RECOVERY_SCAN_DELAY_MS,
    );
    this.recoveryTimer.unref();
  }

  private async recoverBatch(afterId?: string): Promise<void> {
    const candidates =
      await this.issueTriageRepository.findRecoverablePublicationIds(
        new Date(Date.now() - PUBLICATION_CLAIM_TTL_MS),
        RECOVERY_BATCH_SIZE,
        afterId,
      );
    if (this.stopping) return;

    await Promise.all(
      candidates.map(async ({ id }) => {
        try {
          await this.publishIfPending(id);
        } catch {
          this.logger.error(`Could not recover publication for triage ${id}`);
        }
      }),
    );

    // Move past failed rows too. A new scan revisits them and expired leases.
    this.scheduleRecovery(
      candidates.length === RECOVERY_BATCH_SIZE
        ? candidates.at(-1)?.id
        : undefined,
    );
  }

  async publishIfPending(triageId: string): Promise<PublicationResult> {
    const triage = await this.issueTriageRepository.findById(triageId);
    if (!triage) {
      throw new Error(`Triage not found: ${triageId}`);
    }

    if (
      triage.status !== TriageStatus.ANALYZED ||
      triage.publicationStatus === PublicationStatus.NOT_REQUIRED
    ) {
      return { status: 'SKIPPED', reason: 'NOT_REQUIRED' };
    }

    if (triage.publicationStatus === PublicationStatus.PUBLISHED) {
      return { status: 'SKIPPED', reason: 'ALREADY_PUBLISHED' };
    }

    if (triage.publicationStatus === PublicationStatus.FAILED) {
      return { status: 'SKIPPED', reason: 'ALREADY_FAILED' };
    }

    const now = new Date();
    const staleBefore = new Date(now.getTime() - PUBLICATION_CLAIM_TTL_MS);
    if (
      triage.publicationStatus === PublicationStatus.PUBLISHING &&
      (!triage.publicationClaimedAt ||
        triage.publicationClaimedAt >= staleBefore)
    ) {
      return { status: 'SKIPPED', reason: 'IN_PROGRESS' };
    }

    const claimId = randomUUID();
    const claim = await this.issueTriageRepository.claimPublication(
      triage.id,
      claimId,
      now,
      staleBefore,
    );
    if (claim.count === 0) {
      return { status: 'SKIPPED', reason: 'IN_PROGRESS' };
    }

    let comment: GithubIssueComment | undefined;
    let rendered: ReturnType<typeof renderTriageComment>;
    try {
      const category = triage.category;
      if (!category) {
        throw new Error('category must be a non-empty value');
      }

      rendered = renderTriageComment({
        triageId: triage.id,
        category,
        summary: triage.summary,
        nextStep: triage.nextStep,
      });
      const comments = await this.githubIssueCommentsClient.list(
        triage.repository,
        triage.issueNumber,
      );
      comment = comments.find((candidate) =>
        candidate.body.includes(rendered.marker),
      );
    } catch (error) {
      return this.persistFailureOrThrow(triage.id, claimId, error);
    }

    const duplicate = comment !== undefined;
    if (!comment) {
      const renewed = await this.issueTriageRepository.renewPublicationClaim(
        triage.id,
        claimId,
        new Date(),
      );
      if (renewed.count === 0) {
        throw new PublicationClaimLostError(
          `Publication claim lost before creating a GitHub comment for triage ${triage.id}`,
        );
      }

      try {
        comment = await this.githubIssueCommentsClient.create(
          triage.repository,
          triage.issueNumber,
          rendered.body,
        );
      } catch (error) {
        return this.persistFailureOrThrow(triage.id, claimId, error);
      }
    }

    if (this.countMarkerOccurrences(comment.body, rendered.marker) !== 1) {
      return this.persistFailureOrThrow(
        triage.id,
        claimId,
        new Error('GitHub comment must contain the triage marker exactly once'),
      );
    }

    const persisted = await this.issueTriageRepository.markPublicationPublished(
      triage.id,
      claimId,
      {
        commentId: comment.id,
        commentUrl: comment.htmlUrl,
      },
      new Date(),
    );

    if (persisted.count === 0) {
      const current = await this.issueTriageRepository.findById(triage.id);
      if (
        current?.publicationStatus === PublicationStatus.PUBLISHED &&
        current.githubCommentId &&
        current.githubCommentUrl
      ) {
        return {
          status: 'PUBLISHED',
          commentId: current.githubCommentId,
          commentUrl: current.githubCommentUrl,
          duplicate: true,
        };
      }

      throw new Error(
        `Could not persist publication confirmation for triage ${triage.id}`,
      );
    }

    return {
      status: 'PUBLISHED',
      commentId: comment.id,
      commentUrl: comment.htmlUrl,
      duplicate,
    };
  }

  private async persistFailureOrThrow(
    triageId: string,
    claimId: string,
    error: unknown,
  ): Promise<PublicationResult> {
    const reason = this.normalizedError(error);
    const persisted = await this.issueTriageRepository.markPublicationFailed(
      triageId,
      claimId,
      reason,
    );
    if (persisted.count === 0) {
      throw new Error(
        `Could not persist publication failure for triage ${triageId}`,
      );
    }

    return { status: 'FAILED', reason };
  }

  private normalizedError(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    return message.replace(/\s+/g, ' ').trim().slice(0, 500);
  }

  private countMarkerOccurrences(body: string, marker: string): number {
    return body.split(marker).length - 1;
  }
}
