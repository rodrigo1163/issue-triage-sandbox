import { Injectable, Logger } from '@nestjs/common';
import type { Message } from '@aws-sdk/client-sqs';
import { SqsConsumerEventHandler, SqsMessageHandler } from '@ssut/nestjs-sqs';
import z from 'zod';
import { ISSUE_TRIAGE_QUEUE_NAME } from './sqs-queue.constants';
import {
  HumanReviewReason,
  TriageCategory,
  TriageStatus,
} from '@prisma/client';
import { IssueTriageRepository } from '../triage/issue-triage.repository.js';
import { ProjectCatalogService } from '../catalog/project-catalog.service.js';
import { TriageGraphService } from '../../graph/triage-graph.service.js';
import type { AnalysisResult } from '../../graph/analysis/analysis-schemas.js';
import { TriagePublicationService } from '../triage/triage-publication.service.js';

const issueCreatedMessageSchema = z.object({
  eventId: z.string().min(1),
  type: z.literal('issue.created'),
  occurredAt: z.iso.datetime(),
  data: z.object({
    repository: z.string().min(1),
    issueNumber: z.number().int().positive(),
    title: z.string().min(1),
    description: z.string().nullable(),
    missingInformation: z.array(z.literal('description')),
  }),
});

type IssueCreatedMessage = z.infer<typeof issueCreatedMessageSchema>;

@Injectable()
export class SqsConsumerService {
  private readonly logger = new Logger(SqsConsumerService.name);

  constructor(
    private readonly issueTriageRepository: IssueTriageRepository,
    private readonly projectCatalogService: ProjectCatalogService,
    private readonly triageGraphService: TriageGraphService,
    private readonly triagePublicationService: TriagePublicationService,
  ) {}

  @SqsMessageHandler(ISSUE_TRIAGE_QUEUE_NAME, false)
  async handleMessage(message: Message): Promise<Message> {
    if (!message.Body) {
      throw new Error('SQS message body is empty');
    }

    const event = this.parseMessage(message.Body);
    this.logger.log(`Mensagem recebida do SQS: ${event.eventId}`);

    await this.processIssueCreated(event);

    return message;
  }

  @SqsConsumerEventHandler(ISSUE_TRIAGE_QUEUE_NAME, 'processing_error')
  handleProcessingError(error: Error, message: Message): void {
    this.logger.error(
      `Failed to process SQS message ${message.MessageId ?? 'unknown'}: ${error.message}`,
      error.stack,
    );
  }

  @SqsConsumerEventHandler(ISSUE_TRIAGE_QUEUE_NAME, 'error')
  handleConsumerError(error: Error): void {
    this.logger.error(`SQS consumer error: ${error.message}`, error.stack);
  }

  private parseMessage(body: string): IssueCreatedMessage {
    let payload: unknown;

    try {
      payload = JSON.parse(body);
    } catch {
      throw new Error('SQS message body is not valid JSON');
    }

    return issueCreatedMessageSchema.parse(payload);
  }

  private async processIssueCreated(event: IssueCreatedMessage): Promise<void> {
    const triage = await this.issueTriageRepository.findByEventId(
      event.eventId,
    );

    if (!triage) {
      throw new Error(`Triage not found for event ${event.eventId}`);
    }

    if (triage.status === TriageStatus.HUMAN_REVIEW) {
      this.logger.log(
        `Triage already finalized for ${triage.repository}#${triage.issueNumber}: ${triage.status}`,
      );
      return;
    }

    if (triage.status === TriageStatus.ANALYZED) {
      await this.publishTriage(triage);
      return;
    }

    if (triage.status !== TriageStatus.QUEUED) {
      throw new Error(
        `Triage ${triage.id} is not ready for processing: ${triage.status}`,
      );
    }

    if (!triage.description?.trim()) {
      await this.persistHumanReview(
        triage.id,
        HumanReviewReason.MISSING_DESCRIPTION,
        triage.eventId,
      );
      this.logger.warn(
        `Human review required for ${triage.repository}#${triage.issueNumber}: missing description`,
      );
      return;
    }

    const project = await this.projectCatalogService.findByRepository(
      triage.repository,
    );

    if (!project) {
      await this.persistHumanReview(
        triage.id,
        HumanReviewReason.UNKNOWN_REPOSITORY,
        triage.eventId,
      );
      this.logger.warn(
        `Human review required for ${triage.repository}#${triage.issueNumber}: repository not found in catalog`,
      );
      return;
    }

    this.logger.log(
      `Project context loaded for ${triage.repository}#${triage.issueNumber}: ${project.responsibles.join(', ')}`,
    );

    const analysis = await this.triageGraphService.analyze({
      issue: {
        repository: triage.repository,
        issueNumber: triage.issueNumber,
        title: triage.title,
        description: triage.description,
      },
    });

    if (analysis.failureKind === 'OPERATIONAL_FAILURE') {
      throw new Error(`Triage graph failed: ${analysis.error}`);
    }

    const invalidSpecialistResult =
      analysis.analysisDecision === 'INVALID_SPECIALIST_RESULT' &&
      (analysis.intent === 'BUG' || analysis.intent === 'IMPROVEMENT');

    if (
      analysis.failureKind === 'INVALID_RESPONSE' &&
      !invalidSpecialistResult
    ) {
      await this.persistHumanReview(
        triage.id,
        HumanReviewReason.INVALID_SPECIALIST_RESULT,
        triage.eventId,
        {
          analysisError: this.shortAnalysisError(analysis.error),
        },
      );
      this.logger.warn(
        `Invalid AI response sent to human review for ${triage.repository}#${triage.issueNumber}`,
      );
      return;
    }

    if (analysis.error && !invalidSpecialistResult) {
      throw new Error(`Triage graph failed: ${analysis.error}`);
    }

    if (!analysis.intent) {
      await this.persistHumanReview(
        triage.id,
        HumanReviewReason.INVALID_SPECIALIST_RESULT,
        triage.eventId,
        {
          analysisError: 'Triage graph did not return an intent',
        },
      );
      return;
    }

    if (analysis.intent === 'HUMAN_REVIEW') {
      await this.persistHumanReview(
        triage.id,
        HumanReviewReason.INSUFFICIENT_INFORMATION,
        triage.eventId,
        { missingInformation: analysis.missingInformation },
      );
      this.logger.warn(
        `Human review required for ${triage.repository}#${triage.issueNumber}: ${analysis.reason}`,
      );
      return;
    }

    if (analysis.intent === 'QUESTION') {
      const reason = analysis.missingInformation.length
        ? HumanReviewReason.INSUFFICIENT_INFORMATION
        : HumanReviewReason.QUESTION_REQUIRES_REVIEW;

      await this.persistHumanReview(triage.id, reason, triage.eventId, {
        category: TriageCategory.QUESTION,
        missingInformation: analysis.missingInformation,
      });
      this.logger.log(
        `Question routed to human review for ${triage.repository}#${triage.issueNumber}: ${analysis.reason}`,
      );
      return;
    }

    if (analysis.analysisDecision === 'ANALYZED' && analysis.analysisResult) {
      const expectedCategory =
        analysis.intent === 'BUG'
          ? TriageCategory.BUG
          : TriageCategory.IMPROVEMENT;

      if (analysis.analysisResult.category !== expectedCategory) {
        await this.persistHumanReview(
          triage.id,
          HumanReviewReason.INVALID_SPECIALIST_RESULT,
          triage.eventId,
          {
            category: expectedCategory,
            missingInformation: analysis.missingInformation,
            analysisError:
              'Analysis category does not match the selected route',
          },
        );
        return;
      }

      const shouldPublish = await this.persistAnalyzed(
        triage.id,
        triage.eventId,
        analysis.analysisResult,
      );
      this.logger.log(
        `Issue analysis persisted for ${triage.repository}#${triage.issueNumber}: ${analysis.intent}`,
      );
      if (shouldPublish) {
        await this.publishTriage(triage);
      }
      return;
    }

    if (analysis.analysisDecision === 'INSUFFICIENT_INFORMATION') {
      await this.persistHumanReview(
        triage.id,
        HumanReviewReason.INSUFFICIENT_INFORMATION,
        triage.eventId,
        {
          category:
            analysis.intent === 'BUG'
              ? TriageCategory.BUG
              : TriageCategory.IMPROVEMENT,
          missingInformation: analysis.missingInformation,
        },
      );
      return;
    }

    await this.persistHumanReview(
      triage.id,
      HumanReviewReason.INVALID_SPECIALIST_RESULT,
      triage.eventId,
      {
        category:
          analysis.intent === 'BUG'
            ? TriageCategory.BUG
            : TriageCategory.IMPROVEMENT,
        missingInformation: analysis.missingInformation,
        analysisError: this.shortAnalysisError(
          analysis.analysisError ??
            'Specialist analysis did not return a decision',
        ),
      },
    );
    this.logger.warn(
      `Specialist result sent to human review for ${triage.repository}#${triage.issueNumber}`,
    );
  }

  private async persistAnalyzed(
    id: string,
    eventId: string,
    result: AnalysisResult,
  ): Promise<boolean> {
    const transition = await this.issueTriageRepository.markAnalyzed(
      id,
      result,
    );
    if (transition.count > 0) {
      return true;
    }

    const current = await this.issueTriageRepository.findByEventId(eventId);
    if (current?.status === TriageStatus.ANALYZED) {
      this.logger.log(
        `Triage was finalized concurrently for ${current.repository}#${current.issueNumber}`,
      );
      return true;
    }

    if (current?.status === TriageStatus.HUMAN_REVIEW) {
      this.logger.log(
        `Triage was finalized concurrently for ${current.repository}#${current.issueNumber}`,
      );
      return false;
    }

    throw new Error(`Could not finalize triage for event ${eventId}`);
  }

  private async publishTriage(triage: {
    id: string;
    repository: string;
    issueNumber: number;
  }): Promise<void> {
    const result = await this.triagePublicationService.publishIfPending(
      triage.id,
    );

    if (result.status === 'FAILED') {
      const reason = this.publicationFailureCode(result.reason);
      this.logger.warn(
        `Triage publication for ${triage.repository}#${triage.issueNumber}: publicationStatus=FAILED reason=${reason}`,
      );
      return;
    }

    if (result.status === 'PUBLISHED') {
      this.logger.log(
        `Triage publication for ${triage.repository}#${triage.issueNumber}: publicationStatus=PUBLISHED githubCommentId=${result.commentId}`,
      );
      return;
    }

    if (result.reason === 'IN_PROGRESS') {
      throw new Error(
        `Triage publication is already in progress for ${triage.repository}#${triage.issueNumber}; retry the SQS message`,
      );
    }

    this.logger.log(
      `Triage publication for ${triage.repository}#${triage.issueNumber}: publicationStatus=${result.reason}`,
    );
  }

  private publicationFailureCode(reason: string): string {
    const [description] = reason.split(':', 1);
    const status = /^GitHub API responded with ([345]\d{2})$/.exec(description);
    if (status) return `GITHUB_HTTP_${status[1]}`;

    switch (description) {
      case 'GitHub API returned invalid JSON':
        return 'INVALID_JSON';
      case 'GitHub API returned an invalid comment response':
      case 'GitHub API returned an invalid comments response':
        return 'INVALID_SCHEMA';
      case 'GitHub request failed':
        return 'TRANSPORT_ERROR';
      case 'GitHub comment must contain the triage marker exactly once':
        return 'INVALID_MARKER';
      default:
        return 'UNKNOWN';
    }
  }

  private async persistHumanReview(
    id: string,
    reason: HumanReviewReason,
    eventId: string,
    details: Parameters<IssueTriageRepository['markHumanReview']>[2] = {},
  ): Promise<void> {
    const transition = Object.keys(details).length
      ? await this.issueTriageRepository.markHumanReview(id, reason, details)
      : await this.issueTriageRepository.markHumanReview(id, reason);
    if (transition.count > 0) {
      return;
    }

    await this.handleLostTransition(eventId);
  }

  private async handleLostTransition(eventId: string): Promise<void> {
    const current = await this.issueTriageRepository.findByEventId(eventId);
    if (current?.status === TriageStatus.HUMAN_REVIEW) {
      this.logger.log(
        `Triage was finalized concurrently for ${current.repository}#${current.issueNumber}`,
      );
      return;
    }

    if (current?.status === TriageStatus.ANALYZED) {
      await this.publishTriage(current);
      return;
    }

    throw new Error(`Could not finalize triage for event ${eventId}`);
  }

  private shortAnalysisError(error: string | undefined): string {
    const normalized = (error ?? 'Invalid specialist result')
      .replace(/\s+/g, ' ')
      .trim();
    return (normalized || 'Invalid specialist result').slice(0, 500);
  }
}
