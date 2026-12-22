import { BugSpecialistNode } from './bugSpecialistNode';
import { ImprovementSpecialistNode } from './improvementSpecialistNode';
import type { TriageLlmClient } from '../services/triage-llm-client.js';
import type { TriageGraphState } from '../types.js';
import type { ProjectCatalogService } from '../../services/catalog/project-catalog.service.js';

describe('specialist nodes', () => {
  const issue = {
    repository: 'equipe/projeto-teste',
    issueNumber: 42,
    title: 'Erro ao entrar no sistema',
    description: 'Ao enviar o formulário, recebo erro 500.',
  };
  const projectCatalogService = {
    findByRepository: jest.fn(),
  } as unknown as ProjectCatalogService;
  const catalogObservation = {
    name: 'get_project_catalog',
    content: JSON.stringify({
      found: true,
      project: {
        repository: issue.repository,
        responsibles: ['time-plataforma'],
        triageInstructions: ['coletar passos de reprodução'],
      },
    }),
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('runs the bug specialist with the bug schema and the bound catalog tool', async () => {
    const generateStructured = jest.fn().mockResolvedValue({
      success: true,
      data: {
        status: 'READY',
        category: 'BUG',
        evidence: [{ source: 'ISSUE_DESCRIPTION', quote: issue.description }],
        summaryEvidenceIndex: 0,
        affectedActionEvidenceIndex: 0,
        observedFailureEvidenceIndex: 0,
        nextStepKind: 'REQUEST_REPRO_STEPS_AND_LOG',
        missingInformation: ['REPRODUCTION_STEPS', 'ERROR_LOG'],
      },
      toolObservations: [catalogObservation],
    });
    const node = new BugSpecialistNode(
      { generateStructured } as unknown as TriageLlmClient,
      projectCatalogService,
    );

    const result = await node.execute({
      issue,
      intent: 'BUG',
    } as TriageGraphState);

    expect(result).toEqual({
      specialistProposal: expect.objectContaining({
        status: 'READY',
        category: 'BUG',
      }),
      specialistToolObservations: [catalogObservation],
    });
    expect(generateStructured).toHaveBeenCalledTimes(1);
    const [systemPrompt, userPrompt, , tools] =
      generateStructured.mock.calls[0];
    expect(systemPrompt).toContain('especialista de investigação de bugs');
    expect(JSON.parse(userPrompt)).toEqual({ issue });
    expect(tools).toHaveLength(1);
    expect(tools[0].name).toBe('get_project_catalog');
  });

  it('runs the improvement specialist with an improvement-specific prompt', async () => {
    const generateStructured = jest.fn().mockResolvedValue({
      success: true,
      data: {
        status: 'READY',
        category: 'IMPROVEMENT',
        evidence: [
          {
            source: 'ISSUE_DESCRIPTION',
            quote: 'Adicionar filtro por status à lista de issues.',
          },
        ],
        summaryEvidenceIndex: 0,
        changeTargetEvidenceIndex: 0,
        desiredOutcomeEvidenceIndex: 0,
        nextStepKind: 'DEFINE_ACCEPTANCE_CRITERIA',
        missingInformation: ['ACCEPTANCE_CRITERIA'],
      },
      toolObservations: [catalogObservation],
    });
    const node = new ImprovementSpecialistNode(
      { generateStructured } as unknown as TriageLlmClient,
      projectCatalogService,
    );

    const result = await node.execute({
      issue: {
        ...issue,
        description: 'Adicionar filtro por status à lista de issues.',
      },
      intent: 'IMPROVEMENT',
    } as TriageGraphState);

    expect(result.specialistProposal).toMatchObject({
      status: 'READY',
      category: 'IMPROVEMENT',
    });
    expect(generateStructured.mock.calls[0][0]).toContain(
      'especialista de análise de melhorias',
    );
  });

  it('marks a missing specialist tool observation as an invalid response', async () => {
    const node = new BugSpecialistNode(
      {
        generateStructured: jest.fn().mockResolvedValue({
          success: true,
          data: {
            status: 'INSUFFICIENT_INFORMATION',
            category: 'BUG',
            missingInformation: ['REPRODUCTION_STEPS'],
          },
          toolObservations: [],
        }),
      } as unknown as TriageLlmClient,
      projectCatalogService,
    );

    const result = await node.execute({
      issue,
      intent: 'BUG',
    } as TriageGraphState);

    expect(result).toEqual({
      failureKind: 'INVALID_RESPONSE',
      error: 'The specialist did not produce exactly one catalog observation',
    });
  });
});
