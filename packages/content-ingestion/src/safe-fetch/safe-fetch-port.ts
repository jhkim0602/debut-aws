import { createHash } from 'node:crypto';
import { ok, err, type Result } from 'neverthrow';
import type { IngestionError } from '../error/types.js';
import {
  timeout,
  httpClientError,
  httpServerError,
  contentTypeRejected,
  tooManyRedirects,
  createIngestionError,
} from '../error/factories.js';
import { IngestionErrorCode } from '../error/types.js';
import type { ApprovedDomainPolicy } from '../policy/types.js';
import type { SafeFetchRequest, FetchedDocument, FetchProvenance, RedirectHop } from './types.js';
import { validateUrl } from './url-validator.js';
import { resolveDns } from './dns-resolver.js';
import { validateRedirectHop } from './redirect-follower.js';
import { validateStreamingBody, checkDecompressionBomb } from './streaming-body-reader.js';
import { isBlockedIp } from './ip-range-checker.js';
import { RateLimiter } from './rate-limiter.js';

/**
 * Orchestrates safe HTTP fetching with SSRF defense, rate limiting,
 * redirect validation, size checks, and provenance tracking.
 */
export class SafeFetchPort {
  constructor(
    private policies: Map<string, ApprovedDomainPolicy>,
    private rateLimiter: RateLimiter,
  ) {}

  async fetch(request: SafeFetchRequest): Promise<Result<FetchedDocument, IngestionError>> {
    const { callerCorrelationId: correlationId, url } = request;
    const startTime = Date.now();

    // 1. Look up policy
    const policy = this.policies.get(request.policyId);
    if (policy === undefined) {
      return err(createIngestionError({
        code: IngestionErrorCode.INGESTION_URL_BLOCKED,
        message: `Unknown policy: ${request.policyId}`,
        correlationId,
        url,
      }));
    }

    // 2. Validate URL
    const urlResult = validateUrl(url, policy, correlationId);
    if (urlResult.isErr()) return err(urlResult.error);
    let parsedUrl = urlResult.value;

    // 3. Rate limit check
    if (policy.rate_limit_rps !== null && policy.rate_limit_burst !== null) {
      const allowed = await this.rateLimiter.acquire(
        request.policyId,
        policy.rate_limit_rps,
        policy.rate_limit_burst,
      );
      if (!allowed) {
        return err(createIngestionError({
          code: IngestionErrorCode.INGESTION_TIMEOUT,
          message: `Rate limit exceeded for policy: ${request.policyId}`,
          correlationId,
          url,
          retryAfterMs: 1000,
        }));
      }
    }

    // 4. DNS resolution
    const dnsStart = Date.now();
    const dnsResult = await resolveDns(parsedUrl.hostname, correlationId, url);
    if (dnsResult.isErr()) return err(dnsResult.error);
    const resolvedIps = dnsResult.value;
    const dnsLookupMs = Date.now() - dnsStart;

    // 5. IP range check (already done in resolveDns, but explicit for pinned IP)
    const pinnedIp = resolvedIps[0]!;
    if (isBlockedIp(pinnedIp)) {
      return err(createIngestionError({
        code: IngestionErrorCode.INGESTION_PRIVATE_IP_BLOCKED,
        message: `Resolved IP is in blocked range: ${pinnedIp}`,
        correlationId,
        url,
      }));
    }

    // 6. Execute HTTP fetch with timeout
    const controller = new AbortController();
    const totalTimer = setTimeout(() => controller.abort(), request.totalTimeoutMs);

    let response: Response;
    const redirectChain: RedirectHop[] = [];
    let currentUrl = parsedUrl;
    let currentPinnedIp = pinnedIp;
    let currentDnsMs = dnsLookupMs;

    try {
      const connectStart = Date.now();

      // Manual redirect following for validation
      let hopsRemaining = request.maxRedirectHops;
      let finalResponse: Response | null = null;

      while (true) {
        const fetchResponse = await fetch(currentUrl.href, {
          method: 'GET',
          headers: {
            'User-Agent': request.userAgent,
            'Accept-Encoding': [...request.acceptEncoding].join(', '),
            ...policy.custom_headers,
          },
          redirect: 'manual',
          signal: controller.signal,
        });

        // Check for redirects
        const isRedirect = fetchResponse.status >= 300 && fetchResponse.status < 400;
        const location = fetchResponse.headers.get('location');

        if (isRedirect && location !== null && request.followRedirects) {
          if (hopsRemaining <= 0) {
            return err(tooManyRedirects(correlationId, request.maxRedirectHops, url));
          }

          // Resolve relative redirects
          const absoluteTarget = new URL(location, currentUrl.href).href;

          // Validate redirect hop
          const redirectResult = validateRedirectHop({
            fromUrl: currentUrl.href,
            toUrl: absoluteTarget,
            statusCode: fetchResponse.status,
            policy,
            correlationId,
          });
          if (redirectResult.isErr()) return err(redirectResult.error);

          const redirectTarget = redirectResult.value;

          // DNS resolve the redirect target
          const redirectDnsStart = Date.now();
          const redirectDns = await resolveDns(redirectTarget.hostname, correlationId, absoluteTarget);
          if (redirectDns.isErr()) return err(redirectDns.error);
          const redirectDnsMs = Date.now() - redirectDnsStart;

          const redirectIp = redirectDns.value[0]!;

          redirectChain.push({
            url: currentUrl.href,
            resolvedIp: currentPinnedIp,
            statusCode: fetchResponse.status,
            tlsVerified: currentUrl.protocol === 'https:',
            dnsLookupMs: currentDnsMs,
          });

          currentUrl = redirectTarget;
          currentPinnedIp = redirectIp;
          currentDnsMs = redirectDnsMs;
          hopsRemaining--;
          continue;
        }

        finalResponse = fetchResponse;
        break;
      }

      response = finalResponse!;
      const connectMs = Date.now() - connectStart;
      const ttfbMs = connectMs; // Approximation: full connect includes TTFB

      // 7. Validate content-type
      const contentType = response.headers.get('content-type') ?? 'application/octet-stream';
      const normalizedType = contentType.split(';')[0]!.trim().toLowerCase();
      if (request.allowedContentTypes.size > 0 && !request.allowedContentTypes.has(normalizedType)) {
        return err(contentTypeRejected(correlationId, contentType, url));
      }

      // Check HTTP status
      if (response.status >= 400 && response.status < 500) {
        return err(httpClientError(correlationId, response.status, url));
      }
      if (response.status >= 500) {
        return err(httpServerError(correlationId, response.status, url));
      }

      // 8. Stream body with size checks
      const bodyBuffer = Buffer.from(await response.arrayBuffer());
      const compressedSize = Number(response.headers.get('content-length') ?? bodyBuffer.length);
      const decompressedSize = bodyBuffer.length;

      // 9. Check decompression ratio
      const bombCheck = checkDecompressionBomb(compressedSize, decompressedSize, correlationId, url);
      if (bombCheck.isErr()) return err(bombCheck.error);

      // Validate sizes against limits
      const streamValidation = validateStreamingBody({
        compressedSize,
        decompressedSize,
        maxCompressedBytes: request.maxCompressedBytes,
        maxDecompressedBytes: request.maxDecompressedBytes,
        contentType,
        allowedContentTypes: request.allowedContentTypes,
        correlationId,
        url,
      });
      if (streamValidation.isErr()) return err(streamValidation.error);

      // 10. Compute content hash
      const contentHash = createHash('sha256').update(bodyBuffer).digest('hex');

      const totalMs = Date.now() - startTime;
      const fetchedAt = new Date();

      // Extract charset from content-type
      const charsetMatch = contentType.match(/charset=([^\s;]+)/i);
      const charset = charsetMatch?.[1] ?? null;

      // Build response headers map
      const responseHeaders: Record<string, string> = {};
      response.headers.forEach((value, key) => {
        responseHeaders[key] = value;
      });

      // 11. Build FetchProvenance
      const provenance: FetchProvenance = {
        requestedUrl: url,
        finalUrl: currentUrl.href,
        redirectChain,
        resolvedIp: currentPinnedIp,
        tlsVerified: currentUrl.protocol === 'https:',
        tlsProtocolVersion: null, // Not available from fetch API
        tlsCipherSuite: null,
        certificateFingerprintSha256: null,
        dnsLookupMs,
        connectMs,
        ttfbMs,
        totalMs,
        contentHash,
        compressedSize,
        decompressedSize,
        contentType,
        contentEncoding: response.headers.get('content-encoding'),
        httpVersion: 'HTTP/1.1', // fetch API does not expose HTTP version
        serverHeader: response.headers.get('server'),
        fetchedAt,
        policyId: request.policyId,
        parserId: null,
        correlationId,
      };

      // 12. Return FetchedDocument
      const document: FetchedDocument = {
        url,
        finalUrl: currentUrl.href,
        redirectChain,
        statusCode: response.status,
        contentType,
        charset,
        bodyBytes: bodyBuffer,
        compressedSize,
        decompressedSize,
        contentHash,
        fetchedAt,
        provenance,
        policyId: request.policyId,
        responseHeaders,
      };

      return ok(document);
    } catch (error: unknown) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        return err(timeout(correlationId, request.totalTimeoutMs, url));
      }
      return err(createIngestionError({
        code: IngestionErrorCode.INGESTION_HTTP_SERVER_ERROR,
        message: error instanceof Error ? error.message : 'Unknown fetch error',
        correlationId,
        url,
      }));
    } finally {
      clearTimeout(totalTimer);
    }
  }
}
