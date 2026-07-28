import type { CanonicalContent } from '../parser/types.js';
import type { IngestionError } from '../error/types.js';

export enum RunStatus {
  SUCCESS = 'SUCCESS',
  PARTIAL_SUCCESS = 'PARTIAL_SUCCESS',
  FAILED = 'FAILED',
}

export type PartialResultPolicy =
  | { readonly tag: 'FAIL_ALL_ON_ANY_ERROR' }
  | { readonly tag: 'ALLOW_PARTIAL' }
  | { readonly tag: 'REQUIRE_MINIMUM_N'; readonly minimumCount: number };

export interface IngestionRun {
  readonly runId: string;
  readonly correlationId: string;
  readonly status: RunStatus;
  readonly canonicalItems: readonly CanonicalContent[];
  readonly errors: readonly IngestionError[];
  readonly fatalError: IngestionError | null;
  readonly startedAt: Date;
  readonly completedAt: Date;
  readonly totalDurationMs: number;
}

export interface IngestCommand {
  readonly urls: readonly string[];
  readonly policyId: string;
  readonly partialResultPolicy: PartialResultPolicy;
  readonly enrichmentCapability?: string;
}

export interface JobPostingUrlRequest {
  readonly url: string;
  readonly policyId: string;
}

export interface SalaryRange {
  readonly min: number | null;
  readonly max: number | null;
  readonly currency: string | null;
  readonly period: string | null;
}

export interface JobPostingDraft {
  readonly sourceUrl: string;
  readonly title: string | null;
  readonly company: string | null;
  readonly location: string | null;
  readonly descriptionText: string | null;
  readonly descriptionHtml: string | null;
  readonly salary: SalaryRange | null;
  readonly employmentType: string | null;
  readonly publishedAt: Date | null;
  readonly contentId: string;
  readonly contentHash: string;
  readonly structuredData: Record<string, unknown> | null;
}
