import type { TriageLlmClient } from '../services/triage-llm-client.js';
import { IdentifyIntentPrompt } from '../prompts/v1/identifyIntent.js';
import {
  createProjectCatalogTool,
  ProjectCatalogToolResultSchema,
} from '../tools/project-catalog.tool.js';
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
      const projectCatalogTool = createProjectCatalogTool(
        this.projectCatalogService,
        state.issue.repository,
      );
      const result = await this.llmClient.generateStructuredWithTools(
        this.prompt.getSystemPrompt(),
        this.prompt.getUserPromptTemplate(state),
        IssueIntentSchema,
        [projectCatalogTool],
      );

      if (!result.success) {
        return { error: result.error };
      }

      const catalogObservation = result.toolObservations.find(
        (observation) => observation.name === 'get_project_catalog',
      );

      if (!catalogObservation) {
        return { error: 'Catalog tool observation is missing' };
      }

      let catalogResult: unknown;

      try {
        catalogResult = JSON.parse(catalogObservation.content);
      } catch {
        return { error: 'Catalog tool observation is not valid JSON' };
      }

      const parsedCatalogResult =
        ProjectCatalogToolResultSchema.safeParse(catalogResult);

      if (!parsedCatalogResult.success) {
        return { error: 'Catalog tool observation has an invalid shape' };
      }

      if (!parsedCatalogResult.data.found) {
        return {
          intent: 'HUMAN_REVIEW',
          reason: 'O repositório não foi encontrado no catálogo de projetos.',
          missingInformation: ['project catalog entry'],
        };
      }

      return result.data;
    } catch (error) {
      return {
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
}
