import { Module } from '@nestjs/common';
import { AiModule } from '../services/ai/ai.module.js';
import { ProjectCatalogModule } from '../services/catalog/project-catalog.module.js';
import { TriageGraphService } from './triage-graph.service.js';

@Module({
  imports: [AiModule, ProjectCatalogModule],
  providers: [TriageGraphService],
  exports: [TriageGraphService],
})
export class GraphModule {}
