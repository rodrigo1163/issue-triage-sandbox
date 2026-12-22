import type { StructuredToolInterface } from '@langchain/core/tools';
import z from 'zod';
import { OpenRouterService } from './open-router.service';
import type { EnvService } from '../../env/env.service.js';

const mockBindTools = jest.fn();
const mockWithStructuredOutput = jest.fn();
const mockModelInvoke = jest.fn();
const mockStructuredInvoke = jest.fn();

jest.mock('@langchain/openai', () => ({
  ChatOpenAI: jest.fn().mockImplementation(() => ({
    bindTools: mockBindTools,
    withStructuredOutput: mockWithStructuredOutput,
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
  invoke: jest.fn(),
} as unknown as StructuredToolInterface;

describe('OpenRouterService tool calling', () => {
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
    mockBindTools.mockReturnValue({ invoke: mockModelInvoke });
    mockWithStructuredOutput.mockReturnValue({ invoke: mockStructuredInvoke });
    catalogTool.invoke = jest.fn().mockResolvedValue({
      role: 'tool',
      content: '{"found":true}',
      tool_call_id: 'call-1',
    });
  });

  it('executes only a registered tool and returns the final structured output', async () => {
    const toolCall = {
      id: 'call-1',
      name: 'get_project_catalog',
      args: {},
    };
    mockModelInvoke.mockResolvedValue({ tool_calls: [toolCall] });
    mockStructuredInvoke.mockResolvedValue({
      intent: 'BUG',
      reason: 'há falha descrita',
      missingInformation: [],
    });
    const service = new OpenRouterService(env);

    const result = await service.generateStructuredWithTools(
      'system',
      'user',
      outputSchema,
      [catalogTool],
    );

    expect(mockBindTools).toHaveBeenCalledWith([catalogTool], {
      tool_choice: 'required',
    });
    expect(catalogTool.invoke).toHaveBeenCalledWith(toolCall);
    expect(mockStructuredInvoke).toHaveBeenCalledTimes(1);
    expect(mockStructuredInvoke).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ tool_call_id: 'call-1' }),
      ]),
    );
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

  it('returns a controlled error when the model does not call a tool', async () => {
    mockModelInvoke.mockResolvedValue({ tool_calls: [] });
    const service = new OpenRouterService(env);

    const result = await service.generateStructuredWithTools(
      'system',
      'user',
      outputSchema,
      [catalogTool],
    );

    expect(result.success).toBe(false);
    if (result.success) {
      throw new Error('Expected the model response to fail');
    }
    expect(result.error).toContain('tool');
    expect(catalogTool.invoke).not.toHaveBeenCalled();
    expect(mockStructuredInvoke).not.toHaveBeenCalled();
  });

  it('rejects a tool call that was not registered by the application', async () => {
    mockModelInvoke.mockResolvedValue({
      tool_calls: [{ id: 'call-1', name: 'delete_repository', args: {} }],
    });
    const service = new OpenRouterService(env);

    const result = await service.generateStructuredWithTools(
      'system',
      'user',
      outputSchema,
      [catalogTool],
    );

    expect(result.success).toBe(false);
    if (result.success) {
      throw new Error('Expected the unregistered tool call to fail');
    }
    expect(result.error).toContain('registered');
    expect(catalogTool.invoke).not.toHaveBeenCalled();
  });

  it('returns a controlled error when the approved tool throws', async () => {
    mockModelInvoke.mockResolvedValue({
      tool_calls: [{ id: 'call-1', name: 'get_project_catalog', args: {} }],
    });
    catalogTool.invoke = jest
      .fn()
      .mockRejectedValue(new Error('catalog unavailable'));
    const service = new OpenRouterService(env);

    const result = await service.generateStructuredWithTools(
      'system',
      'user',
      outputSchema,
      [catalogTool],
    );

    expect(result.success).toBe(false);
    if (result.success) {
      throw new Error('Expected the tool failure to be returned');
    }
    expect(result.error).toContain('catalog unavailable');
  });

  it('rejects multiple tool calls in one classification step', async () => {
    mockModelInvoke.mockResolvedValue({
      tool_calls: [
        { id: 'call-1', name: 'get_project_catalog', args: {} },
        { id: 'call-2', name: 'get_project_catalog', args: {} },
      ],
    });
    const service = new OpenRouterService(env);

    const result = await service.generateStructuredWithTools(
      'system',
      'user',
      outputSchema,
      [catalogTool],
    );

    expect(result.success).toBe(false);
    if (result.success) {
      throw new Error('Expected multiple tool calls to fail');
    }
    expect(result.error).toContain('exactly one');
    expect(catalogTool.invoke).not.toHaveBeenCalled();
  });

  it('returns a controlled error when the structured response is invalid', async () => {
    mockModelInvoke.mockResolvedValue({
      tool_calls: [{ id: 'call-1', name: 'get_project_catalog', args: {} }],
    });
    mockStructuredInvoke.mockRejectedValue(
      new Error('invalid structured output'),
    );
    const service = new OpenRouterService(env);

    const result = await service.generateStructuredWithTools(
      'system',
      'user',
      outputSchema,
      [catalogTool],
    );

    expect(result.success).toBe(false);
    if (result.success) {
      throw new Error('Expected invalid structured output to fail');
    }
    expect(result.error).toContain('invalid structured output');
  });
});
