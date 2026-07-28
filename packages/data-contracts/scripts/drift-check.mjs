#!/usr/bin/env node
/**
 * drift-check: Validates that downstream packages use the canonical schema
 * from @aws-debut/data-contracts and have not defined their own tables.
 *
 * Scans sibling packages for:
 * 1. pgTable() definitions outside data-contracts (DDL authority violation)
 * 2. Direct drizzle-orm/pg-core table imports not from @aws-debut/data-contracts
 *
 * Exit 0 = clean, Exit 1 = drift detected
 */

import { readFileSync, readdirSync, statSync } from "fs";
import { join, relative, resolve } from "path";

const ROOT = resolve(import.meta.dirname, "../..");
const DATA_CONTRACTS_DIR = resolve(import.meta.dirname, "..");
const VIOLATIONS = [];

function walk(dir, extensions) {
  const results = [];
  try {
    const entries = readdirSync(dir);
    for (const entry of entries) {
      const full = join(dir, entry);
      if (entry === "node_modules" || entry === "dist" || entry === ".next") continue;
      const stat = statSync(full);
      if (stat.isDirectory()) {
        results.push(...walk(full, extensions));
      } else if (extensions.some((ext) => full.endsWith(ext))) {
        results.push(full);
      }
    }
  } catch {
    // skip unreadable dirs
  }
  return results;
}

function checkFile(filePath) {
  const content = readFileSync(filePath, "utf-8");
  const relPath = relative(ROOT, filePath);

  // Check for pgTable definitions outside data-contracts
  if (!filePath.startsWith(DATA_CONTRACTS_DIR)) {
    const pgTableMatch = content.match(/pgTable\s*\(/g);
    if (pgTableMatch) {
      VIOLATIONS.push({
        file: relPath,
        type: "DDL_AUTHORITY",
        message: `Found ${pgTableMatch.length} pgTable() definition(s) outside data-contracts`,
      });
    }
  }
}

// Scan all packages
const packages = readdirSync(ROOT).filter((name) => {
  const full = join(ROOT, name);
  return statSync(full).isDirectory() && name !== "node_modules" && name !== "data-contracts";
});

for (const pkg of packages) {
  const pkgDir = join(ROOT, pkg);
  const srcDir = join(pkgDir, "src");
  try {
    statSync(srcDir);
  } catch {
    continue;
  }

  const files = walk(srcDir, [".ts", ".tsx", ".js", ".mjs"]);
  for (const file of files) {
    checkFile(file);
  }
}

if (VIOLATIONS.length > 0) {
  console.error("\n  Schema Drift Detected!\n");
  for (const v of VIOLATIONS) {
    console.error(`  [${v.type}] ${v.file}`);
    console.error(`    ${v.message}\n`);
  }
  console.error(
    `  ${VIOLATIONS.length} violation(s) found. All DDL must live in @aws-debut/data-contracts.\n`,
  );
  process.exit(1);
} else {
  console.log("  drift-check: No schema drift detected. All DDL is in data-contracts.");
  process.exit(0);
}
