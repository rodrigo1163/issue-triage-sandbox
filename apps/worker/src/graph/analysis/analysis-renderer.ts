import type {
  AnalysisResult,
  BugMissingInformationKey,
  BugNextStepKind,
  BugReadyProposal,
  Evidence,
  ImprovementMissingInformationKey,
  ImprovementNextStepKind,
  ImprovementReadyProposal,
} from './analysis-schemas.js';

const BUG_NEXT_STEPS: Record<BugNextStepKind, string> = {
  REQUEST_REPRO_STEPS_AND_LOG:
    'Pedir os passos de reprodução e o log ou a mensagem completa do erro.',
  REQUEST_EXPECTED_BEHAVIOR:
    'Pedir o comportamento esperado e o comportamento observado.',
  REQUEST_ENVIRONMENT: 'Pedir a versão e o ambiente em que a falha ocorreu.',
  REPRODUCE_WITH_REPORTED_STEPS:
    'Reproduzir os passos já relatados e registrar o resultado.',
  REVIEW_WITH_PROJECT_OWNER:
    'Encaminhar o relato ao responsável indicado no catálogo para organizar a investigação.',
};

const IMPROVEMENT_NEXT_STEPS: Record<ImprovementNextStepKind, string> = {
  CLARIFY_DESIRED_OUTCOME:
    'Pedir que o resultado esperado seja descrito de forma concreta.',
  DEFINE_ACCEPTANCE_CRITERIA:
    'Definir com o solicitante e o responsável critérios de aceite verificáveis.',
  CLARIFY_SCOPE_AND_USERS:
    'Esclarecer o alcance da mudança e os usuários afetados.',
  REVIEW_WITH_PROJECT_OWNER:
    'Alinhar a proposta com o responsável indicado no catálogo.',
  BREAK_DOWN_REQUEST: 'Dividir a mudança descrita em partes verificáveis.',
};

const BUG_MISSING_INFORMATION: Record<BugMissingInformationKey, string> = {
  REPRODUCTION_STEPS: 'Passos de reprodução',
  EXPECTED_BEHAVIOR: 'Comportamento esperado',
  ERROR_LOG: 'Log ou mensagem completa do erro',
  ENVIRONMENT: 'Versão e ambiente',
};

const IMPROVEMENT_MISSING_INFORMATION: Record<
  ImprovementMissingInformationKey,
  string
> = {
  DESIRED_OUTCOME: 'Resultado desejado',
  SCOPE: 'Escopo da mudança',
  AFFECTED_USERS: 'Usuários afetados',
  ACCEPTANCE_CRITERIA: 'Critérios de aceite',
};

function renderSummary(prefix: string, evidence: Evidence): string {
  return `${prefix}: ‘${evidence.quote}’`;
}

export function renderBugAnalysis(
  proposal: BugReadyProposal,
  summaryEvidence: Evidence,
): AnalysisResult {
  return {
    category: 'BUG',
    summary: renderSummary('Relato de falha', summaryEvidence),
    nextStep: BUG_NEXT_STEPS[proposal.nextStepKind],
    evidence: proposal.evidence,
    missingInformation: proposal.missingInformation.map(
      (key) => BUG_MISSING_INFORMATION[key],
    ),
  };
}

export function renderImprovementAnalysis(
  proposal: ImprovementReadyProposal,
  summaryEvidence: Evidence,
): AnalysisResult {
  return {
    category: 'IMPROVEMENT',
    summary: renderSummary('Pedido de melhoria', summaryEvidence),
    nextStep: IMPROVEMENT_NEXT_STEPS[proposal.nextStepKind],
    evidence: proposal.evidence,
    missingInformation: proposal.missingInformation.map(
      (key) => IMPROVEMENT_MISSING_INFORMATION[key],
    ),
  };
}

export function renderBugMissingInformation(
  keys: BugMissingInformationKey[],
): string[] {
  return keys.map((key) => BUG_MISSING_INFORMATION[key]);
}

export function renderImprovementMissingInformation(
  keys: ImprovementMissingInformationKey[],
): string[] {
  return keys.map((key) => IMPROVEMENT_MISSING_INFORMATION[key]);
}
