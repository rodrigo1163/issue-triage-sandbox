import { TriageGraph } from './graph';
import type { TriageLlmClient } from './services/triage-llm-client.js';
import type { ProjectCatalogService } from '../services/catalog/project-catalog.service.js';

describe('TriageGraph specialist routing', () => {
  const issue = {
    repository: 'equipe/projeto-teste',
    issueNumber: 42,
    title: 'Erro ao entrar no sistema',
    description: 'Ao enviar o formulário, recebo erro 500.',
  };
  const project = {
    repository: issue.repository,
    responsibles: ['time-plataforma'],
    triageInstructions: ['coletar passos de reprodução'],
  };
  const observation = {
    name: 'get_project_catalog',
    content: JSON.stringify({ found: true, project }),
  };

  function buildGraph(responses: unknown[]) {
    const generateStructured = jest
      .fn()
      .mockImplementation(async () => responses.shift());
    const graph = new TriageGraph(
      { generateStructured } as unknown as TriageLlmClient,
      { findByRepository: jest.fn() } as unknown as ProjectCatalogService,
    ).build();

    return { graph, generateStructured };
  }

  it('routes BUG to the bug specialist and then validates the result', async () => {
    const { graph, generateStructured } = buildGraph([
      {
        success: true,
        data: {
          intent: 'BUG',
          reason: 'há falha descrita',
          missingInformation: [],
        },
        toolObservations: [observation],
      },
      {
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
        toolObservations: [observation],
      },
    ]);

    const result = await graph.invoke({ issue });

    expect(generateStructured).toHaveBeenCalledTimes(2);
    expect(generateStructured.mock.calls[1][0]).toContain(
      'especialista de investigação de bugs',
    );
    expect(result).toMatchObject({
      intent: 'BUG',
      analysisDecision: 'ANALYZED',
      analysisResult: {
        category: 'BUG',
        nextStep:
          'Pedir os passos de reprodução e o log ou a mensagem completa do erro.',
      },
    });
  });

  it('routes IMPROVEMENT to the improvement specialist only', async () => {
    const improvementIssue = {
      ...issue,
      description: 'Adicionar filtro por status à lista de issues.',
    };
    const { graph, generateStructured } = buildGraph([
      {
        success: true,
        data: {
          intent: 'IMPROVEMENT',
          reason: 'há uma mudança solicitada',
          missingInformation: [],
        },
        toolObservations: [observation],
      },
      {
        success: true,
        data: {
          status: 'READY',
          category: 'IMPROVEMENT',
          evidence: [
            {
              source: 'ISSUE_DESCRIPTION',
              quote: improvementIssue.description,
            },
          ],
          summaryEvidenceIndex: 0,
          changeTargetEvidenceIndex: 0,
          desiredOutcomeEvidenceIndex: 0,
          nextStepKind: 'DEFINE_ACCEPTANCE_CRITERIA',
          missingInformation: ['ACCEPTANCE_CRITERIA'],
        },
        toolObservations: [observation],
      },
    ]);

    const result = await graph.invoke({ issue: improvementIssue });

    expect(generateStructured).toHaveBeenCalledTimes(2);
    expect(generateStructured.mock.calls[1][0]).toContain(
      'especialista de análise de melhorias',
    );
    expect(result).toMatchObject({
      intent: 'IMPROVEMENT',
      analysisDecision: 'ANALYZED',
      analysisResult: { category: 'IMPROVEMENT' },
    });
  });

  it('does not call a specialist for QUESTION', async () => {
    const { graph, generateStructured } = buildGraph([
      {
        success: true,
        data: {
          intent: 'QUESTION',
          reason: 'a issue pede orientação',
          missingInformation: [],
        },
        toolObservations: [observation],
      },
    ]);

    const result = await graph.invoke({ issue });

    expect(generateStructured).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ intent: 'QUESTION' });
    expect(result).not.toHaveProperty('analysisResult');
  });
});
