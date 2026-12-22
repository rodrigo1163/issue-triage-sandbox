import { END, START, StateGraph } from '@langchain/langgraph';
import type { TriageLlmClient } from './services/triage-llm-client.js';
import { IdentifyIntentNode } from './nodes/identifyIntentNode.js';
import { BugSpecialistNode } from './nodes/bugSpecialistNode.js';
import { ImprovementSpecialistNode } from './nodes/improvementSpecialistNode.js';
import { ValidateAnalysisNode } from './nodes/validateAnalysisNode.js';
import { TriageGraphStateSchema, type TriageGraphState } from './types.js';
import { ProjectCatalogService } from '../services/catalog/project-catalog.service.js';

type GraphRoute =
  | 'BUG'
  | 'IMPROVEMENT'
  | 'QUESTION'
  | 'HUMAN_REVIEW'
  | 'INVALID_RESPONSE'
  | 'ERROR';

export class TriageGraph {
  private readonly identifyIntentNode: IdentifyIntentNode;
  private readonly bugSpecialistNode: BugSpecialistNode;
  private readonly improvementSpecialistNode: ImprovementSpecialistNode;
  private readonly validateAnalysisNode = new ValidateAnalysisNode();

  constructor(
    llmClient: TriageLlmClient,
    projectCatalogService: ProjectCatalogService,
  ) {
    this.identifyIntentNode = new IdentifyIntentNode(
      llmClient,
      projectCatalogService,
    );
    this.bugSpecialistNode = new BugSpecialistNode(
      llmClient,
      projectCatalogService,
    );
    this.improvementSpecialistNode = new ImprovementSpecialistNode(
      llmClient,
      projectCatalogService,
    );
  }

  build() {
    return new StateGraph(TriageGraphStateSchema)
      .addNode(
        'identifyIntent',
        this.identifyIntentNode.execute.bind(this.identifyIntentNode),
      )
      .addNode(
        'bugSpecialist',
        this.bugSpecialistNode.execute.bind(this.bugSpecialistNode),
      )
      .addNode(
        'improvementSpecialist',
        this.improvementSpecialistNode.execute.bind(
          this.improvementSpecialistNode,
        ),
      )
      .addNode(
        'validateAnalysis',
        this.validateAnalysisNode.execute.bind(this.validateAnalysisNode),
      )
      .addEdge(START, 'identifyIntent')
      .addConditionalEdges(
        'identifyIntent',
        this.routeAfterIdentify.bind(this),
        {
          BUG: 'bugSpecialist',
          IMPROVEMENT: 'improvementSpecialist',
          QUESTION: END,
          HUMAN_REVIEW: END,
          INVALID_RESPONSE: END,
          ERROR: END,
        },
      )
      .addEdge('bugSpecialist', 'validateAnalysis')
      .addEdge('improvementSpecialist', 'validateAnalysis')
      .addConditionalEdges(
        'validateAnalysis',
        this.routeAfterValidation.bind(this),
        {
          ANALYZED: END,
          INSUFFICIENT_INFORMATION: END,
          INVALID_SPECIALIST_RESULT: END,
          ERROR: END,
        },
      )
      .compile();
  }

  private routeAfterIdentify(state: TriageGraphState): GraphRoute {
    if (state.failureKind === 'OPERATIONAL_FAILURE') {
      return 'ERROR';
    }

    if (state.failureKind === 'INVALID_RESPONSE') {
      return 'INVALID_RESPONSE';
    }

    if (state.error) {
      return 'ERROR';
    }

    return state.intent ?? 'INVALID_RESPONSE';
  }

  private routeAfterValidation(
    state: TriageGraphState,
  ):
    | 'ANALYZED'
    | 'INSUFFICIENT_INFORMATION'
    | 'INVALID_SPECIALIST_RESULT'
    | 'ERROR' {
    if (state.failureKind === 'OPERATIONAL_FAILURE') {
      return 'ERROR';
    }

    if (state.analysisDecision === 'INVALID_SPECIALIST_RESULT') {
      return 'INVALID_SPECIALIST_RESULT';
    }

    if (state.error) {
      return 'ERROR';
    }

    return state.analysisDecision ?? 'INVALID_SPECIALIST_RESULT';
  }
}
