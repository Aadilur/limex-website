import "dotenv/config";

import { createWriteStream } from "node:fs";
import { chmod, mkdir, rm } from "node:fs/promises";
import { createGzip } from "node:zlib";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { PrismaClient } from "@prisma/client";

const outputDirectory = path.resolve(
  process.env.MIGRATION_OUTPUT_DIR || "hostinger/migration-output",
);
const batchSize = 50;

function quoteIdentifier(identifier) {
  return `\`${identifier.replaceAll("`", "``")}\``;
}

function toUtf8Sql(value) {
  return `CONVERT(X'${Buffer.from(value, "utf8").toString("hex")}' USING utf8mb4)`;
}

function sqlValue(value) {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "boolean") return value ? "1" : "0";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("A database row contains a non-finite number.");
    return String(value);
  }
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) throw new Error("A database row contains an invalid date.");
    return toUtf8Sql(value.toISOString().replace("T", " ").replace("Z", ""));
  }
  if (Buffer.isBuffer(value) || ArrayBuffer.isView(value)) {
    return `X'${Buffer.from(value).toString("hex")}'`;
  }
  if (typeof value === "string") return toUtf8Sql(value);

  if (typeof value === "object") {
    if (value.constructor?.name === "Decimal") {
      const decimal = String(value);
      if (!/^-?\d+(?:\.\d+)?$/.test(decimal)) throw new Error("A database decimal could not be serialized safely.");
      return decimal;
    }
    const json = JSON.stringify(value, (_key, nested) =>
      typeof nested === "bigint" ? nested.toString() : nested,
    );
    return toUtf8Sql(json);
  }

  throw new Error(`Unsupported database value type: ${typeof value}.`);
}

async function* dumpDataRows(tx, tables) {
  yield "SET NAMES utf8mb4;\nSET FOREIGN_KEY_CHECKS=0;\n\n";

  for (const tableName of tables) {
    const identifier = quoteIdentifier(tableName);
    const primaryKeyRows = await tx.$queryRawUnsafe(
      "SELECT COLUMN_NAME AS columnName FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_NAME = 'PRIMARY' ORDER BY ORDINAL_POSITION",
      tableName,
    );
    const primaryKey = primaryKeyRows.map((row) => row.columnName);
    if (!primaryKey.length) {
      throw new Error(`Table ${tableName} has no primary key; refusing an unstable paginated export.`);
    }
    const orderBy = primaryKey.map(quoteIdentifier).join(", ");
    let offset = 0;
    while (true) {
      const rows = await tx.$queryRawUnsafe(
        `SELECT * FROM ${identifier} ORDER BY ${orderBy} LIMIT ${batchSize} OFFSET ${offset}`,
      );
      if (!rows.length) break;
      const columns = Object.keys(rows[0]);
      const columnSql = columns.map(quoteIdentifier).join(", ");
      for (const row of rows) {
        const values = columns.map((column) => sqlValue(row[column])).join(", ");
        yield `INSERT INTO ${identifier} (${columnSql}) VALUES (${values});\n`;
      }
      offset += rows.length;
    }
    yield "\n";
  }

  yield "SET FOREIGN_KEY_CHECKS=1;\n";
}

function safeFailure(error) {
  const candidate = error && typeof error === "object" ? error : {};
  return {
    name: candidate.name || "ExportError",
    code: candidate.code || candidate.errorCode || "unknown",
    message: String(candidate.message || "Database export failed.")
      .replace(/mysql:\/\/[^@\s]+@/gi, "mysql://[redacted]@")
      .replace(/(password|secret|access[_-]?key)(\s*[:=]\s*)\S+/gi, "$1$2[redacted]"),
  };
}

async function exportDatabase() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required for the source export.");
  await mkdir(outputDirectory, { recursive: true, mode: 0o700 });
  await chmod(outputDirectory, 0o700);

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const archivePath = path.join(outputDirectory, `limex-database-${stamp}.sql.gz`);
  const manifestPath = path.join(outputDirectory, `limex-database-${stamp}.manifest.json`);
  const prisma = new PrismaClient({ log: [] });
  try {
    const counts = await prisma.$transaction(
      async (tx) => {
        const tableRows = await tx.$queryRawUnsafe(
          "SELECT TABLE_NAME AS tableName FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME",
        );
        const tables = tableRows
          .map((row) => row.tableName)
          .filter((name) => name !== "_prisma_migrations");
        if (!tables.length) throw new Error("The source database has no application tables; refusing an empty export.");

        const tableCounts = {};
        for (const tableName of tables) {
          const rows = await tx.$queryRawUnsafe(
            `SELECT COUNT(*) AS rowCount FROM ${quoteIdentifier(tableName)}`,
          );
          tableCounts[tableName] = Number(rows[0]?.rowCount ?? 0);
        }
        const totalRows = Object.values(tableCounts).reduce((sum, count) => sum + count, 0);
        if (totalRows < 1) throw new Error("The source database contains no application records; refusing an empty export.");

        await pipeline(
          Readable.from(dumpDataRows(tx, tables)),
          createGzip({ level: 6 }),
          createWriteStream(archivePath, { flags: "wx", mode: 0o600 }),
        );
        return { totalRows, tableCounts };
      },
      { isolationLevel: "RepeatableRead", maxWait: 10_000, timeout: 900_000 },
    );

    const manifest = {
      generatedAt: new Date().toISOString(),
      format: "data-only SQL; target schema must be created by the matching Prisma migrations",
      totalRows: counts.totalRows,
      tables: counts.tableCounts,
    };
    await import("node:fs/promises").then(({ writeFile }) =>
      writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx", mode: 0o600 }),
    );
    console.log(`Read-only source export completed: ${counts.totalRows} rows in ${Object.keys(counts.tableCounts).length} tables.`);
    console.log(`Archive: ${archivePath}`);
    console.log(`Counts: ${manifestPath}`);
  } catch (error) {
    await rm(archivePath, { force: true }).catch(() => undefined);
    await rm(manifestPath, { force: true }).catch(() => undefined);
    const safe = safeFailure(error);
    console.error(`Database export stopped safely (${safe.name}, ${safe.code}): ${safe.message}`);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect().catch(() => undefined);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  exportDatabase().catch((error) => {
    const safe = safeFailure(error);
    console.error(`Database export stopped safely (${safe.name}, ${safe.code}): ${safe.message}`);
    process.exitCode = 1;
  });
}
