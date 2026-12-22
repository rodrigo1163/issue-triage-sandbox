import { validateSpecialistProposal } from './analysis-validator';
import type { TriageIssue } from '../types.js';

describe('validateSpecialistProposal', () => {
  const issue: TriageIssue = {
    repository: 'equipe/projeto-teste',
    issueNumber: 42,
    title: 'Erro ao entrar no sistema',
    description: 'Ao enviar o formulário, recebo erro 500.',
  };
  const catalogObservation = [
    {
      name: 'get_project_catalog',
      content: JSON.stringify({
        found: true,
        project: {
          repository: issue.repository,
          responsibles: ['time-plataforma'],
          triageInstructions: ['coletar passos de reprodução'],
        },
      }),
    },
  ];

  it('renders a valid bug proposal using only literal issue evidence', () => {
    const result = validateSpecialistProposal({
      route: 'BUG',
      issue,
      proposal: {
        status: 'READY',
        category: 'BUG',
        evidence: [
          {
            source: 'ISSUE_DESCRIPTION',
            quote: 'Ao enviar o formulário, recebo erro 500.',
          },
        ],
        summaryEvidenceIndex: 0,
        affectedActionEvidenceIndex: 0,
        observedFailureEvidenceIndex: 0,
        nextStepKind: 'REQUEST_REPRO_STEPS_AND_LOG',
        missingInformation: ['REPRODUCTION_STEPS', 'ERROR_LOG'],
      },
      toolObservations: catalogObservation,
    });

    expect(result).toEqual({
      kind: 'ANALYZED',
      result: {
        category: 'BUG',
        summary: 'Relato de falha: ‘Ao enviar o formulário, recebo erro 500.’',
        nextStep:
          'Pedir os passos de reprodução e o log ou a mensagem completa do erro.',
        evidence: [
          {
            source: 'ISSUE_DESCRIPTION',
            quote: 'Ao enviar o formulário, recebo erro 500.',
          },
        ],
        missingInformation: [
          'Passos de reprodução',
          'Log ou mensagem completa do erro',
        ],
      },
    });
  });

  it('returns human review when the specialist declares insufficient information', () => {
    const result = validateSpecialistProposal({
      route: 'IMPROVEMENT',
      issue,
      proposal: {
        status: 'INSUFFICIENT_INFORMATION',
        category: 'IMPROVEMENT',
        missingInformation: ['DESIRED_OUTCOME', 'AFFECTED_USERS'],
      },
      toolObservations: catalogObservation,
    });

    expect(result).toEqual({
      kind: 'INSUFFICIENT_INFORMATION',
      missingInformation: ['Resultado desejado', 'Usuários afetados'],
    });
  });

  it('rejects an invented issue quote before it can become an analyzed result', () => {
    const result = validateSpecialistProposal({
      route: 'BUG',
      issue,
      proposal: {
        status: 'READY',
        category: 'BUG',
        evidence: [
          {
            source: 'ISSUE_DESCRIPTION',
            quote: 'A causa está no banco de dados.',
          },
        ],
        summaryEvidenceIndex: 0,
        affectedActionEvidenceIndex: 0,
        observedFailureEvidenceIndex: 0,
        nextStepKind: 'REQUEST_REPRO_STEPS_AND_LOG',
        missingInformation: [],
      },
      toolObservations: catalogObservation,
    });

    expect(result.kind).toBe('INVALID_SPECIALIST_RESULT');
    if (result.kind !== 'INVALID_SPECIALIST_RESULT') {
      throw new Error('Expected an invalid specialist result');
    }
    expect(result.reason).toMatch(/evidence/i);
  });

  it('rejects a catalog observation for another repository', () => {
    const result = validateSpecialistProposal({
      route: 'BUG',
      issue,
      proposal: {
        status: 'INSUFFICIENT_INFORMATION',
        category: 'BUG',
        missingInformation: ['ENVIRONMENT'],
      },
      toolObservations: [
        {
          name: 'get_project_catalog',
          content: JSON.stringify({
            found: true,
            project: {
              repository: 'equipe/outro-projeto',
              responsibles: [],
              triageInstructions: [],
            },
          }),
        },
      ],
    });

    expect(result.kind).toBe('INVALID_SPECIALIST_RESULT');
  });

  it('rejects an evidence index that does not exist in the observed catalog', () => {
    const result = validateSpecialistProposal({
      route: 'BUG',
      issue,
      proposal: {
        status: 'READY',
        category: 'BUG',
        evidence: [
          {
            source: 'ISSUE_DESCRIPTION',
            quote: 'Ao enviar o formulário, recebo erro 500.',
          },
          {
            source: 'CATALOG_RESPONSIBLE',
            quote: 'time-plataforma',
            index: 4,
          },
        ],
        summaryEvidenceIndex: 0,
        affectedActionEvidenceIndex: 0,
        observedFailureEvidenceIndex: 0,
        nextStepKind: 'REQUEST_REPRO_STEPS_AND_LOG',
        missingInformation: [],
      },
      toolObservations: catalogObservation,
    });

    expect(result.kind).toBe('INVALID_SPECIALIST_RESULT');
  });

  it('rejects owner review when the catalog has no responsible', () => {
    const result = validateSpecialistProposal({
      route: 'BUG',
      issue,
      proposal: {
        status: 'READY',
        category: 'BUG',
        evidence: [
          {
            source: 'ISSUE_DESCRIPTION',
            quote: 'Ao enviar o formulário, recebo erro 500.',
          },
        ],
        summaryEvidenceIndex: 0,
        affectedActionEvidenceIndex: 0,
        observedFailureEvidenceIndex: 0,
        nextStepKind: 'REVIEW_WITH_PROJECT_OWNER',
        missingInformation: [],
      },
      toolObservations: [
        {
          name: 'get_project_catalog',
          content: JSON.stringify({
            found: true,
            project: {
              repository: issue.repository,
              responsibles: [],
              triageInstructions: [],
            },
          }),
        },
      ],
    });

    expect(result.kind).toBe('INVALID_SPECIALIST_RESULT');
  });
});
