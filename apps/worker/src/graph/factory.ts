import type { TriageLlmClient } from './services/triage-llm-client.js';
import { TriageGraph } from './graph.js';
import { ProjectCatalogService } from '../services/catalog/project-catalog.service.js';

export class TriageGraphFactory {
  constructor(
    private readonly llmClient: TriageLlmClient,
    private readonly projectCatalogService: ProjectCatalogService,
  ) {}

  build() {
    return new TriageGraph(this.llmClient, this.projectCatalogService).build();
  }
}
