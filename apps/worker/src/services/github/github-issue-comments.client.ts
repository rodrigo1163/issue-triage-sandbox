import { Injectable } from '@nestjs/common';
import z from 'zod';
import { EnvService } from '../../env/env.service.js';

export const PUBLICATION_REQUEST_TIMEOUT_MS = 10_000;

export type GithubIssueComment = {
  id: string;
  htmlUrl: string;
  body: string;
  createdAt: string;
};

export abstract class GithubIssueCommentsClient {
  abstract list(
    repository: string,
    issueNumber: number,
  ): Promise<readonly GithubIssueComment[]>;

  abstract create(
    repository: string,
    issueNumber: number,
    body: string,
  ): Promise<GithubIssueComment>;
}

const githubIssueCommentSchema = z.object({
  id: z.union([
    z
      .string()
      .trim()
      .regex(/^[1-9]\d*$/),
    z.number().int().positive(),
  ]),
  html_url: z.url({ protocol: /^https?$/ }),
  body: z.string(),
  created_at: z.iso.datetime(),
});

const githubIssueCommentsSchema = z.array(githubIssueCommentSchema);

class GithubIssueCommentsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GithubIssueCommentsError';
  }
}

@Injectable()
export class GithubIssueCommentsHttpClient extends GithubIssueCommentsClient {
  constructor(private readonly env: EnvService) {
    super();
  }

  async list(
    repository: string,
    issueNumber: number,
  ): Promise<readonly GithubIssueComment[]> {
    const repositoryPath = this.repositoryPath(repository, issueNumber);
    const comments: GithubIssueComment[] = [];
    let page = 1;

    while (true) {
      const payload = await this.request(
        `${repositoryPath}/comments?per_page=100&page=${page}`,
        { method: 'GET' },
      );
      const pageComments = this.parseComments(payload);
      comments.push(...pageComments);

      if (pageComments.length < 100) {
        return comments;
      }

      page += 1;
    }
  }

  async create(
    repository: string,
    issueNumber: number,
    body: string,
  ): Promise<GithubIssueComment> {
    const repositoryPath = this.repositoryPath(repository, issueNumber);
    const payload = await this.request(`${repositoryPath}/comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body }),
    });

    return this.parseComment(payload);
  }

  private repositoryPath(repository: string, issueNumber: number): string {
    const parts = repository.split('/');
    if (parts.length !== 2 || parts.some((part) => !part)) {
      throw new GithubIssueCommentsError(
        'GitHub repository must use the owner/name format',
      );
    }

    if (!Number.isInteger(issueNumber) || issueNumber < 1) {
      throw new GithubIssueCommentsError(
        'GitHub issue number must be a positive integer',
      );
    }

    const [owner, name] = parts;
    return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues/${issueNumber}`;
  }

  private async request(path: string, init: RequestInit): Promise<unknown> {
    const apiUrl = this.env.get('GITHUB_API_URL').replace(/\/+$/, '');
    const token = this.env.get('GITHUB_TOKEN');
    const headers = {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2026-03-10',
      ...(init.headers ?? {}),
    };

    let response: Response;
    try {
      response = await fetch(`${apiUrl}${path}`, {
        ...init,
        headers,
        signal: AbortSignal.timeout(PUBLICATION_REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      throw new GithubIssueCommentsError(
        this.boundedError(
          `GitHub request failed: ${this.errorMessage(error)}`,
          token,
        ),
      );
    }

    if (!response.ok) {
      let responseText: string;
      try {
        responseText = await response.text();
      } catch (error) {
        responseText = this.errorMessage(error);
      }
      throw new GithubIssueCommentsError(
        this.boundedError(
          `GitHub API responded with ${response.status}: ${responseText}`,
          token,
        ),
      );
    }

    try {
      return await response.json();
    } catch (error) {
      throw new GithubIssueCommentsError(
        this.boundedError(
          `GitHub API returned invalid JSON: ${this.errorMessage(error)}`,
          token,
        ),
      );
    }
  }

  private parseComments(payload: unknown): GithubIssueComment[] {
    try {
      return githubIssueCommentsSchema
        .parse(payload)
        .map((comment) => this.normalizeComment(comment));
    } catch (error) {
      throw new GithubIssueCommentsError(
        this.boundedError(
          `GitHub API returned an invalid comments response: ${this.errorMessage(error)}`,
          this.env.get('GITHUB_TOKEN'),
        ),
      );
    }
  }

  private parseComment(payload: unknown): GithubIssueComment {
    try {
      return this.normalizeComment(githubIssueCommentSchema.parse(payload));
    } catch (error) {
      throw new GithubIssueCommentsError(
        this.boundedError(
          `GitHub API returned an invalid comment response: ${this.errorMessage(error)}`,
          this.env.get('GITHUB_TOKEN'),
        ),
      );
    }
  }

  private normalizeComment(
    comment: z.infer<typeof githubIssueCommentSchema>,
  ): GithubIssueComment {
    const id = String(comment.id).trim();
    const token = this.env.get('GITHUB_TOKEN');
    if (id.includes(token) || comment.html_url.includes(token)) {
      throw new Error('GitHub API returned a comment containing the token');
    }

    return {
      id,
      htmlUrl: comment.html_url,
      body: comment.body,
      createdAt: comment.created_at,
    };
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  private boundedError(message: string, token: string): string {
    const sanitized = message.replaceAll(token, '[REDACTED]');
    return sanitized.replace(/\s+/g, ' ').trim().slice(0, 500);
  }
}
