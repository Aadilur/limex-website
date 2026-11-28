import assert from "node:assert/strict";
import test from "node:test";
import { isExcludedPath } from "./package.mjs";

test("package excludes secrets, private tooling, dependencies and output artifacts", () => {
  for (const file of [
    ".env",
    ".env.production",
    ".npmrc",
    ".git/config",
    "node_modules/next/package.json",
    ".next/server/app.js",
    "hostinger/dist/limex-hostinger.zip",
    "hostinger/migration-output/database.sql.gz",
    "private-key.pem",
  ]) {
    assert.equal(isExcludedPath(file), true, `${file} should be excluded`);
  }
  for (const file of ["package.json", "package-lock.json", "src/app/page.tsx", "prisma/schema.prisma"]) {
    assert.equal(isExcludedPath(file), false, `${file} should be included`);
  }
});
