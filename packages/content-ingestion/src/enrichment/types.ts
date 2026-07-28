import type { AiInvocationMeta } from '../parser/types.js';

export interface EnrichmentRequest {
  text: string;
  capability: string;
  config?: Record<string, unknown>;
}

export interface EnrichmentResponse {
  meta: AiInvocationMeta;
  payload: Record<string, unknown>;
}

export interface EnrichmentPort {
  enrich(request: EnrichmentRequest): Promise<EnrichmentResponse>;
}

export class EnrichmentError extends Error {
  constructor(
    public readonly code: string,
    public readonly invocationMeta: AiInvocationMeta | null,
    message: string,
  ) {
    super(message);
    this.name = 'EnrichmentError';
  }
}
