import { z } from 'zod';

const EvidenceQuoteSchema = z
  .string()
  .min(1)
  .max(240)
  .refine((value) => value.trim().length > 0, {
    message: 'Evidence quote must not be blank',
  });

const IssueTitleEvidenceSchema = z
  .object({
    source: z.literal('ISSUE_TITLE'),
    quote: EvidenceQuoteSchema,
  })
  .strict();

const IssueDescriptionEvidenceSchema = z
  .object({
    source: z.literal('ISSUE_DESCRIPTION'),
    quote: EvidenceQuoteSchema,
  })
  .strict();

const CatalogResponsibleEvidenceSchema = z
  .object({
    source: z.literal('CATALOG_RESPONSIBLE'),
    quote: EvidenceQuoteSchema,
    index: z.number().int().nonnegative(),
  })
  .strict();

const CatalogTriageInstructionEvidenceSchema = z
  .object({
    source: z.literal('CATALOG_TRIAGE_INSTRUCTION'),
    quote: EvidenceQuoteSchema,
    index: z.number().int().nonnegative(),
  })
  .strict();

export const EvidenceSchema = z.discriminatedUnion('source', [
  IssueTitleEvidenceSchema,
  IssueDescriptionEvidenceSchema,
  CatalogResponsibleEvidenceSchema,
  CatalogTriageInstructionEvidenceSchema,
]);

export type Evidence = z.infer<typeof EvidenceSchema>;

export const CategorySchema = z.enum(['BUG', 'IMPROVEMENT', 'QUESTION']);
export type Category = z.infer<typeof CategorySchema>;

export const BugNextStepKindSchema = z.enum([
  'REQUEST_REPRO_STEPS_AND_LOG',
  'REQUEST_EXPECTED_BEHAVIOR',
  'REQUEST_ENVIRONMENT',
  'REPRODUCE_WITH_REPORTED_STEPS',
  'REVIEW_WITH_PROJECT_OWNER',
]);
export type BugNextStepKind = z.infer<typeof BugNextStepKindSchema>;

export const ImprovementNextStepKindSchema = z.enum([
  'CLARIFY_DESIRED_OUTCOME',
  'DEFINE_ACCEPTANCE_CRITERIA',
  'CLARIFY_SCOPE_AND_USERS',
  'REVIEW_WITH_PROJECT_OWNER',
  'BREAK_DOWN_REQUEST',
]);
export type ImprovementNextStepKind = z.infer<
  typeof ImprovementNextStepKindSchema
>;

export const BugMissingInformationKeySchema = z.enum([
  'REPRODUCTION_STEPS',
  'EXPECTED_BEHAVIOR',
  'ERROR_LOG',
  'ENVIRONMENT',
]);
export type BugMissingInformationKey = z.infer<
  typeof BugMissingInformationKeySchema
>;

export const ImprovementMissingInformationKeySchema = z.enum([
  'DESIRED_OUTCOME',
  'SCOPE',
  'AFFECTED_USERS',
  'ACCEPTANCE_CRITERIA',
]);
export type ImprovementMissingInformationKey = z.infer<
  typeof ImprovementMissingInformationKeySchema
>;

const EvidenceListSchema = z.array(EvidenceSchema).min(1).max(6);

export const BugReadyProposalSchema = z
  .object({
    status: z.literal('READY'),
    category: z.literal('BUG'),
    evidence: EvidenceListSchema,
    summaryEvidenceIndex: z.number().int().nonnegative(),
    affectedActionEvidenceIndex: z.number().int().nonnegative(),
    observedFailureEvidenceIndex: z.number().int().nonnegative(),
    nextStepKind: BugNextStepKindSchema,
    missingInformation: z
      .array(BugMissingInformationKeySchema)
      .max(4)
      .default([]),
  })
  .strict();

export type BugReadyProposal = z.infer<typeof BugReadyProposalSchema>;

export const BugInsufficientInformationProposalSchema = z
  .object({
    status: z.literal('INSUFFICIENT_INFORMATION'),
    category: z.literal('BUG'),
    missingInformation: z.array(BugMissingInformationKeySchema).min(1).max(4),
  })
  .strict();

export const BugSpecialistProposalSchema = z.discriminatedUnion('status', [
  BugReadyProposalSchema,
  BugInsufficientInformationProposalSchema,
]);

export type BugSpecialistProposal = z.infer<typeof BugSpecialistProposalSchema>;

export const ImprovementReadyProposalSchema = z
  .object({
    status: z.literal('READY'),
    category: z.literal('IMPROVEMENT'),
    evidence: EvidenceListSchema,
    summaryEvidenceIndex: z.number().int().nonnegative(),
    changeTargetEvidenceIndex: z.number().int().nonnegative(),
    desiredOutcomeEvidenceIndex: z.number().int().nonnegative(),
    nextStepKind: ImprovementNextStepKindSchema,
    missingInformation: z
      .array(ImprovementMissingInformationKeySchema)
      .max(4)
      .default([]),
  })
  .strict();

export type ImprovementReadyProposal = z.infer<
  typeof ImprovementReadyProposalSchema
>;

export const ImprovementInsufficientInformationProposalSchema = z
  .object({
    status: z.literal('INSUFFICIENT_INFORMATION'),
    category: z.literal('IMPROVEMENT'),
    missingInformation: z
      .array(ImprovementMissingInformationKeySchema)
      .min(1)
      .max(4),
  })
  .strict();

export const ImprovementSpecialistProposalSchema = z.discriminatedUnion(
  'status',
  [
    ImprovementReadyProposalSchema,
    ImprovementInsufficientInformationProposalSchema,
  ],
);

export type ImprovementSpecialistProposal = z.infer<
  typeof ImprovementSpecialistProposalSchema
>;

export const AnalysisResultSchema = z
  .object({
    category: CategorySchema,
    summary: z.string().min(1).max(600),
    nextStep: z.string().min(1).max(300),
    evidence: z.array(EvidenceSchema).min(1).max(6),
    missingInformation: z.array(z.string().min(1).max(160)).max(4),
  })
  .strict();

export type AnalysisResult = z.infer<typeof AnalysisResultSchema>;

export const AnalysisDecisionSchema = z.enum([
  'ANALYZED',
  'INSUFFICIENT_INFORMATION',
  'INVALID_SPECIALIST_RESULT',
]);
export type AnalysisDecision = z.infer<typeof AnalysisDecisionSchema>;

export const AnalysisFailureKindSchema = z.enum([
  'INVALID_RESPONSE',
  'OPERATIONAL_FAILURE',
]);
export type AnalysisFailureKind = z.infer<typeof AnalysisFailureKindSchema>;

export const ToolObservationSchema = z
  .object({
    name: z.string(),
    content: z.string(),
  })
  .strict();

export type ToolObservation = z.infer<typeof ToolObservationSchema>;
