/**
 * export-contracts: Generates a contracts.json file that describes
 * the full schema structure for cross-language consumers (e.g. Python).
 *
 * Usage: tsx scripts/export-contracts.ts
 * Output: contracts.json at package root
 */

import { writeFileSync } from "fs";
import { resolve } from "path";
import { getTableName, getTableColumns } from "drizzle-orm";
import * as schema from "../src/schema/index.js";

interface ColumnContract {
  name: string;
  dataType: string;
  notNull: boolean;
  hasDefault: boolean;
  primaryKey: boolean;
}

interface TableContract {
  tableName: string;
  columns: ColumnContract[];
}

interface SchemaContract {
  version: string;
  generatedAt: string;
  tables: TableContract[];
}

const tables = Object.entries(schema).filter(
  ([, value]) => value && typeof value === "object" && Symbol.for("drizzle:Name") in (value as object),
);

const contracts: SchemaContract = {
  version: "0.1.0",
  generatedAt: new Date().toISOString(),
  tables: [],
};

for (const [exportName, table] of tables) {
  const tableName = getTableName(table as any);
  const columns = getTableColumns(table as any);

  const columnContracts: ColumnContract[] = Object.entries(columns).map(
    ([, col]: [string, any]) => ({
      name: col.name,
      dataType: col.dataType,
      notNull: col.notNull,
      hasDefault: col.hasDefault,
      primaryKey: col.primaryKey,
    }),
  );

  contracts.tables.push({ tableName, columns: columnContracts });
}

const outPath = resolve(import.meta.dirname, "../contracts.json");
writeFileSync(outPath, JSON.stringify(contracts, null, 2) + "\n");
console.log(`Exported ${contracts.tables.length} tables to contracts.json`);
