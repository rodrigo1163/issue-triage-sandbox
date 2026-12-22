import type { TriageLlmClient } from '../services/triage-llm-client.js';
import { IdentifyIntentPrompt } from '../prompts/v1/identifyIntent.js';
import { ProjectCatalogToolResultSchema } from '../../tools/project-catalog.tool.js';
import { getTriageTools } from '../../tools/triage-tools.js';
import { IssueIntentSchema, type TriageGraphState } from '../types.js';
import { ProjectCatalogService } from '../../services/catalog/project-catalog.service.js';

export class IdentifyIntentNode {
  private readonly prompt = new IdentifyIntentPrompt();

  constructor(
    private readonly llmClient: TriageLlmClient,
    private readonly projectCatalogService: ProjectCatalogService,
  ) {}

  async execute(state: TriageGraphState): Promise<Partial<TriageGraphState>> {
    try {
      const tools = getTriageTools(
        this.projectCatalogService,
        state.issue.repository,
      );
      const result = await this.llmClient.generateStructured(
        this.prompt.getSystemPrompt(),
        this.prompt.getUserPromptTemplate(state),
        IssueIntentSchema,
        tools,
      );

      if (!result.success) {
        return {
          error: result.error,
          failureKind: result.kind,
        };
      }

      const catalogObservation = result.toolObservations[0];

      if (
        result.toolObservations.length !== 1 ||
        catalogObservation?.name !== 'get_project_catalog'
      ) {
        return {
          error: 'Catalog tool observation is missing or duplicated',
          failureKind: 'INVALID_RESPONSE',
        };
      }

      let catalogResult: unknown;

      try {
        catalogResult = JSON.parse(catalogObservation.content);
      } catch {
        return {
          error: 'Catalog tool observation is not valid JSON',
          failureKind: 'INVALID_RESPONSE',
        };
      }

      const parsedCatalogResult =
        ProjectCatalogToolResultSchema.safeParse(catalogResult);

      if (!parsedCatalogResult.success) {
        return {
          error: 'Catalog tool observation has an invalid shape',
          failureKind: 'INVALID_RESPONSE',
        };
      }

      if (!parsedCatalogResult.data.found) {
        return {
          intent: 'HUMAN_REVIEW',
          reason: 'O repositório não foi encontrado no catálogo de projetos.',
          missingInformation: ['project catalog entry'],
        };
      }

      if (
        parsedCatalogResult.data.project.repository !== state.issue.repository
      ) {
        return {
          error: 'Catalog tool observation belongs to another repository',
          failureKind: 'INVALID_RESPONSE',
        };
      }

      const parsedIntent = IssueIntentSchema.safeParse(result.data);
      if (!parsedIntent.success) {
        return {
          error: 'The classifier response does not match the intent schema',
          failureKind: 'INVALID_RESPONSE',
        };
      }

      return parsedIntent.data;
    } catch (error) {
      return {
        failureKind: 'OPERATIONAL_FAILURE',
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
}
