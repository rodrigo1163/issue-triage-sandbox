import { validateSpecialistProposal } from '../analysis/analysis-validator.js';
import type { TriageGraphState } from '../types.js';

function shortenAnalysisError(error: string | undefined): string {
  const normalized = (error ?? 'Invalid specialist response')
    .replace(/\s+/g, ' ')
    .trim();
  return (normalized || 'Invalid specialist response').slice(0, 500);
}

export class ValidateAnalysisNode {
  execute(state: TriageGraphState): Partial<TriageGraphState> {
    if (state.failureKind === 'OPERATIONAL_FAILURE') {
      return {};
    }

    if (state.failureKind === 'INVALID_RESPONSE') {
      return {
        analysisDecision: 'INVALID_SPECIALIST_RESULT',
        analysisError: shortenAnalysisError(state.error),
      };
    }

    const route = state.intent;
    if (route !== 'BUG' && route !== 'IMPROVEMENT') {
      return {
        analysisDecision: 'INVALID_SPECIALIST_RESULT',
        analysisError: 'Specialist route is missing or unsupported',
      };
    }

    if (!state.specialistProposal || !state.specialistToolObservations) {
      return {
        analysisDecision: 'INVALID_SPECIALIST_RESULT',
        analysisError: 'Specialist proposal or catalog observation is missing',
      };
    }

    const result = validateSpecialistProposal({
      route,
      issue: state.issue,
      proposal: state.specialistProposal,
      toolObservations: state.specialistToolObservations,
    });

    if (result.kind === 'ANALYZED') {
      return {
        analysisDecision: result.kind,
        analysisResult: result.result,
      };
    }

    if (result.kind === 'INSUFFICIENT_INFORMATION') {
      return {
        analysisDecision: result.kind,
        missingInformation: result.missingInformation,
      };
    }

    return {
      analysisDecision: result.kind,
      analysisError: shortenAnalysisError(result.reason),
    };
  }
}
