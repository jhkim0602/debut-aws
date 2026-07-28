/**
 * TLS connection configuration.
 * Used as a configuration builder; actual TLS negotiation happens
 * via undici/fetch in the SafeFetchPort.
 */
export interface TlsConnectionConfig {
  hostname: string;
  pinnedIp: string;
  port: number;
  connectTimeoutMs: number;
}

/**
 * Builds a TLS connection configuration for use with the fetch layer.
 */
export function buildTlsConfig(params: {
  hostname: string;
  pinnedIp: string;
  port: number;
  connectTimeoutMs: number;
}): TlsConnectionConfig {
  return {
    hostname: params.hostname,
    pinnedIp: params.pinnedIp,
    port: params.port,
    connectTimeoutMs: params.connectTimeoutMs,
  };
}
