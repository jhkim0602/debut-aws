import type { CanonicalContent } from '../parser/types.js';
import type { IngestionError } from '../error/types.js';
import { IngestionErrorCode } from '../error/types.js';
import { createIngestionError } from '../error/factories.js';
import { type PartialResultPolicy, RunStatus } from './types.js';

export interface PolicyApplicationResult {
  status: RunStatus;
  canonicalItems: CanonicalContent[];
  errors: IngestionError[];
  fatalError: IngestionError | null;
}

export function applyPartialResultPolicy(params: {
  successItems: CanonicalContent[];
  failedItems: IngestionError[];
  policy: PartialResultPolicy;
  correlationId: string;
}): PolicyApplicationResult {
  const { successItems, failedItems, policy, correlationId } = params;

  switch (policy.tag) {
    case 'FAIL_ALL_ON_ANY_ERROR': {
      if (failedItems.length > 0) {
        const fatalError = failedItems[0] ?? createIngestionError({
          code: IngestionErrorCode.INGESTION_PARSE_FAILED,
          message: 'One or more URLs failed processing',
          correlationId,
        });
        return {
          status: RunStatus.FAILED,
          canonicalItems: [],
          errors: failedItems,
          fatalError,
        };
      }
      return {
        status: RunStatus.SUCCESS,
        canonicalItems: successItems,
        errors: [],
        fatalError: null,
      };
    }

    case 'ALLOW_PARTIAL': {
      if (successItems.length === 0 && failedItems.length > 0) {
        return {
          status: RunStatus.FAILED,
          canonicalItems: [],
          errors: failedItems,
          fatalError: failedItems[0] ?? null,
        };
      }
      if (failedItems.length > 0) {
        return {
          status: RunStatus.PARTIAL_SUCCESS,
          canonicalItems: successItems,
          errors: failedItems,
          fatalError: null,
        };
      }
      return {
        status: RunStatus.SUCCESS,
        canonicalItems: successItems,
        errors: [],
        fatalError: null,
      };
    }

    case 'REQUIRE_MINIMUM_N': {
      if (successItems.length >= policy.minimumCount) {
        const status = failedItems.length > 0 ? RunStatus.PARTIAL_SUCCESS : RunStatus.SUCCESS;
        return {
          status,
          canonicalItems: successItems,
          errors: failedItems,
          fatalError: null,
        };
      }
      const fatalError = createIngestionError({
        code: IngestionErrorCode.INGESTION_PARSE_FAILED,
        message: `Only ${successItems.length} items succeeded, but minimum ${policy.minimumCount} required`,
        correlationId,
      });
      return {
        status: RunStatus.FAILED,
        canonicalItems: [],
        errors: failedItems,
        fatalError,
      };
    }
  }
}
