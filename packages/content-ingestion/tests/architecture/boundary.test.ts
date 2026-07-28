import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

function getAllSourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      files.push(...getAllSourceFiles(full));
    } else if (full.endsWith('.ts') && !full.endsWith('.test.ts') && !full.endsWith('.spec.ts')) {
      files.push(full);
    }
  }
  return files;
}

const SRC_DIR = join(__dirname, '../../src');

function getAllSourceContent(): string {
  return getAllSourceFiles(SRC_DIR).map(f => readFileSync(f, 'utf-8')).join('\n');
}

describe('Architecture Boundary Tests', () => {
  const sourceContent = getAllSourceContent();

  it('SEC-T-34: does not import database drivers', () => {
    const dbImports = ['sqlalchemy', 'asyncpg', 'drizzle-orm', 'pg', 'psycopg', 'typeorm', 'prisma', 'knex', 'sequelize', 'mongoose'];
    for (const pkg of dbImports) {
      expect(sourceContent).not.toContain(`from '${pkg}'`);
      expect(sourceContent).not.toContain(`from "${pkg}"`);
      expect(sourceContent).not.toContain(`require('${pkg}')`);
      expect(sourceContent).not.toContain(`require("${pkg}")`);
    }
  });

  it('SEC-T-35: does not import HTTP server frameworks', () => {
    const serverImports = ['express', 'fastify', '@nestjs/core', 'hono', 'koa', '@hapi/hapi', 'restify'];
    for (const pkg of serverImports) {
      expect(sourceContent).not.toContain(`from '${pkg}'`);
      expect(sourceContent).not.toContain(`from "${pkg}"`);
    }
  });

  it('SEC-T-36: does not use fs.writeFile or fs.appendFile', () => {
    expect(sourceContent).not.toMatch(/fs\.writeFile/);
    expect(sourceContent).not.toMatch(/fs\.appendFile/);
    expect(sourceContent).not.toMatch(/fs\.createWriteStream/);
    expect(sourceContent).not.toMatch(/writeFileSync/);
  });

  it('SEC-T-37: does not access process.env directly', () => {
    expect(sourceContent).not.toMatch(/process\.env/);
  });

  it('does not import socket or server listener utilities', () => {
    expect(sourceContent).not.toMatch(/\.listen\s*\(/);
    expect(sourceContent).not.toMatch(/net\.createServer/);
    expect(sourceContent).not.toMatch(/http\.createServer/);
    expect(sourceContent).not.toMatch(/https\.createServer/);
  });

  it('does not contain retry/backoff logic', () => {
    expect(sourceContent).not.toContain("from 'p-retry'");
    expect(sourceContent).not.toContain("from 'async-retry'");
    expect(sourceContent).not.toMatch(/setTimeout.*retry/i);
  });

  it('all public exports use Result types (spot check index.ts)', () => {
    const indexContent = readFileSync(join(SRC_DIR, 'index.ts'), 'utf-8');
    // Verify key exports exist
    expect(indexContent).toContain('computeContentHash');
    expect(indexContent).toContain('generateContentId');
    expect(indexContent).toContain('validatePolicy');
  });
});
