import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module.js';
import { GithubModule } from '../github/github.module.js';
import { IssueTriageRepository } from './issue-triage.repository.js';
import { TriagePublicationService } from './triage-publication.service.js';

@Module({
  imports: [PrismaModule, GithubModule],
  providers: [IssueTriageRepository, TriagePublicationService],
  exports: [IssueTriageRepository, TriagePublicationService],
})
export class IssueTriageModule {}
