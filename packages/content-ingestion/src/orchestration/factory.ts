import type { ApprovedDomainPolicy } from '../policy/types.js';
import { createSafeFetchPort } from '../safe-fetch/factory.js';
import { ParserRegistry } from '../parser/parser-registry.js';
import { HtmlJsonLdParser } from '../parser/html-jsonld-parser.js';
import { RssAtomParser } from '../parser/rss-atom-parser.js';
import { JsonParser } from '../parser/json-parser.js';
import type { EnrichmentPort } from '../enrichment/types.js';
import { ContentIngestionApp } from './content-ingestion-app.js';
import { JobPostingUrlImporter } from './job-posting-url-importer.js';

export interface CreateContentIngestionAppConfig {
  policies: ApprovedDomainPolicy[];
  enrichmentPort?: EnrichmentPort;
}

export function createContentIngestionApp(config: CreateContentIngestionAppConfig): {
  app: ContentIngestionApp;
  importer: JobPostingUrlImporter;
} {
  const safeFetchPort = createSafeFetchPort(config.policies);

  const parserRegistry = new ParserRegistry();

  // Register HTML/JSON-LD parser (highest priority for HTML content)
  parserRegistry.register({
    parserId: 'html-jsonld-parser',
    parserVersion: '1.0.0',
    priority: 10,
    supportedContentTypes: new Set([
      'text/html',
      'application/xhtml+xml',
    ]),
    urlPatterns: null,
    structuralSignals: ['<!DOCTYPE', '<html', '<head'],
    instance: new HtmlJsonLdParser(),
  });

  // Register RSS/Atom parser
  parserRegistry.register({
    parserId: 'rss-atom-parser',
    parserVersion: '1.0.0',
    priority: 20,
    supportedContentTypes: new Set([
      'application/rss+xml',
      'application/atom+xml',
      'application/xml',
      'text/xml',
    ]),
    urlPatterns: [/\/feed\/?$/i, /\/rss\/?$/i, /\/atom\.xml$/i, /\.rss$/i],
    structuralSignals: ['<rss', '<feed', '<channel>'],
    instance: new RssAtomParser(),
  });

  // Register JSON parser
  parserRegistry.register({
    parserId: 'json-parser',
    parserVersion: '1.0.0',
    priority: 30,
    supportedContentTypes: new Set([
      'application/json',
      'application/ld+json',
    ]),
    urlPatterns: [/\.json$/i],
    structuralSignals: ['{"@context"', '{"@type"'],
    instance: new JsonParser(),
  });

  const app = new ContentIngestionApp(safeFetchPort, parserRegistry, config.enrichmentPort);
  const importer = new JobPostingUrlImporter(safeFetchPort, parserRegistry);

  return { app, importer };
}
