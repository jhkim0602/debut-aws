export interface SafeFetchRequest {
  url: string;
  policyId: string;
  allowedContentTypes: Set<string>;
  connectTimeoutMs: number;
  readTimeoutMs: number;
  totalTimeoutMs: number;
  maxCompressedBytes: number;
  maxDecompressedBytes: number;
  maxRedirectHops: number;
  followRedirects: boolean;
  callerCorrelationId: string;
  userAgent: string;
  acceptEncoding: Set<string>;
}

export interface RedirectHop {
  url: string;
  resolvedIp: string;
  statusCode: number;
  tlsVerified: boolean;
  dnsLookupMs: number;
}

export interface FetchProvenance {
  requestedUrl: string;
  finalUrl: string;
  redirectChain: RedirectHop[];
  resolvedIp: string;
  tlsVerified: boolean;
  tlsProtocolVersion: string | null;
  tlsCipherSuite: string | null;
  certificateFingerprintSha256: string | null;
  dnsLookupMs: number;
  connectMs: number;
  ttfbMs: number;
  totalMs: number;
  contentHash: string;
  compressedSize: number;
  decompressedSize: number;
  contentType: string;
  contentEncoding: string | null;
  httpVersion: string;
  serverHeader: string | null;
  fetchedAt: Date;
  policyId: string;
  parserId: string | null;
  correlationId: string;
}

export interface FetchedDocument {
  url: string;
  finalUrl: string;
  redirectChain: RedirectHop[];
  statusCode: number;
  contentType: string;
  charset: string | null;
  bodyBytes: Buffer;
  compressedSize: number;
  decompressedSize: number;
  contentHash: string;
  fetchedAt: Date;
  provenance: FetchProvenance;
  policyId: string;
  responseHeaders: Record<string, string>;
}
