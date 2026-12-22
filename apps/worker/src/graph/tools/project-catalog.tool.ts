import { tool } from '@langchain/core/tools';
import z from 'zod';
import type {
  ProjectCatalogService,
  ProjectContext,
} from '../../services/catalog/project-catalog.service.js';

const projectCatalogToolInputSchema = z.object({}).strict();

export type ProjectCatalogToolResult =
  | {
      found: true;
      project: ProjectContext;
    }
  | {
      found: false;
      repository: string;
    };

export function createProjectCatalogTool(
  projectCatalogService: ProjectCatalogService,
  repository: string,
) {
  return tool(
    async (_input: z.infer<typeof projectCatalogToolInputSchema>) => {
      const project = await projectCatalogService.findByRepository(repository);
      const result: ProjectCatalogToolResult = project
        ? { found: true, project }
        : { found: false, repository };

      return JSON.stringify(result);
    },
    {
      name: 'get_project_catalog',
      description:
        'Consulta somente o catálogo ativo do repositório da issue. Não recebe repositório ou outros parâmetros.',
      schema: projectCatalogToolInputSchema,
    },
  );
}
