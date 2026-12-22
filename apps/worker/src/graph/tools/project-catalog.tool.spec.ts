import { createProjectCatalogTool } from './project-catalog.tool';
import type {
  ProjectCatalogService,
  ProjectContext,
} from '../../services/catalog/project-catalog.service.js';

describe('createProjectCatalogTool', () => {
  it('returns the active project context for the application-bound repository', async () => {
    const project: ProjectContext & {
      id: string;
      createdAt: Date;
    } = {
      id: 'internal-id',
      repository: 'equipe/projeto-teste',
      responsibles: ['time-plataforma'],
      triageInstructions: ['coletar passos de reprodução'],
      createdAt: new Date('2026-12-22T00:00:00.000Z'),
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
      project: {
        repository: project.repository,
        responsibles: project.responsibles,
        triageInstructions: project.triageInstructions,
      },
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

  it('returns not-found when the service returns context for another repository', async () => {
    const projectCatalogService = {
      findByRepository: jest.fn().mockResolvedValue({
        repository: 'equipe/outro-repositorio',
        responsibles: ['outro-time'],
        triageInstructions: ['outra orientação'],
      }),
    } as unknown as ProjectCatalogService;
    const tool = createProjectCatalogTool(
      projectCatalogService,
      'equipe/projeto-teste',
    );

    const result = await tool.invoke({});

    expect(JSON.parse(String(result))).toEqual({
      found: false,
      repository: 'equipe/projeto-teste',
    });
  });
});
