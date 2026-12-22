import { z } from 'zod';
import {
  AnalysisDecisionSchema,
  AnalysisFailureKindSchema,
  AnalysisResultSchema,
  BugSpecialistProposalSchema,
  ImprovementSpecialistProposalSchema,
  ToolObservationSchema,
} from './analysis/analysis-schemas.js';

export const IssueIntentSchema = z
  .object({
    intent: z.enum(['BUG', 'IMPROVEMENT', 'QUESTION', 'HUMAN_REVIEW']),
    reason: z.string().trim().min(1),
    missingInformation: z.array(z.string().trim().min(1)).default([]),
  })
  .strict();

const TriageIssueSchema = z.object({
  repository: z.string().min(1),
  issueNumber: z.number().int().positive(),
  title: z.string().min(1),
  description: z.string().nullable(),
});

export const TriageGraphStateSchema = z.object({
  issue: TriageIssueSchema,
  intent: IssueIntentSchema.shape.intent.optional(),
  reason: z.string().optional(),
  missingInformation: z.array(z.string()).default([]),
  error: z.string().optional(),
  failureKind: AnalysisFailureKindSchema.optional(),
  specialistProposal: z
    .union([BugSpecialistProposalSchema, ImprovementSpecialistProposalSchema])
    .optional(),
  specialistToolObservations: z.array(ToolObservationSchema).optional(),
  analysisDecision: AnalysisDecisionSchema.optional(),
  analysisResult: AnalysisResultSchema.optional(),
  analysisError: z.string().optional(),
});

export type IssueIntent = z.infer<typeof IssueIntentSchema>;
export type TriageIssue = z.infer<typeof TriageIssueSchema>;
export type TriageGraphInput = z.input<typeof TriageGraphStateSchema>;
export type TriageGraphState = z.infer<typeof TriageGraphStateSchema>;
