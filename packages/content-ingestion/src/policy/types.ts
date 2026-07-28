export interface ApprovedDomainPolicy {
  readonly policy_id: string;
  readonly allowed_domains: Set<string>;
  readonly scheme: 'https' | 'http';
  readonly allowed_ports: Set<number>;
  readonly max_redirect_hops: number;
  readonly max_compressed_bytes: number;
  readonly max_decompressed_bytes: number;
  readonly rate_limit_rps: number | null;
  readonly rate_limit_burst: number | null;
  readonly robots_txt_compliance: boolean;
  readonly custom_headers: Record<string, string>;
  readonly description: string | null;
}

export interface PolicyReloadReport {
  readonly policy_id: string;
  readonly loaded_at: Date;
  readonly domain_count: number;
  readonly validation_errors: readonly ConfigError[];
}

export interface ConfigError {
  readonly field: string;
  readonly message: string;
}
