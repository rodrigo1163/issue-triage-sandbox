import { createProjectCatalogTool } from './project-catalog.tool';
import type {
  ProjectCatalogService,
  ProjectContext,
} from '../../services/catalog/project-catalog.service.js';

describe('createProjectCatalogTool', () => {
  it('returns the active project context for the application-bound repository', async () => {
    const project: ProjectContext = {
      repository: 'equipe/projeto-teste',
      responsibles: ['time-plataforma'],
      triageInstructions: ['coletar passos de reprodução'],
    };
    const projectCatalogService = {
      findByRepository: jest.fn().mockResolvedValue(project),
    } as unknown as ProjectCatalogService;
    const tool = createProjectCatalogTool(
      projectCatalogService,
      'equipe/projeto-teste',
    );

    const result = await tool.invoke({});

    expect(projectCatalogService.findByRepository).toHaveBeenCalledWith(
      'equipe/projeto-teste',
    );
    expect(JSON.parse(String(result))).toEqual({
      found: true,
      project,
    });
  });

  it('returns an explicit not-found result without exposing database fields', async () => {
    const projectCatalogService = {
      findByRepository: jest.fn().mockResolvedValue(null),
    } as unknown as ProjectCatalogService;
    const tool = createProjectCatalogTool(
      projectCatalogService,
      'equipe/desconhecido',
    );

    const result = await tool.invoke({});

    expect(JSON.parse(String(result))).toEqual({
      found: false,
      repository: 'equipe/desconhecido',
    });
  });

  it('rejects a model-supplied repository or extra input fields', async () => {
    const projectCatalogService = {
      findByRepository: jest.fn(),
    } as unknown as ProjectCatalogService;
    const tool = createProjectCatalogTool(
      projectCatalogService,
      'equipe/projeto-teste',
    );

    await expect(
      tool.invoke({ repository: 'equipe/outro-repositorio' } as never),
    ).rejects.toThrow();
    expect(projectCatalogService.findByRepository).not.toHaveBeenCalled();
  });
});
