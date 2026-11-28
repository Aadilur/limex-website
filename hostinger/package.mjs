import { chmod, copyFile, mkdtemp, mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const excludedRoots = new Set([
  ".git",
  ".next",
  "node_modules",
  "dist",
  "out",
  ".turbo",
  ".vercel",
  ".railway",
  ".agents",
  ".codex",
  ".aws",
  "docs",
  "coverage",
  "hostinger/dist",
  "hostinger/migration-output",
]);

export function isExcludedPath(relativePath) {
  const normalized = relativePath.split(path.sep).join("/");
  const name = path.posix.basename(normalized);
  if (excludedRoots.has(normalized) || [...excludedRoots].some((rootPath) => normalized.startsWith(`${rootPath}/`))) {
    return true;
  }
  if (name === ".env" || name.startsWith(".env.")) return true;
  if (name === ".npmrc" || name === ".DS_Store") return true;
  if (/\.(pem|key|p12|pfx|log|tsbuildinfo)$/i.test(name)) return true;
  return false;
}

async function copySafeTree(source, destination, relative = "") {
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const childRelative = relative ? `${relative}/${entry.name}` : entry.name;
    if (isExcludedPath(childRelative) || entry.isSymbolicLink()) continue;
    const sourcePath = path.join(source, entry.name);
    const destinationPath = path.join(destination, entry.name);
    if (entry.isDirectory()) {
      await mkdir(destinationPath, { recursive: true, mode: 0o755 });
      await copySafeTree(sourcePath, destinationPath, childRelative);
    } else if (entry.isFile()) {
      await mkdir(path.dirname(destinationPath), { recursive: true, mode: 0o755 });
      const info = await stat(sourcePath);
      await copyFile(sourcePath, destinationPath);
      await chmod(destinationPath, info.mode & 0o777);
    }
  }
}

async function createPackage() {
  const lockPath = path.join(root, "package-lock.json");
  try {
    await stat(lockPath);
  } catch {
    throw new Error("package-lock.json is missing; run npm install before packaging.");
  }

  const outputDirectory = path.join(root, "hostinger", "dist");
  const archivePath = path.join(outputDirectory, "limex-hostinger.zip");
  const stagingParent = await mkdtemp(path.join(tmpdir(), "limex-hostinger-stage-"));
  const stagingDirectory = path.join(stagingParent, "upload");

  try {
    await mkdir(stagingDirectory, { recursive: true });
    await copySafeTree(root, stagingDirectory);
    const packageJson = JSON.parse(await readFile(path.join(stagingDirectory, "package.json"), "utf8"));
    if (packageJson.scripts?.start !== "prisma migrate deploy && npm run db:seed && node scripts/start-production.mjs") {
      throw new Error("The project start script changed; review the Hostinger package before building it.");
    }
    await mkdir(outputDirectory, { recursive: true });
    await rm(archivePath, { force: true });
    const zip = spawnSync("zip", ["-qrX", archivePath, "."], {
      cwd: stagingDirectory,
      encoding: "utf8",
      maxBuffer: 10 * 1024 * 1024,
    });
    if (zip.error) throw zip.error;
    if (zip.status !== 0) throw new Error(zip.stderr || `zip exited with status ${zip.status}`);

    const archiveInfo = await stat(archivePath);
    console.log(`Created ${archivePath} (${(archiveInfo.size / 1024 / 1024).toFixed(1)} MiB).`);
    console.log("Archive root contains the application source, package.json and package-lock.json; environment and runtime data are excluded.");
  } finally {
    await rm(stagingParent, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  createPackage().catch((error) => {
    console.error("Hostinger packaging failed:", error.message);
    process.exitCode = 1;
  });
}
