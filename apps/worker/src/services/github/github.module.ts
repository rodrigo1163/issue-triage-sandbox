import { Module } from '@nestjs/common';
import { EnvModule } from '../../env/env.module.js';
import {
  GithubIssueCommentsClient,
  GithubIssueCommentsHttpClient,
} from './github-issue-comments.client.js';

@Module({
  imports: [EnvModule],
  providers: [
    {
      provide: GithubIssueCommentsClient,
      useClass: GithubIssueCommentsHttpClient,
    },
  ],
  exports: [GithubIssueCommentsClient],
})
export class GithubModule {}
