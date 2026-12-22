import type { StructuredToolInterface } from '@langchain/core/tools';
import type { ProjectCatalogService } from '../services/catalog/project-catalog.service.js';
import { getProjectCatalogTool } from './project-catalog.tool.js';

export function getTriageTools(
  projectCatalogService: ProjectCatalogService,
  repository: string,
): StructuredToolInterface[] {
  return [getProjectCatalogTool(projectCatalogService, repository)];
}
