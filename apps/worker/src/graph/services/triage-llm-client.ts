import type { StructuredToolInterface } from '@langchain/core/tools';
import type { ZodType } from 'zod';
import type {
  AnalysisFailureKind,
  ToolObservation as SchemaToolObservation,
} from '../analysis/analysis-schemas.js';

export type StructuredGenerationResult<T> =
  | {
      success: true;
      data: T;
      toolObservations: ToolObservation[];
    }
  | {
      success: false;
      kind: AnalysisFailureKind;
      error: string;
    };

export type ToolObservation = SchemaToolObservation;

export interface TriageLlmClient {
  generateStructured<T>(
    systemPrompt: string,
    userPrompt: string,
    schema: ZodType<T>,
    tools?: readonly StructuredToolInterface[],
  ): Promise<StructuredGenerationResult<T>>;
}
