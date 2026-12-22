import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { PublicationStatus, TriageStatus } from '@prisma/client';
import {
  GithubIssueCommentsClient,
  type GithubIssueComment,
} from '../github/github-issue-comments.client.js';
import { IssueTriageRepository } from './issue-triage.repository.js';
import { renderTriageComment } from './triage-comment-renderer.js';

export const PUBLICATION_CLAIM_TTL_MS = 60_000;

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
        | 'NOT_REQUIRED'
        | 'ALREADY_PUBLISHED'
        | 'ALREADY_FAILED'
        | 'IN_PROGRESS';
    }
  | {
      status: 'FAILED';
      reason: string;
    };

@Injectable()
export class TriagePublicationService {
  constructor(
    private readonly issueTriageRepository: IssueTriageRepository,
    private readonly githubIssueCommentsClient: GithubIssueCommentsClient,
  ) {}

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

    let comment: GithubIssueComment;
    let duplicate = false;
    try {
      const category = triage.category;
      if (!category) {
        throw new Error('category must be a non-empty value');
      }

      const rendered = renderTriageComment({
        triageId: triage.id,
        category,
        summary: triage.summary,
        nextStep: triage.nextStep,
      });
      const comments = await this.githubIssueCommentsClient.list(
        triage.repository,
        triage.issueNumber,
      );
      const existing = comments.find((candidate) =>
        candidate.body.includes(rendered.marker),
      );

      if (existing) {
        comment = existing;
        duplicate = true;
      } else {
        comment = await this.githubIssueCommentsClient.create(
          triage.repository,
          triage.issueNumber,
          rendered.body,
        );
      }
    } catch (error) {
      return this.persistFailureOrThrow(triage.id, claimId, error);
    }

    const persisted =
      await this.issueTriageRepository.markPublicationPublished(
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
      if (current?.publicationStatus === PublicationStatus.PUBLISHED) {
        return {
          status: 'PUBLISHED',
          commentId: comment.id,
          commentUrl: comment.htmlUrl,
          duplicate,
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
      throw new Error(`Could not persist publication failure for triage ${triageId}`);
    }

    return { status: 'FAILED', reason };
  }

  private normalizedError(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    return message.replace(/\s+/g, ' ').trim().slice(0, 500);
  }
}
