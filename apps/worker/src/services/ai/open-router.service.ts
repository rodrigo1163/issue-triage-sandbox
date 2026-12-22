import { Injectable } from '@nestjs/common';
import { ChatOpenAI } from '@langchain/openai';
import { createAgent } from 'langchain';
import type { StructuredToolInterface } from '@langchain/core/tools';
import type { ZodType } from 'zod';
import { EnvService } from '../../env/env.service.js';
import type { AnalysisFailureKind } from '../../graph/analysis/analysis-schemas.js';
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
          kind: 'INVALID_RESPONSE',
          error: 'The agent did not call an approved tool',
        };
      }

      if (tools.length > 0 && toolObservations.length !== 1) {
        return {
          success: false,
          kind: 'INVALID_RESPONSE',
          error: 'The agent produced more than one tool observation',
        };
      }

      if (!result.structuredResponse) {
        return {
          success: false,
          kind: 'INVALID_RESPONSE',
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
        kind: this.classifyFailure(error),
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private classifyFailure(error: unknown): AnalysisFailureKind {
    const value =
      typeof error === 'object' && error !== null
        ? (error as { name?: unknown; code?: unknown })
        : {};
    const name = typeof value.name === 'string' ? value.name : '';
    const code = typeof value.code === 'string' ? value.code : '';
    const message = error instanceof Error ? error.message : String(error);

    if (
      /output.?parser|structured.?output|failed to parse|invalid response|zod|response.{0,20}(schema|validation)/i.test(
        `${name} ${message}`,
      )
    ) {
      return 'INVALID_RESPONSE';
    }

    if (
      /timeout|timed out|network|fetch|socket|connection|transport|database|prisma|rate limit|\b429\b|\b5\d{2}\b|ECONN|ENOTFOUND|EAI_AGAIN/i.test(
        `${name} ${code} ${message}`,
      )
    ) {
      return 'OPERATIONAL_FAILURE';
    }

    return 'OPERATIONAL_FAILURE';
  }

  private extractToolObservations(messages: unknown): ToolObservation[] {
    const entries: unknown[] = Array.isArray(messages) ? messages : [];

    return entries
      .filter((message): message is Record<string, unknown> => {
        if (typeof message !== 'object' || message === null) {
          return false;
        }

        const record = message as Record<string, unknown>;
        return record.type === 'tool' || record.role === 'tool';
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
