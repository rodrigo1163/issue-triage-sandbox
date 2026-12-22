import { Injectable } from '@nestjs/common';
import { ChatOpenAI } from '@langchain/openai';
import { createAgent } from 'langchain';
import type { StructuredToolInterface } from '@langchain/core/tools';
import type { ZodType } from 'zod';
import { EnvService } from '../../env/env.service.js';
import type {
  StructuredGenerationResult,
  TriageLlmClient,
  ToolObservation,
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
    tools: readonly StructuredToolInterface[] = [],
  ): Promise<StructuredGenerationResult<T>> {
    try {
      const agent = createAgent({
        model: this.client,
        tools: Array.from(tools),
        responseFormat: schema,
      });
      const result = await agent.invoke({
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      });
      const toolObservations = this.extractToolObservations(result.messages);

      if (tools.length > 0 && toolObservations.length === 0) {
        return {
          success: false,
          error: 'The agent did not call an approved tool',
        };
      }

      if (!result.structuredResponse) {
        return {
          success: false,
          error: 'The agent did not return a structured response',
        };
      }

      return {
        success: true,
        data: result.structuredResponse as T,
        toolObservations,
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private extractToolObservations(messages: unknown): ToolObservation[] {
    if (!Array.isArray(messages)) {
      return [];
    }

    return messages
      .filter((message): message is Record<string, unknown> => {
        if (typeof message !== 'object' || message === null) {
          return false;
        }

        return message.type === 'tool' || message.role === 'tool';
      })
      .map((message) => ({
        name: typeof message.name === 'string' ? message.name : '',
        content: this.serializeToolOutput(message.content),
      }));
  }

  private serializeToolOutput(output: unknown): string {
    return typeof output === 'string'
      ? output
      : (JSON.stringify(output) ?? String(output));
  }
}
