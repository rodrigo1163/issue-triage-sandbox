import { ProjectCatalogToolResultSchema } from '../../tools/project-catalog.tool.js';
import type { ToolObservation } from '../services/triage-llm-client.js';
import type { TriageIssue } from '../types.js';
import {
  BugSpecialistProposalSchema,
  type BugSpecialistProposal,
  type BugReadyProposal,
  ImprovementSpecialistProposalSchema,
  type ImprovementSpecialistProposal,
  type ImprovementReadyProposal,
  type AnalysisResult,
  type Evidence,
} from './analysis-schemas.js';
import {
  renderBugAnalysis,
  renderBugMissingInformation,
  renderImprovementAnalysis,
  renderImprovementMissingInformation,
} from './analysis-renderer.js';

type BugInsufficientProposal = Extract<
  BugSpecialistProposal,
  { status: 'INSUFFICIENT_INFORMATION' }
>;
type ImprovementInsufficientProposal = Extract<
  ImprovementSpecialistProposal,
  { status: 'INSUFFICIENT_INFORMATION' }
>;

export type SpecialistRoute = 'BUG' | 'IMPROVEMENT';

export type SpecialistValidationResult =
  | {
      kind: 'ANALYZED';
      result: AnalysisResult;
    }
  | {
      kind: 'INSUFFICIENT_INFORMATION';
      missingInformation: string[];
    }
  | {
      kind: 'INVALID_SPECIALIST_RESULT';
      reason: string;
    };

type CatalogProject = {
  repository: string;
  responsibles: string[];
  triageInstructions: string[];
};

function invalid(reason: string): SpecialistValidationResult {
  return { kind: 'INVALID_SPECIALIST_RESULT', reason };
}

function parseCatalogObservation(
  observations: ToolObservation[],
  repository: string,
): CatalogProject | SpecialistValidationResult {
  if (
    observations.length !== 1 ||
    observations[0]?.name !== 'get_project_catalog'
  ) {
    return invalid('Expected exactly one get_project_catalog observation');
  }

  let content: unknown;
  try {
    content = JSON.parse(observations[0].content);
  } catch {
    return invalid('Catalog tool observation is not valid JSON');
  }

  const parsed = ProjectCatalogToolResultSchema.safeParse(content);
  if (!parsed.success) {
    return invalid('Catalog tool observation has an invalid shape');
  }

  if (!parsed.data.found) {
    return invalid(
      'Catalog tool observation did not find an active repository',
    );
  }

  if (parsed.data.project.repository !== repository) {
    return invalid('Catalog tool observation belongs to another repository');
  }

  return parsed.data.project;
}

function validateEvidence(
  evidence: Evidence,
  issue: TriageIssue,
  project: CatalogProject,
): string | undefined {
  switch (evidence.source) {
    case 'ISSUE_TITLE':
      if (!issue.title.includes(evidence.quote)) {
        return 'Evidence quote is not present in the issue title';
      }
      return undefined;
    case 'ISSUE_DESCRIPTION':
      if (!issue.description?.includes(evidence.quote)) {
        return 'Evidence quote is not present in the issue description';
      }
      return undefined;
    case 'CATALOG_RESPONSIBLE': {
      const value = project.responsibles[evidence.index];
      if (!value || !value.includes(evidence.quote)) {
        return 'Evidence quote is not present in the referenced catalog responsible';
      }
      return undefined;
    }
    case 'CATALOG_TRIAGE_INSTRUCTION': {
      const value = project.triageInstructions[evidence.index];
      if (!value || !value.includes(evidence.quote)) {
        return 'Evidence quote is not present in the referenced catalog instruction';
      }
      return undefined;
    }
  }
}

function ensureIssueEvidence(evidence: Evidence[]): string | undefined {
  return evidence.some(
    (item) =>
      item.source === 'ISSUE_TITLE' || item.source === 'ISSUE_DESCRIPTION',
  )
    ? undefined
    : 'At least one evidence item must come from the issue';
}

function getIssueEvidence(
  evidence: Evidence[],
  index: number,
  fieldName: string,
): Evidence | SpecialistValidationResult {
  const selected = evidence[index];
  if (!selected) {
    return invalid(`${fieldName} points outside the evidence list`);
  }
  if (
    selected.source !== 'ISSUE_TITLE' &&
    selected.source !== 'ISSUE_DESCRIPTION'
  ) {
    return invalid(`${fieldName} must point to issue evidence`);
  }
  return selected;
}

function hasDuplicateKeys(keys: string[]): boolean {
  return new Set(keys).size !== keys.length;
}

export function validateSpecialistProposal(input: {
  route: SpecialistRoute;
  issue: TriageIssue;
  proposal: unknown;
  toolObservations: ToolObservation[];
}): SpecialistValidationResult {
  const parsedProposal =
    input.route === 'BUG'
      ? BugSpecialistProposalSchema.safeParse(input.proposal)
      : ImprovementSpecialistProposalSchema.safeParse(input.proposal);

  if (!parsedProposal.success) {
    return invalid('Specialist response does not match the route schema');
  }

  const project = parseCatalogObservation(
    input.toolObservations,
    input.issue.repository,
  );
  if ('kind' in project) {
    return project;
  }

  if (parsedProposal.data.status === 'INSUFFICIENT_INFORMATION') {
    const missingInformation =
      input.route === 'BUG'
        ? (parsedProposal.data as BugSpecialistProposal).missingInformation
        : (parsedProposal.data as ImprovementSpecialistProposal)
            .missingInformation;

    if (hasDuplicateKeys(missingInformation)) {
      return invalid(
        'Specialist response contains duplicate missing-information keys',
      );
    }

    return {
      kind: 'INSUFFICIENT_INFORMATION',
      missingInformation:
        input.route === 'BUG'
          ? renderBugMissingInformation(
              missingInformation as BugInsufficientProposal['missingInformation'],
            )
          : renderImprovementMissingInformation(
              missingInformation as ImprovementInsufficientProposal['missingInformation'],
            ),
    };
  }

  const proposal = parsedProposal.data;
  if (
    proposal.nextStepKind === 'REVIEW_WITH_PROJECT_OWNER' &&
    project.responsibles.length === 0
  ) {
    return invalid(
      'REVIEW_WITH_PROJECT_OWNER requires a responsible in the project catalog',
    );
  }

  const evidenceError = proposal.evidence
    .map((item) => validateEvidence(item, input.issue, project))
    .find((error): error is string => Boolean(error));
  if (evidenceError) {
    return invalid(evidenceError);
  }

  const issueEvidenceError = ensureIssueEvidence(proposal.evidence);
  if (issueEvidenceError) {
    return invalid(issueEvidenceError);
  }

  const summaryEvidence = getIssueEvidence(
    proposal.evidence,
    proposal.summaryEvidenceIndex,
    'summaryEvidenceIndex',
  );
  if ('kind' in summaryEvidence) {
    return summaryEvidence;
  }

  if (input.route === 'BUG') {
    const bugProposal = proposal as BugReadyProposal;
    const affectedActionEvidence = getIssueEvidence(
      bugProposal.evidence,
      bugProposal.affectedActionEvidenceIndex,
      'affectedActionEvidenceIndex',
    );
    if ('kind' in affectedActionEvidence) {
      return affectedActionEvidence;
    }

    const observedFailureEvidence = getIssueEvidence(
      bugProposal.evidence,
      bugProposal.observedFailureEvidenceIndex,
      'observedFailureEvidenceIndex',
    );
    if ('kind' in observedFailureEvidence) {
      return observedFailureEvidence;
    }

    return {
      kind: 'ANALYZED',
      result: renderBugAnalysis(bugProposal, summaryEvidence),
    };
  }

  const improvementProposal = proposal as ImprovementReadyProposal;
  const changeTargetEvidence = getIssueEvidence(
    improvementProposal.evidence,
    improvementProposal.changeTargetEvidenceIndex,
    'changeTargetEvidenceIndex',
  );
  if ('kind' in changeTargetEvidence) {
    return changeTargetEvidence;
  }

  const desiredOutcomeEvidence = getIssueEvidence(
    improvementProposal.evidence,
    improvementProposal.desiredOutcomeEvidenceIndex,
    'desiredOutcomeEvidenceIndex',
  );
  if ('kind' in desiredOutcomeEvidence) {
    return desiredOutcomeEvidence;
  }

  return {
    kind: 'ANALYZED',
    result: renderImprovementAnalysis(improvementProposal, summaryEvidence),
  };
}
