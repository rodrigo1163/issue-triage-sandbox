import type { TriageLlmClient } from '../services/triage-llm-client.js';
import { IdentifyIntentPrompt } from '../prompts/v1/identifyIntent.js';
import { createProjectCatalogTool } from '../tools/project-catalog.tool.js';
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

      return result.data;
    } catch (error) {
      return {
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
}
