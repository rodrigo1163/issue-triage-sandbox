import { IdentifyIntentNode } from './identifyIntentNode';
import type { TriageLlmClient } from '../services/triage-llm-client.js';
import type { TriageGraphState } from '../types.js';
import type {
  ProjectCatalogService,
  ProjectContext,
} from '../../services/catalog/project-catalog.service.js';

describe('IdentifyIntentNode', () => {
  const issue = {
    repository: 'equipe/projeto-teste',
    issueNumber: 42,
    title: 'Erro ao entrar no sistema',
    description: 'Ao enviar o formulário, recebo erro 500.',
  };
  const project: ProjectContext = {
    repository: issue.repository,
    responsibles: ['time-plataforma'],
    triageInstructions: ['coletar passos de reprodução'],
  };

  it('passes the application-controlled catalog tool without direct project context', async () => {
    const generateStructured = jest.fn().mockResolvedValue({
      success: true,
      data: {
        intent: 'BUG',
        reason: 'há falha descrita',
        missingInformation: [],
      },
      toolObservations: [
        {
          name: 'get_project_catalog',
          content: JSON.stringify({ found: true, project }),
        },
      ],
    });
    const llmClient = {
      generateStructured,
    } as unknown as TriageLlmClient;
    const projectCatalogService = {
      findByRepository: jest.fn().mockResolvedValue(project),
    } as unknown as ProjectCatalogService;
    const node = new IdentifyIntentNode(llmClient, projectCatalogService);

    const result = await node.execute({ issue } as TriageGraphState);

    expect(result).toEqual({
      intent: 'BUG',
      reason: 'há falha descrita',
      missingInformation: [],
    });
    expect(generateStructured).toHaveBeenCalledTimes(1);

    const [, userPrompt, , tools] = generateStructured.mock.calls[0];
    expect(JSON.parse(userPrompt)).not.toHaveProperty('projectContext');
    expect(tools).toHaveLength(1);
    expect(tools[0].name).toBe('get_project_catalog');
  });

  it('returns the harness error without inventing an intent', async () => {
    const llmClient = {
      generateStructured: jest.fn().mockResolvedValue({
        success: false,
        error: 'catalog tool was not called',
      }),
    } as unknown as TriageLlmClient;
    const projectCatalogService = {
      findByRepository: jest.fn(),
    } as unknown as ProjectCatalogService;
    const node = new IdentifyIntentNode(llmClient, projectCatalogService);

    const result = await node.execute({ issue } as TriageGraphState);

    expect(result).toEqual({ error: 'catalog tool was not called' });
  });

  it('forces human review when the catalog tool reports a missing repository', async () => {
    const llmClient = {
      generateStructured: jest.fn().mockResolvedValue({
        success: true,
        data: {
          intent: 'BUG',
          reason: 'a IA tentou classificar a issue',
          missingInformation: [],
        },
        toolObservations: [
          {
            name: 'get_project_catalog',
            content: JSON.stringify({
              found: false,
              repository: issue.repository,
            }),
          },
        ],
      }),
    } as unknown as TriageLlmClient;
    const projectCatalogService = {
      findByRepository: jest.fn(),
    } as unknown as ProjectCatalogService;
    const node = new IdentifyIntentNode(llmClient, projectCatalogService);

    const result = await node.execute({ issue } as TriageGraphState);

    expect(result).toEqual({
      intent: 'HUMAN_REVIEW',
      reason: 'O repositório não foi encontrado no catálogo de projetos.',
      missingInformation: ['project catalog entry'],
    });
  });

  it('classifies a malformed catalog observation as an invalid response', async () => {
    const node = new IdentifyIntentNode(
      {
        generateStructured: jest.fn().mockResolvedValue({
          success: true,
          data: {
            intent: 'BUG',
            reason: 'há falha descrita',
            missingInformation: [],
          },
          toolObservations: [
            {
              name: 'get_project_catalog',
              content: '{not-json',
            },
          ],
        }),
      } as unknown as TriageLlmClient,
      {
        findByRepository: jest.fn(),
      } as unknown as ProjectCatalogService,
    );

    const result = await node.execute({ issue } as TriageGraphState);

    expect(result).toEqual({
      error: 'Catalog tool observation is not valid JSON',
      failureKind: 'INVALID_RESPONSE',
    });
  });
});
