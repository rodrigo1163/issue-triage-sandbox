import { tool } from '@langchain/core/tools';
import z from 'zod';
import type {
  ProjectCatalogService,
  ProjectContext,
} from '../../services/catalog/project-catalog.service.js';

const projectCatalogToolInputSchema = z.object({}).strict();
const projectContextSchema = z
  .object({
    repository: z.string().min(1),
    responsibles: z.array(z.string()),
    triageInstructions: z.array(z.string()),
  })
  .strict();

export type ProjectCatalogToolResult =
  | {
      found: true;
      project: ProjectContext;
    }
  | {
      found: false;
      repository: string;
    };

export const ProjectCatalogToolResultSchema = z.discriminatedUnion('found', [
  z
    .object({
      found: z.literal(true),
      project: projectContextSchema,
    })
    .strict(),
  z
    .object({
      found: z.literal(false),
      repository: z.string().min(1),
    })
    .strict(),
]);

export function createProjectCatalogTool(
  projectCatalogService: ProjectCatalogService,
  repository: string,
) {
  return tool(
    async (_input: z.infer<typeof projectCatalogToolInputSchema>) => {
      const project = await projectCatalogService.findByRepository(repository);
      const result: ProjectCatalogToolResult =
        project && project.repository === repository
          ? {
              found: true,
              project: {
                repository: project.repository,
                responsibles: project.responsibles,
                triageInstructions: project.triageInstructions,
              },
            }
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
