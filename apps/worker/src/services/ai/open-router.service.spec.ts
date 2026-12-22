import type { StructuredToolInterface } from '@langchain/core/tools';
import { createAgent } from 'langchain';
import z from 'zod';
import { OpenRouterService } from './open-router.service';
import type { EnvService } from '../../env/env.service.js';

const mockAgentInvoke = jest.fn();

jest.mock('langchain', () => ({
  createAgent: jest.fn(),
}));

jest.mock('@langchain/openai', () => ({
  ChatOpenAI: jest.fn().mockImplementation(() => ({
    model: 'mock-chat-model',
  })),
}));

jest.mock(
  '../../env/env.service.js',
  () => ({ EnvService: class EnvService {} }),
  {
    virtual: true,
  },
);

const outputSchema = z.object({
  intent: z.literal('BUG'),
  reason: z.string(),
  missingInformation: z.array(z.string()),
});

const catalogTool = {
  name: 'get_project_catalog',
} as unknown as StructuredToolInterface;

const mockCreateAgent = jest.mocked(createAgent);

describe('OpenRouterService agent execution', () => {
  const env = {
    get: jest.fn((key: string) => {
      const values = {
        OPENROUTER_API_KEY: 'test-key',
        OPENROUTER_MODEL: 'test-model',
      };

      return values[key as keyof typeof values];
    }),
  } as unknown as EnvService;

  beforeEach(() => {
    jest.clearAllMocks();
    mockCreateAgent.mockReturnValue({ invoke: mockAgentInvoke } as never);
  });

  it('creates one agent with the approved tools and structured response strategy', async () => {
    mockAgentInvoke.mockResolvedValue({
      structuredResponse: {
        intent: 'BUG',
        reason: 'há falha descrita',
        missingInformation: [],
      },
      messages: [
        {
          type: 'tool',
          name: 'get_project_catalog',
          content: '{"found":true}',
        },
      ],
    });
    const service = new OpenRouterService(env);

    const result = await service.generateStructured(
      'system',
      'user',
      outputSchema,
      [catalogTool],
    );

    expect(mockCreateAgent).toHaveBeenCalledWith({
      model: expect.anything(),
      tools: [catalogTool],
      responseFormat: outputSchema,
    });
    expect(mockAgentInvoke).toHaveBeenCalledWith({
      messages: [
        { role: 'system', content: 'system' },
        { role: 'user', content: 'user' },
      ],
    });
    expect(result).toEqual({
      success: true,
      data: {
        intent: 'BUG',
        reason: 'há falha descrita',
        missingInformation: [],
      },
      toolObservations: [
        {
          name: 'get_project_catalog',
          content: '{"found":true}',
        },
      ],
    });
  });

  it('returns a controlled error when the agent does not call an approved tool', async () => {
    mockAgentInvoke.mockResolvedValue({
      structuredResponse: {
        intent: 'BUG',
        reason: 'classificação sem consulta',
        missingInformation: [],
      },
      messages: [],
    });
    const service = new OpenRouterService(env);

    const result = await service.generateStructured(
      'system',
      'user',
      outputSchema,
      [catalogTool],
    );

    expect(result.success).toBe(false);
    if (result.success) {
      throw new Error('Expected the missing tool observation to fail');
    }
    expect(result.kind).toBe('INVALID_RESPONSE');
    expect(result.error).toContain('tool');
  });

  it('returns a controlled error when the agent fails', async () => {
    mockAgentInvoke.mockRejectedValue(new Error('agent failed'));
    const service = new OpenRouterService(env);

    const result = await service.generateStructured(
      'system',
      'user',
      outputSchema,
      [catalogTool],
    );

    expect(result.success).toBe(false);
    if (result.success) {
      throw new Error('Expected the agent failure to be returned');
    }
    expect(result.kind).toBe('OPERATIONAL_FAILURE');
    expect(result.error).toContain('agent failed');
  });

  it('classifies a structured-output parsing failure as an invalid response', async () => {
    mockAgentInvoke.mockRejectedValue(
      new Error('StructuredOutputParsingError'),
    );
    const service = new OpenRouterService(env);

    const result = await service.generateStructured(
      'system',
      'user',
      outputSchema,
      [catalogTool],
    );

    expect(result).toEqual({
      success: false,
      kind: 'INVALID_RESPONSE',
      error: 'StructuredOutputParsingError',
    });
  });

  it('keeps a database schema failure operational', async () => {
    mockAgentInvoke.mockRejectedValue(
      new Error('database schema is unavailable'),
    );
    const service = new OpenRouterService(env);

    const result = await service.generateStructured(
      'system',
      'user',
      outputSchema,
      [catalogTool],
    );

    expect(result.success).toBe(false);
    if (result.success) {
      throw new Error('Expected the database failure to be returned');
    }
    expect(result.kind).toBe('OPERATIONAL_FAILURE');
  });
});
