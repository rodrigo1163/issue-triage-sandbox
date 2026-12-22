import { Injectable } from '@nestjs/common';
import { ChatOpenAI } from '@langchain/openai';
import type { StructuredToolInterface } from '@langchain/core/tools';
import type { ZodType } from 'zod';
import { EnvService } from '../../env/env.service.js';
import type {
  StructuredToolGenerationResult,
  StructuredGenerationResult,
  TriageLlmClient,
} from '../../graph/services/triage-llm-client.js';

@Injectable()
export class OpenRouterService implements TriageLlmClient {
  private readonly client: ChatOpenAI;

  constructor(private readonly env: EnvService) {
    this.client = new ChatOpenAI({
      apiKey: this.env.get('OPENROUTER_API_KEY'),
      model: this.env.get('OPENROUTER_MODEL'),
      temperature: 0,
      timeout: 20_000,
      maxRetries: 0,
      configuration: {
        baseURL: 'https://openrouter.ai/api/v1',
      },
    });
  }

  async generateStructured<T>(
    systemPrompt: string,
    userPrompt: string,
    schema: ZodType<T>,
  ): Promise<StructuredGenerationResult<T>> {
    try {
      const structuredClient = this.client.withStructuredOutput(schema, {
        name: 'issue_intent',
      });
      const data = (await structuredClient.invoke([
        ['system', systemPrompt],
        ['user', userPrompt],
      ])) as T;

      return {
        success: true,
        data,
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async generateStructuredWithTools<T>(
    systemPrompt: string,
    userPrompt: string,
    schema: ZodType<T>,
    tools: readonly StructuredToolInterface[],
  ): Promise<StructuredToolGenerationResult<T>> {
    try {
      if (tools.length === 0) {
        return {
          success: false,
          error: 'At least one approved tool is required',
        };
      }

      const modelWithTools = this.client.bindTools(Array.from(tools), {
        tool_choice: 'required',
      });
      const messages: Array<['system' | 'user', string]> = [
        ['system', systemPrompt],
        ['user', userPrompt],
      ];
      const response = await modelWithTools.invoke(messages);
      const toolCalls = response.tool_calls ?? [];

      if (toolCalls.length !== 1) {
        return {
          success: false,
          error: `Expected exactly one tool call, received ${toolCalls.length}`,
        };
      }

      const [toolCall] = toolCalls;
      const selectedTool = tools.find((tool) => tool.name === toolCall.name);

      if (!selectedTool) {
        return {
          success: false,
          error: `Tool ${toolCall.name} is not registered by the application`,
        };
      }

      const toolMessage = await selectedTool.invoke(toolCall);
      const structuredClient = this.client.withStructuredOutput(schema, {
        name: 'issue_intent',
      });
      const data = (await structuredClient.invoke([
        ...messages,
        response,
        toolMessage,
      ])) as T;

      return {
        success: true,
        data,
        toolObservations: [
          {
            name: selectedTool.name,
            content: this.serializeToolOutput(toolMessage),
          },
        ],
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private serializeToolOutput(output: unknown): string {
    if (typeof output === 'object' && output !== null && 'content' in output) {
      const content = output.content;

      return typeof content === 'string'
        ? content
        : (JSON.stringify(content) ?? String(content));
    }

    return typeof output === 'string'
      ? output
      : (JSON.stringify(output) ?? String(output));
  }
}
