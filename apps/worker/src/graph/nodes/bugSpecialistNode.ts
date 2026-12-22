import type { TriageLlmClient } from '../services/triage-llm-client.js';
import { BugSpecialistPrompt } from '../prompts/v1/bugSpecialist.js';
import {
  BugSpecialistProposalSchema,
  type AnalysisFailureKind,
} from '../analysis/analysis-schemas.js';
import { getTriageTools } from '../../tools/triage-tools.js';
import type { ProjectCatalogService } from '../../services/catalog/project-catalog.service.js';
import type { TriageGraphState } from '../types.js';

const MISSING_CATALOG_OBSERVATION =
  'The specialist did not produce exactly one catalog observation';

export class BugSpecialistNode {
  private readonly prompt = new BugSpecialistPrompt();

  constructor(
    private readonly llmClient: TriageLlmClient,
    private readonly projectCatalogService: ProjectCatalogService,
  ) {}

  async execute(state: TriageGraphState): Promise<Partial<TriageGraphState>> {
    try {
      const result = await this.llmClient.generateStructured(
        this.prompt.getSystemPrompt(),
        this.prompt.getUserPromptTemplate(state),
        BugSpecialistProposalSchema,
        getTriageTools(this.projectCatalogService, state.issue.repository),
      );

      if (!result.success) {
        return {
          failureKind: result.kind,
          error: result.error,
        };
      }

      if (
        result.toolObservations.length !== 1 ||
        result.toolObservations[0]?.name !== 'get_project_catalog'
      ) {
        return {
          failureKind: 'INVALID_RESPONSE',
          error: MISSING_CATALOG_OBSERVATION,
        };
      }

      const proposal = BugSpecialistProposalSchema.safeParse(result.data);
      if (!proposal.success) {
        return {
          failureKind: 'INVALID_RESPONSE',
          error: 'The specialist response does not match the bug schema',
        };
      }

      return {
        specialistProposal: proposal.data,
        specialistToolObservations: result.toolObservations,
      };
    } catch (error) {
      return {
        failureKind: 'OPERATIONAL_FAILURE' as AnalysisFailureKind,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
}
