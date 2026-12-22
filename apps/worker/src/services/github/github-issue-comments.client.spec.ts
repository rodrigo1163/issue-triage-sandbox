import { GithubIssueCommentsHttpClient } from './github-issue-comments.client';
import type { EnvService } from '../../env/env.service.js';

jest.mock(
  '../../env/env.service.js',
  () => ({ EnvService: class EnvService {} }),
  { virtual: true },
);

describe('GithubIssueCommentsHttpClient', () => {
  const token = 'test-token';
  const apiUrl = 'https://api.github.com';
  let fetchMock: jest.SpiedFunction<typeof fetch>;
  let client: GithubIssueCommentsHttpClient;

  function response(body: unknown, status = 200): Response {
    return {
      ok: status >= 200 && status < 300,
      status,
      json: jest.fn().mockResolvedValue(body),
      text: jest
        .fn()
        .mockResolvedValue(
          typeof body === 'string' ? body : JSON.stringify(body),
        ),
    } as unknown as Response;
  }

  function comment(id: number) {
    return {
      id,
      html_url: `https://github.com/equipe/projeto/issues/42#issuecomment-${id}`,
      body: `comment-${id}`,
      created_at: '2026-12-22T13:00:00.000Z',
    };
  }

  beforeEach(() => {
    fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(response(comment(1)));
    const env = {
      get: jest.fn((key: string) => {
        if (key === 'GITHUB_TOKEN') return token;
        if (key === 'GITHUB_API_URL') return apiUrl;
        throw new Error(`unexpected env key ${key}`);
      }),
    } as unknown as EnvService;
    client = new GithubIssueCommentsHttpClient(env);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('lists all issue comments with pagination', async () => {
    const firstPage = Array.from({ length: 100 }, (_, index) =>
      comment(index + 1),
    );
    const secondPage = Array.from({ length: 100 }, (_, index) =>
      comment(index + 101),
    );
    fetchMock
      .mockResolvedValueOnce(response(firstPage))
      .mockResolvedValueOnce(response(secondPage))
      .mockResolvedValueOnce(response([]));

    const comments = await client.list('equipe/projeto', 42);

    expect(comments).toHaveLength(200);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      `${apiUrl}/repos/equipe/projeto/issues/42/comments?per_page=100&page=1`,
      expect.objectContaining({ method: 'GET' }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      `${apiUrl}/repos/equipe/projeto/issues/42/comments?per_page=100&page=2`,
      expect.objectContaining({ method: 'GET' }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      `${apiUrl}/repos/equipe/projeto/issues/42/comments?per_page=100&page=3`,
      expect.objectContaining({ method: 'GET' }),
    );
  });

  it('creates a comment with the expected endpoint and body', async () => {
    fetchMock.mockResolvedValueOnce(response(comment(123)));

    await client.create('equipe/projeto', 42, 'triage body');

    expect(fetchMock).toHaveBeenCalledWith(
      `${apiUrl}/repos/equipe/projeto/issues/42/comments`,
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ body: 'triage body' }),
      }),
    );
  });

  it('sends bearer authentication and pinned GitHub headers', async () => {
    fetchMock.mockResolvedValueOnce(response(comment(123)));

    await client.create('equipe/projeto', 42, 'triage body');

    const [, options] = fetchMock.mock.calls[0];
    expect(options).toEqual(
      expect.objectContaining({
        method: 'POST',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: 'Bearer test-token',
          'X-GitHub-Api-Version': '2026-03-10',
          'Content-Type': 'application/json',
        },
      }),
    );
  });

  it('normalizes a successful GitHub comment', async () => {
    fetchMock.mockResolvedValueOnce(
      response({
        id: 123,
        html_url:
          'https://github.com/equipe/projeto/issues/42#issuecomment-123',
        body: 'triage body',
        created_at: '2026-12-22T13:00:00.000Z',
      }),
    );

    await expect(
      client.create('equipe/projeto', 42, 'triage body'),
    ).resolves.toEqual({
      id: '123',
      htmlUrl: 'https://github.com/equipe/projeto/issues/42#issuecomment-123',
      body: 'triage body',
      createdAt: '2026-12-22T13:00:00.000Z',
    });
  });

  it.each([401, 403, 404, 500])(
    'throws a bounded error for non-2xx responses (%s)',
    async (status) => {
      fetchMock.mockResolvedValueOnce(
        response(`request failed with ${token} ${'x'.repeat(600)}`, status),
      );

      let error: unknown;
      try {
        await client.create('equipe/projeto', 42, 'triage body');
      } catch (reason) {
        error = reason;
      }

      expect(error).toBeInstanceOf(Error);
      if (!(error instanceof Error)) {
        return;
      }
      expect(error.message).not.toContain(token);
      expect(error.message.length).toBeLessThanOrEqual(500);
    },
  );

  it('reports only the HTTP status for a short GitHub error body', async () => {
    const failedResponse = response({ message: 'private repo details' }, 403);
    fetchMock.mockResolvedValueOnce(failedResponse);

    await expect(client.list('equipe/projeto', 42)).rejects.toThrow(
      /^GitHub API responded with 403$/,
    );
    expect(failedResponse.text).not.toHaveBeenCalled();
    expect(failedResponse.json).not.toHaveBeenCalled();
  });

  it('omits response excerpts from JSON parser errors', async () => {
    fetchMock.mockResolvedValueOnce(new Response('private repo details'));

    await expect(client.list('equipe/projeto', 42)).rejects.toThrow(
      /^GitHub API returned invalid JSON$/,
    );
  });

  it('redacts the token and bounds transport errors', async () => {
    fetchMock.mockRejectedValueOnce(
      new Error(`connection failed with ${token} ${'x'.repeat(600)}`),
    );

    await expect(
      client.create('equipe/projeto', 42, 'triage body'),
    ).rejects.toThrow(new RegExp(`^(?!.*${token}).{1,500}$`));
  });

  it('rejects a repository that is not owner/name', async () => {
    for (const repository of [
      'equipe',
      'equipe/',
      '/projeto',
      'equipe/projeto/outro',
    ]) {
      await expect(client.list(repository, 42)).rejects.toThrow();
    }

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a malformed successful GitHub comment response', async () => {
    const malformed = { ...comment(123), html_url: 'not-a-url' };
    fetchMock
      .mockResolvedValueOnce(response(malformed))
      .mockResolvedValueOnce(response([malformed]));

    await expect(
      client.create('equipe/projeto', 42, 'triage body'),
    ).rejects.toThrow(/^GitHub API returned an invalid comment response$/);
    await expect(client.list('equipe/projeto', 42)).rejects.toThrow(
      /^GitHub API returned an invalid comments response$/,
    );
  });

  it.each([
    {
      id: '   ',
      html_url: 'https://github.com/equipe/projeto/issues/42#issuecomment-123',
    },
    { id: 123, html_url: 'mailto:leak@example.com' },
  ])(
    'rejects an unsafe successful GitHub comment response',
    async (payload) => {
      fetchMock.mockResolvedValueOnce(
        response({
          ...payload,
          body: 'triage body',
          created_at: '2026-12-22T13:00:00.000Z',
        }),
      );

      await expect(
        client.create('equipe/projeto', 42, 'triage body'),
      ).rejects.toThrow();
    },
  );
});
