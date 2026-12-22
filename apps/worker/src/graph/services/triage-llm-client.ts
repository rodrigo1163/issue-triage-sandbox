import type { StructuredToolInterface } from '@langchain/core/tools';
import type { ZodType } from 'zod';

export type StructuredGenerationResult<T> =
  | {
      success: true;
      data: T;
      toolObservations: ToolObservation[];
    }
  | {
      success: false;
      error: string;
    };

export type ToolObservation = {
  name: string;
  content: string;
};

export interface TriageLlmClient {
  generateStructured<T>(
    systemPrompt: string,
    userPrompt: string,
    schema: ZodType<T>,
    tools?: readonly StructuredToolInterface[],
  ): Promise<StructuredGenerationResult<T>>;
}
